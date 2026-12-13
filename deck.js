/*
 * Word deck for Daily Briefing: spaced-repetition flashcards for French vocabulary. Plain script, no dependencies.
 *
 * index.html talks to it only through window.Deck:
 *   Deck.init({ setTaskDone, today, getStore })   once. setTaskDone(id, done) is the app's habit setter; getStore()
 *                                                 returns the signed-in account's days { "YYYY-MM-DD": tasks }; today() is
 *                                                 accepted but due dates always follow this device's local date.
 *   Deck.mountTile(el)      paint the compact "words due" card into el (kept fresh); it links to #deck
 *   Deck.show(viewEl)       render the #deck screen into viewEl: a review session, its summary, every word, settings
 *   Deck.addStory(storyId)  put a story's glossary in the deck now; resolves to the number of words added
 *   Deck.dueCount()         cards to review today: due reviews plus the new words still allowed today
 *
 * Where cards come from. No card text is written here: it is re-derived from the content files every time.
 *   data/french-stories.json   a story's glossary, once its quiz is finished (store[day]._story.id) or after addStory(id)
 *   courses/french-b1-b2.json  a lesson's `terms` and French `pairs` blocks, once the lesson is finished
 *                              (store[day]._learn["french-b1-b2/<lesson id>"], the record learn.js writes)
 *   by hand                    French + English typed on the deck screen (the only card text kept in state)
 * Each card shows the sentence it appears in (found by script, the word highlighted) and where it came from.
 *
 * Scheduling: Leitner boxes. A card's box is 1 to 7 and its next review is 1, 2, 4, 8, 16, 32 or 64 days later.
 * Again sends it back to box 1 (and shows it once more this session), Hard keeps its box, Good moves it up one,
 * Easy up two. From box 4 (8 days) a short card is asked the other way: English shown, type the French.
 *
 * State: AppState key "srs" (localStorage "daily-briefing-srs-v1" when AppState is absent), one small object:
 *   { v: 1,
 *     c: { "<id>": [due, box, lapses?, suspended?, t?] }   id = hash(source + "|" + French); due = local day number
 *                                                      (days since 1970-01-01); t = ms of the last review or change
 *     m: { "<id>": [French, English, t?] }             hand-added cards (t = when added)
 *     a: { "<story id>": day }                         stories added with addStory()
 *     x: ["<id>", ...], xt: { "<id>": t }              cards deleted by hand (and when), so they stay gone
 *     s: { n: new words per day, r: cards per session, t? }
 *     dd: { "<device+page>": [day, new words introduced, cards graded] }   each page's counters; the daily limits
 *                                                      use their sum, plus d, the one counter older versions kept }
 *   Two devices' decks are merged by state.js (mergeSrs): per card the latest t wins, deletions are a union
 *   (a hand card re-added after its deletion comes back), hand cards per id, settings by newest t.
 *   A card with no entry in c is new.
 */
