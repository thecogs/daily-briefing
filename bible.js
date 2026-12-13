/*
 * Bible reader for Daily Briefing: the Douay-Rheims (Challoner revision) from data/bible/, read in the page.
 * Plain script, no dependencies. It shows only text from the data files plus neutral interface labels:
 * it never writes, completes, summarises or paraphrases Scripture.
 *
 * index.html talks to it only through window.Bible:
 *   Bible.init({ view, today, setTaskDone })   once. view: the Bible tab's container; today(): the day key;
 *                                              setTaskDone(id, bool): ticks a habit (only "pray", and only
 *                                              when the reader presses "Mark Pray done")
 *   Bible.show(parts)        on every #bible route, with the path after "#bible/" as an array:
 *                            null or [] home · ["plans"] · [book] (resumes in that book) · [book, chapter]
 *                            · [book, chapter, verse] (scrolls to the verse and highlights it briefly;
 *                            "16", "v16" and "v=16" are all accepted, as is [book, "3:16"])
 *   Bible.mountContinue(el)  paint the "Continue reading" card into el and keep it fresh
 *   Bible.nextPsalmRoute()   "#bible/psalms/<n>": the next psalm not yet read, in order through the Psalter
 *   Bible.loadBook(id)       promise of data/bible/<id>.json, parsed and cached in memory (do not mutate it)
 *
 * Saved state: one AppState key, "bible" (localStorage "daily-briefing-bible-v1" when AppState is absent):
 *   { last:  { book, chapter, verse, done? }        where you are; done = the end of that chapter was reached
 *     read:  { "<book id>": [chapter numbers] }    chapter-level, sorted
 *     plan:  { id, start: "YYYY-MM-DD", done: [day indexes], book?, per? } | null
 *     prefs: { size: 0-5, numbers: bool }
 *     marks: [ { book, chapter, verse } ]           bookmarks, newest first
 *     ps:    number }                               the last psalm finished (where the Psalter cursor is)
 */
