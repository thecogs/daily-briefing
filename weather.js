/*
 * weather.js: today's weather for one saved place, from Open-Meteo (https://open-meteo.com, no key). Data only:
 * it draws nothing. Plain script, no dependencies; load it with <script defer> after state.js.
 * Tested by tests/weather.test.mjs.
 *
 * window.Weather (an instance made with the page's fetch, AppState, Writer and localStorage):
 *   Weather.location()            the saved place { name, lat, lon, t }, or null when none is set.
 *   Weather.setLocation(place)    save a place (a result from search(): { name, lat, lon, ... }; extra keys are
 *                                 ignored). Returns { ok: true, location } or { ok: false, reason } with reason
 *                                 "invalid" or "read-only" (this tab is not the writer: show "Use here").
 *   Weather.clearLocation()       forget the place. Returns { ok } like setLocation.
 *   Weather.search(text, opts)    Promise of { ok: true, results: [{ name, label, lat, lon, country, admin1 }] }
 *                                 (up to 5; label is "City, Region, Country", what setLocation saves as name)
 *                                 or { ok: false, reason }. opts.signal aborts it.
 *   Weather.today(opts)           Promise of a forecast state, never rejected:
 *     { status: "unset" }                                      no saved place
 *     { status: "ok", place, date, current: { temp, code, label, icon, isDay }, high, low, precip, unit: "F",
 *       fetchedAt, stale }                                     precip is the day's highest chance of
 *                                                             precipitation in percent, or null; stale is true
 *                                                             when this is a cached copy shown because a refresh
 *                                                             failed (reason then says why)
 *     { status: "offline" | "timeout" | "error" | "aborted", reason }   nothing usable for today
 *     opts.force skips the fresh cache; opts.signal aborts; opts.today ("YYYY-MM-DD", default: Eastern today)
 *     picks the forecast day.
 *   Weather.label(code)           { label, icon } for a WMO weather code (icon: clear, partly, cloud, fog,
 *                                 drizzle, rain, freezing, snow, showers, storm; unknown codes give "unknown").
 *   Weather.create(env)           another instance; env: { fetch, state, writer, storage, now, online, timeout }.
 *                                 Tests pass their own fetch, so they never touch the network.
 *   Weather.clean / merge / parseSearch / parseForecast   the validators, exposed for tests.
 *
 * Saved place: AppState key "weather" = { name, lat, lon, t } or, once cleared, { cleared: true, t }. lat and lon
 * are rounded to 2 decimals (about 1 km) so no precise position is stored. Copies from two devices merge by
 * newest t. Never asks for the device's position.
 * Cache: in memory, and under "<NS>:<account>:weather-cache" through Writer.setItem (a read-only tab keeps it in
 * memory only). A forecast is fresh for 30 minutes; after that a failed refresh still shows the same day's copy,
 * marked stale. Every response is checked field by field; anything malformed counts as an error.
 */