(function () {
  "use strict";

  var STORIES_URL = "data/french-stories.json";
  var COURSE_ID = "french-b1-b2";
  var COURSE_URL = "courses/" + COURSE_ID + ".json";
  var STATE_KEY = "srs";
  var LOCAL_KEY = "daily-briefing-srs-v1";
  var SENTINEL_DAY = "1970-01-01";                // the AppState row in daily_logs, never a real day
  var SUBJ = "navy";
  var INTERVALS = [0, 1, 2, 4, 8, 16, 32, 64];    // days until the next review, by box (box 0 = not yet seen)
  var MAX_BOX = 7;
  var MATURE_BOX = 4;                             // from here a card can be asked EN -> FR
  var PRODUCE_MAX_WORDS = 12;                     // longer sentences stay recognition cards
  var TICK_AT = 10;                               // cards graded in a day that tick French
  var AGAIN_GAP = 3;                              // a missed card comes back after this many others
  var AGAIN_MAX = 2;                              // and at most this many extra times per session
  var DEFAULTS = { n: 10, r: 30 };
  var LIMITS = { n: [0, 50, 1], r: [5, 200, 5] }; // min, max, stepper step
  var LIST_PAGE = 60;
  var ID_RE = /^[0-9a-z]{1,8}$/;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var RING_C = 2 * Math.PI * 34;
  var GRADE_NAMES = ["", "Again", "Hard", "Good", "Easy"];

  var opts = {};
  var inited = false;
  var status = "idle";          // idle | loading | ready
  var readyPromise = null;
  var useAppState = false;
  var content = { stories: [], storyById: {}, lessons: [], lessonById: {} };
  var st = blank();
  var lastCanon = "";
  var cards = [], byId = {};
  var lastSig = null, lastDay = -1;
  var mounts = [];
  var view = { el: null, active: false };
  var sess = null;
  var list = { q: "", f: "all", shown: LIST_PAGE };
  var tickedDay = -1;
  var keyboardMode = false;
  var clickTimer = 0;
  var motionMQ = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var fineMQ = window.matchMedia ? window.matchMedia("(pointer: fine)") : null;

  // ---------------------------------------------------------------- small helpers (as in learn.js)
  function reduced() { return !!(motionMQ && motionMQ.matches); }
  function str(v) { return typeof v === "string" && v.trim().length > 0; }
  function clamp01(n) { return n > 1 ? 1 : n > 0 ? n : 0; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;";
    });
  }
  // Content text is escaped first; the only markup ever produced is <strong> and <em>.
  function fmt(s) {
    return esc(s)
      .replace(/\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^\s*](?:[^*\n]*?[^\s*])?)\*/g, "<em>$1</em>");
  }
  function plain(s) { return String(s).replace(/\*/g, ""); }
  // Case, accents, surrounding spaces and curly vs straight quotes never matter (learn.js's fill matching).
  function norm(s) {
    return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[‘’‚‛ʼ′`´]/g, "'")
      .replace(/[“”„″]/g, '"')
      .replace(/\s+/g, " ").trim().toLowerCase();
  }
  function buzz(pattern) {
    try {
      var ua = navigator.userActivation;
      if (navigator.vibrate && (!ua || ua.hasBeenActive)) navigator.vibrate(pattern);
    } catch (e) {}
  }
  function int(v, lo, hi, dflt) {
    v = Math.round(+v);
    return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
  }
  // Local calendar day as a number (days since 1970-01-01), so "due" never drifts with time zones.
  function dayNum(d) {
    d = d || new Date();
    return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  }
  function dayFromKey(k) { return Math.round(Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10)) / 864e5); }
  function whenLabel(day, today) {
    var k = day - today;
    if (k <= 0) return "today";
    if (k === 1) return "tomorrow";
    if (k < 14) return "in " + k + " days";
    if (k < 60) return "in " + Math.round(k / 7) + " weeks";
    return "in " + Math.round(k / 30) + " months";
  }
  function spanLabel(days) { return days >= 30 ? Math.round(days / 30) + " mo" : days + " d"; }
  function spanWords(days) { return days >= 30 ? plural(Math.round(days / 30), "month", "months") : plural(days, "day", "days"); }
  // FNV-1a, 31 bits, base 36: a short, stable id.
  function hashId(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 1).toString(36);
  }
  // JSON with sorted keys, to tell whether two states hold the same thing whatever their key order.
  function canon(v) {
    if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + canon(v[k]); }).join(",") + "}";
    return JSON.stringify(v);
  }

  var ICON = {
    back: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.2 3.2L15 6.8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    cross: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    speaker: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 7.8v4.4h3l4 3.6V4.2l-4 3.6z" fill="currentColor"/><path d="M13.4 7.3a3.8 3.8 0 0 1 0 5.4M15.6 5.1a7 7 0 0 1 0 9.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    deck: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3.25" y="6" width="10.5" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M6.75 3.25h8a2 2 0 0 1 2 2v9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    search: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.75" cy="8.75" r="5.25" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m12.75 12.75 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    trash: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M8 6V4.5h4V6M5.5 6l.8 9.6a1.5 1.5 0 0 0 1.5 1.4h4.4a1.5 1.5 0 0 0 1.5-1.4L14.5 6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pause: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 5.5v9M12.5 5.5v9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    play: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L7.9 4.7a.6.6 0 0 0-.9.5z" fill="currentColor"/></svg>',
    plus: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    sliders: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 6h7.5M15 6h1.5M3.5 14h1.5M9 14h7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="13" cy="6" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="7" cy="14" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>'
  };

  function ring(frac, label) {
    return '<span class="ln-ring lg"><svg viewBox="0 0 80 80" aria-hidden="true">' +
      '<circle class="ln-ring-track" cx="40" cy="40" r="34"/>' +
      '<circle class="ln-ring-fill" cx="40" cy="40" r="34" stroke-dasharray="' + RING_C.toFixed(2) + '" stroke-dashoffset="' + RING_C.toFixed(2) + '" data-ring="' + clamp01(frac).toFixed(4) + '"/>' +
      '</svg><span class="ln-ring-label">' + label + '</span></span>';
  }
  function fillRings(root) {
    root.querySelectorAll("[data-ring]").forEach(function (c) { c.style.strokeDashoffset = (RING_C * (1 - +c.getAttribute("data-ring"))).toFixed(2); });
  }

  // ---------------------------------------------------------------- spring (the same model as learn.js)
  function spring(from, to, velocity, damping, response, onFrame, onDone) {
    var k = Math.pow(2 * Math.PI / response, 2), c = 4 * Math.PI * damping / response;
    var x = from, v = velocity || 0, last = null, id = 0, stopped = false;
    function tick(now) {
      if (stopped) return;
      if (reduced()) { onFrame(to); if (onDone) onDone(); return; }
      var dt = last === null ? 1 / 60 : Math.min(0.05, (now - last) / 1000);
      last = now;
      var steps = Math.max(1, Math.ceil(dt / 0.002)), h = dt / steps;
      for (var i = 0; i < steps; i++) { var a = -k * (x - to) - c * v; v += a * h; x += v * h; }
      var settled = Math.abs(x - to) < 0.4 && Math.abs(v) < 10;
      if (settled) { x = to; v = 0; }
      onFrame(x);
      if (settled) { if (onDone) onDone(); } else id = requestAnimationFrame(tick);
    }
    id = requestAnimationFrame(tick);
    return { stop: function () { stopped = true; cancelAnimationFrame(id); } };
  }
  function project(v) { return (v / 1000) * 0.998 / (1 - 0.998); }
  function rubberband(over, dim) { var c = 0.55; return (over * dim * c) / (dim + c * Math.abs(over)); }

  // ---------------------------------------------------------------- state
  function blank() { return { v: 1, c: {}, m: {}, a: {}, x: [], s: { n: DEFAULTS.n, r: DEFAULTS.r }, dd: {} }; }
  // This device's id, for its own daily counters (S): every device's counts are kept, so they add up.
  var DEVICE = (function () {
    var k = "daily-briefing-device-v1", v = null;
    try { v = localStorage.getItem(k); } catch (e) {}
    if (!/^[0-9a-z]{1,12}$/.test(v || "")) {
      v = Math.random().toString(36).slice(2, 10) || "dev";
      try { localStorage.setItem(k, v); } catch (e) {}
    }
    return v;
  })();
  // A stamp at least one past the item's last one, so a device whose clock is behind still records the newest
  // change (J).
  function bump(prev) { return Math.max(Date.now(), (typeof prev === "number" && isFinite(prev) ? prev : 0) + 1); }
  // [due, box, lapses?, suspended?, t?]: t (ms) is when the card was last reviewed or changed. state.js
  // (mergeSrs) uses it to keep the latest entry per card when two devices' decks are merged.
  function pack(due, box, lapses, susp, t) {
    var r = [due, box];
    if (lapses || susp || t) r.push(lapses || 0);
    if (susp || t) r.push(susp ? 1 : 0);
    if (t) r.push(t);
    return r;
  }
  function stamped(r, prevT) { return pack(r[0], r[1], r[2] || 0, r[3] ? 1 : 0, bump(prevT)); }
  // Card edits, shared by the deck screen and the tests. A hand card added again after being deleted gets a fresh,
  // newer schedule entry and its deletion is cleared, so every device ends up with the same fresh card (R).
  function addHandCard(state, id, fr, en) {
    var c = state.c[id], m = state.m[id];
    var t = bump(Math.max(state.xt && state.xt[id] || 0, m && m[2] || 0, c && c[4] || 0));
    state.m[id] = [fr.slice(0, 200), en.slice(0, 200), t];
    var xi = state.x.indexOf(id);
    if (xi !== -1) state.x.splice(xi, 1);
    if (state.xt) delete state.xt[id];
    state.c[id] = pack(0, 0, 0, 0, t);
  }
  function removeCard(state, id, hand) {
    var c = state.c[id], m = state.m[id];
    var t = bump(Math.max(state.xt && state.xt[id] || 0, m && m[2] || 0, c && c[4] || 0));
    delete state.c[id];
    if (hand) delete state.m[id];
    // Remembered as deleted (with when), so the card stays gone on every device after the decks merge.
    if (state.x.indexOf(id) === -1) state.x.push(id);
    (state.xt = state.xt || {})[id] = t;
  }
  function suspendCard(state, id) {
    var r = state.c[id], t = bump(r && r[4]);
    // Always leave a stamped entry (even for a new card), so another device's older copy can't undo this.
    if (r && r[3]) state.c[id] = pack(r[0], r[1], r[2] || 0, 0, t);
    else state.c[id] = r ? pack(r[0], r[1], r[2] || 0, 1, t) : pack(0, 0, 0, 1, t);
  }
  // Today's counters across every device: [new words introduced, cards graded].
  // The counter older versions kept (d) is one shared baseline for its day, whatever device migrated it; each
  // device's own counts (dd) add to it. Only one tab per device writes (state.js), so one entry per device.
  function countsToday(state, today) {
    var base = Array.isArray(state.d) && state.d[0] === today ? state.d : null;
    var n = base ? base[1] : 0, g = base ? base[2] : 0;
    Object.keys(state.dd || {}).forEach(function (dev) { var e = state.dd[dev]; if (e[0] === today) { n += e[1]; g += e[2]; } });
    return [n, g];
  }
  function usedToday(state, today) { return countsToday(state, today)[0]; }
  function myCounts(state, today) {
    var e = state.dd[DEVICE];
    if (!e || e[0] !== today) e = state.dd[DEVICE] = [today, 0, 0];
    return e;
  }
  function stampSettings(state) { state.s.t = bump(state.s.t); }
  // Anything malformed is dropped or reset, so a bad value from another device can't break the deck.
  function normalize(raw) {
    var out = blank();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    var c = raw.c && typeof raw.c === "object" ? raw.c : {};
    Object.keys(c).forEach(function (id) {
      var e = c[id];
      if (!ID_RE.test(id) || !Array.isArray(e)) return;
      out.c[id] = pack(int(e[0], 0, 1e6, 0), int(e[1], 0, MAX_BOX, 0), int(e[2], 0, 99999, 0), e[3] ? 1 : 0, int(e[4], 0, 9e12, 0));
    });
    var m = raw.m && typeof raw.m === "object" ? raw.m : {};
    Object.keys(m).forEach(function (id) {
      var e = m[id];
      if (!ID_RE.test(id) || !Array.isArray(e) || !str(e[0]) || !str(e[1])) return;
      out.m[id] = [e[0].trim().slice(0, 200), e[1].trim().slice(0, 200)];
      var t = int(e[2], 0, 9e12, 0);
      if (t) out.m[id].push(t);
    });
    var a = raw.a && typeof raw.a === "object" ? raw.a : {};
    Object.keys(a).forEach(function (id) { if (str(id) && id.length <= 80) out.a[id] = int(a[id], 0, 1e6, 0); });
    if (Array.isArray(raw.x)) raw.x.forEach(function (id) { if (typeof id === "string" && ID_RE.test(id) && out.x.indexOf(id) === -1) out.x.push(id); });
    var xt = raw.xt && typeof raw.xt === "object" ? raw.xt : {};
    Object.keys(xt).forEach(function (id) { var t = int(xt[id], 0, 9e12, 0); if (t && out.x.indexOf(id) !== -1) (out.xt = out.xt || {})[id] = t; });
    var s = raw.s && typeof raw.s === "object" ? raw.s : {};
    out.s = { n: int(s.n, LIMITS.n[0], LIMITS.n[1], DEFAULTS.n), r: int(s.r, LIMITS.r[0], LIMITS.r[1], DEFAULTS.r) };
    var st0 = int(s.t, 0, 9e12, 0);
    if (st0) out.s.t = st0;
    var dd = raw.dd && typeof raw.dd === "object" && !Array.isArray(raw.dd) ? raw.dd : {};
    Object.keys(dd).forEach(function (dev) {
      var e = dd[dev];
      if (/^[0-9a-z]{1,24}$/.test(dev) && Array.isArray(e)) out.dd[dev] = [int(e[0], 0, 1e6, 0), int(e[1], 0, 1e4, 0), int(e[2], 0, 1e5, 0)];
    });
    // The single counter older versions kept stays as it is: a shared baseline (never copied per device).
    if (Array.isArray(raw.d)) out.d = [int(raw.d[0], 0, 1e6, 0), int(raw.d[1], 0, 1e4, 0), int(raw.d[2], 0, 1e5, 0)];
    return out;
  }
  function hasAppState() {
    var A = window.AppState;
    return !!(A && typeof A.get === "function" && typeof A.set === "function");
  }
  function readRaw() {
    try {
      if (useAppState) return window.AppState.get(STATE_KEY);
      return JSON.parse(localStorage.getItem(LOCAL_KEY) || "null");
    } catch (e) { return null; }
  }
  // Returns false when the save was refused because another tab writes (this one is read-only); what is stored
  // is then put back on screen.
  function save() {
    var A = window.AppState;
    if (useAppState && A.canWrite && A.account && A.account() && !A.canWrite()) {
      lastCanon = null; setTimeout(function () { onRemote(STATE_KEY); }, 0);
      return false;
    }
    lastCanon = canon(st);
    try {
      if (useAppState) {
        // set() answers undefined when it refused (the lease moved to another tab since the check above).
        if (A.set(STATE_KEY, JSON.parse(JSON.stringify(st))) === undefined && A.account && A.account()) {
          lastCanon = null; setTimeout(function () { onRemote(STATE_KEY); }, 0);
          return false;
        }
      } else localStorage.setItem(LOCAL_KEY, JSON.stringify(st));
    } catch (e) { console.error("deck: could not save", e); }
    return true;
  }
  function todayCounts(today) { var c = countsToday(st, today); return [today, c[0], c[1]]; }
  function rollDay(today) { myCounts(st, today); }

  // ---------------------------------------------------------------- scheduling (pure)
  function nextBox(box, g) {
    if (g === 1) return 1;
    if (g === 2) return Math.max(1, box);
    if (g === 3) return Math.min(MAX_BOX, box + 1);
    return Math.min(MAX_BOX, box + 2);
  }
  // r: the card's record or null when new. g: 1 Again, 2 Hard, 3 Good, 4 Easy. Returns the new record.
  function schedule(r, g, today) {
    var box = r ? r[1] : 0, lapses = r ? (r[2] || 0) : 0;
    var nb = nextBox(box, g);
    if (g === 1 && box > 0) lapses++;
    return pack(today + INTERVALS[nb], nb, lapses, r && r[3]);
  }
  // Grade one card in state. kind "again" is the repeat of a miss inside a session: it never moves the card.
  function applyGrade(state, id, g, today, kind) {
    var mine = myCounts(state, today);
    if (kind === "again") return false;
    var r = state.c[id] || null, wasNew = !r || r[1] === 0;
    state.c[id] = stamped(schedule(r, g, today), r && r[4]);
    if (wasNew) mine[1]++;
    mine[2]++;
    return wasNew;
  }
  function statusOf(state, card, today) {
    var r = state.c[card.id];
    if (r && r[3]) return "suspended";
    if (!r || r[1] === 0) return "new";
    if (r[0] <= today) return "due";
    return r[1] >= MATURE_BOX ? "known" : "learning";
  }
  // A session: the most overdue review first, today's new words spread evenly through the rest, at most s.r cards.
  function buildQueue(deck, state, today) {
    var due = [], fresh = [];
    deck.forEach(function (c) {
      var r = state.c[c.id];
      if (r && r[3]) return;
      if (!r || r[1] === 0) fresh.push(c);
      else if (r[0] <= today) due.push(c);
    });
    due.sort(function (a, b) {
      var ra = state.c[a.id], rb = state.c[b.id];
      return ra[0] - rb[0] || ra[1] - rb[1] || a.order - b.order;
    });
    var used = usedToday(state, today);
    var reviews = due.slice(0, state.s.r);
    var news = fresh.slice(0, Math.max(0, Math.min(state.s.n - used, state.s.r - reviews.length)));
    var q = reviews.map(function (c, i) { return { id: c.id, kind: "review", at: i / reviews.length }; })
      .concat(news.map(function (c, j) { return { id: c.id, kind: "new", at: (j + 1) / (news.length + 1) }; }));
    q.sort(function (a, b) { return a.at - b.at; });
    return q.map(function (x) { return { id: x.id, kind: x.kind }; });
  }
  function tallyOf(deck, state, today) {
    var t = { all: deck.length, due: 0, "new": 0, learning: 0, known: 0, suspended: 0 };
    deck.forEach(function (c) { t[statusOf(state, c, today)]++; });
    var used = usedToday(state, today);
    t.newToday = Math.min(t["new"], Math.max(0, state.s.n - used));
    t.toReview = t.due + t.newToday;
    return t;
  }
  function nextDueOf(deck, state, today) {
    var min = Infinity, n = 0;
    deck.forEach(function (c) {
      var r = state.c[c.id];
      if (!r || r[3] || r[1] === 0 || r[0] <= today) return;
      if (r[0] < min) { min = r[0]; n = 1; } else if (r[0] === min) n++;
    });
    return min === Infinity ? null : { day: min, n: n };
  }

  // ---------------------------------------------------------------- answers (EN -> FR)
  // Articles are optional, and so is punctuation; any one of "a, b" or "a / b" is accepted, as is the text
  // without a bracketed note or a "+ subjunctive" tail.
  function akey(s) {
    return norm(s).replace(/[.!?…,;:«»"()\[\]{}—–]/g, " ").replace(/\s+/g, " ").trim()
      .replace(/^(?:(?:le|la|les|un|une|des|du|de la)\s+|de l'\s*|l'\s*)/, "").trim();
  }
  function answerKeys(fr) {
    var base = plain(fr), keys = [];
    function add(s) { var k = akey(s); if (k && keys.indexOf(k) === -1) keys.push(k); }
    add(base);
    add(base.replace(/[()]/g, " "));
    var bare = base.replace(/\([^)]*\)/g, " ").replace(/\s\+\s.*$/, " ");
    add(bare);
    bare.split(/[,;\/]/).forEach(add);
    return keys;
  }
  function isRight(card, typed) { var k = akey(typed); return !!k && answerKeys(card.fr).indexOf(k) !== -1; }
  function canProduce(card) { return card.words <= PRODUCE_MAX_WORDS; }
  function spoken(fr) { return plain(fr).replace(/\([^)]*\)/g, " ").replace(/\s\+\s.*$/, "").replace(/\s+/g, " ").trim(); }

  // ---------------------------------------------------------------- context sentences
  var WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿŒœÆæ]+/g;
  var STOP = {};
  ("le la les un une des du de au aux a et ou en y se ne pas que qui quoi qu l d s n j m t c il elle on ils elles je tu " +
   "nous vous me te lui leur leurs son sa ses mon ma mes ton ta tes ce cet cette ces sur dans pour par avec sans quelqu quelque chose")
    .split(" ").forEach(function (w) { STOP[w] = 1; });
  function sentences(text) {
    return (plain(text).replace(/\s+/g, " ").match(/[^.!?…]+(?:[.!?…]+[»”"')]*|$)/g) || [])
      .map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 1; });
  }
  function tokenize(s) {
    var out = [], m;
    WORD_RE.lastIndex = 0;
    while ((m = WORD_RE.exec(s))) out.push({ n: norm(m[0]), s: m.index, e: m.index + m[0].length });
    return out;
  }
  function stemOf(w) { return w.length <= 4 ? w : w.slice(0, Math.max(4, w.length - 2)); }
  function keywords(alt) {
    var toks = tokenize(alt).map(function (t) { return t.n; });
    var kw = toks.filter(function (w) { return w.length > 1 && !STOP[w]; });
    if (!kw.length) kw = toks.filter(function (w) { return w.length > 1; });
    return kw.map(function (w) { return { w: w, short: w.length <= 4, stem: stemOf(w) }; });
  }
  // A long word matches by its stem (porter ~ porté, rongeur ~ rongeurs); a short one only as itself or a plural.
  function hit(tok, kw) {
    if (kw.short) return tok === kw.w || tok === kw.w + "s" || tok === kw.w + "e" || tok === kw.w + "es";
    return tok.indexOf(kw.stem) === 0;
  }
  // The whole expression, word for word (qu' = que, l' = le or la, and so on): the best match there is.
  var ELIDE = { qu: "que", d: "de", s: "se", n: "ne", j: "je", m: "me", t: "te", c: "ce", lorsqu: "lorsque", puisqu: "puisque", jusqu: "jusque", quoiqu: "quoique" };
  function sameTok(a, b) {
    return a === b || ELIDE[a] === b || ELIDE[b] === a || (a === "l" && (b === "le" || b === "la")) || (b === "l" && (a === "le" || a === "la")) ||
      (b.length > 4 && a.indexOf(stemOf(b)) === 0);
  }
  function phraseIn(toks, alt) {
    var p = tokenize(alt).map(function (t) { return t.n; });
    if (p.length < 2) return null;
    for (var i = 0; i + p.length <= toks.length; i++) {
      for (var k = 0; k < p.length && sameTok(toks[i + k].n, p[k]); k++);
      if (k === p.length) return { score: 1000, ranges: [[toks[i].s, toks[i + p.length - 1].e]] };
    }
    return null;
  }
  // Otherwise the content words, each weighted by how rare it is in this text (faire taire: "taire" says more
  // than "faire"), most of them present and close together.
  function matchIn(toks, alt, kws, df) {
    var whole = phraseIn(toks, alt);
    if (whole) return whole;
    if (!kws.length) return null;
    var used = {}, idx = [], weight = 0;
    kws.forEach(function (kw, k) {
      for (var i = 0; i < toks.length; i++) if (!used[i] && hit(toks[i].n, kw)) { used[i] = 1; idx.push(i); weight += 1 / Math.max(1, df[k]); return; }
    });
    if (!idx.length || idx.length < Math.ceil(kws.length / 2)) return null;
    if (idx.length < kws.length && !idx.some(function (i) { return toks[i].n.length >= 4; })) return null;
    idx.sort(function (a, b) { return a - b; });
    var span = idx[idx.length - 1] - idx[0];
    var ranges = span <= kws.length + 1
      ? [[toks[idx[0]].s, toks[idx[idx.length - 1]].e]]
      : idx.map(function (i) { return [toks[i].s, toks[i].e]; });
    return { score: (idx.length + weight) / kws.length * 100 - span, ranges: ranges };
  }
  function termAlts(term) {
    var t = plain(term).replace(/\([^)]*\)/g, " ").replace(/\s\+\s.*$/, " ");
    var alts = t.split(/[,;\/]/).map(function (s) { return s.trim(); }).filter(Boolean);
    return alts.length ? alts : [t.trim()];
  }
  // groups: [{ lang, sents: [{ text, toks }] }], searched in order (French text before English explanations).
  function findContext(term, groups) {
    var alts = termAlts(term).map(function (alt) { return { alt: alt, kws: keywords(alt) }; });
    for (var g = 0; g < groups.length; g++) {
      var best = null, sents = groups[g].sents;
      alts.forEach(function (a) {
        var df = a.kws.map(function (kw) { return sents.filter(function (s) { return s.toks.some(function (t) { return hit(t.n, kw); }); }).length; });
        sents.forEach(function (sent) {
          var m = matchIn(sent.toks, a.alt, a.kws, df);
          if (m && (!best || m.score > best.score || (m.score === best.score && sent.text.length < best.text.length))) {
            best = { score: m.score, text: sent.text, hi: m.ranges };
          }
        });
      });
      if (best) { var c = clip(best.text, best.hi); c.lang = groups[g].lang; return c; }
    }
    return null;
  }
  function clip(text, hi) {
    var MAX = 240;
    if (text.length <= MAX) return { text: text, hi: hi };
    var a = hi[0][0], b = hi[hi.length - 1][1];
    var start = Math.max(0, Math.min(a - 80, text.length - MAX));
    var end = Math.min(text.length, Math.max(b + 80, start + MAX));
    if (start > 0) { var sp = text.indexOf(" ", start); if (sp !== -1 && sp < a) start = sp + 1; }
    if (end < text.length) { var sp2 = text.lastIndexOf(" ", end); if (sp2 > b) end = sp2; }
    var pre = start > 0 ? "… " : "", post = end < text.length ? " …" : "", shift = pre.length - start;
    return {
      text: pre + text.slice(start, end) + post,
      hi: hi.filter(function (r) { return r[0] >= start && r[1] <= end; }).map(function (r) { return [r[0] + shift, r[1] + shift]; })
    };
  }
  function sentObjs(texts) {
    var out = [];
    texts.forEach(function (t) { sentences(t).forEach(function (s) { out.push({ text: s, toks: tokenize(s) }); }); });
    return out;
  }

  // ---------------------------------------------------------------- content -> cards
  function cleanStories(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (s) {
      return s && str(s.id) && str(s.title) && Array.isArray(s.paragraphs);
    }).map(function (s) {
      return {
        id: s.id, title: s.title, paragraphs: s.paragraphs.filter(str),
        glossary: Array.isArray(s.glossary) ? s.glossary.filter(function (g) { return Array.isArray(g) && str(g[0]) && str(g[1]); }) : []
      };
    });
  }
  function cleanCourse(raw) {
    var out = [];
    if (!raw || !Array.isArray(raw.units)) return out;
    var seen = {};
    raw.units.forEach(function (u) {
      (u && Array.isArray(u.lessons) ? u.lessons : []).forEach(function (l) {
        if (!l || !str(l.id) || !str(l.title) || seen[l.id]) return;
        seen[l.id] = true;
        out.push({ id: l.id, title: l.title, n: out.length + 1, body: Array.isArray(l.body) ? l.body.filter(function (b) { return b && typeof b === "object"; }) : [] });
      });
    });
    return out;
  }
  function setContent(storiesRaw, courseRaw) {
    content.stories = cleanStories(storiesRaw);
    content.storyById = {};
    content.stories.forEach(function (s) { content.storyById[s.id] = s; });
    content.lessons = cleanCourse(courseRaw);
    content.lessonById = {};
    content.lessons.forEach(function (l) { content.lessonById[l.id] = l; });
  }
  function makeCard(src, fr, en, from, ctx) {
    fr = String(fr).trim();
    return { id: hashId(src + "|" + fr), fr: fr, en: String(en).trim(), src: src, from: from, ctx: ctx, order: 0, words: (plain(fr).match(/\S+/g) || []).length };
  }
  function storyCards(s) {
    if (s._cards) return s._cards;
    var groups = [{ lang: "fr", sents: sentObjs(s.paragraphs) }, { lang: "fr", sents: sentObjs([s.title]) }];
    s._cards = s.glossary.map(function (g) { return makeCard("s:" + s.id, g[0], g[1], s.title, findContext(g[0], groups)); });
    return s._cards;
  }
  function pairsOf(b) { return Array.isArray(b.items) ? b.items.filter(function (p) { return Array.isArray(p) && str(p[0]) && str(p[1]); }) : []; }
  function frenchLang(lang) { return !str(lang) || /^fr\b/i.test(lang); }
  // A grammar rule row ("présent → imparfait") or an English label ("Conceding") is not a word to learn.
  function vocabTerm(p) {
    if (/→|->/.test(p[0] + p[1])) return false;
    var t = plain(p[0]);
    if (/[a-z]ing\b/i.test(t) && !/[À-ÿŒœ']/.test(t)) return false;
    return true;
  }
  function lessonCards(l) {
    if (l._cards) return l._cards;
    var fr = [], other = [];
    l.body.forEach(function (b) {
      if (b.type === "say" && str(b.text) && frenchLang(b.lang)) fr.push(b.text);
      else if (b.type === "pairs" && frenchLang(b.lang)) pairsOf(b).forEach(function (p) { fr.push(p[0]); });
      else if ((b.type === "p" || b.type === "callout" || b.type === "quote") && str(b.text)) other.push(b.text);
      else if (b.type === "list" && Array.isArray(b.items)) b.items.filter(str).forEach(function (i) { other.push(i); });
    });
    // Lesson prose is English explaining French: a sentence found there is shown, but not read aloud in French.
    var groups = [{ lang: "fr", sents: sentObjs(fr) }, { lang: "", sents: sentObjs(other) }];
    var src = "c:" + COURSE_ID + "/" + l.id, from = "Lesson " + l.n + " · " + l.title, out = [];
    l.body.forEach(function (b) {
      if (b.type === "terms") pairsOf(b).filter(vocabTerm).forEach(function (p) { out.push(makeCard(src, p[0], p[1], from, findContext(p[0], groups))); });
      else if (b.type === "pairs" && frenchLang(b.lang)) pairsOf(b).forEach(function (p) { out.push(makeCard(src, p[0], p[1], from, null)); });
    });
    l._cards = out;
    return out;
  }
  // The signed-in account's days, from the app. There is no fallback to a shared cache on the device: days
  // are kept per account (state.js), and reading anyone else's would put their words in this deck.
  function getStore() {
    if (typeof opts.getStore === "function") { try { return opts.getStore() || {}; } catch (e) { return {}; } }
    return {};
  }
  function isDay(k) { return typeof k === "string" && DAY_RE.test(k) && k !== SENTINEL_DAY; }
  // Every story whose quiz was finished, every finished French lesson and every story added by hand, oldest first.
  function sourcesOf(store, state) {
    var out = [], seen = {};
    function add(kind, id, d) {
      var k = kind + ":" + id;
      if (seen[k]) { seen[k].d = Math.min(seen[k].d, d); return; }
      seen[k] = { kind: kind, id: id, d: d };
      out.push(seen[k]);
    }
    Object.keys(store || {}).filter(isDay).sort().forEach(function (k) {
      var day = store[k];
      if (!day || typeof day !== "object") return;
      var d = dayFromKey(k), s = day._story, learn = day._learn;
      if (s && typeof s === "object" && str(s.id)) add("s", s.id, d);
      if (learn && typeof learn === "object" && !Array.isArray(learn)) Object.keys(learn).forEach(function (key) {
        var r = learn[key];
        if (key.indexOf(COURSE_ID + "/") !== 0 || !r || typeof r !== "object" || !isFinite(r.s) || !isFinite(r.t)) return;
        add("c", key.slice(COURSE_ID.length + 1), d);
      });
    });
    Object.keys(state.a).forEach(function (id) { add("s", id, state.a[id]); });
    out.sort(function (a, b) { return a.d - b.d; });
    return out;
  }
  // The deck: hand-added words first, then every source's words in the order they arrived. A word already
  // in the deck from somewhere else isn't added twice, and deleted words stay deleted.
  function deriveDeck(store, state) {
    var out = [], ids = {}, seenFr = {}, gone = {};
    state.x.forEach(function (id) { gone[id] = 1; });
    function take(c) {
      if (gone[c.id] || ids[c.id]) return;
      var k = akey(c.fr) || norm(c.fr);
      if (seenFr[k]) return;
      seenFr[k] = 1;
      c.order = out.length;
      ids[c.id] = c;
      out.push(c);
    }
    Object.keys(state.m).forEach(function (id) {
      var e = state.m[id];
      var c = makeCard("m", e[0], e[1], "", null);
      c.id = id;
      take(c);
    });
    sourcesOf(store, state).forEach(function (s) {
      if (s.kind === "s") { var story = content.storyById[s.id]; if (story) storyCards(story).forEach(take); }
      else { var les = content.lessonById[s.id]; if (les) lessonCards(les).forEach(take); }
    });
    return { list: out, byId: ids };
  }
  function sourceSig(store, state) {
    var parts = [];
    Object.keys(store || {}).forEach(function (k) {
      if (!isDay(k)) return;
      var day = store[k];
      if (!day || typeof day !== "object") return;
      if (day._story && day._story.id) parts.push(k + "s" + day._story.id);
      if (day._learn && typeof day._learn === "object") parts.push(k + "l" + Object.keys(day._learn).filter(function (x) { return x.indexOf(COURSE_ID + "/") === 0; }).join(","));
    });
    return parts.join("|") + "#" + Object.keys(state.a).join(",") + "#" + state.x.join(",") + "#" + Object.keys(state.m).join(",");
  }
  // Re-derive the deck if what feeds it changed. Returns whether it did.
  function rederive(force) {
    if (status !== "ready") return false;
    var store = getStore(), sig = sourceSig(store, st);
    if (!force && sig === lastSig) return false;
    lastSig = sig;
    var d = deriveDeck(store, st);
    cards = d.list;
    byId = d.byId;
    return true;
  }
  function fromLabel(c) { return c.src === "m" ? "Added by you" : "from: " + c.from; }

  // ---------------------------------------------------------------- loading
  function fetchJSON(url) {
    return fetch(url, { cache: "no-cache" })
      .then(function (r) { if (!r.ok) throw new Error(url + " " + r.status); return r.json(); })
      .catch(function (e) { console.warn("deck: " + url + " didn't load", e); return null; });
  }
  function stateReady() {
    if (!useAppState) return Promise.resolve();
    var r = window.AppState.ready;
    try { if (typeof r === "function") r = r.call(window.AppState); } catch (e) { r = null; }
    return Promise.race([Promise.resolve(r), new Promise(function (res) { setTimeout(res, 9000); })]).catch(function () {});
  }
  function adoptStored() {
    st = normalize(readRaw());
    lastCanon = canon(st);
    if (useAppState) migrateLocal();
  }
  // A standalone copy (from before AppState) is merged into the signed-in account's deck, and claimed (and
  // removed) once that is stored on this device (AppState saves synchronously). Only the device's writer tab
  // does it; otherwise, or if the save fails, it is retried at the next start-up.
  function migrateLocal() {
    var A = window.AppState, local = null, acct = A.account ? A.account() : null;
    try { local = JSON.parse(localStorage.getItem(LOCAL_KEY) || "null"); } catch (e) {}
    if (!local || typeof local !== "object" || !acct || (A.canWrite && !A.canWrite())) return;
    try { if (localStorage.getItem(LOCAL_KEY + ":claimed")) return; } catch (e) { return; }
    var merge = A._merges && A._merges.srs;
    st = normalize(merge ? merge(st, normalize(local)) : local);
    save();
    if (A.isSaved && A.isSaved() && A.get(STATE_KEY) !== undefined) {
      try { localStorage.setItem(LOCAL_KEY + ":claimed", acct); localStorage.removeItem(LOCAL_KEY); } catch (e) {}
    }
  }
  function onRemote(key) {
    if (status !== "ready") return;
    if (typeof key === "string" && key !== STATE_KEY) { if (rederive(false)) paintAll(); return; }
    var next = normalize(readRaw()), c = canon(next);
    if (c === lastCanon) return;
    st = next;
    lastCanon = c;
    rederive(true);
    paintAll();
  }
  // Cheap check for new stories or lessons finished elsewhere in the app, and for a new local day.
  function poke() {
    if (status !== "ready") return;
    var today = dayNum(), changed = rederive(false);
    if (today !== lastDay) { lastDay = today; changed = true; }
    if (changed) paintAll();
  }

  // ---------------------------------------------------------------- speech (Learn.say when there, else a plain fallback)
  var fbSpeaking = null;
  function listenBtn(sayKey, label) {
    if (!window.speechSynthesis) return "";
    var html = window.Learn && typeof window.Learn.listenHTML === "function" ? window.Learn.listenHTML("") : "";
    if (!html) html = '<button type="button" class="ln-listen compact" aria-pressed="false"><span class="ln-say-icon">' + ICON.speaker + '</span></button>';
    return html.replace(/ aria-label="[^"]*"/, "").replace("<button ", '<button data-dk="say" data-say="' + esc(sayKey) + '" aria-label="' + esc(label) + '" ');
  }
  function sayFor(key, btn) {
    var card = byId[key.slice(2)];
    if (!card) return;
    var text = key.charAt(0) === "c" && card.ctx ? card.ctx.text.replace(/^… | …$/g, "") : spoken(card.fr);
    if (window.Learn && typeof window.Learn.say === "function") { window.Learn.say(text, "fr-CA", btn); return; }
    var ss = window.speechSynthesis, was = fbSpeaking;
    if (!ss) return;
    stopSpeech();
    if (was === btn) return;
    try {
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "fr-CA";
      u.rate = 0.92;
      const voices = ss.getVoices() || [];
      const v = voices.find(x=>/^fr[-_]CA$/i.test(x.lang)) || voices.find(x=>/^fr[-_]FR$/i.test(x.lang));
      if (v) { u.voice = v; u.lang = v.lang; }
      fbSpeaking = btn;
      btn.classList.add("is-speaking");
      btn.setAttribute("aria-pressed", "true");
      u.onend = u.onerror = function () {
        if (fbSpeaking === btn) fbSpeaking = null;
        btn.classList.remove("is-speaking");
        btn.setAttribute("aria-pressed", "false");
      };
      ss.speak(u);
    } catch (e) {}
  }
  function stopSpeech() {
    if (window.Learn && typeof window.Learn.stopSpeech === "function") { try { window.Learn.stopSpeech(); } catch (e) {} }
    if (fbSpeaking) { fbSpeaking.classList.remove("is-speaking"); fbSpeaking.setAttribute("aria-pressed", "false"); fbSpeaking = null; }
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
  }

  // ---------------------------------------------------------------- Today tile
  function tileHTML() {
    var open = '<a class="dk-tile" data-subj="' + SUBJ + '" href="#deck">' + '<span class="dk-tile-badge" aria-hidden="true">' + ICON.deck + '</span><span class="dk-tile-text"><span class="dk-tile-eyebrow">Word deck</span>';
    if (status !== "ready") return open + '<span class="dk-tile-title">Loading your words…</span></span></a>';
    var t = tallyOf(cards, st, dayNum());
    var title, meta, cta;
    if (!t.all) {
      title = "Your word deck is empty";
      meta = "Finish a story quiz or a French lesson to fill it";
      cta = '<span class="dk-tile-cta quiet">Open' + ICON.next + '</span>';
    } else if (t.toReview) {
      title = '<strong>' + t.toReview + '</strong> ' + (t.toReview === 1 ? "word" : "words") + " due";
      meta = [t.due ? plural(t.due, "review", "reviews") : "", t.newToday ? t.newToday + " new" : ""].filter(Boolean).join(" · ");
      cta = '<span class="dk-tile-cta">Review' + ICON.next + '</span>';
    } else {
      title = "Nothing due.";
      meta = plural(t.all, "word", "words") + " in your deck";
      cta = '<span class="dk-tile-cta quiet">Open deck' + ICON.next + '</span>';
    }
    return open + '<span class="dk-tile-title">' + title + '</span><span class="dk-tile-meta">' + esc(meta) + '</span></span>' + cta + '</a>';
  }
  function paintMounts() {
    mounts = mounts.filter(function (el) { return el.isConnected; });
    var html = tileHTML();
    mounts.forEach(function (el) { if (el.innerHTML !== html) el.innerHTML = html; });
    if (opts.onDue) opts.onDue(status === "ready" ? tallyOf(cards, st, dayNum()).toReview : 0);
  }

  // ---------------------------------------------------------------- the #deck screen
  function q(sel) { return view.el ? view.el.querySelector(sel) : null; }
  function viewHTML() {
    return '<div class="dk" data-subj="' + SUBJ + '">' +
      '<nav class="ln-crumb" aria-label="Back"><a class="ln-back glass-chip" href="#">' + ICON.back + '<span>Today</span></a></nav>' +
      '<div class="ln-page narrow dk-page">' +
      '<header class="dk-head"><div class="dk-eyebrow"><span aria-hidden="true">🇫🇷</span> French · Word deck</div>' +
      '<h2 class="page-title" tabindex="-1" data-focus>Word deck</h2><p class="dk-sub"></p></header>' +
      '<section class="dk-session" aria-label="Review"></section>' +
      '<h3 class="ln-section">Your words</h3>' +
      '<section class="dk-words glass" aria-label="Your words"></section>' +
      '<details class="dk-fold glass" data-fold="add"><summary>' + ICON.plus + '<span>Add a word</span></summary><div class="dk-fold-body">' + addFormHTML() + '</div></details>' +
      '<details class="dk-fold glass" data-fold="settings"><summary>' + ICON.sliders + '<span>Settings</span></summary><div class="dk-fold-body dk-settings"></div></details>' +
      '</div></div>';
  }
  function paintHeader() {
    var sub = q(".dk-sub");
    if (!sub) return;
    if (status !== "ready") { sub.textContent = "Loading your words…"; return; }
    var t = tallyOf(cards, st, dayNum());
    sub.textContent = !t.all ? "No words yet" : (t.toReview ? t.toReview + " to review today" : "Nothing due today") + " · " + plural(t.all, "word", "words");
  }
  function paintAll() {
    paintMounts();
    if (!view.active || !view.el) return;
    paintHeader();
    paintWords();
    paintSettings();
    // The session region is left alone while a card is on screen.
    if (!sess) paintSession();
  }

  // ---- session region
  function sessionHost() { return q(".dk-session"); }
  function startSession() {
    var today = dayNum();
    rollDay(today);
    var queue = buildQueue(cards, st, today);
    sess = queue.length ? { queue: queue, i: 0, done: 0, fresh: 0, known: 0, missed: 0, repeats: {}, cur: null, finished: false } : null;
    paintSession();
  }
  function paintSession() {
    var host = sessionHost();
    if (!host) return;
    if (status !== "ready") { host.innerHTML = '<div class="dk-skeleton glass-thick" aria-hidden="true"></div>'; return; }
    if (sess && sess.finished) { showSummary(host); return; }
    if (sess) {
      host.removeAttribute("data-idle");
      host.innerHTML = '<div class="dk-progress" aria-hidden="true"><span class="dk-progress-text"></span><span class="ln-bar"><span></span></span></div><div class="dk-stage"></div>';
      showCard();
      return;
    }
    var html = idleHTML();
    if (host.getAttribute("data-idle") === html) return;
    host.setAttribute("data-idle", html);
    host.innerHTML = html;
    var card = host.firstChild;
    if (card && !reduced()) card.classList.add("materialize");
  }
  function idleHTML() {
    var today = dayNum(), t = tallyOf(cards, st, today), nd = nextDueOf(cards, st, today);
    if (!t.all) {
      return '<div class="dk-idle glass-thick"><span class="dk-idle-badge" aria-hidden="true">' + ICON.deck + '</span><h3>Your deck is empty</h3>' +
        '<p>Words arrive on their own: finish a story’s quiz on Today or a lesson of the French course, and its vocabulary joins the deck. You can add your own words below too.</p>' +
        '<button type="button" class="ln-btn primary" data-dk="open-add">' + ICON.plus + 'Add a word</button></div>';
    }
    if (t.toReview) {
      return '<div class="dk-idle glass-thick"><div class="dk-idle-num">' + t.toReview + '</div><h3>' + (t.toReview === 1 ? "word" : "words") + ' to review</h3>' +
        '<p>' + esc([t.due ? plural(t.due, "review", "reviews") : "", t.newToday ? plural(t.newToday, "new word", "new words") : ""].filter(Boolean).join(" · ")) + '</p>' +
        '<button type="button" class="ln-btn primary lg" data-dk="start">Start review</button></div>';
    }
    var notes = [];
    if (nd) notes.push("Next up: " + plural(nd.n, "word", "words") + " " + whenLabel(nd.day, today) + ".");
    if (t["new"] && st.s.n) notes.push(plural(t["new"], "new word waits", "new words wait") + " for tomorrow.");
    else if (t["new"] && !st.s.n) notes.push("New words are paused in Settings.");
    return '<div class="dk-idle glass-thick"><div class="dk-idle-num is-zero">0</div><h3>All caught up</h3><p>' + esc(notes.join(" ") || "Nothing to review right now.") + '</p></div>';
  }

  // ---- one card
  function gradeWhen(cur, g) {
    if (g === 1) return "soon";
    if (cur.item.kind === "again") return spanLabel(1);
    var r = st.c[cur.card.id];
    return spanLabel(INTERVALS[nextBox(r ? r[1] : 0, g)]);
  }
  function gradeWords(cur, g) {
    if (g === 1) return "Again: see it again soon";
    if (cur.item.kind === "again") return GRADE_NAMES[g] + ": next review tomorrow";
    var r = st.c[cur.card.id];
    return GRADE_NAMES[g] + ": next review in " + spanWords(INTERVALS[nextBox(r ? r[1] : 0, g)]);
  }
  function ctxHTML(ctx) {
    var t = ctx.text, out = "", pos = 0;
    ctx.hi.forEach(function (r) {
      if (r[0] < pos) return;
      out += esc(t.slice(pos, r[0])) + '<mark class="dk-hl">' + esc(t.slice(r[0], r[1])) + '</mark>';
      pos = r[1];
    });
    return out + esc(t.slice(pos));
  }
  function ctxBlock(c) {
    var fr = c.ctx.lang === "fr";
    return '<figure class="dk-ctx' + (fr ? "" : " is-note") + '"><blockquote' + (fr ? ' lang="fr"' : "") + '>' + ctxHTML(c.ctx) + '</blockquote>' +
      (fr ? listenBtn("c:" + c.id, "Listen to the sentence") : "") + '</figure>';
  }
  function cardHTML(cur) {
    var c = cur.card, item = cur.item;
    var tag = item.kind === "new" ? ["new", "New word"] : item.kind === "again" ? ["again", "Once more"] : cur.produce ? ["write", "Write it"] : ["review", "Review"];
    var html = '<span class="dk-swipe-mark good" aria-hidden="true">Good</span><span class="dk-swipe-mark again" aria-hidden="true">Again</span>' +
      '<div class="dk-card-top"><span class="dk-tag ' + tag[0] + '">' + tag[1] + '</span><span class="dk-from">' + esc(fromLabel(c)) + '</span></div>';
    if (cur.produce) {
      html += '<div class="dk-face"><p class="dk-ask">Write it in French</p><p class="dk-prompt">' + fmt(c.en) + '</p>' +
        '<form class="dk-type" autocomplete="off"><input class="ln-input dk-input" type="text" lang="fr" aria-label="Your answer in French" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">' +
        '<button type="submit" class="ln-btn primary">Check</button></form>' +
        '<button type="button" class="dk-quiet dk-giveup" data-dk="giveup">I don’t know, show me</button></div>';
    } else {
      html += '<div class="dk-face"><p class="dk-ask">What does it mean?</p>' +
        '<div class="dk-word-row"><p class="dk-word' + (c.words > 5 ? " is-long" : "") + '" lang="fr">' + fmt(c.fr) + '</p>' + listenBtn("w:" + c.id, "Listen") + '</div>' +
        (c.ctx ? ctxBlock(c) : "") + '</div>';
    }
    html += '<div class="dk-back" hidden></div><div class="dk-act">' +
      (cur.produce ? "" : '<button type="button" class="ln-btn primary lg dk-reveal" data-dk="reveal">Show answer<span class="dk-kbd" aria-hidden="true">Space</span></button>') +
      '<div class="dk-grades" role="group" aria-label="How well did you know it?" hidden>' + [1, 2, 3, 4].map(function (g) {
        return '<button type="button" class="dk-grade g' + g + '" data-dk="grade" data-grade="' + g + '" aria-label="' + esc(gradeWords(cur, g)) + '">' +
          '<span class="dk-g-name">' + GRADE_NAMES[g] + '</span><span class="dk-g-when">' + gradeWhen(cur, g) + '</span><span class="dk-key" aria-hidden="true">' + g + '</span></button>';
      }).join("") + '</div>' +
      '<p class="dk-swipe-hint" hidden>or swipe: right for Good, left for Again</p>' +
      '<div class="dk-card-foot" hidden><button type="button" class="dk-quiet" data-dk="suspend-current">Suspend this word</button></div></div>' +
      '<div class="dk-sr" aria-live="polite"></div>';
    return html;
  }
  function backHTML(cur) {
    var c = cur.card;
    if (!cur.produce) return '<p class="dk-answer">' + fmt(c.en) + '</p>';
    return '<div class="dk-fb ' + (cur.ok ? "ok" : "no") + '"><div class="dk-fb-head">' + (cur.ok ? ICON.check + "Correct" : ICON.cross + (cur.typed ? "Not quite" : "Here it is")) + '</div>' +
      '<div class="dk-word-row"><p class="dk-word sm" lang="fr">' + fmt(c.fr) + '</p>' + listenBtn("w:" + c.id, "Listen") + '</div>' +
      (!cur.ok && cur.typed ? '<p class="dk-typed">You wrote <span lang="fr">' + esc(cur.typed) + '</span></p>' : "") + '</div>' +
      (c.ctx ? ctxBlock(c) : "");
  }
  function stage() { return q(".dk-stage"); }
  function paintProgress() {
    var p = q(".dk-progress");
    if (!p || !sess) return;
    var n = sess.queue.length, i = Math.min(sess.i, n);
    p.querySelector(".dk-progress-text").textContent = Math.min(i + 1, n) + " of " + n;
    p.querySelector(".ln-bar > span").style.transform = "scaleX(" + (n ? i / n : 0).toFixed(4) + ")";
  }
  function showCard() {
    var host = stage();
    if (!host || !sess) return;
    // Skip any card deleted or suspended since the session began.
    while (sess.i < sess.queue.length) {
      var it = sess.queue[sess.i], rr = st.c[it.id];
      if (byId[it.id] && !(rr && rr[3])) break;
      sess.queue.splice(sess.i, 1);
    }
    if (sess.i >= sess.queue.length) { finishSession(); return; }
    var item = sess.queue[sess.i], card = byId[item.id], r = st.c[item.id];
    var cur = sess.cur = {
      item: item, card: card, produce: item.kind === "review" && !!r && r[1] >= MATURE_BOX && canProduce(card),
      answered: false, ok: null, typed: "", el: null, x: 0, anim: null, leaving: false
    };
    var el = document.createElement("article");
    el.className = "dk-card glass-thick";
    el.tabIndex = -1;
    el.setAttribute("aria-label", "Card " + (sess.i + 1) + " of " + sess.queue.length);
    el.innerHTML = cardHTML(cur);
    host.appendChild(el);
    cur.el = el;
    if (!reduced()) { el.classList.add("dk-in"); attachSwipe(cur); } else el.classList.add("dk-fade");
    paintProgress();
    var target = null;
    if (keyboardMode || (fineMQ && fineMQ.matches)) target = el.querySelector(cur.produce ? ".dk-input" : ".dk-reveal");
    try { (target || el).focus({ preventScroll: true }); } catch (e) {}
    var rect = el.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight * 0.6) el.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
  }
  function reveal(cur) {
    if (!cur || cur.answered || cur.leaving) return;
    cur.answered = true;
    var el = cur.el, back = el.querySelector(".dk-back");
    back.innerHTML = backHTML(cur);
    back.hidden = false;
    var rv = el.querySelector(".dk-reveal");
    if (rv) rv.hidden = true;
    var grades = el.querySelector(".dk-grades");
    grades.hidden = false;
    el.querySelector(".dk-card-foot").hidden = false;
    if (!reduced()) el.querySelector(".dk-swipe-hint").hidden = false;
    el.classList.add("is-revealed");
    var suggested = cur.produce && !cur.ok ? 1 : 3;
    var btn = grades.querySelector('[data-grade="' + suggested + '"]');
    btn.classList.add("is-suggested");
    el.querySelector(".dk-sr[aria-live]").textContent = cur.produce
      ? (cur.ok ? "Correct. " : "The answer is ") + spoken(cur.card.fr)
      : "Answer: " + plain(cur.card.en);
    try { btn.focus({ preventScroll: true }); } catch (e) {}
    var act = el.querySelector(".dk-act");
    var rect = act.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 80) act.scrollIntoView({ block: "end", behavior: reduced() ? "auto" : "smooth" });
  }
  function check(cur, giveUp) {
    if (!cur || cur.answered || !cur.produce) return;
    var input = cur.el.querySelector(".dk-input");
    if (!giveUp && !norm(input.value)) {
      input.classList.remove("is-empty"); void input.offsetWidth; input.classList.add("is-empty");
      input.setAttribute("placeholder", "Type your answer first");
      input.focus();
      return;
    }
    cur.typed = giveUp ? "" : input.value.trim();
    cur.ok = !giveUp && isRight(cur.card, input.value);
    input.readOnly = true;
    input.classList.add(cur.ok ? "is-right" : "is-wrong");
    cur.el.querySelector(".dk-type button").disabled = true;
    var gu = cur.el.querySelector(".dk-giveup");
    if (gu) gu.hidden = true;
    buzz(cur.ok ? 12 : [16, 60, 16]);
    reveal(cur);
  }
  function grade(g, velocity) {
    var cur = sess && sess.cur;
    if (!cur || !cur.answered || cur.leaving) return;
    var item = cur.item, id = item.id, today = dayNum(), before = JSON.stringify(st);
    var wasNew = applyGrade(st, id, g, today, item.kind);
    if (!save()) {
      // Not saved: another tab writes. The card stays, ungraded, until this tab writes again.
      st = normalize(JSON.parse(before)); lastCanon = canon(st);
      var note = cur.el.querySelector(".dk-ro");
      if (!note) { note = document.createElement("p"); note.className = "dk-ro"; note.setAttribute("role", "status"); cur.el.querySelector(".dk-act").appendChild(note); }
      note.textContent = "Not saved: Daily Briefing is open in another tab. Press “Use here”, then grade this word again.";
      return;
    }
    var stale = cur.el.querySelector(".dk-ro");
    if (stale) stale.remove();
    cur.leaving = true;
    stopSpeech();
    if (item.kind !== "again") {
      sess.done++;
      if (wasNew) sess.fresh++;
      if (g === 1) sess.missed++; else sess.known++;
    }
    if (g === 1) {
      var n = sess.repeats[id] || 0;
      if (n < AGAIN_MAX) {
        sess.repeats[id] = n + 1;
        sess.queue.splice(Math.min(sess.queue.length, sess.i + 1 + AGAIN_GAP), 0, { id: id, kind: "again" });
      }
    }
    buzz(g === 1 ? [10, 40, 10] : 8);
    maybeTick(false);
    leave(cur, g === 1 ? -1 : 1, velocity || 0);
    sess.i++;
    paintMounts();
    paintHeader();
    paintWords();
    if (sess.i >= sess.queue.length) finishSession(); else showCard();
  }
  function leave(cur, dir, v) {
    var el = cur.el;
    if (cur.anim) { cur.anim.stop(); cur.anim = null; }
    if (reduced()) { el.remove(); return; }
    el.classList.add("is-leaving");
    el.setAttribute("aria-hidden", "true");
    el.inert = true;
    if (window.BriefMotion) window.BriefMotion.leaveCard(el,cur.x,dir,v);
    else el.remove();
  }
  function setX(cur, x) {
    cur.x = x;
    var el = cur.el, w = cur.width, f = Math.abs(x) / w;
    el.style.transform = Math.abs(x) > 0.01 ? "translate3d(" + x.toFixed(2) + "px,0,0) rotate(" + (x / w * 3).toFixed(3) + "deg)" : "";
    el.style.opacity = Math.abs(x) > 0.01 ? String(Math.max(0.35, 1 - f * 0.7)) : "";
    var good = el.querySelector(".dk-swipe-mark.good"), again = el.querySelector(".dk-swipe-mark.again");
    var show = cur.answered && !cur.leaving ? Math.min(1, f / 0.3) : 0;
    if (good) good.style.opacity = x > 0 ? show.toFixed(3) : "0";
    if (again) again.style.opacity = x < 0 ? show.toFixed(3) : "0";
  }
  // Touch drag: 1:1 from the grab point, flick velocity carried into the spring, rubber-band before the answer
  // is shown. Released far enough right it grades Good, left Again (as in learn.js's quiz cards).
  function attachSwipe(cur) {
    var el = cur.el, id = null, sx = 0, sy = 0, origin = 0, axis = null, hist = [], draggedAt = -1e9;
    el.addEventListener("pointerdown", function (e) {
      if (reduced() || e.pointerType === "mouse" || !e.isPrimary || cur.leaving) return;
      if (e.target.closest && e.target.closest("input, textarea")) return;
      id = e.pointerId; sx = e.clientX; sy = e.clientY; axis = null; hist = [];
      if (cur.anim) { cur.anim.stop(); cur.anim = null; }
      cur.width = el.offsetWidth || 320;
      origin = cur.x;
    });
    el.addEventListener("pointermove", function (e) {
      if (e.pointerId !== id) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (!axis) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dy) >= Math.abs(dx)) { id = null; if (Math.abs(cur.x) > 0.5) settle(0); return; }
        axis = "x"; sx = e.clientX; dx = 0;
        try { el.setPointerCapture(id); } catch (err) {}
        el.classList.add("is-dragging");
      }
      var w = cur.width, raw = origin + dx;
      setX(cur, cur.answered ? raw : rubberband(raw, w * 0.5));
      hist.push({ x: e.clientX, t: performance.now() });
      if (hist.length > 8) hist.shift();
    });
    function velocity() {
      if (hist.length < 2) return 0;
      var last = hist[hist.length - 1], first = last;
      for (var k = hist.length - 1; k >= 0 && last.t - hist[k].t <= 100; k--) first = hist[k];
      var dt = last.t - first.t;
      return dt > 0 ? (last.x - first.x) / dt * 1000 : 0;
    }
    function settle(v) {
      if (reduced()) { setX(cur,0); return; }
      cur.anim = spring(cur.x, 0, v, .95, .26, function (x) { setX(cur, x); }, function () { cur.anim = null; });
    }
    function end(e, cancelled) {
      if (e.pointerId !== id) return;
      id = null;
      if (!axis) { if (cur.x) settle(0); return; }
      el.classList.remove("is-dragging");
      draggedAt = performance.now();
      var v = velocity(), w = cur.width, p = cur.x + project(v);
      if (!cancelled && cur.answered && Math.abs(cur.x) > 24 && Math.abs(p) > w * 0.4) grade(p > 0 ? 3 : 1, v);
      else settle(v);
    }
    el.addEventListener("pointerup", function (e) { end(e, false); });
    el.addEventListener("pointercancel", function (e) { end(e, true); });
    // A drag that ends over a button must not also press it.
    el.addEventListener("click", function (e) {
      if (performance.now() - draggedAt < 350) { e.preventDefault(); e.stopPropagation(); draggedAt = -1e9; }
    }, true);
  }
  function maybeTick(sessionEnd) {
    if (typeof opts.setTaskDone !== "function") return false;
    var today = dayNum();
    if (tickedDay === today) return false;
    var graded = todayCounts(today)[2];
    var cleared = sessionEnd && sess && sess.done > 0 && tallyOf(cards, st, today).toReview === 0;
    if (graded < TICK_AT && !cleared) return false;
    tickedDay = today;
    try { opts.setTaskDone("french", true); } catch (e) { console.error(e); }
    return true;
  }
  function finishSession() {
    if (!sess) return;
    sess.finished = true;
    sess.cur = null;
    maybeTick(true);
    paintSession();
  }
  function showSummary(host) {
    var today = dayNum(), t = tallyOf(cards, st, today), nd = nextDueOf(cards, st, today);
    var done = sess.done, known = sess.known;
    var title = !done ? "Nothing to grade." : known === done ? "Parfait." : known / done >= 0.7 ? "Bien joué." : "Good practice.";
    var sub = done
      ? "You reviewed " + plural(done, "word", "words") + (sess.fresh ? ", " + sess.fresh + " of them new" : "") + "." + (sess.missed ? " The ones you missed come back tomorrow." : "")
      : "Nothing was left in this round.";
    var next = t.toReview ? { v: "Now", k: plural(t.toReview, "word", "words") + " still due" }
      : nd ? { v: cap(whenLabel(nd.day, today)), k: "next: " + plural(nd.n, "word", "words") }
      : { v: "–", k: "nothing scheduled" };
    host.removeAttribute("data-idle");
    host.innerHTML = '<section class="ln-result glass-thick dk-summary">' +
      '<div class="ln-result-ring">' + ring(done ? known / done : 0, '<strong>' + done + '</strong><small>reviewed</small>') + '</div>' +
      '<h3 class="ln-result-title" tabindex="-1" data-focus>' + title + '</h3>' +
      '<p class="ln-result-sub">' + esc(sub) + '</p>' +
      '<ul class="ln-result-stats">' +
      '<li><span class="v">' + known + '</span><span class="k">remembered</span></li>' +
      '<li><span class="v">' + sess.fresh + '</span><span class="k">' + (sess.fresh === 1 ? "new word learned" : "new words learned") + '</span></li>' +
      '<li><span class="v">' + esc(next.v) + '</span><span class="k">' + esc(next.k) + '</span></li>' +
      '</ul>' +
      (tickedDay === today ? '<p class="dk-ticked">' + ICON.check + 'French is ticked for today.</p>' : "") +
      '<div class="ln-result-actions">' +
      (t.toReview ? '<button type="button" class="ln-btn primary lg" data-dk="start">Another round · ' + t.toReview + '</button>' : "") +
      '<a class="ln-btn lg' + (t.toReview ? "" : " primary") + '" href="#">Back to Today</a></div></section>';
    var card = host.querySelector(".ln-result");
    try { card.querySelector("[data-focus]").focus({ preventScroll: true }); } catch (e) {}
    if (reduced()) { fillRings(card); card.classList.add("is-in"); return; }
    card.classList.add("materialize");
    requestAnimationFrame(function () { requestAnimationFrame(function () { fillRings(card); card.classList.add("is-in"); buzz([18, 70, 26]); }); });
    var r = card.getBoundingClientRect();
    if (r.top < 0) card.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  // ---- word list
  var FILTERS = [["all", "All"], ["due", "Due"], ["new", "New"], ["learning", "Learning"], ["known", "Known"], ["suspended", "Suspended"]];
  function paintWords() {
    var host = q(".dk-words");
    if (!host) return;
    if (status !== "ready") { host.innerHTML = '<p class="dk-note">Loading your words…</p>'; return; }
    if (!host.querySelector(".dk-search")) {
      host.innerHTML = '<div class="dk-search"><label class="dk-sr" for="dk-q">Search your words</label>' + ICON.search +
        '<input id="dk-q" class="ln-input dk-q" type="search" placeholder="Search French or English" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"></div>' +
        '<div class="dk-filters" role="group" aria-label="Show"></div><ul class="dk-list"></ul><div class="dk-more"></div>';
      host.querySelector(".dk-q").value = list.q;
    }
    var today = dayNum(), t = tallyOf(cards, st, today);
    host.querySelector(".dk-filters").innerHTML = FILTERS.map(function (f) {
      var n = t[f[0]];
      if (f[0] === "suspended" && !n && list.f !== "suspended") return "";
      return '<button type="button" class="dk-filter" data-dk="filter" data-f="' + f[0] + '" aria-pressed="' + (list.f === f[0]) + '">' + f[1] + ' <span>' + n + '</span></button>';
    }).join("");
    var needle = norm(list.q);
    var rank = { due: 0, learning: 1, "new": 2, known: 3, suspended: 4 };
    var rows = cards.map(function (c) { return { c: c, s: statusOf(st, c, today) }; }).filter(function (x) {
      if (list.f !== "all" && x.s !== list.f) return false;
      return !needle || norm(plain(x.c.fr)).indexOf(needle) !== -1 || norm(plain(x.c.en)).indexOf(needle) !== -1;
    });
    rows.sort(function (a, b) {
      var ra = st.c[a.c.id], rb = st.c[b.c.id];
      return rank[a.s] - rank[b.s] || (ra && rb ? ra[0] - rb[0] : 0) || a.c.order - b.c.order;
    });
    var ul = host.querySelector(".dk-list"), more = host.querySelector(".dk-more");
    if (!rows.length) {
      ul.innerHTML = '<li class="dk-empty-list">' + (cards.length ? (needle ? "No word matches “" + esc(list.q.trim()) + "”." : "Nothing here.") : "No words yet.") + '</li>';
      more.innerHTML = "";
      return;
    }
    ul.innerHTML = rows.slice(0, list.shown).map(function (x) { return rowHTML(x.c, x.s, today); }).join("");
    more.innerHTML = rows.length > list.shown
      ? '<button type="button" class="ln-btn" data-dk="more">Show ' + Math.min(LIST_PAGE, rows.length - list.shown) + ' more · ' + (rows.length - list.shown) + ' left</button>' : "";
  }
  function rowHTML(c, s, today) {
    var r = st.c[c.id], box = r ? r[1] : 0;
    var label = s === "new" ? "New" : s === "due" ? "Due" : s === "suspended" ? "Suspended" : cap(whenLabel(r[0], today));
    var dots = "";
    for (var i = 1; i <= MAX_BOX; i++) dots += '<i' + (i <= box ? ' class="on"' : "") + '></i>';
    var name = spoken(c.fr);
    return '<li class="dk-row' + (s === "suspended" ? " is-suspended" : "") + '" data-id="' + c.id + '">' +
      '<div class="dk-row-main"><div class="dk-row-fr" lang="fr">' + fmt(c.fr) + '</div><div class="dk-row-en">' + fmt(c.en) + '</div>' +
      '<div class="dk-row-meta"><span class="dk-status ' + s + '">' + label + '</span>' +
      '<span class="dk-boxes" role="img" aria-label="Box ' + box + ' of ' + MAX_BOX + '">' + dots + '</span>' +
      '<span class="dk-row-from">' + esc(fromLabel(c)) + '</span></div></div>' +
      '<div class="dk-row-acts">' + listenBtn("w:" + c.id, "Listen: " + name) +
      '<button type="button" class="dk-icon-btn" data-dk="toggle-suspend" aria-label="' + esc((s === "suspended" ? "Resume " : "Suspend ") + name) + '" title="' + (s === "suspended" ? "Resume" : "Suspend") + '">' + (s === "suspended" ? ICON.play : ICON.pause) + '</button>' +
      '<button type="button" class="dk-icon-btn danger" data-dk="delete" aria-label="' + esc("Delete " + name) + '" title="Delete">' + ICON.trash + '</button></div></li>';
  }

  // ---- add a word, settings
  function addFormHTML() {
    return '<form class="dk-add" autocomplete="off" novalidate>' +
      '<label>French<input class="ln-input" name="fr" lang="fr" maxlength="120" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="une aubaine"></label>' +
      '<label>English<input class="ln-input" name="en" maxlength="160" placeholder="a godsend, a bargain"></label>' +
      '<div class="dk-add-foot"><button type="submit" class="ln-btn primary">' + ICON.plus + 'Add to deck</button><span class="dk-add-msg" role="status"></span></div></form>';
  }
  function paintSettings() {
    var host = q(".dk-settings");
    if (!host) return;
    if (!host.firstChild) {
      host.innerHTML = field("n", "New words per day", "How many unseen words join your reviews each day.") +
        field("r", "Cards per session", "The most cards one review session asks.") +
        '<p class="dk-note">Words join your deck when you finish a story’s quiz on Today or a lesson of the French course, and you can add your own. ' +
        'Due dates follow this device’s date. Once you know a short word well (eight days or more between reviews), it asks you to write it in French. ' +
        'Reviewing ' + TICK_AT + ' words in a day, or everything due, ticks French.</p>';
    }
    ["n", "r"].forEach(function (k) {
      var input = host.querySelector('input[data-set="' + k + '"]');
      if (input && document.activeElement !== input) input.value = st.s[k];
    });
  }
  function field(k, label, help) {
    var L = LIMITS[k];
    return '<div class="dk-field"><div class="dk-field-text"><label for="dk-set-' + k + '">' + label + '</label><span>' + help + '</span></div>' +
      '<div class="dk-stepper"><button type="button" class="dk-step" data-dk="step" data-set="' + k + '" data-delta="-' + L[2] + '" aria-label="Fewer">−</button>' +
      '<input id="dk-set-' + k + '" class="dk-num" type="number" inputmode="numeric" data-set="' + k + '" min="' + L[0] + '" max="' + L[1] + '" step="' + L[2] + '" value="' + st.s[k] + '">' +
      '<button type="button" class="dk-step" data-dk="step" data-set="' + k + '" data-delta="' + L[2] + '" aria-label="More">+</button></div></div>';
  }
  function setSetting(k, v) {
    var L = LIMITS[k], n = int(v, L[0], L[1], st.s[k]);
    var input = q('input[data-set="' + k + '"]');
    if (input) input.value = n;
    if (n === st.s[k]) return;
    st.s[k] = n;
    stampSettings(st);
    save();
    paintMounts();
    paintHeader();
    paintWords();
    if (!sess) paintSession();
  }
  function addWord(form) {
    var fr = form.elements.fr.value.trim(), en = form.elements.en.value.trim(), msg = form.querySelector(".dk-add-msg");
    function say(text, cls) { msg.textContent = text; msg.className = "dk-add-msg" + (cls ? " " + cls : ""); }
    if (!fr || !en) { say(!fr ? "Type the French word first." : "Add what it means in English.", "no"); (fr ? form.elements.en : form.elements.fr).focus(); return; }
    var k = akey(fr) || norm(fr), dup = cards.filter(function (c) { return (akey(c.fr) || norm(c.fr)) === k; })[0];
    if (dup) {
      var r = st.c[dup.id];
      say("“" + plain(dup.fr) + "” is already in your deck" + (r && r[3] ? " (suspended)." : "."), "no");
      return;
    }
    var id = hashId("m|" + fr), before = JSON.stringify(st);
    addHandCard(st, id, fr, en);
    if (!save()) {
      // Not saved (this tab is not the one that writes): keep what was typed so it can be added again.
      st = normalize(JSON.parse(before)); lastCanon = canon(st);
      say("Not saved. Press “Use here” if Daily Briefing is open in another tab, then add it again.", "no");
      return;
    }
    rederive(true);
    form.reset();
    say("Added. It joins your next review.", "ok");
    form.elements.fr.focus();
    paintMounts();
    paintHeader();
    paintWords();
    if (!sess) paintSession();
  }
  function toggleSuspend(id) {
    suspendCard(st, id);
    save();
  }
  function deleteCard(id) {
    var c = byId[id];
    if (!c) return;
    removeCard(st, id, c.src === "m");
    save();
    rederive(true);
  }

  // ---- events
  function onClick(e) {
    var t = e.target.closest ? e.target.closest("[data-dk]") : null;
    var cur = sess && sess.cur;
    if (!t) {
      // A tap on the card face shows the answer.
      if (cur && !cur.answered && !cur.produce && e.target.closest && e.target.closest(".dk-card") === cur.el && !e.target.closest("a, button, input")) reveal(cur);
      return;
    }
    if (!view.el.contains(t)) return;
    var act = t.getAttribute("data-dk"), row = t.closest(".dk-row"), id = row ? row.getAttribute("data-id") : null;
    if (act === "say") sayFor(t.getAttribute("data-say"), t);
    else if (act === "reveal") reveal(cur);
    else if (act === "giveup") check(cur, true);
    else if (act === "grade") grade(+t.getAttribute("data-grade"), 0);
    else if (act === "start") { startSession(); try { view.el.querySelector(".dk-session").scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" }); } catch (err) {} }
    else if (act === "suspend-current" && cur && !cur.leaving) {
      toggleSuspend(cur.item.id);
      cur.leaving = true;
      leave(cur, -1, 0);
      sess.i++;
      paintMounts(); paintHeader(); paintWords();
      if (sess.i >= sess.queue.length) finishSession(); else showCard();
    }
    else if (act === "filter") { list.f = t.getAttribute("data-f"); list.shown = LIST_PAGE; paintWords(); focusAfter('[data-dk="filter"][data-f="' + list.f + '"]'); }
    else if (act === "more") { list.shown += LIST_PAGE; paintWords(); }
    else if (act === "toggle-suspend" && id) { toggleSuspend(id); paintMounts(); paintHeader(); paintWords(); if (!sess) paintSession(); focusAfter('.dk-row[data-id="' + id + '"] [data-dk="toggle-suspend"]'); }
    else if (act === "delete" && id) {
      if (!t.classList.contains("is-confirm")) {
        t.classList.add("is-confirm");
        t.innerHTML = "Delete?";
        t.setAttribute("aria-label", "Confirm: delete " + spoken(byId[id] ? byId[id].fr : ""));
        setTimeout(function () {
          if (!t.isConnected || !t.classList.contains("is-confirm")) return;
          t.classList.remove("is-confirm");
          t.innerHTML = ICON.trash;
          t.setAttribute("aria-label", "Delete " + spoken(byId[id] ? byId[id].fr : ""));
        }, 4000);
        return;
      }
      var next = row.nextElementSibling || row.previousElementSibling, nextId = next ? next.getAttribute("data-id") : null;
      deleteCard(id);
      paintMounts(); paintHeader(); paintWords();
      if (!sess) paintSession();
      focusAfter(nextId ? '.dk-row[data-id="' + nextId + '"] [data-dk="delete"]' : ".dk-q");
    }
    else if (act === "step") setSetting(t.getAttribute("data-set"), st.s[t.getAttribute("data-set")] + +t.getAttribute("data-delta"));
    else if (act === "open-add") {
      var fold = q('[data-fold="add"]');
      if (fold) { fold.open = true; fold.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" }); try { fold.querySelector("input").focus({ preventScroll: true }); } catch (err) {} }
    }
  }
  function focusAfter(sel) { var el = q(sel); if (el) { try { el.focus({ preventScroll: true }); } catch (e) {} } }
  function onSubmit(e) {
    var form = e.target;
    if (form.classList.contains("dk-type")) { e.preventDefault(); check(sess && sess.cur, false); }
    else if (form.classList.contains("dk-add")) { e.preventDefault(); addWord(form); }
  }
  function onInput(e) {
    if (e.target.classList.contains("dk-q")) { list.q = e.target.value; list.shown = LIST_PAGE; paintWords(); }
  }
  function onChange(e) {
    var k = e.target.getAttribute && e.target.getAttribute("data-set");
    if (k && e.target.tagName === "INPUT") setSetting(k, e.target.value);
  }
  function wireView(el) {
    if (el._dkWired) return;
    el._dkWired = true;
    el.addEventListener("click", onClick);
    el.addEventListener("submit", onSubmit);
    el.addEventListener("input", onInput);
    el.addEventListener("change", onChange);
  }
  // Space shows the answer and 1-4 grade it, while the deck is on screen and focus isn't in a text field
  // or the word list below.
  function onKey(e) {
    if (!view.active || !view.el || !sess || !sess.cur || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!view.el.getClientRects().length) return;
    var t = e.target, a = document.activeElement;
    if (t && (t.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.readOnly))) return;
    if (a && a !== document.body && !view.el.contains(a)) return;
    if (a && a.closest && a.closest(".dk-words, .dk-fold")) return;
    var cur = sess.cur;
    if ((e.key === " " || e.code === "Space") && !cur.answered && !cur.produce) { e.preventDefault(); reveal(cur); return; }
    if (/^[1-4]$/.test(e.key) && cur.answered && !cur.leaving) { e.preventDefault(); grade(+e.key, 0); }
  }
  function onHash() {
    if (view.active && String(location.hash).indexOf("deck") === -1) leaveView();
    poke();
  }
  function leaveView() {
    view.active = false;
    sess = null;
    stopSpeech();
  }

  // ---------------------------------------------------------------- public interface
  function init(o) {
    if (inited) { if (o) Object.keys(o).forEach(function (k) { opts[k] = o[k]; }); poke(); return; }
    inited = true;
    opts = o || {};
    status = "loading";
    useAppState = hasAppState();
    document.addEventListener("keydown", function (e) {
      if (e.key === "Tab" || e.key === "Enter" || e.key === " " || String(e.key).indexOf("Arrow") === 0) keyboardMode = true;
    }, true);
    document.addEventListener("pointerdown", function () { keyboardMode = false; }, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("pageshow", poke);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) poke(); });
    // Finishing a story quiz or a lesson elsewhere in the app ends with a click: look again shortly after.
    document.addEventListener("click", function () { clearTimeout(clickTimer); clickTimer = setTimeout(poke, 450); }, true);
    if (!useAppState) window.addEventListener("storage", function (e) { if (e.key === LOCAL_KEY) onRemote(STATE_KEY); });
    readyPromise = Promise.all([fetchJSON(STORIES_URL), fetchJSON(COURSE_URL), stateReady()]).then(function (res) {
      setContent(res[0], res[1]);
      adoptStored();
      if (useAppState && typeof window.AppState.subscribe === "function") window.AppState.subscribe(onRemote);
      status = "ready";
      lastDay = dayNum();
      rederive(true);
      paintMounts();
      if (view.el && view.active) { renderView(); if (status === "ready") startSession(); }
      setInterval(poke, 20000);
    });
    paintMounts();
  }
  function renderView() {
    view.el.innerHTML = viewHTML();
    paintHeader();
    paintWords();
    paintSettings();
    paintSession();
  }
  function show(viewEl) {
    if (!viewEl) return;
    wireView(viewEl);
    var fresh = !view.active || view.el !== viewEl;
    view.el = viewEl;
    view.active = true;
    if (!fresh) { poke(); return; }
    sess = null;
    list.shown = LIST_PAGE;
    rederive(false);
    renderView();
    if (status === "ready") startSession();
    window.scrollTo(0, 0);
    var f = viewEl.querySelector("[data-focus]");
    if (f) { try { f.focus({ preventScroll: true }); } catch (e) {} }
  }
  function mountTile(el) {
    if (!el) return;
    if (mounts.indexOf(el) === -1) mounts.push(el);
    rederive(false);
    paintMounts();
  }
  function addStory(storyId) {
    var p = readyPromise || Promise.resolve();
    return p.then(function () {
      var s = content.storyById[storyId];
      if (!s) return 0;
      var before = {};
      cards.forEach(function (c) { before[c.id] = 1; });
      if (!(storyId in st.a) && !sourcesOf(getStore(), st).some(function (x) { return x.kind === "s" && x.id === storyId; })) {
        st.a[storyId] = dayNum();
        save();
      }
      rederive(true);
      paintAll();
      return cards.filter(function (c) { return c.src === "s:" + storyId && !before[c.id]; }).length;
    });
  }
  function dueCount() {
    if (status !== "ready") return 0;
    rederive(false);
    return tallyOf(cards, st, dayNum()).toReview;
  }

  window.Deck = { init: init, mountTile: mountTile, show: show, addStory: addStory, dueCount: dueCount, schedule: schedule, dayFromKey: dayFromKey };

  // Test hook: only when a test page sets window.__DECK_TEST__ before loading this file. window.Deck stays as above.
  if (window.__DECK_TEST__) {
    window.__deckCore = {
      dayNum: dayNum, hashId: hashId, nextBox: nextBox, schedule: schedule, applyGrade: applyGrade, buildQueue: buildQueue,
      tallyOf: tallyOf, nextDueOf: nextDueOf, statusOf: statusOf, normalize: normalize, answerKeys: answerKeys, isRight: isRight,
      akey: akey, sentences: sentences, findContext: findContext, sentObjs: sentObjs, setContent: setContent, deriveDeck: deriveDeck,
      canProduce: canProduce, INTERVALS: INTERVALS, MATURE_BOX: MATURE_BOX,
      addHandCard: addHandCard, removeCard: removeCard, suspendCard: suspendCard, usedToday: usedToday, countsToday: countsToday, DEVICE: DEVICE,
      stampSettings: stampSettings
    };
  }
})();