(function () {
  "use strict";

  var DATA = "data/bible/";
  var KEY = "bible";
  var LOCAL_KEY = "daily-briefing-bible-v1";
  var ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var SIZES = [0.9375, 1.0625, 1.1875, 1.3125, 1.4375, 1.5625];   // rem, reading text
  var DEFAULT_SIZE = 2;
  var MAX_MARKS = 500;
  var SUBJ = "gold";
  var READ_AFTER_MS = 2500;      // a chapter counts as read once its end has been on screen this long after opening...
  var END_DWELL_MS = 1200;       // ...and for at least this long
  var DOWNLOAD_PARALLEL = 6;

  var opts = null;
  var S = null, savedJSON = "";
  var idx = null, books = [], byId = {}, totalChapters = 0, idxStatus = "idle", idxPromise = null;
  var bookPromises = {}, bookData = {};
  var cur = { name: null };      // the route on screen
  var renderSeq = 0;
  var R = null;                  // the live reader
  var mounts = [];
  var dl = { state: "idle", done: 0, total: 0, failed: 0 };
  var prayedOn = "";             // day key on which "Mark Pray done" was pressed on this device
  var dayJustDone = null;        // { plan, day, date }: a plan day finished in this session
  var armed = "";                // two-step confirmations: "stop" or "switch:<plan id>"
  var pendingRefresh = false;
  var posTimer = 0, scrollTicking = false;
  var keyIndex = null;
  var planCache = {};
  var motionMQ = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  // ---------------------------------------------------------------- small helpers
  function reduced() { return !!(motionMQ && motionMQ.matches); }
  function str(v) { return typeof v === "string" && v.trim().length > 0; }
  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function clamp01(n) { return n > 1 ? 1 : n > 0 ? n : 0; }
  function plural(n, one, many) { return num(n) + " " + (n === 1 ? one : many); }
  function num(n) { return Number(n).toLocaleString("en-US"); }
  function numSort(a, b) { return a - b; }
  function posInt(v, max) { v = Number(v); return isFinite(v) && v % 1 === 0 && v >= 1 && v <= (max || 9999) ? v : 0; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;";
    });
  }
  function localKey(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function today() {
    var k = null;
    try { k = opts && typeof opts.today === "function" ? opts.today() : null; } catch (e) {}
    return DAY_RE.test(k || "") ? k : localKey(new Date());
  }
  function dayNum(key) { var p = key.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function daysBetween(a, b) { return dayNum(b) - dayNum(a); }
  function addDays(key, n) { var p = key.split("-"); return localKey(new Date(+p[0], +p[1] - 1, +p[2] + n)); }
  function fmtDay(key) {
    var p = key.split("-");
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  }
  function visible() { return !!(opts && opts.view && opts.view.isConnected && opts.view.getClientRects().length); }
  function chromeTop() {
    var v = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
    return isFinite(v) ? v : 16;
  }

  var ICON = {
    back: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    down: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 8 4.5 4.5L14.5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.2 3.2L15 6.8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    search: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.75" cy="8.75" r="5.25" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="m12.75 12.75 4 4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    mark: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 3.5h8a1 1 0 0 1 1 1v12l-5-3.2-5 3.2v-12a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    marked: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 3.5h8a1 1 0 0 1 1 1v12l-5-3.2-5 3.2v-12a1 1 0 0 1 1-1Z" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    copy: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="7" width="9.5" height="9.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M13 4.5a1 1 0 0 0-1-1H5a1.5 1.5 0 0 0-1.5 1.5v7a1 1 0 0 0 1 1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    link: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 11.5a3.2 3.2 0 0 0 4.6 0l2.6-2.6a3.2 3.2 0 0 0-4.6-4.6l-1 1M11.5 8.5a3.2 3.2 0 0 0-4.6 0l-2.6 2.6a3.2 3.2 0 0 0 4.6 4.6l1-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    share: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 12.5V3.5M6.5 6.5 10 3l3.5 3.5M5.5 9.5h-1v7h11v-7h-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    download: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.5v9M6.25 9 10 12.75 13.75 9M4 16h12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plan: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3.5" y="4.5" width="13" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 8.5h13M7 3v3M13 3v3M7 11.5l1.8 1.8L13 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  // Slim progress bars render empty, then fill on the next frame so the change is visible.
  function fill(frac, cls) {
    return '<span class="bb-fill' + (cls ? " " + cls : "") + '" aria-hidden="true"><span data-fill="' + clamp01(frac).toFixed(4) + '"></span></span>';
  }
  function animateFills(root, instant) {
    var bars = root.querySelectorAll("[data-fill]");
    function apply() { bars.forEach(function (b) { b.style.transform = "scaleX(" + b.getAttribute("data-fill") + ")"; }); }
    if (instant || reduced()) {
      bars.forEach(function (b) { b.style.transition = "none"; });
      apply();
      requestAnimationFrame(function () { bars.forEach(function (b) { b.style.transition = ""; }); });
    } else requestAnimationFrame(function () { requestAnimationFrame(apply); });
  }
  function announce(msg) {
    var live = opts && opts.view && opts.view.querySelector("[data-live]");
    if (!live) return;
    live.textContent = "";
    setTimeout(function () { live.textContent = msg; }, 30);
  }

  // ---------------------------------------------------------------- saved state
  // Two devices (or tabs) merge this state field by field in state.js (mergeBible), using the stamps kept
  // here: last.t, prefs.t, tp (plan set or stopped), tps (Psalter cursor), marks[].t (when added), mx (when a
  // bookmark was removed) and rx (a chapter explicitly un-marked [0, t] or re-marked [1, t]). commit() sets
  // them; clean() keeps them; saved state from before they existed has none and still merges.
  function blank() { return { last: null, read: {}, plan: null, prefs: { size: DEFAULT_SIZE, numbers: true }, marks: [], ps: 0 }; }
  function stampOf(v) { return typeof v === "number" && isFinite(v) && v > 0 ? Math.floor(v) : 0; }
  function clean(raw) {
    var s = blank();
    if (!isObj(raw)) return s;
    var l = raw.last;
    if (isObj(l) && ID_RE.test(l.book || "") && posInt(l.chapter, 999)) {
      s.last = { book: l.book, chapter: posInt(l.chapter, 999), verse: posInt(l.verse, 999) || 1 };
      if (l.done === true) s.last.done = true;
      if (stampOf(l.t)) s.last.t = stampOf(l.t);
    }
    if (isObj(raw.read)) Object.keys(raw.read).forEach(function (id) {
      if (!ID_RE.test(id) || !Array.isArray(raw.read[id])) return;
      var seen = {};
      var list = raw.read[id].map(function (n) { return posInt(n, 999); })
        .filter(function (n) { if (!n || seen[n]) return false; seen[n] = 1; return true; }).sort(numSort);
      if (list.length) s.read[id] = list;
    });
    if (isObj(raw.rx)) Object.keys(raw.rx).forEach(function (k) {
      var e = raw.rx[k], cut = k.lastIndexOf("|");
      if (cut < 1 || !ID_RE.test(k.slice(0, cut)) || !posInt(+k.slice(cut + 1), 999)) return;
      if (Array.isArray(e) && (e[0] === 0 || e[0] === 1) && stampOf(e[1])) (s.rx = s.rx || {})[k] = [e[0], stampOf(e[1])];
    });
    var p = raw.plan;
    if (isObj(p) && str(p.id) && DAY_RE.test(p.start || "")) {
      var seenD = {};
      var plan = { id: p.id, start: p.start, done: (Array.isArray(p.done) ? p.done : []).filter(function (d) {
        if (typeof d !== "number" || d % 1 !== 0 || d < 0 || d > 3660 || seenD[d]) return false;
        seenD[d] = 1;
        return true;
      }).sort(numSort) };
      if (p.id === "book") {
        if (ID_RE.test(p.book || "")) { plan.book = p.book; plan.per = posInt(p.per, 10) || 1; } else plan = null;
      }
      if (plan && typeof p.i === "string" && /^[0-9a-z]{1,24}$/.test(p.i)) plan.i = p.i;
      if (plan && isObj(p.dx)) Object.keys(p.dx).forEach(function (d) {
        var e = p.dx[d];
        if (/^\d{1,4}$/.test(d) && Array.isArray(e) && (e[0] === 0 || e[0] === 1) && stampOf(e[1])) (plan.dx = plan.dx || {})[d] = [e[0], stampOf(e[1])];
      });
      s.plan = plan;
    }
    if (stampOf(raw.tp)) s.tp = stampOf(raw.tp);
    if (isObj(raw.prefs)) {
      var z = raw.prefs.size;
      if (typeof z === "number" && z % 1 === 0 && z >= 0 && z < SIZES.length) s.prefs.size = z;
      if (raw.prefs.numbers === false) s.prefs.numbers = false;
      if (stampOf(raw.prefs.t)) s.prefs.t = stampOf(raw.prefs.t);
    }
    if (Array.isArray(raw.marks)) {
      var seenM = {};
      raw.marks.forEach(function (m) {
        if (!isObj(m) || !ID_RE.test(m.book || "") || !posInt(m.chapter, 999) || !posInt(m.verse, 999)) return;
        var k = markKey(m.book, +m.chapter, +m.verse);
        if (seenM[k] || s.marks.length >= MAX_MARKS) return;
        seenM[k] = 1;
        var mark = { book: m.book, chapter: +m.chapter, verse: +m.verse };
        if (typeof m.t === "number" && isFinite(m.t)) mark.t = m.t;
        s.marks.push(mark);
      });
    }
    if (isObj(raw.mx)) Object.keys(raw.mx).slice(0, 1000).forEach(function (k) {
      var parts = k.split("|");
      if (parts.length === 3 && ID_RE.test(parts[0]) && posInt(+parts[1], 999) && posInt(+parts[2], 999) && stampOf(raw.mx[k])) (s.mx = s.mx || {})[k] = stampOf(raw.mx[k]);
    });
    s.ps = posInt(raw.ps, 999) || 0;
    if (stampOf(raw.tps)) s.tps = stampOf(raw.tps);
    return s;
  }
  // Mark what changed since the last save with the time, so another device's copy merges with this one. Every
  // stamp is at least one past the item's previous stamp, so a device whose clock is behind still makes the
  // newest change (J). Plans: the same plan instance (same i) keeps a stamped tick or untick per day (dx).
  function stampChanges(prev, s) {
    var now = Date.now();
    function bump(t) { return Math.max(now, (typeof t === "number" && isFinite(t) ? t : 0) + 1); }
    function bare(o, drop) { if (!isObj(o)) return o || null; var c = {}; Object.keys(o).forEach(function (k) { if (k !== drop) c[k] = o[k]; }); return JSON.stringify(c, Object.keys(c).sort()); }
    if (s.last && bare(prev.last, "t") !== bare(s.last, "t")) s.last.t = bump(Math.max(prev.last && prev.last.t || 0, s.last.t || 0));
    else if (s.last && !s.last.t && prev.last && prev.last.t) s.last.t = prev.last.t;   // unchanged place: keep its stamp
    if (bare(prev.prefs, "t") !== bare(s.prefs, "t")) s.prefs.t = bump(Math.max(prev.prefs && prev.prefs.t || 0, s.prefs.t || 0));
    if ((prev.ps || 0) !== (s.ps || 0)) s.tps = bump(Math.max(prev.tps || 0, s.tps || 0));
    var pp = prev.plan || null, np = s.plan || null;
    // The plan's own stamp moves only when a plan is started, replaced, rescheduled or stopped; ticking a day
    // stamps that day alone (tick or untick), within the same plan instance.
    function planShape(p) { return p ? JSON.stringify([p.id, p.i || "", p.start, p.book || "", p.per || ""]) : "null"; }
    if (planShape(pp) !== planShape(np)) s.tp = bump(Math.max(prev.tp || 0, s.tp || 0));
    if (pp && np && (pp.i || "") === (np.i || "") && pp.id === np.id) {
      var was = {}, now2 = {};
      (pp.done || []).forEach(function (d) { was[d] = 1; });
      (np.done || []).forEach(function (d) { now2[d] = 1; });
      var dx = np.dx || {};
      Object.keys(was).forEach(function (d) { if (!now2[d]) dx[d] = [0, bump(dx[d] && dx[d][1])]; });
      Object.keys(now2).forEach(function (d) { if (!was[d]) dx[d] = [1, bump(dx[d] && dx[d][1])]; });
      if (Object.keys(dx).length) np.dx = dx;
    }
    var before = {}, after = {};
    Object.keys(prev.read || {}).forEach(function (id) { prev.read[id].forEach(function (c) { before[id + "|" + c] = 1; }); });
    Object.keys(s.read).forEach(function (id) { s.read[id].forEach(function (c) { after[id + "|" + c] = 1; }); });
    Object.keys(before).forEach(function (k) { if (!after[k]) (s.rx = s.rx || {})[k] = [0, bump(s.rx && s.rx[k] && s.rx[k][1])]; });
    Object.keys(after).forEach(function (k) { if (!before[k] && s.rx && s.rx[k] && s.rx[k][0] === 0) s.rx[k] = [1, bump(s.rx[k][1])]; });
    var had = {};
    (prev.marks || []).forEach(function (m) { had[markKey(m.book, m.chapter, m.verse)] = m.t; });
    var has = {};
    s.marks.forEach(function (m) {
      var k = markKey(m.book, m.chapter, m.verse);
      has[k] = 1;
      if (!(k in had)) { m.t = bump(s.mx && s.mx[k]); if (s.mx) delete s.mx[k]; }
    });
    Object.keys(had).forEach(function (k) { if (!has[k]) (s.mx = s.mx || {})[k] = bump(Math.max(had[k] || 0, s.mx && s.mx[k] || 0)); });
  }
  function readStored() {
    if (window.AppState && typeof window.AppState.get === "function") {
      try { return window.AppState.get(KEY); } catch (e) { return null; }
    }
    try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || "null"); } catch (e) { return null; }
  }
  function st() {
    if (!S) { S = clean(readStored()); savedJSON = JSON.stringify(S); }
    return S;
  }
  // Writes only when something changed. AppState keeps a local copy at once and syncs it a moment later.
  function commit() {
    clearTimeout(posTimer); posTimer = 0;
    var json = JSON.stringify(st());
    if (json === savedJSON) return false;
    var A = window.AppState;
    if (A && A.canWrite && A.account && A.account() && !A.canWrite()) {
      savedJSON = null; remoteChanged(); return false;   // another tab writes (this one is read-only): put back what is stored
    }
    try { stampChanges(JSON.parse(savedJSON || "null") || blank(), S); } catch (e) { console.error(e); }
    json = JSON.stringify(S);
    savedJSON = json;
    if (window.AppState && typeof window.AppState.set === "function") {
      try { window.AppState.set(KEY, S); } catch (e) { console.error(e); }
    } else {
      try { localStorage.setItem(LOCAL_KEY, json); } catch (e) {}
    }
    paintMounts();
    return true;
  }
  // Another device (or tab) changed the saved state: take it and repaint without losing the reader's place.
  function remoteChanged() {
    var next = clean(readStored());
    var json = JSON.stringify(next);
    if (json === savedJSON) return;
    S = next; savedJSON = json;
    paintMounts();
    refreshView();
  }
  function markKey(book, chapter, verse) { return book + "|" + chapter + "|" + verse; }
  function readList(id) { return st().read[id] || []; }
  function isRead(id, c) { return readList(id).indexOf(c) !== -1; }
  function readCount(b) { return readList(b.id).filter(function (c) { return c <= b.chapters; }).length; }
  function setRead(id, c, on) {
    var arr = (st().read[id] || []).slice(), i = arr.indexOf(c);
    if (on && i === -1) { arr.push(c); arr.sort(numSort); }
    else if (!on && i !== -1) arr.splice(i, 1);
    if (arr.length) S.read[id] = arr; else delete S.read[id];
  }
  function isMarked(id, c, v) {
    return st().marks.some(function (m) { return m.book === id && m.chapter === c && m.verse === v; });
  }
  // Returns true (added), false (removed), or null when the limit is reached: a new bookmark is then declined
  // rather than making room by dropping (and syncing the deletion of) the oldest one.
  function toggleMark(id, c, v) {
    var on = !isMarked(id, c, v);
    if (on && st().marks.length >= MAX_MARKS) return null;
    if (on) S.marks.unshift({ book: id, chapter: c, verse: v });
    else S.marks = S.marks.filter(function (m) { return !(m.book === id && m.chapter === c && m.verse === v); });
    if (S.marks.length > MAX_MARKS) S.marks.length = MAX_MARKS;
    commit();
    return on;
  }
  function totals() {
    var t = { all: 0, ot: 0, nt: 0, otTotal: 0, ntTotal: 0 };
    books.forEach(function (b) {
      var n = readCount(b);
      t.all += n;
      if (b.nt) { t.nt += n; t.ntTotal += b.chapters; } else { t.ot += n; t.otTotal += b.chapters; }
    });
    return t;
  }

  // ---------------------------------------------------------------- data
  function cleanIndex(raw) {
    var list = raw && Array.isArray(raw.books) ? raw.books : [];
    var out = [], seen = {}, start = 0;
    list.forEach(function (b) {
      if (!isObj(b) || !ID_RE.test(b.id || "") || seen[b.id] || !str(b.name) || !posInt(b.chapters, 999)) return;
      seen[b.id] = 1;
      var name = b.name.trim();
      var book = {
        id: b.id, name: name, short: str(b.short) ? b.short.trim() : name, nt: b.testament === "new",
        group: str(b.group) ? b.group.trim() : (b.testament === "new" ? "New Testament" : "Old Testament"),
        chapters: posInt(b.chapters, 999), modern: str(b.modern) && b.modern.trim() !== name ? b.modern.trim() : "",
        i: out.length, start: start
      };
      start += book.chapters;
      out.push(book);
    });
    return { translation: raw && str(raw.translation) ? raw.translation.trim() : "", source: raw && str(raw.source) ? raw.source.trim() : "", books: out, total: start };
  }
  function loadIndex() {
    if (idxPromise) return idxPromise;
    idxStatus = "loading";
    idxPromise = fetch(DATA + "index.json")
      .then(function (r) { if (!r.ok) throw new Error("index " + r.status); return r.json(); })
      .then(function (raw) {
        var c = cleanIndex(raw);
        if (!c.books.length) throw new Error("empty index");
        idx = c; books = c.books; totalChapters = c.total; byId = {};
        books.forEach(function (b) { byId[b.id] = b; });
        keyIndex = null; planCache = {};
        idxStatus = "ready";
        window.BriefFinder?.refreshStudy?.();
      })
      .catch(function (e) { idxStatus = "failed"; idxPromise = null; throw e; });
    return idxPromise;
  }
  function loadBook(id) {
    if (typeof id !== "string" || !ID_RE.test(id)) return Promise.reject(new Error("Unknown book: " + id));
    if (bookPromises[id]) return bookPromises[id];
    var p = fetch(DATA + id + ".json")
      .then(function (r) { if (!r.ok) throw new Error("book " + id + " " + r.status); return r.json(); })
      .then(function (raw) {
        if (!raw || !Array.isArray(raw.chapters)) throw new Error("book " + id + " is malformed");
        bookData[id] = raw;
        return raw;
      });
    bookPromises[id] = p;
    p.catch(function () { if (bookPromises[id] === p) delete bookPromises[id]; });
    return p;
  }
  function chapterOf(data, c) {
    var ch = data.chapters[c - 1];
    if (ch && ch.n === c) return ch;
    return data.chapters.filter(function (x) { return x && x.n === c; })[0] || ch || null;
  }

  // ---------------------------------------------------------------- references and navigation
  function isPsalms(b) { return b.id === "psalms"; }
  // "John 3", "John 3:16", "Psalm 22", "Abdias" (a one-chapter book with no verse).
  function ref(b, c, v) {
    if (b.chapters === 1 && !v) return b.name;
    return (isPsalms(b) ? "Psalm" : b.name) + " " + c + (v ? ":" + v : "");
  }
  function rangeLabel(list) {
    var segs = [], s = null;
    list.forEach(function (x) {
      if (s && s.b === x.b && x.c === s.to + 1) s.to = x.c;
      else { s = { b: x.b, from: x.c, to: x.c }; segs.push(s); }
    });
    return segs.map(function (g) {
      var b = books[g.b];
      if (b.chapters === 1) return b.name;
      if (g.from === g.to) return ref(b, g.from);
      return b.name + " " + g.from + "–" + g.to;
    }).join(", ");
  }
  function href(bi, c, v) { return "#bible/" + books[bi].id + "/" + c + (v ? "/" + v : ""); }
  function nextOf(bi, c) {
    if (c < books[bi].chapters) return { b: bi, c: c + 1 };
    return bi + 1 < books.length ? { b: bi + 1, c: 1 } : null;
  }
  function prevOf(bi, c) {
    if (c > 1) return { b: bi, c: c - 1 };
    return bi > 0 ? { b: bi - 1, c: books[bi - 1].chapters } : null;
  }
  // Where "Continue reading" goes: the saved place, or the next chapter once the saved one was finished.
  function continueTarget() {
    var l = st().last, b = l && byId[l.book];
    if (!b) return null;
    var c = Math.min(l.chapter, b.chapters);
    if (l.done) { var n = nextOf(b.i, c); if (n) return { b: n.b, c: n.c, v: 0 }; }
    return { b: b.i, c: c, v: l.done ? 0 : (l.verse > 1 ? l.verse : 0) };
  }
  // Opening a book without a chapter: where you left off in it, else its first unread chapter.
  function resumeChapter(b) {
    var l = st().last;
    if (l && l.book === b.id && l.chapter <= b.chapters) return l.chapter;
    for (var c = 1; c <= b.chapters; c++) if (!isRead(b.id, c)) return c;
    return 1;
  }
  function nextPsalmRoute() {
    var s = st(), b = byId.psalms, total = b ? b.chapters : 150;
    var have = {};
    readList("psalms").forEach(function (n) { have[n] = 1; });
    var from = s.ps && s.ps <= total ? s.ps : 0;
    for (var k = 1; k <= total; k++) {
      var n = ((from + k - 1) % total) + 1;
      if (!have[n]) return "#bible/psalms/" + n;
    }
    return "#bible/psalms/" + ((from % total) + 1);
  }

  // ---------------------------------------------------------------- quick jump ("jn 3", "ps 22", "apoc", "1 kings 2:4")
  // Common abbreviations. A leading "~" marks a modern (non-Douay) form, which ranks after Douay names.
  var ALIASES = {
    "genesis": "gn,ge", "exodus": "exod,exo", "leviticus": "lv", "numbers": "nm,nb", "deuteronomy": "dt",
    "josue": "~josh", "judges": "jdg,jgs", "ruth": "ru,rth",
    "1-kings": "1 kg,1 kings,~1 sam,~1 sm,~1 sa", "2-kings": "2 kg,2 kings,~2 sam,~2 sm,~2 sa", "3-kings": "3 kg", "4-kings": "4 kg",
    "1-paralipomenon": "1 para,~1 chr,~1 chron,~1 ch", "2-paralipomenon": "2 para,~2 chr,~2 chron,~2 ch",
    "1-esdras": "~ezr", "2-esdras": "nehemias,~neh", "tobias": "tb", "judith": "jdth", "esther": "est",
    "job": "jb", "psalms": "psalm,psa,pss,psalter", "proverbs": "prv,pr", "ecclesiastes": "eccl,ecc,qoh,~qoheleth",
    "canticle-of-canticles": "canticles,song of solomon,~song,~songs,~sg,~sos", "wisdom": "ws", "ecclesiasticus": "~sir",
    "isaias": "is,~isaiah", "lamentations": "lm", "baruch": "ba", "ezechiel": "ez,~ezek,~eze", "daniel": "dn",
    "osee": "~hos", "joel": "jl", "amos": "am", "abdias": "~ob,~obad", "micheas": "mi,~mic", "nahum": "na",
    "sophonias": "~zeph,~zep", "aggeus": "~hag", "zacharias": "~zech,~zec",
    "1-machabees": "1 mac,~1 macc,~1 mc", "2-machabees": "2 mac,~2 macc,~2 mc",
    "matthew": "mt", "mark": "mk,mr", "luke": "lk", "john": "jn,jhn", "acts": "ac", "romans": "rm",
    "philippians": "php,phl", "1-thessalonians": "1 th,1 thes", "2-thessalonians": "2 th,2 thes",
    "1-timothy": "1 tm", "2-timothy": "2 tm", "titus": "ti", "philemon": "phlm,phm", "hebrews": "hb",
    "james": "jm", "1-peter": "1 pt", "2-peter": "2 pt", "1-john": "1 jn", "2-john": "2 jn", "3-john": "3 jn",
    "jude": "jud", "apocalypse": "ap,~rev,~revelations"
  };
  function normQ(s) {
    s = String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[‘’'`]/g, "").replace(/([a-z])\./g, "$1 ").replace(/[^a-z0-9:.,\s]/g, " ").replace(/\s+/g, " ").trim();
    s = s.replace(/^(first|1st|i)\s+(?=[a-z])/, "1 ").replace(/^(second|2nd|ii)\s+(?=[a-z])/, "2 ")
      .replace(/^(third|3rd|iii)\s+(?=[a-z])/, "3 ").replace(/^(fourth|4th|iv)\s+(?=[a-z])/, "4 ");
    return s.replace(/^([1-4])\s*(?=[a-z])/, "$1 ");
  }
  function buildKeys() {
    keyIndex = [];
    function add(k, b, rank) { k = normQ(k); if (k) keyIndex.push({ k: k, b: b, rank: rank }); }
    books.forEach(function (b) {
      add(b.name, b, 0); add(b.short, b, 0); add(b.id.replace(/-/g, " "), b, 0);
      if (b.modern) add(b.modern, b, 1);
      String(ALIASES[b.id] || "").split(",").forEach(function (a) {
        if (a) add(a.replace(/^~/, ""), b, a.charAt(0) === "~" ? 1 : 0);
      });
    });
  }
  function lookup(q) {
    if (!keyIndex) buildKeys();
    var best = {};
    keyIndex.forEach(function (e) {
      var tier = e.k === q ? e.rank : e.k.indexOf(q) === 0 ? 2 + e.rank : -1;
      if (tier < 0) return;
      if (!(e.b.id in best) || best[e.b.id].tier > tier) best[e.b.id] = { b: e.b, tier: tier };
    });
    return Object.keys(best).map(function (k) { return best[k]; })
      .sort(function (x, y) { return x.tier - y.tier || x.b.i - y.b.i; });
  }
  // Returns up to six suggestions: { href, label, sub, ok }.
  function parseJump(q) {
    var n = normQ(q);
    if (!n) return [];
    var out = [], seen = {};
    function push(b, c, v, tier) {
      var key = b.id + "/" + c + "/" + v;
      if (seen[key]) return;
      seen[key] = 1;
      var ok = !c || c <= b.chapters;
      var bits = [];
      if (b.modern) bits.push(b.modern + " in modern Bibles");
      if (!ok) bits.push(b.name + " has " + plural(b.chapters, "chapter", "chapters"));
      else if (!c) bits.push(plural(b.chapters, "chapter", "chapters"));
      out.push({
        href: "#bible/" + b.id + (c ? "/" + c + (v ? "/" + v : "") : ""),
        label: c ? ref(b, c, v) : b.name, sub: bits.join(" · "), ok: ok, tier: tier
      });
    }
    var m = n.match(/^(.*?[a-z])\s*(\d{1,3})(?:\s*[:.,]\s*(\d{1,3}))?$/);
    if (m) lookup(m[1].trim()).forEach(function (x) { push(x.b, +m[2], m[3] ? +m[3] : 0, x.tier); });
    if (/[a-z]$/.test(n)) lookup(n).forEach(function (x) { push(x.b, 0, 0, x.tier + 0.5); });
    out.sort(function (a, b) { return a.tier - b.tier; });
    return out.slice(0, 6);
  }
  var jumpUid = 0;
  function jumpHTML(where) {
    var id = "bb-jump-" + where + "-" + (++jumpUid);
    return '<form class="bb-jump" role="search" data-jump autocomplete="off" novalidate>' +
      '<label class="bb-sr" for="' + id + '">Go to a book or chapter</label>' +
      '<span class="bb-jump-icon">' + ICON.search + '</span>' +
      '<input id="' + id + '" class="bb-jump-input" type="text" inputmode="search" placeholder="Go to… jn 3, ps 22, apoc" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + id + '-list" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go">' +
      '<button type="submit" class="bb-btn primary bb-jump-go">Go</button>' +
      '<ul class="bb-jump-list" id="' + id + '-list" role="listbox" aria-label="Matching books and chapters" hidden></ul></form>';
  }
  function jumpUpdate(input) {
    var form = input.closest("[data-jump]"), list = form.querySelector(".bb-jump-list");
    var q = input.value, res = idxStatus === "ready" ? parseJump(q) : [];
    form._res = res;
    form._active = res.length && res[0].ok ? 0 : -1;
    if (!normQ(q)) { list.hidden = true; list.innerHTML = ""; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); return; }
    list.innerHTML = res.length ? res.map(function (r, i) {
      return '<li role="option" id="' + list.id + '-' + i + '" class="bb-jump-opt' + (r.ok ? "" : " is-off") + '" data-i="' + i + '"' +
        (r.ok ? "" : ' aria-disabled="true"') + ' aria-selected="' + (i === form._active) + '">' +
        '<span class="bb-jump-ref">' + esc(r.label) + '</span>' + (r.sub ? '<span class="bb-jump-sub">' + esc(r.sub) + '</span>' : "") + '</li>';
    }).join("") : '<li class="bb-jump-none" role="option" aria-disabled="true" aria-selected="false">No book matches “' + esc(q.trim()) + '”</li>';
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    jumpActive(form, form._active);
  }
  function jumpActive(form, i) {
    var input = form.querySelector(".bb-jump-input"), opts2 = form.querySelectorAll(".bb-jump-opt");
    form._active = i;
    opts2.forEach(function (o, k) { o.setAttribute("aria-selected", String(k === i)); o.classList.toggle("is-active", k === i); });
    if (i >= 0 && opts2[i]) { input.setAttribute("aria-activedescendant", opts2[i].id); opts2[i].scrollIntoView({ block: "nearest" }); }
    else input.removeAttribute("aria-activedescendant");
  }
  function jumpGo(form, i) {
    var res = form._res || [];
    var r = res[i >= 0 ? i : 0];
    if (!r || !r.ok) {
      form.classList.remove("is-shake"); void form.offsetWidth; form.classList.add("is-shake");
      return;
    }
    var dlg = form.closest("dialog");
    if (dlg && dlg.open) dlg.close();
    navigate(r.href);
  }
  function navigate(h) {
    if (location.hash === h) { if (opts) show(partsOf(h)); }
    else location.hash = h;
  }
  function partsOf(h) {
    return h.replace(/^#\/?/, "").split("/").filter(Boolean).slice(1).map(function (p) {
      try { return decodeURIComponent(p); } catch (e) { return p; }
    });
  }

  // ---------------------------------------------------------------- plans (generated from the index, never typed)
  var PLAN_DEFS = [
    { id: "gospels-30", name: "The four Gospels in 30 days", days: 30, pick: function (b) { return b.group === "Gospels"; }, fallback: ["matthew", "mark", "luke", "john"] },
    { id: "psalms-30", name: "The Psalms in a month", days: 30, pick: function (b) { return b.id === "psalms"; } },
    { id: "nt-90", name: "The New Testament in 90 days", days: 90, pick: function (b) { return b.nt; } },
    { id: "bible-365", name: "The whole Bible in a year", days: 365, pick: function () { return true; } },
    { id: "book", name: "One book at a time", custom: true }
  ];
  function planDef(id) { return PLAN_DEFS.filter(function (d) { return d.id === id; })[0] || null; }
  function planKey(p) { return p.id + "|" + (p.book || "") + "|" + (p.per || ""); }
  // { name, days: [[{ b, c }]], dayOf: { globalChapterIndex: day }, chapters, minPer, maxPer }
  function planFor(p) {
    var key = planKey(p);
    if (planCache[key]) return planCache[key];
    var def = planDef(p.id);
    if (!def || !books.length) return null;
    var chs = [], days = [], name = def.name;
    if (def.custom) {
      var bk = byId[p.book];
      if (!bk) return null;
      var per = p.per || 1;
      for (var c = 1; c <= bk.chapters; c++) chs.push({ b: bk.i, c: c });
      for (var i = 0; i < chs.length; i += per) days.push(chs.slice(i, i + per));
      name = bk.name + ", " + plural(per, "chapter", "chapters") + " a day";
    } else {
      var picked = books.filter(def.pick);
      if (!picked.length && def.fallback) picked = def.fallback.map(function (id) { return byId[id]; }).filter(Boolean);
      picked.forEach(function (b) { for (var k = 1; k <= b.chapters; k++) chs.push({ b: b.i, c: k }); });
      var n = Math.min(def.days, chs.length);
      for (var d = 0; d < n; d++) days.push(chs.slice(Math.round(d * chs.length / n), Math.round((d + 1) * chs.length / n)));
    }
    if (!days.length) return null;
    var dayOf = {}, minPer = Infinity, maxPer = 0;
    days.forEach(function (list, d) {
      minPer = Math.min(minPer, list.length); maxPer = Math.max(maxPer, list.length);
      list.forEach(function (x) { dayOf[books[x.b].start + x.c - 1] = d; });
    });
    planCache[key] = { def: def, name: name, days: days, dayOf: dayOf, chapters: chs.length, minPer: minPer, maxPer: maxPer };
    return planCache[key];
  }
  function perDayText(plan) {
    return plan.minPer === plan.maxPer ? plural(plan.minPer, "chapter", "chapters") + " a day" : plan.minPer + " or " + plan.maxPer + " chapters a day";
  }
  function planState() {
    var p = st().plan;
    if (!p || idxStatus !== "ready") return null;
    var plan = planFor(p);
    if (!plan) return null;
    var done = {}, doneCount = 0;
    p.done.forEach(function (d) { if (d < plan.days.length) { done[d] = 1; doneCount++; } });
    var next = -1;
    for (var i = 0; i < plan.days.length; i++) if (!done[i]) { next = i; break; }
    var since = daysBetween(p.start, today());
    var sched = Math.max(0, Math.min(plan.days.length - 1, since));
    return {
      p: p, plan: plan, done: done, doneCount: doneCount, next: next, sched: sched, since: since,
      complete: next === -1, behind: next >= 0 && since > next ? Math.min(since, plan.days.length) - next : 0,
      ahead: next > sched && since >= 0
    };
  }
  // Where a plan day's "Read" goes: the saved place if it is inside that day, else the day's first chapter.
  function dayHref(ps, d) {
    var list = ps.plan.days[d], l = st().last;
    if (l && byId[l.book]) {
      var hit = list.filter(function (x) { return books[x.b].id === l.book && x.c === l.chapter; })[0];
      if (hit && !(l.done && hit === list[list.length - 1])) return href(hit.b, hit.c);
    }
    return href(list[0].b, list[0].c);
  }
  function setPlanDay(d, on) {
    var ps = planState();
    if (!ps || d < 0 || d >= ps.plan.days.length) return;
    var list = S.plan.done.filter(function (x) { return x !== d; });
    if (on) {
      list.push(d);
      ps.plan.days[d].forEach(function (x) { setRead(books[x.b].id, x.c, true); });
      dayJustDone = { plan: planKey(ps.p), day: d, date: today() };
    }
    S.plan.done = list.sort(numSort);
    commit();
  }
  // Reaching the end of the last chapter of the day being read finishes that day.
  function planOnFinish(id, c) {
    var ps = planState();
    if (!ps || ps.complete) return;
    var list = ps.plan.days[ps.next], last = list[list.length - 1];
    if (books[last.b].id === id && last.c === c) {
      S.plan.done = S.plan.done.concat([ps.next]).sort(numSort);
      dayJustDone = { plan: planKey(ps.p), day: ps.next, date: today() };
    }
  }
  function startPlan(id, book, per) {
    // A new instance id each time a plan is started, so stopping and restarting the same plan on the same day
    // is a different plan to merge (K), not a mix of the old one's ticks with the new one's.
    var p = { id: id, start: today(), done: [], i: Date.now().toString(36) + Math.random().toString(36).slice(2, 7) };
    if (id === "book") { if (!byId[book]) return; p.book = book; p.per = posInt(per, 10) || 1; }
    else if (!planDef(id)) return;
    st().plan = p;
    dayJustDone = null;
    commit();
  }
  function prayHTML() {
    if (!opts || typeof opts.setTaskDone !== "function") return "";
    if (prayedOn === today()) return '<span class="bb-note is-ok">' + ICON.check + 'Pray marked done</span>';
    return '<button type="button" class="bb-btn" data-act="pray">Mark Pray done</button>';
  }
  function justDone(ps, d) {
    return !!(dayJustDone && dayJustDone.plan === planKey(ps.p) && dayJustDone.day === d && dayJustDone.date === today());
  }

  // ---------------------------------------------------------------- shared pieces
  function wrap(html) {
    return '<div class="bb" data-subj="' + SUBJ + '">' + html + '<p class="bb-sr" role="status" aria-live="polite" data-live></p></div>';
  }
  function crumb(h, label) {
    return '<nav class="bb-crumb" aria-label="Back"><a class="bb-back glass-chip" href="' + h + '">' + ICON.back + '<span>' + esc(label) + '</span></a></nav>';
  }
  function statusHTML(failed) {
    if (failed) {
      return '<div class="bb-page"><header class="bb-head"><h2 class="page-title" tabindex="-1" data-focus>Bible</h2></header>' +
        '<div class="bb-empty glass"><p><strong>The Bible couldn’t load.</strong> Check your connection, then try again.</p>' +
        '<button type="button" class="bb-btn primary" data-act="retry">Try again</button></div></div>';
    }
    return '<div class="bb-page"><header class="bb-head"><h2 class="page-title" tabindex="-1" data-focus>Bible</h2><p class="bb-sub">Loading…</p></header>' +
      '<div class="bb-skel-page"><div class="glass"></div><div class="glass"></div><div class="glass"></div></div></div>';
  }
  function notFoundHTML(title, text, links) {
    return crumb("#bible", "Bible") + '<div class="bb-page narrow"><div class="bb-empty glass">' +
      '<h2 class="bb-empty-title" tabindex="-1" data-focus>' + esc(title) + '</h2>' + (text ? '<p>' + esc(text) + '</p>' : "") +
      '<div class="bb-empty-actions">' + links + '</div>' + jumpHTML("nf") + '</div></div>';
  }

  // ---------------------------------------------------------------- home (#bible)
  function homeHTML() {
    var html = '<div class="bb-page">' +
      '<header class="bb-head"><h2 class="page-title" tabindex="-1" data-focus>Bible</h2>' +
      (idx.translation ? '<p class="bb-sub">' + esc(idx.translation) + '</p>' : "") + '</header>' +
      jumpHTML("home") +
      '<section class="bb-top">' + heroHTML() + '<div class="bb-side">' + progressHTML() + planCardHTML() + '</div></section>' +
      marksHTML() + testamentHTML(false) + testamentHTML(true) + offlineHTML() +
      (idx.source ? '<p class="bb-source">Text: ' + esc(idx.source) + '</p>' : "");
    return html + '</div>';
  }
  function heroHTML() {
    var t = continueTarget();
    if (t) {
      var b = books[t.b], n = readCount(b);
      return '<a class="bb-hero" href="' + href(t.b, t.c) + '">' +
        '<span class="bb-hero-eyebrow">Continue reading</span>' +
        '<span class="bb-hero-title">' + esc(ref(b, t.c)) + '</span>' +
        (t.v ? '<span class="bb-hero-meta">From verse ' + t.v + '</span>' : "") +
        (b.modern ? '<span class="bb-hero-meta">' + esc(b.modern) + ' in modern Bibles</span>' : "") +
        '<span class="bb-hero-meta">' + num(n) + ' of ' + plural(b.chapters, "chapter", "chapters") + ' read in ' + esc(b.name) + '</span>' +
        fill(n / b.chapters) +
        '<span class="bb-hero-cta">Continue' + ICON.next + '</span></a>';
    }
    var first = books[0], nt = books.filter(function (b) { return b.nt; })[0];
    return '<div class="bb-hero is-new"><span class="bb-hero-eyebrow">Begin reading</span>' +
      '<span class="bb-hero-title">' + esc(idx.translation || "The Bible") + '</span>' +
      '<span class="bb-hero-meta">' + plural(books.length, "book", "books") + ' · ' + plural(totalChapters, "chapter", "chapters") + '</span>' +
      '<span class="bb-hero-actions"><a class="bb-hero-cta" href="' + href(0, 1) + '">' + esc(ref(first, 1)) + ICON.next + '</a>' +
      (nt ? '<a class="bb-hero-alt" href="' + href(nt.i, 1) + '">' + esc(ref(nt, 1)) + '</a>' : "") +
      '<a class="bb-hero-alt" href="#bible/plans">Reading plans</a></span></div>';
  }
  function progressHTML() {
    var t = totals(), pct = totalChapters ? Math.floor(t.all / totalChapters * 100) : 0;
    return '<div class="tile bb-prog"><div class="tile-label">Progress</div>' +
      '<div class="bb-prog-num">' + num(t.all) + '<small> of ' + num(totalChapters) + '</small></div>' +
      '<div class="bb-prog-sub">chapters read' + (t.all ? ' · ' + (pct || "<1") + '%' : "") + '</div>' + fill(t.all / (totalChapters || 1)) +
      '<div class="bb-prog-split">' +
      '<div><span class="bb-prog-k">Old Testament</span><span class="bb-prog-v">' + num(t.ot) + '/' + num(t.otTotal) + '</span>' + fill(t.ot / (t.otTotal || 1), "thin") + '</div>' +
      '<div><span class="bb-prog-k">New Testament</span><span class="bb-prog-v">' + num(t.nt) + '/' + num(t.ntTotal) + '</span>' + fill(t.nt / (t.ntTotal || 1), "thin") + '</div>' +
      '</div></div>';
  }
  function planCardHTML() {
    var ps = planState();
    if (!ps) {
      return '<a class="tile bb-plancard is-empty" href="#bible/plans"><div class="tile-label">Reading plans</div>' +
        '<span class="bb-plancard-title">' + ICON.plan + 'Read on a schedule</span>' +
        '<span class="bb-plancard-sub">Gospels, Psalms, New Testament, the whole Bible, or one book</span>' +
        '<span class="bb-link">See plans' + ICON.next + '</span></a>';
    }
    var html = '<div class="tile bb-plancard"><div class="bb-plancard-head"><div class="tile-label">Plan</div><a class="bb-link" href="#bible/plans">Plans' + ICON.next + '</a></div>' +
      '<span class="bb-plancard-name">' + esc(ps.plan.name) + '</span>';
    if (ps.complete) {
      return html + '<span class="bb-plancard-sub">All ' + plural(ps.plan.days.length, "day", "days") + ' done.</span>' + fill(1) + '</div>';
    }
    var d = ps.next, label = d <= ps.sched || ps.since < 0 ? (ps.since < 0 ? "First reading" : d < ps.sched ? "Next reading" : "Today’s reading") : "Next reading";
    html += '<span class="bb-plancard-sub">' + label + ' · Day ' + (d + 1) + ' of ' + ps.plan.days.length + '</span>' +
      '<span class="bb-plancard-title">' + esc(rangeLabel(ps.plan.days[d])) + '</span>' +
      fill(ps.doneCount / ps.plan.days.length) +
      '<div class="bb-plancard-actions"><a class="bb-btn primary" href="' + dayHref(ps, d) + '">Read</a>' +
      '<button type="button" class="bb-btn" data-act="plan-day" data-day="' + d + '" aria-pressed="false">' + ICON.check + 'Mark day ' + (d + 1) + ' done</button></div>';
    var prev = d - 1;
    if (prev >= 0 && justDone(ps, prev)) html += '<div class="bb-plancard-done"><span class="bb-note is-ok">' + ICON.check + 'Day ' + (prev + 1) + ' done</span>' + prayHTML() + '</div>';
    return html + '</div>';
  }
  function marksHTML() {
    var marks = st().marks.filter(function (m) { return byId[m.book] && m.chapter <= byId[m.book].chapters; });
    if (!marks.length) return "";
    var shown = marks.slice(0, 12);
    return '<section class="bb-marks glass" aria-labelledby="bb-marks-h"><h3 class="bb-block-title" id="bb-marks-h">Bookmarks <span class="bb-count">' + marks.length + '</span></h3><ul class="bb-marklist">' +
      shown.map(function (m) {
        var b = byId[m.book], label = ref(b, m.chapter, m.verse), k = markKey(m.book, m.chapter, m.verse);
        return '<li class="bb-markrow"><a class="bb-mark" href="' + href(b.i, m.chapter, m.verse) + '"><span class="bb-mark-ref">' + esc(label) + '</span>' +
          '<span class="bb-mark-text" data-mark="' + esc(k) + '"></span></a>' +
          '<button type="button" class="bb-icon-btn" data-act="unmark" data-key="' + esc(k) + '" aria-label="Remove bookmark ' + esc(label) + '">' + ICON.close + '</button></li>';
      }).join("") + '</ul>' + (marks.length > shown.length ? '<p class="bb-more">and ' + plural(marks.length - shown.length, "more bookmark", "more bookmarks") + '</p>' : "") + '</section>';
  }
  // Bookmark rows show the verse itself, taken from the data file once that book has loaded.
  function fillMarkTexts(root) {
    var els = root.querySelectorAll("[data-mark]");
    var want = {};
    els.forEach(function (el) { want[el.getAttribute("data-mark").split("|")[0]] = 1; });
    Object.keys(want).forEach(function (id) {
      loadBook(id).then(function (data) {
        els.forEach(function (el) {
          var k = el.getAttribute("data-mark").split("|");
          if (k[0] !== id || !el.isConnected) return;
          var ch = chapterOf(data, +k[1]), t = ch && Array.isArray(ch.verses) ? ch.verses[+k[2] - 1] : "";
          el.textContent = str(t) ? t : "";
        });
      }, function () {});
    });
  }
  function testamentHTML(nt) {
    var list = books.filter(function (b) { return b.nt === nt; });
    if (!list.length) return "";
    var groups = [], byGroup = {};
    list.forEach(function (b) {
      if (!byGroup[b.group]) { byGroup[b.group] = []; groups.push(b.group); }
      byGroup[b.group].push(b);
    });
    var read = list.reduce(function (n, b) { return n + readCount(b); }, 0), total = list.reduce(function (n, b) { return n + b.chapters; }, 0);
    return '<h3 class="bb-section"><span>' + (nt ? "New Testament" : "Old Testament") + '</span><span class="bb-section-meta">' + num(read) + '/' + num(total) + '</span></h3>' +
      '<div class="bb-groups">' + groups.map(function (g) {
        return '<section class="bb-group glass" aria-label="' + esc(g) + '"><h4 class="bb-group-title">' + esc(g) + '</h4><div class="bb-books">' +
          byGroup[g].map(bookRowHTML).join("") + '</div></section>';
      }).join("") + '</div>';
  }
  function bookRowHTML(b) {
    var n = readCount(b), done = n === b.chapters;
    var aria = b.name + (b.modern ? ", " + b.modern + " in modern Bibles" : "") + ", " + n + " of " + plural(b.chapters, "chapter", "chapters") + " read";
    return '<button type="button" class="bb-book' + (done ? " is-done" : n ? " is-going" : "") + '" data-act="book" data-book="' + b.id + '" aria-label="' + esc(aria) + '">' +
      '<span class="bb-book-name">' + esc(b.name) + '</span>' +
      (b.modern ? '<span class="bb-book-modern">' + esc(b.modern) + ' in modern Bibles</span>' : "") +
      '<span class="bb-book-foot">' + fill(n / b.chapters, "thin") +
      '<span class="bb-book-count">' + (done ? ICON.check : "") + n + '/' + b.chapters + '</span></span></button>';
  }

  // ---------------------------------------------------------------- offline download
  function offlineHTML() {
    return '<section class="bb-offline glass" data-offline aria-labelledby="bb-off-h">' +
      '<div class="bb-offline-icon" aria-hidden="true">' + ICON.download + '</div>' +
      '<div class="bb-offline-text"><h3 class="bb-block-title" id="bb-off-h">Offline reading</h3><p data-offline-status></p>' +
      '<div class="bb-offline-bar" data-offline-bar hidden>' + fill(0) + '</div></div>' +
      '<button type="button" class="bb-btn" data-act="download" data-offline-btn>Download</button></section>';
  }
  function paintOffline() {
    if (!opts) return;
    var box = opts.view.querySelector("[data-offline]");
    if (!box) return;
    var status = box.querySelector("[data-offline-status]"), btn = box.querySelector("[data-offline-btn]");
    var barWrap = box.querySelector("[data-offline-bar]"), bar = barWrap.querySelector("[data-fill]");
    var n = books.length, msg, label = "Download", busy = false, hideBtn = false;
    switch (dl.state) {
      case "running":
        msg = "Downloading… " + dl.done + " of " + n + " books"; label = "Downloading…"; busy = true; break;
      case "verifying":
        msg = "Saving on this device…"; label = "Saving…"; busy = true; break;
      case "done":
        msg = "Downloaded. All " + n + " books are saved on this device."; hideBtn = true; break;
      case "partial":
        msg = (dl.indexMissing ? "The list of books didn’t save" : plural(dl.failed, "book", "books") + " didn’t download") + ". Check your connection and try again."; label = "Try again"; break;
      case "nostore":
        msg = "Every book loaded, but this browser isn’t keeping an offline copy here."; label = "Try again"; break;
      default:
        msg = "Download the whole Bible (" + n + " books) so it opens without a connection.";
    }
    status.textContent = msg;
    btn.textContent = label;
    btn.disabled = busy;
    btn.hidden = hideBtn;
    box.classList.toggle("is-done", dl.state === "done");
    barWrap.hidden = !(dl.state === "running" || dl.state === "verifying");
    if (bar) bar.style.transform = "scaleX(" + (dl.total ? clamp01(dl.done / dl.total) : 0).toFixed(4) + ")";
  }
  function bookURL(id) { return new URL(DATA + id + ".json", location.href).href; }
  // How many book files the service worker holds (-1 when this browser has no Cache Storage). The reader
  // can't open offline without the book list (index.json), so without it nothing counts as saved.
  function countCached() {
    if (!window.caches || typeof caches.match !== "function") return Promise.resolve(-1);
    function has(url) { return caches.match(url, { ignoreSearch: true }).then(function (r) { return !!r; }, function () { return false; }); }
    return has(bookURL("index")).then(function (index) {
      dl.indexMissing = !index;
      if (!index) return 0;
      return Promise.all(books.map(function (b) { return has(bookURL(b.id)); }))
        .then(function (list) { return list.filter(Boolean).length; });
    }).then(null, function () { return -1; });
  }
  function checkOffline() {
    if (dl.state !== "idle" || !books.length) { paintOffline(); return; }
    paintOffline();
    countCached().then(function (n) { if (dl.state === "idle" && n === books.length && !dl.indexMissing) { dl.state = "done"; paintOffline(); } });
  }
  function download() {
    if (dl.state === "running" || dl.state === "verifying" || !books.length) return;
    var ids = books.map(function (b) { return b.id; });
    dl = { state: "running", done: 0, total: ids.length, failed: 0 };
    paintOffline();
    function fetchAll(list, parallel, onEach) {
      var next = 0, active = 0, left = list.length, missed = [];
      return new Promise(function (resolve) {
        if (!left) { resolve(missed); return; }
        function pump() {
          while (active < parallel && next < list.length) {
            (function (id) {
              active++;
              fetch(DATA + id + ".json")
                .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
                .then(function () { if (onEach) onEach(); }, function () { missed.push(id); })
                .then(function () { active--; if (--left === 0) resolve(missed); else pump(); });
            })(list[next++]);
          }
        }
        pump();
      });
    }
    function tick() { dl.done++; paintOffline(); }
    // The book list first (the reader needs it to open offline; it isn't counted as a book), then the books,
    // with one quiet retry, two at a time, for any that failed on the first pass.
    fetchAll(["index"], 1, null).then(function (indexMissed) {
      return fetchAll(ids, DOWNLOAD_PARALLEL, tick).then(function (missed) {
        return Promise.all([fetchAll(missed, 2, tick), fetchAll(indexMissed, 1, null)])
          .then(function (r) { return r[0].concat(r[1]); });
      });
    }).then(function (missed) {
      dl.indexMissing = missed.indexOf("index") !== -1;
      dl.failed = missed.filter(function (id) { return id !== "index"; }).length;
      if (dl.failed || dl.indexMissing) { dl.state = "partial"; paintOffline(); return; }
      dl.state = "verifying";
      paintOffline();
      // The service worker writes its copy just after answering, so look twice before deciding.
      var tries = 0;
      (function verify() {
        countCached().then(function (n) {
          if (n === books.length && !dl.indexMissing) { dl.state = "done"; paintOffline(); announce("The whole Bible is saved on this device."); return; }
          if (++tries < 4 && n >= 0) { setTimeout(verify, 700); return; }
          dl.state = n < 0 || !(navigator.serviceWorker && navigator.serviceWorker.controller) ? "nostore" : "partial";
          if (dl.state === "partial") dl.failed = books.length - Math.max(0, n);
          paintOffline();
        });
      })();
    });
  }

  // ---------------------------------------------------------------- plans page (#bible/plans)
  function plansHTML() {
    var ps = planState();
    var html = crumb("#bible", "Bible") + '<div class="bb-page narrow"><header class="bb-head">' +
      '<h2 class="page-title" tabindex="-1" data-focus>Reading plans</h2>' +
      '<p class="bb-sub">One plan at a time. Tick off each day as you read.</p></header>';
    if (ps) html += activePlanHTML(ps);
    html += '<h3 class="bb-section"><span>' + (ps ? "Other plans" : "Choose a plan") + '</span></h3><div class="bb-plans">' +
      PLAN_DEFS.map(function (def) { return planOptionHTML(def, ps); }).join("") + '</div>';
    return html + '</div>';
  }
  function dayRowHTML(ps, d) {
    var done = !!ps.done[d], label = rangeLabel(ps.plan.days[d]);
    return '<li class="bb-day' + (done ? " is-done" : "") + (d === ps.next ? " is-next" : "") + '">' +
      '<button type="button" class="bb-tick" data-act="plan-day" data-day="' + d + '" aria-pressed="' + done + '" aria-label="Day ' + (d + 1) + ' done: ' + esc(label) + '">' + ICON.check + '</button>' +
      '<a class="bb-day-main" href="' + dayHref(ps, d) + '"><span class="bb-day-when">Day ' + (d + 1) + ' · ' + esc(fmtDay(addDays(ps.p.start, d))) + '</span>' +
      '<span class="bb-day-ref">' + esc(label) + '</span></a></li>';
  }
  function activePlanHTML(ps) {
    var total = ps.plan.days.length;
    var html = '<section class="bb-plan glass-thick" aria-labelledby="bb-plan-name">' +
      '<div class="bb-plan-eyebrow">Current plan</div><h3 class="bb-plan-name" id="bb-plan-name">' + esc(ps.plan.name) + '</h3>' +
      '<div class="bb-plan-meta">' + (ps.since < 0 ? "Starts " : "Started ") + esc(fmtDay(ps.p.start)) + ' · ' + num(ps.doneCount) + ' of ' + plural(total, "day", "days") + ' done</div>' +
      fill(ps.doneCount / total);
    var prev = ps.complete ? total - 1 : ps.next - 1;
    var finished = prev >= 0 && justDone(ps, prev) ? '<div class="bb-plan-justdone"><span class="bb-note is-ok">' + ICON.check + 'Day ' + (prev + 1) + ' done</span>' + prayHTML() + '</div>' : "";
    if (ps.complete) {
      html += finished + '<p class="bb-plan-complete">' + ICON.check + 'Every day of this plan is done.</p>';
    } else {
      var d = ps.next, list = ps.plan.days[d];
      var label = ps.since < 0 ? "First reading" : d === ps.sched ? "Today’s reading" : "Next reading";
      html += finished + '<div class="bb-today"><div class="bb-today-label">' + label + ' · Day ' + (d + 1) + '</div>' +
        '<div class="bb-today-ref">' + esc(rangeLabel(list)) + '</div>' +
        '<div class="bb-chs">' + list.map(function (x) {
          var b = books[x.b], r = isRead(b.id, x.c);
          return '<a class="bb-ch' + (r ? " is-read" : "") + '" href="' + href(x.b, x.c) + '">' + (r ? ICON.check : "") + esc(ref(b, x.c)) + (r ? '<span class="bb-sr"> (read)</span>' : "") + '</a>';
        }).join("") + '</div>' +
        '<div class="bb-today-actions"><a class="bb-btn primary" href="' + dayHref(ps, d) + '">Read</a>' +
        '<button type="button" class="bb-btn" data-act="plan-day" data-day="' + d + '" aria-pressed="false">' + ICON.check + 'Mark day ' + (d + 1) + ' done</button></div></div>';
      if (ps.behind > 0) {
        html += '<div class="bb-behind"><p>Day ' + (d + 1) + ' was set for ' + esc(fmtDay(addDays(ps.p.start, d))) + '. You can carry on from there, or move the schedule so day ' + (d + 1) + ' is today.</p>' +
          '<button type="button" class="bb-btn" data-act="plan-shift">Move the schedule</button></div>';
      } else if (ps.ahead) {
        html += '<p class="bb-ahead">' + ICON.check + 'Ahead of schedule: day ' + (d + 1) + ' is set for ' + esc(fmtDay(addDays(ps.p.start, d))) + '.</p>';
      }
      var upcoming = [];
      for (var k = d + 1; k < total && upcoming.length < 5; k++) if (!ps.done[k]) upcoming.push(k);
      if (upcoming.length) html += '<h4 class="bb-plan-sub">Coming up</h4><ol class="bb-days">' + upcoming.map(function (k) { return dayRowHTML(ps, k); }).join("") + '</ol>';
    }
    html += '<details class="bb-alldays" data-alldays><summary>All ' + plural(total, "day", "days") + '</summary><ol class="bb-days" data-alldays-list></ol></details>' +
      '<div class="bb-plan-foot"><button type="button" class="bb-btn' + (armed === "stop" ? " is-armed" : "") + '" data-act="plan-stop">' +
      (armed === "stop" ? "Tap again to stop this plan" : "Stop plan") + '</button></div></section>';
    return html;
  }
  function planOptionHTML(def, ps) {
    var activeHere = ps && ps.p.id === def.id && !def.custom;
    var btn = function (extra) {
      if (activeHere) return '<span class="bb-note is-ok">' + ICON.check + 'Current plan</span>';
      var sw = ps && armed === "switch:" + def.id;
      return '<button type="button" class="bb-btn primary' + (sw ? " is-armed" : "") + '" data-act="plan-start" data-plan="' + def.id + '"' + (extra || "") + '>' +
        (sw ? "Tap again to replace your current plan" : ps ? "Switch to this plan" : "Start") + '</button>';
    };
    if (def.custom) {
      var l = st().last, sel = (l && byId[l.book]) ? l.book : (books.filter(function (b) { return b.nt; })[0] || books[0]).id;
      var per = 1, plan = planFor({ id: "book", book: sel, per: per });
      return '<article class="bb-planopt glass" data-custom-plan><h4 class="bb-planopt-name">' + esc(def.name) + '</h4>' +
        '<div class="bb-planopt-form"><label class="bb-field"><span>Book</span><select data-plan-book>' +
        [false, true].map(function (nt) {
          return '<optgroup label="' + (nt ? "New Testament" : "Old Testament") + '">' + books.filter(function (b) { return b.nt === nt; }).map(function (b) {
            return '<option value="' + b.id + '"' + (b.id === sel ? " selected" : "") + '>' + esc(b.name) + '</option>';
          }).join("") + '</optgroup>';
        }).join("") + '</select></label>' +
        '<label class="bb-field"><span>Each day</span><select data-plan-per>' + [1, 2, 3, 4, 5].map(function (n) {
          return '<option value="' + n + '"' + (n === per ? " selected" : "") + '>' + plural(n, "chapter", "chapters") + '</option>';
        }).join("") + '</select></label></div>' +
        '<p class="bb-planopt-meta" data-custom-meta>' + customMeta(plan) + '</p>' + btn() + '</article>';
    }
    var p = planFor({ id: def.id });
    if (!p) return "";
    return '<article class="bb-planopt glass' + (activeHere ? " is-current" : "") + '"><h4 class="bb-planopt-name">' + esc(def.name) + '</h4>' +
      '<p class="bb-planopt-meta">' + plural(p.chapters, "chapter", "chapters") + ' · ' + plural(p.days.length, "day", "days") + ' · ' + perDayText(p) + '</p>' + btn() + '</article>';
  }
  function customMeta(plan) {
    return plan ? plural(plan.chapters, "chapter", "chapters") + ' · ' + plural(plan.days.length, "day", "days") : "";
  }

  // ---------------------------------------------------------------- reader (#bible/<book>/<chapter>[/<verse>])
  function readerShellHTML(b, c) {
    var single = b.chapters === 1, s = st();
    var toolbar = '<div class="bb-tools" role="toolbar" aria-label="Reading controls">' +
      '<button type="button" class="bb-pick glass-chip" data-act="pick-book" aria-haspopup="dialog"><span class="bb-sr">Book: </span><span class="bb-pick-label">' + esc(b.name) + '</span>' + ICON.down + '</button>' +
      (single ? "" : '<button type="button" class="bb-pick glass-chip" data-act="pick-chapter" aria-haspopup="dialog"><span class="bb-pick-label">' + (isPsalms(b) ? "Psalm " : "Chapter ") + c + '</span>' + ICON.down + '</button>') +
      '<span class="bb-tools-gap"></span>' +
      '<span class="bb-seg glass-chip">' +
      '<button type="button" class="bb-seg-btn" data-act="size-down" aria-label="Smaller text"' + (s.prefs.size <= 0 ? " disabled" : "") + '><span class="bb-a-sm" aria-hidden="true">A</span></button>' +
      '<button type="button" class="bb-seg-btn" data-act="size-up" aria-label="Larger text"' + (s.prefs.size >= SIZES.length - 1 ? " disabled" : "") + '><span class="bb-a-lg" aria-hidden="true">A</span></button>' +
      '<button type="button" class="bb-seg-btn bb-nums-btn" data-act="nums" aria-pressed="' + s.prefs.numbers + '" aria-label="Verse numbers"><span aria-hidden="true">1²</span></button></span>' +
      '</div>';
    var head = '<header class="bb-chead"><h2 class="bb-ctitle" tabindex="-1" data-focus>' +
      (single ? "" : '<span class="bb-ceyebrow">' + esc(b.name) + '</span>') +
      '<span class="bb-cname">' + esc(single ? b.name : (isPsalms(b) ? "Psalm " : "Chapter ") + c) + '</span></h2>' +
      '<div class="bb-cmeta">' + (b.modern ? '<span>' + esc(b.modern) + ' in modern Bibles</span>' : "") +
      '<span class="bb-chip is-read" data-readchip hidden>' + ICON.check + 'Read</span></div></header>';
    return crumb("#bible", "Bible") + '<div class="bb-page narrow">' + toolbar +
      '<article class="bb-reader glass-thick" style="--bb-size:' + SIZES[s.prefs.size] + 'rem" aria-busy="true">' + head +
      '<div class="bb-body" data-body><div class="bb-skel" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div>' +
      '<p class="bb-sr">Loading the chapter…</p></div></article></div>';
  }
  function paragraphs(text) {
    return String(text).split(/\n+/).filter(str).map(function (p) { return '<p>' + esc(p.trim()) + '</p>'; }).join("");
  }
  function chapterBodyHTML(b, data, ch) {
    var c = ch.n, s = st(), html = "";
    var heads = isObj(ch.headings) ? ch.headings : {};
    if (c === 1 && str(data.prologue)) {
      var plabel = b.id === "lamentations" ? "Preface" : "Prologue";
      html += '<section class="bb-prologue" aria-label="' + plabel + '"><h3 class="bb-heading">' + plabel + '</h3>' + paragraphs(data.prologue) + '</section>';
    }
    if (str(ch.title)) html += '<p class="bb-ptitle">' + esc(ch.title) + '</p>';
    html += '<div class="bb-text' + (s.prefs.numbers ? "" : " no-nums") + '" data-text>';
    var first = true;
    (Array.isArray(ch.verses) ? ch.verses : []).forEach(function (t, i) {
      var v = i + 1;
      if (str(heads[v])) html += '<h3 class="bb-heading">' + esc(heads[v]) + '</h3>';
      if (!str(t)) return;
      var marked = isMarked(b.id, c, v);
      html += '<p class="bb-v' + (marked ? " is-marked" : "") + '" id="bb-v' + v + '" data-v="' + v + '">' +
        '<button type="button" class="bb-n" data-act="verse" tabindex="' + (first ? 0 : -1) + '" aria-expanded="false" aria-label="Verse ' + v + (marked ? ', bookmarked' : '') + '">' + v + '</button>' +
        esc(t) + '</p>';
      first = false;
    });
    html += '</div><div class="bb-endmark" data-endmark aria-hidden="true"></div>' +
      '<div class="bb-end"><button type="button" class="bb-btn bb-readbtn" data-act="toggle-read" aria-pressed="false"></button>' +
      '<div class="bb-plannote" data-plannote></div></div>';
    return html;
  }
  function pagerHTML(b, c) {
    var p = prevOf(b.i, c), n = nextOf(b.i, c);
    return '<nav class="bb-pager" aria-label="Chapters">' +
      (p ? '<a class="bb-pg glass-chip" href="' + href(p.b, p.c) + '" rel="prev"><span class="bb-pg-dir">' + ICON.back + 'Previous</span><span class="bb-pg-title">' + esc(ref(books[p.b], p.c)) + '</span></a>' : '<span></span>') +
      (n ? '<a class="bb-pg next glass-chip" href="' + href(n.b, n.c) + '" rel="next"><span class="bb-pg-dir">Next' + ICON.next + '</span><span class="bb-pg-title">' + esc(ref(books[n.b], n.c)) + '</span></a>'
        : '<a class="bb-pg next glass-chip" href="#bible"><span class="bb-pg-dir">End of the Bible</span><span class="bb-pg-title">All books</span></a>') +
      '</nav>';
  }
  function renderReader(r, seq, fresh) {
    var root = opts.view, b = byId[r.book];
    if (!b) {
      root.innerHTML = wrap(notFoundHTML("That book isn’t here", "There’s no book called “" + r.book + "” in this Bible.",
        '<a class="bb-btn primary" href="#bible">All books</a><a class="bb-btn" href="' + href(0, 1) + '">' + esc(ref(books[0], 1)) + '</a>'));
      afterPage(fresh, false);
      return;
    }
    var c = r.chapter || resumeChapter(b);
    if (!r.chapterOk || c < 1 || c > b.chapters) {
      root.innerHTML = wrap(notFoundHTML(b.name + " has " + plural(b.chapters, "chapter", "chapters"),
        r.rawChapter ? "There’s no chapter “" + r.rawChapter + "”." : "",
        '<a class="bb-btn primary" href="' + href(b.i, 1) + '">' + esc(ref(b, 1)) + '</a>' +
        (b.chapters > 1 ? '<a class="bb-btn" href="' + href(b.i, b.chapters) + '">' + esc(ref(b, b.chapters)) + '</a>' : "") +
        '<a class="bb-btn" href="#bible">All books</a>'));
      afterPage(fresh, false);
      return;
    }
    root.innerHTML = wrap(readerShellHTML(b, c));
    var title = root.querySelector("[data-focus]");
    if (fresh && title) { try { title.focus({ preventScroll: true }); } catch (e) {} }
    if (fresh && !reduced()) root.querySelector(".bb-reader").classList.add("bb-fade-in");
    if (bookData[b.id]) mountReader(b, c, bookData[b.id], r.verse, fresh);
    else {
      if (fresh) window.scrollTo(0, 0);
      loadBook(b.id).then(function (data) {
        // Only if this is still the route on screen: leaving #bible or opening another chapter meanwhile
        // bumps renderSeq, and the reader must not save a place or scroll a page the user has left.
        if (seq === renderSeq && cur === r && visible()) mountReader(b, c, data, r.verse, true);
      }, function () {
        if (seq !== renderSeq) return;
        var body = root.querySelector("[data-body]");
        if (body) body.innerHTML = '<div class="bb-error"><p><strong>This chapter couldn’t load.</strong> Check your connection, then try again.</p>' +
          '<button type="button" class="bb-btn primary" data-act="retry">Try again</button></div>';
        var art = root.querySelector(".bb-reader");
        if (art) art.removeAttribute("aria-busy");
      });
    }
  }
  function mountReader(b, c, data, verse, restore) {
    var root = opts.view, art = root.querySelector(".bb-reader"), body = root.querySelector("[data-body]");
    var ch = chapterOf(data, c);
    if (!art || !body) return;
    if (!ch || !Array.isArray(ch.verses)) {
      body.innerHTML = '<div class="bb-error"><p><strong>This chapter is missing from the data.</strong></p><a class="bb-btn primary" href="#bible">All books</a></div>';
      art.removeAttribute("aria-busy");
      return;
    }
    body.innerHTML = chapterBodyHTML(b, data, ch);
    art.removeAttribute("aria-busy");
    art.insertAdjacentHTML("afterend", pagerHTML(b, c));
    var p = prevOf(b.i, c), n = nextOf(b.i, c);
    R = {
      b: b.i, id: b.id, c: c, art: art, text: body.querySelector("[data-text]"),
      verses: Array.prototype.slice.call(body.querySelectorAll(".bb-v")),
      prevHref: p ? href(p.b, p.c) : "", nextHref: n ? href(n.b, n.c) : "",
      openedAt: Date.now(), ended: false, endVisible: false, endSince: 0, endTimer: 0, io: null,
      topV: 0, open: null, draggedAt: 0, flashTimer: 0
    };
    // Where to put the reader: a verse asked for in the link, else the saved place in this chapter.
    var s = st(), l = s.last, target = 0, flash = false;
    if (verse) { target = verse; flash = true; }
    else if (l && l.book === b.id && l.chapter === c && l.verse > 1) target = l.verse;
    if (!(l && l.book === b.id && l.chapter === c)) { s.last = { book: b.id, chapter: c, verse: target || firstVerse() }; }
    else if (verse) { s.last = { book: b.id, chapter: c, verse: verse }; if (l.done) s.last.done = true; }
    commit();
    readerChrome();
    if (restore) {
      if (target) scrollToVerse(target, flash);
      else window.scrollTo(0, 0);
    }
    R.topV = topVerse();
    watchEnd();
    attachSwipe(art);
    // Lazy-load the next book a little early when this is the last chapter of its book.
    if (n && n.b !== b.i && !bookData[books[n.b].id]) setTimeout(function () { loadBook(books[n.b].id).catch(function () {}); }, 1500);
  }
  function firstVerse() { return R && R.verses.length ? +R.verses[0].getAttribute("data-v") : 1; }
  function verseEl(v) {
    if (!R) return null;
    for (var i = 0; i < R.verses.length; i++) if (+R.verses[i].getAttribute("data-v") >= v) return R.verses[i];
    return R.verses[R.verses.length - 1] || null;
  }
  function scrollToVerse(v, flash) {
    var el = verseEl(v);
    if (!el) return;
    if (+el.getAttribute("data-v") <= firstVerse() && !flash) { window.scrollTo(0, 0); return; }
    var prev = el.previousElementSibling;
    var target = prev && prev.classList.contains("bb-heading") ? prev : el;
    target.scrollIntoView({ block: "start", behavior: "auto" });
    window.scrollBy(0, -10);
    if (flash) {
      clearTimeout(R.flashTimer);
      el.classList.remove("is-flash"); void el.offsetWidth; el.classList.add("is-flash");
      R.flashTimer = setTimeout(function () { el.classList.remove("is-flash"); }, 2600);
      announce("Verse " + el.getAttribute("data-v"));
    }
  }
  // The verse at the top of the reading area (just below the floating chrome).
  function topVerse() {
    if (!R || !R.verses.length) return 0;
    var line = chromeTop() + 12, lo = 0, hi = R.verses.length - 1, ans = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (R.verses[mid].getBoundingClientRect().top <= line) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return +R.verses[ans].getAttribute("data-v");
  }
  // Save the verse now at the top, if it changed. Stored on the device at once (one small synchronous write), so
  // closing the tab or handing over to another keeps the latest place; AppState sends it to the server later.
  function capturePos() {
    if (!R || !visible() || !R.art.isConnected) return;
    var v = topVerse();
    if (!v || v === R.topV) return;
    R.topV = v;
    var l = st().last;
    S.last = { book: R.id, chapter: R.c, verse: v };
    if (R.ended || (l && l.book === R.id && l.chapter === R.c && l.done)) S.last.done = true;
    commit();
  }
  function onScroll() {
    if (!R || scrollTicking) return;
    scrollTicking = true;
    requestAnimationFrame(function () { scrollTicking = false; capturePos(); });
  }
  // Leaving (page hidden, tab closed, reader closed): do not wait for the next frame, which may never come.
  function flushPos() { capturePos(); if (posTimer) commit(); }
  // Reaching the end of a chapter marks it read, once the end has stayed on screen for a moment.
  function watchEnd() {
    var mark = R.art.querySelector("[data-endmark]");
    if (!mark || !("IntersectionObserver" in window)) return;
    R.io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!R) return;
        R.endVisible = e.isIntersecting;
        if (e.isIntersecting) { R.endSince = Date.now(); checkEnd(); }
      });
    }, { rootMargin: "0px 0px -12% 0px" });
    R.io.observe(mark);
  }
  function checkEnd() {
    if (!R || R.ended || !R.endVisible) return;
    var now = Date.now(), wait = Math.max(R.openedAt + READ_AFTER_MS - now, R.endSince + END_DWELL_MS - now);
    clearTimeout(R.endTimer);
    if (document.visibilityState !== "visible" || !visible()) return;   // picked up again when the page is shown
    if (wait > 0) { R.endTimer = setTimeout(checkEnd, wait + 20); return; }
    R.ended = true;
    finishChapter(R.id, R.c, true);
  }
  function finishChapter(id, c, byScrolling) {
    var s = st(), b = byId[id];
    var before = planState();
    setRead(id, c, true);
    if (id === "psalms") s.ps = c;
    planOnFinish(id, c);
    if (R && R.id === id && R.c === c) {
      s.last = { book: id, chapter: c, verse: R.topV || firstVerse(), done: true };
    }
    commit();
    readerChrome();
    var after = planState();
    if (before && after && after.doneCount > before.doneCount) announce("Plan day " + (before.next + 1) + " done");
    else if (byScrolling && b) announce(ref(b, c) + " marked read");
  }
  function readerChrome() {
    if (!R || !R.art.isConnected) return;
    var read = isRead(R.id, R.c);
    var btn = R.art.querySelector("[data-act=toggle-read]");
    if (btn) {
      btn.setAttribute("aria-pressed", String(read));
      btn.classList.toggle("is-on", read);
      btn.innerHTML = read ? ICON.check + 'Read' + '<span class="bb-sr"> (press to mark unread)</span>' : 'Mark as read';
    }
    var chip = R.art.querySelector("[data-readchip]");
    if (chip) chip.hidden = !read;
    var note = R.art.querySelector("[data-plannote]");
    if (note) note.innerHTML = readerPlanNoteHTML();
    R.verses.forEach(function (p) {
      var v = +p.getAttribute("data-v"), on = isMarked(R.id, R.c, v);
      p.classList.toggle("is-marked", on);
      var n = p.querySelector(".bb-n");
      if (n) n.setAttribute("aria-label", "Verse " + v + (on ? ", bookmarked" : ""));
    });
    var prefs = st().prefs, text = R.text;
    if (text) text.classList.toggle("no-nums", !prefs.numbers);
    R.art.style.setProperty("--bb-size", SIZES[prefs.size] + "rem");
    var tools = opts.view.querySelector(".bb-tools");
    if (tools) {
      tools.querySelector("[data-act=size-down]").disabled = prefs.size <= 0;
      tools.querySelector("[data-act=size-up]").disabled = prefs.size >= SIZES.length - 1;
      tools.querySelector("[data-act=nums]").setAttribute("aria-pressed", String(prefs.numbers));
    }
  }
  function readerPlanNoteHTML() {
    var ps = planState();
    if (!ps || !R) return "";
    var d = ps.plan.dayOf[books[R.b].start + R.c - 1];
    if (d === undefined) return "";
    var list = ps.plan.days[d], label = rangeLabel(list), total = ps.plan.days.length;
    if (ps.done[d]) {
      return '<div class="bb-pn is-done"><span class="bb-pn-text"><strong>' + ICON.check + 'Plan day ' + (d + 1) + ' done</strong><span>' + esc(label) + '</span></span>' +
        '<span class="bb-pn-actions">' + (justDone(ps, d) ? prayHTML() : "") + '<a class="bb-link" href="#bible/plans">Plan' + ICON.next + '</a></span></div>';
    }
    if (d !== ps.next) return "";
    var n = list.filter(function (x) { return isRead(books[x.b].id, x.c); }).length;
    return '<div class="bb-pn"><span class="bb-pn-text"><strong>Plan day ' + (d + 1) + ' of ' + total + '</strong><span>' + esc(label) +
      (list.length > 1 ? ' · ' + n + ' of ' + list.length + ' read' : "") + '</span></span>' +
      '<span class="bb-pn-actions"><a class="bb-link" href="#bible/plans">Plan' + ICON.next + '</a></span></div>';
  }
  function teardownReader() {
    if (!R) return;
    flushPos();
    if (R.io) R.io.disconnect();
    clearTimeout(R.endTimer);
    clearTimeout(R.flashTimer);
    R = null;
  }

  // ---------------------------------------------------------------- verse actions (tap a verse)
  function toggleVerse(p) {
    if (R && R.open && R.open.p === p) { closeVerse(true); return; }
    openVerse(p);
  }
  function openVerse(p) {
    closeVerse(false);
    var v = +p.getAttribute("data-v"), b = books[R.b], marked = isMarked(R.id, R.c, v);
    var bar = document.createElement("div");
    bar.className = "bb-vbar";
    bar.id = "bb-vbar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", ref(b, R.c, v));
    bar.innerHTML = '<span class="bb-vbar-ref" aria-hidden="true">' + esc(ref(b, R.c, v)) + '</span>' +
      '<button type="button" class="bb-vbtn" data-act="v-mark" aria-pressed="' + marked + '">' + (marked ? ICON.marked + "Bookmarked" : ICON.mark + "Bookmark") + '</button>' +
      '<button type="button" class="bb-vbtn" data-act="v-copy">' + ICON.copy + 'Copy</button>' +
      '<button type="button" class="bb-vbtn" data-act="v-link">' + ICON.link + 'Copy link</button>' +
      (navigator.share ? '<button type="button" class="bb-vbtn" data-act="v-share">' + ICON.share + 'Share</button>' : "") +
      '<button type="button" class="bb-vbtn bb-vclose" data-act="v-close" aria-label="Close">' + ICON.close + '</button>';
    if (window.Vault) {
      const button = window.Vault.captureButton({subject:"Scripture",source:ref(b,R.c,v),href:href(R.b,R.c,v)},p);
      button.className="bb-vbtn";
      bar.insertBefore(button,bar.querySelector(".bb-vclose"));
    }
    p.insertAdjacentElement("afterend", bar);
    p.classList.add("is-active");
    var n = p.querySelector(".bb-n");
    if (n) { n.setAttribute("aria-expanded", "true"); n.setAttribute("aria-controls", "bb-vbar"); rove(n); }
    R.open = { p: p, v: v, bar: bar };
    try { bar.querySelector(".bb-vbtn").focus({ preventScroll: true }); } catch (e) {}
    var r = bar.getBoundingClientRect(), bottom = window.innerHeight - 96;
    if (r.bottom > bottom) window.scrollBy({ top: r.bottom - bottom, behavior: reduced() ? "auto" : "smooth" });
  }
  function closeVerse(refocus) {
    if (!R || !R.open) return;
    var o = R.open;
    R.open = null;
    o.bar.remove();
    o.p.classList.remove("is-active");
    var n = o.p.querySelector(".bb-n");
    if (n) { n.setAttribute("aria-expanded", "false"); n.removeAttribute("aria-controls"); if (refocus) { try { n.focus({ preventScroll: true }); } catch (e) {} } }
  }
  function verseText(v) {
    var data = bookData[R.id], ch = data && chapterOf(data, R.c);
    return ch && Array.isArray(ch.verses) ? String(ch.verses[v - 1] || "") : "";
  }
  function verseLink(v) { return location.href.split("#")[0] + href(R.b, R.c, v); }
  function copyText(text) {
    function legacy() {
      var active = document.activeElement, ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.top = "0"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) {}
      ta.remove();
      if (active && active.focus) { try { active.focus({ preventScroll: true }); } catch (e) {} }
      return ok ? Promise.resolve() : Promise.reject(new Error("copy failed"));
    }
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(legacy);
    return legacy();
  }
  function flashLabel(btn, html, ms) {
    var was = btn.innerHTML;
    btn.innerHTML = html;
    btn.classList.add("is-done");
    setTimeout(function () { if (btn.isConnected) { btn.innerHTML = was; btn.classList.remove("is-done"); } }, ms || 1600);
  }
  function verseAction(act, btn) {
    if (!R || !R.open) return;
    var v = R.open.v, b = books[R.b], label = ref(b, R.c, v);
    if (act === "v-mark") {
      var on = toggleMark(R.id, R.c, v);
      if (on === null) {
        flashLabel(btn, "Limit reached");
        announce("You have " + MAX_MARKS + " bookmarks, the most there can be. Remove one to add another.");
        return;
      }
      btn.setAttribute("aria-pressed", String(on));
      btn.innerHTML = on ? ICON.marked + "Bookmarked" : ICON.mark + "Bookmark";
      readerChrome();
      announce(on ? "Bookmarked " + label : "Bookmark removed");
    } else if (act === "v-copy") {
      copyText(verseText(v) + "\n— " + label + ", Douay-Rheims").then(function () {
        flashLabel(btn, ICON.check + "Copied"); announce("Copied " + label);
      }, function () { flashLabel(btn, "Couldn’t copy"); });
    } else if (act === "v-link") {
      copyText(verseLink(v)).then(function () {
        flashLabel(btn, ICON.check + "Link copied"); announce("Link to " + label + " copied");
      }, function () { flashLabel(btn, "Couldn’t copy"); });
    } else if (act === "v-share") {
      try {
        navigator.share({ title: label, text: verseText(v) + "\n— " + label + ", Douay-Rheims", url: verseLink(v) }).catch(function () {});
      } catch (e) {}
    } else if (act === "v-close") closeVerse(true);
  }
  // Verse numbers are one tab stop; Up and Down move between them.
  function rove(n) {
    if (!R) return;
    R.text.querySelectorAll(".bb-n[tabindex='0']").forEach(function (x) { if (x !== n) x.setAttribute("tabindex", "-1"); });
    n.setAttribute("tabindex", "0");
  }

  // ---------------------------------------------------------------- swipe between chapters (touch)
  function attachSwipe(el) {
    var id = null, sx = 0, sy = 0, axis = null, dx = 0, hist = [];
    function setX(x) { el.style.transform = x ? "translate3d(" + x.toFixed(1) + "px,0,0)" : ""; }
    el.addEventListener("pointerdown", function (e) {
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      if (e.target.closest && e.target.closest("button, a, input, select, .bb-vbar")) return;
      id = e.pointerId; sx = e.clientX; sy = e.clientY; axis = null; dx = 0; hist = [];
      el.classList.remove("is-settling");
    });
    el.addEventListener("pointermove", function (e) {
      if (e.pointerId !== id) return;
      var mx = e.clientX - sx, my = e.clientY - sy;
      if (!axis) {
        if (Math.abs(mx) < 12 && Math.abs(my) < 12) return;
        if (Math.abs(my) >= Math.abs(mx) * 0.8) { id = null; return; }   // a scroll: the page has it
        axis = "x"; sx = e.clientX; mx = 0;
        try { el.setPointerCapture(id); } catch (err) {}
      }
      dx = mx;
      hist.push({ x: e.clientX, t: performance.now() });
      if (hist.length > 8) hist.shift();
      if (!reduced()) {
        var can = dx < 0 ? R && R.nextHref : R && R.prevHref;
        setX(dx * (can ? 0.4 : 0.12));
      }
    });
    function end(e, cancelled) {
      if (e.pointerId !== id) return;
      id = null;
      if (!axis) return;
      if (R) R.draggedAt = performance.now();
      var v = 0;
      if (hist.length > 1) {
        var last = hist[hist.length - 1], first = last;
        for (var k = hist.length - 1; k >= 0 && last.t - hist[k].t <= 100; k--) first = hist[k];
        if (last.t > first.t) v = (last.x - first.x) / (last.t - first.t) * 1000;
      }
      var reach = dx + v * 0.12, w = el.offsetWidth || 320, go = "";
      if (!cancelled && R) {
        if (reach < -w * 0.22 && R.nextHref) go = R.nextHref;
        else if (reach > w * 0.22 && R.prevHref) go = R.prevHref;
      }
      if (go) { navigate(go); return; }
      el.classList.add("is-settling");
      setX(0);
    }
    el.addEventListener("pointerup", function (e) { end(e, false); });
    el.addEventListener("pointercancel", function (e) { end(e, true); });
  }

  // ---------------------------------------------------------------- book and chapter picker
  function dialogEl() {
    var root = opts.view.querySelector(".bb");
    var dlg = root && root.querySelector("dialog.bb-dialog");
    if (dlg) return dlg;
    if (!root) return null;
    dlg = document.createElement("dialog");
    dlg.className = "bb-dialog";
    dlg.setAttribute("aria-labelledby", "bb-dlg-title");
    dlg.innerHTML = '<div class="bb-dlg-in"><div class="bb-dlg-head"><h2 class="bb-dlg-title" id="bb-dlg-title"></h2>' +
      '<button type="button" class="bb-icon-btn" data-act="dlg-close" aria-label="Close">' + ICON.close + '</button></div>' +
      jumpHTML("dlg") + '<div class="bb-dlg-body" data-dlg-body></div></div>';
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    root.appendChild(dlg);
    return dlg;
  }
  function openPicker(step, bi) {
    var dlg = dialogEl();
    if (!dlg) return;
    pickerStep(dlg, step, bi);
    if (!dlg.open) { try { dlg.showModal(); } catch (e) { dlg.setAttribute("open", ""); } }
    var focus = dlg.querySelector(".is-current") || dlg.querySelector(".bb-dlg-body a, .bb-dlg-body button");
    if (focus) { try { focus.focus({ preventScroll: true }); focus.scrollIntoView({ block: "center" }); } catch (e) {} }
  }
  function pickerStep(dlg, step, bi) {
    var body = dlg.querySelector("[data-dlg-body]"), title = dlg.querySelector(".bb-dlg-title");
    var curB = R ? R.b : -1, curC = R ? R.c : 0;
    if (step === "chapters" && books[bi]) {
      var b = books[bi];
      title.textContent = b.name;
      body.innerHTML = '<div class="bb-dlg-bookhead"><button type="button" class="bb-link" data-act="dlg-books">' + ICON.back + 'All books</button>' +
        (b.modern ? '<span class="bb-dlg-modern">' + esc(b.modern) + ' in modern Bibles</span>' : "") + '</div>' +
        '<div class="bb-cgrid" role="list" aria-label="' + esc(isPsalms(b) ? "Psalms" : "Chapters of " + b.name) + '">' +
        Array.apply(null, Array(b.chapters)).map(function (_, k) {
          var c = k + 1, read = isRead(b.id, c), here = bi === curB && c === curC;
          return '<a role="listitem" class="bb-cell' + (read ? " is-read" : "") + (here ? " is-current" : "") + '" href="' + href(bi, c) + '" data-act="dlg-go"' +
            (here ? ' aria-current="page"' : "") + ' aria-label="' + esc(ref(b, c)) + (read ? ", read" : "") + '">' + c + '</a>';
        }).join("") + '</div>';
      return;
    }
    title.textContent = "Books";
    body.innerHTML = [false, true].map(function (nt) {
      return '<section class="bb-dlg-sec"><h3 class="bb-dlg-sectitle">' + (nt ? "New Testament" : "Old Testament") + '</h3><div class="bb-dlg-books">' +
        books.filter(function (b) { return b.nt === nt; }).map(function (b) {
          var n = readCount(b), here = b.i === curB;
          return '<button type="button" class="bb-dlg-book' + (here ? " is-current" : "") + (n === b.chapters ? " is-done" : "") + '" data-act="dlg-book" data-book="' + b.id + '"' +
            (here ? ' aria-current="true"' : "") + ' aria-label="' + esc(b.name + (b.modern ? " (" + b.modern + ")" : "") + ", " + n + " of " + b.chapters + " read") + '">' +
            '<span class="bb-dlg-bname">' + esc(b.name) + '</span><span class="bb-dlg-bcount">' + n + '/' + b.chapters + '</span></button>';
        }).join("") + '</div></section>';
    }).join("");
  }

  // ---------------------------------------------------------------- routing and rendering
  function parseRoute(parts) {
    parts = (Array.isArray(parts) ? parts : []).map(function (p) { return String(p).trim(); }).filter(Boolean);
    if (!parts.length) return { name: "home", key: "" };
    if (parts.length === 1 && parts[0].toLowerCase() === "plans") return { name: "plans", key: "plans" };
    var book = parts[0].toLowerCase(), chapter = 0, verse = 0, chapterOk = true, raw = "";
    if (parts.length > 1) {
      raw = parts[1];
      var m = raw.match(/^(\d{1,3})(?:\D+(\d{1,3}))?$/);
      if (m) { chapter = +m[1]; if (m[2]) verse = +m[2]; } else chapterOk = false;
    }
    if (parts.length > 2) {
      var vm = parts[2].match(/^(?:v=?)?(\d{1,3})$/i);
      if (vm) verse = +vm[1];
    }
    return { name: "read", key: book + "/" + chapter, book: book, chapter: chapter, verse: verse, chapterOk: chapterOk, rawChapter: raw };
  }
  function show(parts) {
    if (!opts) return;
    // The shell calls show(null) after hiding the view when the reader leaves #bible: save the place and stop.
    // null while the view is showing means home.
    if (parts == null && !visible()) {
      var dlg = opts.view.querySelector("dialog[open]");
      if (dlg) dlg.close();
      renderSeq++;                 // a chapter or index still loading must not mount, save a place or scroll
      teardownReader();
      cur = { name: null };
      return;
    }
    var r = parseRoute(parts);
    // Only the verse changed inside the chapter already open: scroll to it instead of rebuilding.
    if (r.name === "read" && cur.name === "read" && R && R.art.isConnected && r.verse && r.chapterOk &&
        byId[r.book] && R.id === r.book && R.c === (r.chapter || R.c)) {
      cur = r;
      closeVerse(false);
      scrollToVerse(r.verse, true);
      return;
    }
    cur = r;
    render(true);
  }
  function render(fresh) {
    if (!opts || !opts.view) return;
    var seq = ++renderSeq, root = opts.view;
    teardownReader();
    pendingRefresh = false;
    if (idxStatus !== "ready") {
      root.innerHTML = wrap(statusHTML(idxStatus === "failed"));
      afterPage(fresh, false);
      if (idxStatus !== "failed") loadIndex().then(function () { if (seq === renderSeq) render(fresh); }, function () { if (seq === renderSeq) render(fresh); });
      return;
    }
    if (cur.name === "read") { renderReader(cur, seq, fresh); return; }
    armed = "";
    root.innerHTML = wrap(cur.name === "plans" ? plansHTML() : homeHTML());
    afterPage(fresh, true);
  }
  function afterPage(fresh, decorate) {
    var root = opts.view;
    animateFills(root, !fresh);
    if (fresh) {
      window.scrollTo(0, 0);
      if (decorate && window.BriefMotion) window.BriefMotion.enter(root,".bb-page > :not([hidden], dialog, .bb-sr)");
      var f = root.querySelector("[data-focus]");
      if (f) { try { f.focus({ preventScroll: true }); } catch (e) {} }
    }
    if (cur.name === "home" && idxStatus === "ready") { checkOffline(); fillMarkTexts(root); }
  }
  // Repaint after a saved-state change without moving the page or stealing focus.
  function refreshView() {
    if (!opts || idxStatus !== "ready" || !opts.view.querySelector(".bb")) return;
    if (cur.name === "read") { readerChrome(); return; }
    if (cur.name !== "home" && cur.name !== "plans") return;
    var a = document.activeElement;
    if ((a && opts.view.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) || opts.view.querySelector("dialog[open]")) { pendingRefresh = true; return; }
    var y = window.scrollY, focusKey = a && opts.view.contains(a) ? focusSig(a) : "";
    var openAll = !!opts.view.querySelector("[data-alldays][open]");
    opts.view.innerHTML = wrap(cur.name === "plans" ? plansHTML() : homeHTML());
    if (openAll) { var det = opts.view.querySelector("[data-alldays]"); if (det) { det.open = true; fillAllDays(det); } }
    afterPage(false, false);
    window.scrollTo(0, y);
    if (focusKey) {
      var again = opts.view.querySelector(focusKey);
      if (again) { try { again.focus({ preventScroll: true }); } catch (e) {} }
    }
  }
  function focusSig(el) {
    var act = el.getAttribute("data-act");
    if (!act) return "";
    var sel = '[data-act="' + act + '"]';
    ["data-day", "data-plan", "data-book", "data-key"].forEach(function (k) {
      var v = el.getAttribute(k);
      if (v !== null) sel += "[" + k + '="' + String(v).replace(/"/g, "") + '"]';
    });
    return sel;
  }
  function fillAllDays(det) {
    var list = det.querySelector("[data-alldays-list]"), ps = planState();
    if (!list || !ps || list.childElementCount) return;
    var html = "";
    for (var d = 0; d < ps.plan.days.length; d++) html += dayRowHTML(ps, d);
    list.innerHTML = html;
  }

  // ---------------------------------------------------------------- events
  function onClick(e) {
    var t = e.target.closest ? e.target.closest("[data-act]") : null;
    if (t && !opts.view.contains(t)) t = null;
    if (!t) {
      // A tap on a verse's text opens its actions (not after a swipe or while selecting text).
      var p = e.target.closest ? e.target.closest(".bb-v") : null;
      if (p && R && R.text && R.text.contains(p)) {
        if (performance.now() - R.draggedAt < 400) return;
        var sel = window.getSelection ? window.getSelection() : null;
        if (sel && !sel.isCollapsed && String(sel).trim()) return;
        toggleVerse(p);
      }
      return;
    }
    var act = t.getAttribute("data-act");
    switch (act) {
      case "verse": if (R) toggleVerse(t.closest(".bb-v")); break;
      case "v-mark": case "v-copy": case "v-link": case "v-share": case "v-close": verseAction(act, t); break;
      case "toggle-read":
        if (!R) break;
        if (isRead(R.id, R.c)) {
          setRead(R.id, R.c, false);
          var l = st().last;
          if (l && l.book === R.id && l.chapter === R.c) delete l.done;
          commit(); readerChrome(); announce("Marked unread");
        } else { R.ended = true; finishChapter(R.id, R.c, false); announce(ref(books[R.b], R.c) + " marked read"); }
        break;
      case "size-down": case "size-up": {
        var s = st(), z = s.prefs.size + (act === "size-up" ? 1 : -1);
        if (z < 0 || z >= SIZES.length) break;
        var keep = R ? topVerse() : 0;
        s.prefs.size = z;
        commit();
        readerChrome();
        if (R && keep > firstVerse()) scrollToVerse(keep, false);
        break;
      }
      case "nums": {
        var on = !st().prefs.numbers;
        S.prefs.numbers = on;
        commit();
        readerChrome();
        announce(on ? "Verse numbers shown" : "Verse numbers hidden");
        break;
      }
      case "pick-book": openPicker("books"); break;
      case "pick-chapter": if (R) openPicker("chapters", R.b); break;
      case "dlg-close": { var d0 = t.closest("dialog"); if (d0) d0.close(); break; }
      case "dlg-books": { var d1 = t.closest("dialog"); if (d1) { pickerStep(d1, "books"); var f1 = d1.querySelector(".bb-dlg-book.is-current, .bb-dlg-book"); if (f1) f1.focus(); } break; }
      case "dlg-book": case "book": {
        var b = byId[t.getAttribute("data-book")];
        if (!b) break;
        if (b.chapters === 1) { var d2 = t.closest("dialog"); if (d2) d2.close(); navigate(href(b.i, 1)); break; }
        if (act === "dlg-book") { var d3 = t.closest("dialog"); pickerStep(d3, "chapters", b.i); var f3 = d3.querySelector(".bb-cell.is-current, .bb-cell"); if (f3) f3.focus(); }
        else openPicker("chapters", b.i);
        break;
      }
      case "dlg-go": { var d4 = t.closest("dialog"); if (d4) d4.close(); break; }
      case "unmark": {
        var k = String(t.getAttribute("data-key") || "").split("|");
        if (k.length === 3) { toggleMark(k[0], +k[1], +k[2]); announce("Bookmark removed"); refreshNow(); }
        break;
      }
      case "download": download(); break;
      case "retry": idxPromise = idxStatus === "failed" ? null : idxPromise; if (idxStatus === "failed") idxStatus = "idle"; render(true); break;
      case "plan-start": {
        var id = t.getAttribute("data-plan"), ps = planState();
        if (ps && armed !== "switch:" + id) { armed = "switch:" + id; t.classList.add("is-armed"); t.textContent = "Tap again to replace your current plan"; break; }
        armed = "";
        if (id === "book") {
          var card = t.closest("[data-custom-plan]");
          startPlan("book", card.querySelector("[data-plan-book]").value, card.querySelector("[data-plan-per]").value);
        } else startPlan(id);
        render(true);
        announce("Plan started");
        break;
      }
      case "plan-stop":
        if (armed !== "stop") { armed = "stop"; t.classList.add("is-armed"); t.textContent = "Tap again to stop this plan"; break; }
        armed = "";
        st().plan = null; dayJustDone = null;
        commit();
        render(true);
        announce("Plan stopped");
        break;
      case "plan-shift": {
        var p2 = planState();
        if (!p2 || p2.complete) break;
        S.plan.start = addDays(today(), -p2.next);
        commit(); refreshNow();
        announce("Schedule moved: day " + (p2.next + 1) + " is today");
        break;
      }
      case "plan-day": {
        var dd = +t.getAttribute("data-day"), p3 = planState();
        if (!p3) break;
        var nowOn = !p3.done[dd];
        setPlanDay(dd, nowOn);
        refreshNow();
        if (R) readerChrome();
        announce("Day " + (dd + 1) + (nowOn ? " done" : " not done"));
        break;
      }
      case "pray":
        if (opts && typeof opts.setTaskDone === "function") {
          try { opts.setTaskDone("pray", true); } catch (err) { console.error(err); }
          prayedOn = today();
          t.outerHTML = '<span class="bb-note is-ok">' + ICON.check + 'Pray marked done</span>';
          announce("Pray marked done");
        }
        break;
    }
  }
  // Re-render home or plans now, in place (after the reader's own action there).
  function refreshNow() {
    pendingRefresh = false;
    if (cur.name === "read") { readerChrome(); return; }
    var a = document.activeElement;
    var y = window.scrollY, sig = a && opts.view.contains(a) ? focusSig(a) : "";
    var openAll = !!opts.view.querySelector("[data-alldays][open]");
    opts.view.innerHTML = wrap(cur.name === "plans" ? plansHTML() : homeHTML());
    if (openAll) { var det = opts.view.querySelector("[data-alldays]"); if (det) { det.open = true; fillAllDays(det); } }
    afterPage(false, false);
    window.scrollTo(0, y);
    var again = sig && opts.view.querySelector(sig);
    if (again) { try { again.focus({ preventScroll: true }); } catch (e) {} }
  }
  function onInput(e) {
    if (e.target.classList && e.target.classList.contains("bb-jump-input")) jumpUpdate(e.target);
  }
  function onChange(e) {
    var card = e.target.closest && e.target.closest("[data-custom-plan]");
    if (!card) return;
    var plan = planFor({ id: "book", book: card.querySelector("[data-plan-book]").value, per: +card.querySelector("[data-plan-per]").value });
    card.querySelector("[data-custom-meta]").textContent = customMeta(plan);
  }
  function onSubmit(e) {
    var form = e.target.closest && e.target.closest("[data-jump]");
    if (!form) return;
    e.preventDefault();
    var input = form.querySelector(".bb-jump-input");
    if (!form._res) jumpUpdate(input);
    jumpGo(form, form._active);
  }
  function onViewKey(e) {
    var t = e.target;
    if (t.classList && t.classList.contains("bb-jump-input")) {
      var form = t.closest("[data-jump]"), res = form._res || [];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!res.length) return;
        e.preventDefault();
        var i = form._active, step = e.key === "ArrowDown" ? 1 : -1;
        for (var k = 0; k < res.length; k++) { i = (i + step + res.length) % res.length; if (res[i].ok) break; }
        jumpActive(form, i);
      } else if (e.key === "Escape" && t.value) {
        e.preventDefault(); e.stopPropagation();
        t.value = ""; jumpUpdate(t);
      }
      return;
    }
    if (t.classList && t.classList.contains("bb-n") && (e.key === "ArrowDown" || e.key === "ArrowUp") && R) {
      var all = Array.prototype.slice.call(R.text.querySelectorAll(".bb-n")), at = all.indexOf(t);
      var to = all[at + (e.key === "ArrowDown" ? 1 : -1)];
      if (to) { e.preventDefault(); rove(to); to.focus(); }
    }
  }
  function onOptionPick(e) {
    var o = e.target.closest && e.target.closest(".bb-jump-opt");
    if (!o) return;
    e.preventDefault();   // keep focus in the field
    var form = o.closest("[data-jump]");
    jumpGo(form, +o.getAttribute("data-i"));
  }
  function onDocKey(e) {
    if (!R || !visible() || !R.art.isConnected) return;
    if (e.key === "Escape" && R.open && !document.querySelector("dialog[open]")) { closeVerse(true); return; }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    var t = e.target;
    if (t && t.closest && t.closest("input, textarea, select, [contenteditable='true'], [contenteditable=''], dialog")) return;
    if (document.querySelector("dialog[open]")) return;
    var h = e.key === "ArrowLeft" ? R.prevHref : R.nextHref;
    if (!h) return;
    e.preventDefault();
    navigate(h);
  }
  function onToggle(e) {
    if (e.target.matches && e.target.matches("[data-alldays]") && e.target.open) fillAllDays(e.target);
  }
  function onFocusOut() {
    if (!pendingRefresh) return;
    setTimeout(function () {
      var a = document.activeElement;
      if (pendingRefresh && !(a && opts.view.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) && !opts.view.querySelector("dialog[open]")) refreshView();
    }, 0);
  }

  // ---------------------------------------------------------------- Today card
  function paintMount(el) {
    st();
    var head = '<div class="bb-mount-head"><div class="tile-label">Bible</div><a class="bb-link" href="#bible">All books' + ICON.next + '</a></div>';
    var html = '<div class="tile bb-mount" data-subj="' + SUBJ + '">' + head;
    if (idxStatus !== "ready") {
      el.innerHTML = html + '<p class="bb-mount-note">' + (idxStatus === "failed" ? "The Bible couldn’t load just now." : "Loading…") + '</p></div>';
      if (idxStatus === "idle") loadIndex().then(paintMounts, paintMounts);
      return;
    }
    var t = continueTarget(), ps = planState(), rows = "";
    if (t) {
      var b = books[t.b];
      rows += '<a class="bb-mrow" href="' + href(t.b, t.c) + '"><span class="bb-mrow-text"><span class="bb-mrow-eyebrow">Continue reading</span>' +
        '<span class="bb-mrow-title">' + esc(ref(b, t.c)) + '</span></span><span class="bb-mrow-cta">Continue</span></a>';
    } else {
      rows += '<a class="bb-mrow" href="' + href(0, 1) + '"><span class="bb-mrow-text"><span class="bb-mrow-eyebrow">Begin reading</span>' +
        '<span class="bb-mrow-title">' + esc(ref(books[0], 1)) + '</span></span><span class="bb-mrow-cta">Begin</span></a>';
    }
    if (ps && !ps.complete) {
      var d = ps.next, label = ps.since < 0 ? "First plan reading" : d === ps.sched ? "Today’s plan reading" : "Next plan reading";
      rows += '<a class="bb-mrow is-plan" href="' + dayHref(ps, d) + '"><span class="bb-mrow-text"><span class="bb-mrow-eyebrow">' + label + ' · Day ' + (d + 1) + ' of ' + ps.plan.days.length + '</span>' +
        '<span class="bb-mrow-title">' + esc(rangeLabel(ps.plan.days[d])) + '</span></span><span class="bb-mrow-cta">Read</span></a>';
    } else if (!t) {
      rows += '<a class="bb-mrow is-plan" href="#bible/plans"><span class="bb-mrow-text"><span class="bb-mrow-eyebrow">Reading plans</span><span class="bb-mrow-title">Read on a schedule</span></span><span class="bb-mrow-cta">See plans</span></a>';
    }
    el.innerHTML = html + '<div class="bb-mrows">' + rows + '</div></div>';
  }
  function paintMounts() {
    mounts = mounts.filter(function (el) { return el.isConnected; });
    mounts.forEach(paintMount);
  }

  // ---------------------------------------------------------------- public interface
  window.Bible = {
    /*
     * options:
     *   view            element the #bible routes render into
     *   today()         the app's current day key ("YYYY-MM-DD")
     *   setTaskDone(id, done)   the app's habit setter; called only from the reader's own "Mark Pray done" button
     */
    init: function (o) {
      if (opts) return;
      opts = o || {};
      st();
      if (opts.view) {
        opts.view.addEventListener("click", onClick);
        opts.view.addEventListener("input", onInput);
        opts.view.addEventListener("change", onChange);
        opts.view.addEventListener("submit", onSubmit);
        opts.view.addEventListener("keydown", onViewKey);
        opts.view.addEventListener("mousedown", onOptionPick);
        opts.view.addEventListener("toggle", onToggle, true);
        opts.view.addEventListener("focusout", onFocusOut);
      }
      document.addEventListener("keydown", onDocKey);
      window.addEventListener("scroll", onScroll, { passive: true });
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") flushPos();
        else if (R && R.endVisible) { R.endSince = Date.now(); checkEnd(); }
      });
      // Capture phase: this must run before state.js gives up the writer lease on the same event.
      window.addEventListener("pagehide", flushPos, true);
      if (window.AppState && typeof window.AppState.subscribe === "function") {
        window.AppState.subscribe(function (k) { if (k === KEY) remoteChanged(); });
        if (window.AppState.ready && typeof window.AppState.ready.then === "function") window.AppState.ready.then(remoteChanged, function () {});
      } else {
        window.addEventListener("storage", function (e) { if (e.key === LOCAL_KEY) remoteChanged(); });
      }
      loadIndex().then(paintMounts, paintMounts);
    },
    show: show,
    mountContinue: function (el) {
      if (!el) return false;
      if (mounts.indexOf(el) === -1) mounts.push(el);
      el.hidden = false;
      paintMount(el);
      return true;
    },
    findRefs: function (query) {
      return idxStatus === "ready" ? parseJump(query).filter(r=>r.ok).map(r=>({label:r.label,detail:"Bible",href:r.href})) : [];
    },
    nextPsalmRoute: nextPsalmRoute,
    loadBook: loadBook
  };
  // Test hook: only when a test sets window.__BIBLE_TEST__ before loading this file.
  if (window.__BIBLE_TEST__) window.__bibleCore = {
    clean: clean, stampChanges: stampChanges, blank: blank, toggleMark: toggleMark,
    load: function (raw) { S = clean(raw); savedJSON = JSON.stringify(S); }, state: function () { return S; }
  };
})();