(function () {
  "use strict";
  var KEY = "weather";
  var TTL = 30 * 60 * 1000;
  var TIMEOUT = 8000;
  var STAMP_MAX = Math.pow(2, 51);
  var GEO = "https://geocoding-api.open-meteo.com/v1/search";
  var FORECAST = "https://api.open-meteo.com/v1/forecast";
  var CODES = {
    0: ["Clear", "clear"], 1: ["Mostly clear", "clear"], 2: ["Partly cloudy", "partly"], 3: ["Cloudy", "cloud"],
    45: ["Fog", "fog"], 48: ["Freezing fog", "fog"],
    51: ["Light drizzle", "drizzle"], 53: ["Drizzle", "drizzle"], 55: ["Heavy drizzle", "drizzle"],
    56: ["Light freezing drizzle", "freezing"], 57: ["Freezing drizzle", "freezing"],
    61: ["Light rain", "rain"], 63: ["Rain", "rain"], 65: ["Heavy rain", "rain"],
    66: ["Light freezing rain", "freezing"], 67: ["Freezing rain", "freezing"],
    71: ["Light snow", "snow"], 73: ["Snow", "snow"], 75: ["Heavy snow", "snow"], 77: ["Snow grains", "snow"],
    80: ["Light showers", "showers"], 81: ["Showers", "showers"], 82: ["Heavy showers", "showers"],
    85: ["Light snow showers", "snow"], 86: ["Snow showers", "snow"],
    95: ["Thunderstorms", "storm"], 96: ["Thunderstorms with hail", "storm"], 99: ["Thunderstorms with heavy hail", "storm"]
  };

  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function finite(v) { return typeof v === "number" && isFinite(v); }
  function stamp(t) { return Number.isSafeInteger(t) && t > 0 && t <= STAMP_MAX; }
  function round2(x) { return Math.round(x * 100) / 100; }
  function dateOK(d) {
    if (typeof d !== "string" || !/^\d{4}-\d\d-\d\d$/.test(d)) return false;
    var n = Date.parse(d + "T12:00:00Z");
    return isFinite(n) && new Date(n).toISOString().slice(0, 10) === d;
  }
  // Text for display: trimmed, no control characters, bounded.
  function text(v, max) {
    if (typeof v !== "string") return "";
    var s = v.replace(/\s+/g, " ").trim();
    return s && s.length <= max && !/[\x00-\x1f\x7f<>]/.test(s) ? s : "";
  }
  function coord(v, lim) { return finite(v) && Math.abs(v) <= lim ? round2(v) : null; }
  function eastern(at) {
    var m = {};
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(at)).forEach(function (p) { m[p.type] = p.value; });
    return m.year + "-" + m.month + "-" + m.day;
  }
  function label(code) {
    var c = Number.isInteger(code) && CODES.hasOwnProperty(code) ? CODES[code] : null;
    return c ? { label: c[0], icon: c[1] } : { label: "Unknown", icon: "unknown" };
  }

  // ---- the saved place
  function clean(v) {
    if (!isObj(v) || !stamp(v.t)) return null;
    if (v.cleared === true) return { cleared: true, t: v.t };
    var name = text(v.name, 120), lat = coord(v.lat, 90), lon = coord(v.lon, 180);
    if (!name || lat === null || lon === null) return null;
    return { name: name, lat: lat, lon: lon, t: v.t };
  }
  // Newest t wins; equal stamps pick by content so every device agrees.
  function merge(a, b) {
    var x = clean(a), y = clean(b);
    if (!x || !y) return x || y;
    if (x.t !== y.t) return x.t > y.t ? x : y;
    return JSON.stringify(x) >= JSON.stringify(y) ? x : y;
  }

  // ---- responses
  function parseSearch(body) {
    if (!isObj(body)) return null;
    if (body.results === undefined) return [];      // the API leaves results out when nothing matched
    if (!Array.isArray(body.results)) return null;
    var out = [];
    body.results.forEach(function (r) {
      if (!isObj(r) || out.length >= 5) return;
      var name = text(r.name, 80), lat = coord(r.latitude, 90), lon = coord(r.longitude, 180);
      if (!name || lat === null || lon === null) return;
      var admin1 = text(r.admin1, 80), country = text(r.country, 80);
      var parts = [name];
      if (admin1 && admin1 !== name) parts.push(admin1);
      if (country) parts.push(country);
      out.push({ name: name, label: parts.join(", ").slice(0, 120), lat: lat, lon: lon, country: country, admin1: admin1 });
    });
    return out;
  }
  // body: the forecast JSON. Returns { date, current, high, low, precip } for `day` (or the first day when the
  // response has no such day), or null if anything needed is missing or out of range.
  function parseForecast(body, day) {
    if (!isObj(body) || !isObj(body.current) || !isObj(body.daily)) return null;
    var c = body.current, d = body.daily;
    var temp = c.temperature_2m, code = c.weather_code;
    if (!finite(temp) || Math.abs(temp) > 200 || !Number.isInteger(code) || code < 0 || code > 99) return null;
    if (c.is_day !== 0 && c.is_day !== 1) return null;
    var keys = ["time", "weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_probability_max"];
    if (!keys.every(function (k) { return Array.isArray(d[k]) && d[k].length === d.time.length; }) || !d.time.length || d.time.length > 16) return null;
    var i = d.time.indexOf(day);
    if (i === -1) i = 0;
    var hi = d.temperature_2m_max[i], lo = d.temperature_2m_min[i], p = d.precipitation_probability_max[i];
    if (!dateOK(d.time[i]) || !finite(hi) || !finite(lo) || Math.abs(hi) > 200 || Math.abs(lo) > 200 || lo > hi) return null;
    if (p !== null && !(Number.isInteger(p) && p >= 0 && p <= 100)) return null;
    var now = label(code);
    return {
      date: d.time[i],
      current: { temp: Math.round(temp), code: code, label: now.label, icon: now.icon, isDay: c.is_day === 1 },
      high: Math.round(hi), low: Math.round(lo), precip: p
    };
  }

  function create(env) {
    env = env || {};
    var fetchFn = env.fetch, state = env.state, writer = env.writer, storage = env.storage;
    var now = typeof env.now === "function" ? env.now : function () { return Date.now(); };
    var online = typeof env.online === "function" ? env.online : function () { return true; };
    var timeout = env.timeout > 0 ? env.timeout : TIMEOUT;
    var mem = null, inflight = {};

    if (state && typeof state.registerMerge === "function") state.registerMerge(KEY, merge);

    function location() {
      var v = state && typeof state.get === "function" ? clean(state.get(KEY)) : null;
      return v && !v.cleared ? v : null;
    }
    function save(value) {
      if (!state || typeof state.set !== "function") return { ok: false, reason: "read-only" };
      var prev = clean(state.get(KEY));
      value.t = Math.max(Math.floor(now()), prev ? prev.t + 1 : 1);
      var v = clean(value);
      if (!v) return { ok: false, reason: "invalid" };
      var stored;
      try { stored = state.set(KEY, v); } catch (e) { stored = undefined; }
      if (stored === undefined) return { ok: false, reason: "read-only" };
      return { ok: true, location: v.cleared ? null : v };
    }
    function setLocation(place) {
      if (!isObj(place)) return { ok: false, reason: "invalid" };
      var name = text(place.label, 120) || text(place.name, 120);
      if (!name || coord(place.lat, 90) === null || coord(place.lon, 180) === null) return { ok: false, reason: "invalid" };
      return save({ name: name, lat: place.lat, lon: place.lon });
    }
    function clearLocation() { return save({ cleared: true }); }

    // fetch with a timeout and an optional outside signal. Resolves { ok, body } or { ok: false, reason }.
    function getJSON(url, signal) {
      if (typeof fetchFn !== "function") return Promise.resolve({ ok: false, reason: "error" });
      if (!online()) return Promise.resolve({ ok: false, reason: "offline" });
      if (signal && signal.aborted) return Promise.resolve({ ok: false, reason: "aborted" });
      var ctl = typeof AbortController === "function" ? new AbortController() : null, why = "";
      var stop = function (r) { if (!why) why = r; if (ctl) ctl.abort(); };
      var timer, onAbort;
      // Ends at the timeout or the outside abort, whichever comes first, even if fetch ignores the signal.
      var limit = new Promise(function (resolve) {
        timer = setTimeout(function () { stop("timeout"); resolve({ ok: false, reason: "timeout" }); }, timeout);
        onAbort = function () { stop("aborted"); resolve({ ok: false, reason: "aborted" }); };
        if (signal && signal.addEventListener) signal.addEventListener("abort", onAbort);
      });
      var run = Promise.resolve().then(function () {
        return fetchFn(url, { signal: ctl ? ctl.signal : undefined, credentials: "omit", referrerPolicy: "no-referrer", headers: { Accept: "application/json" } });
      }).then(function (res) {
        if (!res || !res.ok) return { ok: false, reason: "error" };
        return res.json().then(function (body) { return { ok: true, body: body }; }, function () { return { ok: false, reason: "error" }; });
      }, function () { return { ok: false, reason: why || (online() ? "error" : "offline") }; });
      return Promise.race([run, limit]).then(function (r) {
        clearTimeout(timer);
        if (signal && signal.removeEventListener) signal.removeEventListener("abort", onAbort);
        return why && r.ok ? { ok: false, reason: why } : r;
      });
    }

    function search(q, opts) {
      var s = text(q, 80);
      if (s.length < 2) return Promise.resolve({ ok: false, reason: "empty" });
      var url = GEO + "?name=" + encodeURIComponent(s) + "&count=5&language=en&format=json";
      return getJSON(url, opts && opts.signal).then(function (r) {
        if (!r.ok) return r;
        var results = parseSearch(r.body);
        return results ? { ok: true, results: results } : { ok: false, reason: "error" };
      });
    }

    // ---- cache: { place: "lat,lon", date, fetchedAt, data } for the saved place only
    function cacheKey() {
      var a = writer && typeof writer.account === "function" ? writer.account() : null;
      return typeof a === "string" && a ? "mlg1:" + a + ":weather-cache" : null;
    }
    function cleanCache(v) {
      if (!isObj(v) || typeof v.place !== "string" || !dateOK(v.date) || !finite(v.fetchedAt) || !isObj(v.data)) return null;
      var d = v.data, cur = d.current;
      if (d.date !== v.date || !isObj(cur) || !finite(cur.temp) || !Number.isInteger(cur.code) || typeof cur.isDay !== "boolean") return null;
      if (!finite(d.high) || !finite(d.low) || !(d.precip === null || (Number.isInteger(d.precip) && d.precip >= 0 && d.precip <= 100))) return null;
      var l = label(cur.code);
      return { place: v.place, date: v.date, fetchedAt: v.fetchedAt, data: { date: d.date,
        current: { temp: cur.temp, code: cur.code, label: l.label, icon: l.icon, isDay: cur.isDay }, high: d.high, low: d.low, precip: d.precip } };
    }
    // mem is { key, entry }: a copy kept for one account (key null: no account, memory only).
    function readCache() {
      var k = cacheKey();
      if (mem && mem.key === k) return mem.entry;
      var entry = null;
      if (k && storage) { try { entry = cleanCache(JSON.parse(storage.getItem(k))); } catch (e) { entry = null; } }
      mem = { key: k, entry: entry };
      return entry;
    }
    function writeCache(entry) {
      var k = cacheKey();
      mem = { key: k, entry: entry };
      if (k && writer && typeof writer.setItem === "function") {
        try { writer.setItem(k, JSON.stringify(entry)); } catch (e) {}
      }
    }
    function result(loc, entry, stale, reason) {
      var out = { status: "ok", place: loc.name, date: entry.date, current: Object.assign({}, entry.data.current),
        high: entry.data.high, low: entry.data.low, precip: entry.data.precip, unit: "F", fetchedAt: entry.fetchedAt, stale: stale };
      if (reason) out.reason = reason;
      return out;
    }

    // The card follows the app's day: the Eastern date. It shows that date's forecast in the place's own calendar
    // (timezone=auto), so high and low cover a whole local day there. A place's date is at most one day either
    // side of the Eastern date (UTC-12 to UTC+14 against UTC-5/-4), so asking for the place's yesterday, today and
    // tomorrow (past_days=1, forecast_days=2) always includes it: east of Eastern after the place's midnight, the
    // card shows the place's previous day; west of Eastern after Eastern midnight, the place's next day.
    function today(opts) {
      opts = opts || {};
      var loc = location();
      if (!loc) return Promise.resolve({ status: "unset" });
      var day = dateOK(opts.today) ? opts.today : eastern(now());
      var place = loc.lat + "," + loc.lon;
      var hit = readCache();
      if (hit && (hit.place !== place || hit.date !== day)) hit = null;
      if (hit && !opts.force && now() - hit.fetchedAt >= 0 && now() - hit.fetchedAt < TTL) return Promise.resolve(result(loc, hit, false));
      var id = place + "|" + day;
      if (inflight[id] && !opts.signal) return inflight[id];
      var url = FORECAST + "?latitude=" + loc.lat + "&longitude=" + loc.lon +
        "&current=temperature_2m,weather_code,is_day" +
        "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
        "&timezone=auto&past_days=1&forecast_days=2&temperature_unit=fahrenheit";
      var run = getJSON(url, opts.signal).then(function (r) {
        var data = r.ok ? parseForecast(r.body, day) : null;
        var reason = r.ok ? "error" : r.reason;
        if (data && data.date === day) {
          var entry = { place: place, date: day, fetchedAt: now(), data: data };
          var cur = location();
          if (cur && cur.lat + "," + cur.lon === place) writeCache(entry);   // the place changed meanwhile: don't keep it
          return result(loc, entry, false);
        }
        if (data) reason = "error";                     // the response had no forecast for today
        if (hit) return result(loc, hit, true, reason);
        return { status: reason, reason: reason };
      }).then(function (out) { if (inflight[id] === run) delete inflight[id]; return out; },
        function () { if (inflight[id] === run) delete inflight[id]; return { status: "error", reason: "error" }; });
      if (!opts.signal) inflight[id] = run;
      return run;
    }

    return { location: location, setLocation: setLocation, clearLocation: clearLocation, search: search, today: today,
      label: label, create: create, clean: clean, merge: merge, parseSearch: parseSearch, parseForecast: parseForecast,
      TTL: TTL };
  }

  var w = typeof window !== "undefined" ? window : null;
  if (!w) return;
  var store = null;
  try { store = w.localStorage; } catch (e) {}
  w.Weather = create({
    fetch: typeof w.fetch === "function" ? function (u, o) { return w.fetch(u, o); } : null,
    state: w.AppState, writer: w.Writer, storage: store,
    online: function () { return !(w.navigator && w.navigator.onLine === false); }
  });
})();
