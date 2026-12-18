/*
 * state.js: the app's storage and sync layer. Plain script, no dependencies. Load it before learn.js and the
 * feature modules. Tested by tools/test-state.mjs.
 *
 * Everything on the device is kept per account, under keys that start "mlg1:<account>:", so one person's
 * history never shows up for, or gets uploaded by, the next person who signs in on the same device. Local
 * preview (localhost) uses the account "local".
 *
 * 1. window.AppState: state that is not tied to a day (Bible place and plan under "bible", flashcards under
 *    "srs", any future key).
 *      AppState.get(key)          the value (a copy), or undefined. Synchronous.
 *      AppState.set(key, value)   saves on the device and syncs a moment later. Values are JSON. Always set a new
 *                                 value: mutating what get() returned does nothing.
 *      AppState.subscribe(fn)     fn(key) runs when a value changed because another device, another tab or an
 *                                 account switch changed it. Returns an unsubscribe function.
 *      AppState.ready             resolves once the first server load has been tried (at once when there is no
 *                                 server). Never rejects.
 *      AppState.registerMerge(key, fn(local, remote) -> merged)
 *                                 how two copies of a key combine (otherwise the newest copy wins). Built in:
 *                                 "bible", "srs" and "habits" (see mergeBible, mergeSrs and mergeHabits below
 *                                 for the shapes).
 *      AppState.cleanHabits(v)    a "habits" value with everything invalid dropped (read values through it).
 *      AppState.habits            the daily list's rules, shared by index.html and the tests: clean, merge, list,
 *                                 planFor, planMap, reconcileDay, edit, move, canAdd (see "habits" below).
 *      AppState.isSaved()         whether the last save to this device's storage succeeded.
 *      AppState.revert(key)       drop a change to key that this device could not store (back to the stored copy).
 *    Server copy (no schema change): the daily_logs row dated 1970-01-01, tasks = { _state: { key: { v, t } } }.
 *
 * 2. window.DaySync: one daily_logs row per date ({ tasks, cardio }). index.html creates it once and keeps the
 *    store/cardio objects it hands over; DaySync fills them for the signed-in account and updates them in place.
 *
 * 3. window.Writer: which tab writes. One tab per device writes each account's data, the one holding the
 *    writer lease (see createWriter). Every other tab is read-only: it shows what the writer stores, and
 *    AppState.set() and DaySync.persist() refuse there. Writer.takeOver() is the "Use here" button.
 *
 * How an edit gets to the server without losing it, or anyone else's:
 *  - Each date is its own record on the device: { t: tasks, c: cardio, q: fields waiting to go up, u: fields from
 *    the old cache waiting to go up, r: revision, w: write id }. A field stays in q from the moment it is changed
 *    until an upload of that exact value is confirmed, so an edit (or an undo) made while an upload is in flight
 *    stays queued even if the tab then closes.
 *  - Only the writer tab stores anything, synchronously, at the moment of the edit: a crash or a closed tab loses
 *    nothing and leaves nothing to recover.
 *  - An upload reads the server row, applies only the queued fields, and writes back only if the row is exactly
 *    as read: same updated_at and, for normal-sized days, the same tasks and cardio (so an old client that writes
 *    without touching updated_at is caught too). Otherwise it reads again. It never writes unconditionally: if it
 *    keeps losing, or the database refuses, the fields stay queued and it tries again later.
 *  - A download never touches a date with queued fields, or one that changed since the download began, never
 *    deletes anything, and never queues anything.
 *  - Every request has a time limit and remembers the account and connection it was made for; losing the lease
 *    or switching account cancels it, and an answer that arrives after that is thrown away.
 */
(function () {
  "use strict";

  var SENTINEL = "1970-01-01";
  var TABLE = "daily_logs";
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var NS = "mlg1";
  var LOCAL_ACCOUNT = "local";
  var LEGACY_STORE = "morning-ledger-v7";           // the shared cache older clients kept
  var LEGACY_CARDIO = "morning-ledger-cardio-log-v1";
  var LEGACY_DIRTY = "morning-ledger-dirty-v1";     // an earlier unsent-dates queue, recording its owner
  var LEGACY_STATE = "morning-ledger-state-v1";     // an earlier AppState cache, recording its owner
  var LEGACY_OWNER = NS + ":legacy-owner";          // whose the shared cache was (see noteLegacyOwner)
  var PAGE = 500;
  var CAS_TRIES = 4;
  var URL_LIMIT = 6000;                             // encoded filter size above which a day is matched on updated_at only
  var DAY_PUSH_DELAY = 400;
  var STATE_PUSH_DELAY = 1200;
  var READY_TIMEOUT = 8000;
  var SEP = "\u001f";
  // Maps inside a day's tasks that merge entry by entry rather than as a whole. _plan: { <habit id>: 1 or 0 },
  // which habits were on that day's list (see "habits" below).
  var MAP_KEYS = { _markets: 1, _cases: 1, _learn: 1, _fifteen: 1, _plan: 1 };
  // The built-in habits (index.html's ALL_TASK_IDS, same order), and the form of a custom habit's id.
  var HABIT_IDS = ["make-bed", "shower", "pray", "book", "journal", "poem", "french", "crossword", "fact", "stretch", "lift", "cardio", "diet", "creatine"];
  var CUSTOM_HABIT = /^c-[a-z0-9]{4,16}$/;
  // Names that would reach an object's prototype if assigned: never read from or written to synced data.
  // (A list of strings: "__proto__" in an object literal would not create a property to check against.)
  var RESERVED = ["__proto__", "constructor", "prototype"];

  // ------------------------------------------------------------------------------------------- helpers
  function isDayKey(k) { return typeof k === "string" && DAY_RE.test(k) && k !== SENTINEL; }
  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function safeKey(k) { return typeof k === "string" && k.length > 0 && k.length <= 200 && RESERVED.indexOf(k) === -1 && k.indexOf(SEP) === -1; }
  function dict() { return Object.create(null); }   // a lookup table for untrusted keys
  function plain(d) { var o = {}; Object.keys(d).forEach(function (k) { if (safeKey(k)) o[k] = d[k]; }); return o; }
  function keysOf(o) { return isObj(o) ? Object.keys(o).filter(safeKey) : []; }
  function obj(v) { return isObj(v) ? v : {}; }
  // A deep copy that keeps only plain JSON and drops reserved keys at every level.
  function sanitize(v) {
    if (Array.isArray(v)) return v.map(sanitize);
    if (isObj(v)) { var o = {}; keysOf(v).forEach(function (k) { o[k] = sanitize(v[k]); }); return o; }
    return typeof v === "number" || typeof v === "string" || typeof v === "boolean" || v === null ? v : null;
  }
  function clone(v) { return v === undefined ? undefined : sanitize(JSON.parse(JSON.stringify(v))); }
  // JSON with sorted keys, so two copies of the same data always compare equal.
  function canon(v) {
    if (v === undefined) return "u";
    if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
    if (isObj(v)) return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + canon(v[k]); }).join(",") + "}";
    return JSON.stringify(v);
  }
  function same(a, b) { return a === b || canon(a) === canon(b); }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }
  function union(a, b) {
    var out = (a || []).slice();
    (b || []).forEach(function (x) { if (out.indexOf(x) === -1) out.push(x); });
    return out;
  }
  function readJSON(storage, k) {
    try { var raw = storage && storage.getItem(k); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function writeJSON(storage, k, v) {
    try { if (!storage) return false; storage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
  }
  function removeKey(storage, k) { try { if (storage) storage.removeItem(k); } catch (e) {} }
  function storageKeys(storage) {
    var out = [];
    try { for (var i = 0; i < storage.length; i++) { var k = storage.key(i); if (k) out.push(k); } } catch (e) {}
    return out;
  }
  var tokenNo = 0;
  var TAB = null;                                   // this page's id (set at the bottom): the writer's fencing value
  // An id for one write to the device: unique within this tab even with a stopped clock, random across tabs.
  function token() { return Date.now().toString(36) + "." + (++tokenNo).toString(36) + "." + Math.random().toString(36).slice(2, 8); }
  // A Supabase call resolves { data, error } or rejects (network); both end up as one shape.
  function settle(p) {
    try {
      return Promise.resolve(p).then(function (res) { return res || {}; }, function (err) { return { error: err || new Error("failed"), network: true }; });
    } catch (e) { return Promise.resolve({ error: e, network: true }); }
  }
  function isDuplicate(err) { return !!err && (err.code === "23505" || /duplicate key/i.test(String(err.message || ""))); }
  // A timestamptz from the server (or from this file) in microseconds.
  function stampMicros(s) {
    var m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(String(s || ""));
    if (!m) return 0;
    var tz = !m[4] || m[4] === "Z" ? "Z" : m[4].length === 3 ? m[4] + ":00" : m[4].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
    var base = Date.parse(m[1] + "T" + m[2] + tz);
    return isFinite(base) ? base * 1000 + Number(((m[3] || "") + "000000").slice(0, 6)) : 0;
  }
  // The next row version: at least a full millisecond past the version just read, and past this device's
  // clock, so it always changes even when this device's clock is behind or stopped.
  function nextStamp(read) { return new Date(Math.max(Date.now(), Math.ceil((stampMicros(read) + 1000) / 1000))).toISOString(); }
  // How long the equality filters on tasks and cardio make the request URL, as sent (percent-encoded).
  function matchSize(tj, cj) { return encodeURIComponent("eq." + tj).length + encodeURIComponent("eq." + cj).length + 200; }
  // Why a request failed, in words the header can show.
  function reasonOf(res) {
    var e = res.error || {}, st = res.status || e.status, msg = String(e.message || "");
    if (res.network || /failed to fetch|network/i.test(msg)) return "offline";
    if (st === 414 || st === 431 || /too long|too large/i.test(msg)) return "too-large";
    if (st === 401 || /jwt|token|auth/i.test(msg) || e.code === "PGRST301" || e.code === "PGRST302") return "signed-out";
    return "refused";
  }
  function tooLarge(res) { return !!res.error && reasonOf(res) === "too-large"; }
  function onDomReady(win) {
    var doc = win && win.document;
    if (!doc || doc.readyState !== "loading") return Promise.resolve();
    return new Promise(function (r) { doc.addEventListener("DOMContentLoaded", function () { r(); }); });
  }
  // Every database request: at most REQ_TIMEOUT, and cancellable (writer lost, account switched), so a stalled
  // fetch never holds up the next upload. Cancellers stay in `inflight` until the request ends.
  var REQ_TIMEOUT = 15000;
  function request(builder, inflight) {
    var ac = typeof AbortController === "function" ? new AbortController() : null, stop;
    var b = ac && typeof builder.abortSignal === "function" ? builder.abortSignal(ac.signal) : builder;
    var cut = new Promise(function (r) { stop = r; });
    var c = { abort: function (why) { if (ac) ac.abort(); stop({ error: { message: why || "the request was cancelled" }, network: true }); } };
    var t = setTimeout(function () { c.abort("the request timed out"); }, REQ_TIMEOUT);
    inflight.push(c);
    return Promise.race([settle(b), cut]).then(function (res) { clearTimeout(t); var i = inflight.indexOf(c); if (i !== -1) inflight.splice(i, 1); return res; });
  }
  function cancelAll(inflight) { inflight.splice(0).forEach(function (c) { c.abort(); }); }
  function backoff(n) { return Math.min(60000, 2000 * Math.pow(2, Math.max(0, n - 1))) * (0.75 + Math.random() * 0.5); }

  // ------------------------------------------------------------------------------------------- day fields
  // A day is { t: tasks, c: cardio }. A field path is parts joined by SEP:
  //   t<k>                        a habit or other value in tasks (including an explicit false)
  //   t<map><entry>               one entry of a task map in MAP_KEYS
  //   t_review<sub>#<json item>   one member of an array inside _review (cleared questions)
  //   c<option>                   one cardio option
  function docOf(rec) { return { t: sanitize(obj(rec && rec.t)), c: sanitize(obj(rec && rec.c)) }; }
  function rowDoc(row) { return { t: sanitize(obj(row && row.tasks)), c: sanitize(obj(row && row.cardio)) }; }
  function emptyDoc() { return { t: {}, c: {} }; }
  function isEmptyDoc(d) { return !Object.keys(d.t).length && !Object.keys(d.c).length; }
  function pathsOf(doc) {
    var out = [];
    keysOf(doc.t).forEach(function (k) {
      var v = doc.t[k];
      if (MAP_KEYS[k] && isObj(v)) keysOf(v).forEach(function (s) { out.push(["t", k, s].join(SEP)); });
      else if (k === "_review" && isObj(v)) keysOf(v).forEach(function (s) {
        if (Array.isArray(v[s])) v[s].forEach(function (item) { out.push(["t", k, s, "#" + JSON.stringify(item)].join(SEP)); });
        else out.push(["t", k, s].join(SEP));
      });
      else out.push(["t", k].join(SEP));
    });
    keysOf(doc.c).forEach(function (k) { out.push(["c", k].join(SEP)); });
    return out;
  }
  // A path from storage is checked before use: two to four parts, known roots, no reserved keys.
  function parsePath(path) {
    if (typeof path !== "string") return null;
    var p = path.split(SEP);
    if (p.length < 2 || p.length > 4 || (p[0] !== "t" && p[0] !== "c") || !safeKey(p[1])) return null;
    if (p.length >= 3 && (p[0] !== "t" || !safeKey(p[2]))) return null;
    if (p.length === 4) {
      if (p[1] !== "_review" || p[3].charAt(0) !== "#") return null;
      try { p[3] = { item: sanitize(JSON.parse(p[3].slice(1))) }; } catch (e) { return null; }
    }
    return p;
  }
  function validPaths(list) { return (Array.isArray(list) ? list : []).filter(function (p) { return !!parsePath(p); }); }
  function getAt(doc, path) {
    var p = parsePath(path);
    if (!p) return undefined;
    var root = p[0] === "c" ? doc.c : doc.t;
    if (p.length === 2) return has(root, p[1]) ? root[p[1]] : undefined;
    var sub = has(root, p[1]) ? root[p[1]] : undefined;
    if (!isObj(sub)) return undefined;
    if (p.length === 3) return has(sub, p[2]) ? sub[p[2]] : undefined;
    var arr = has(sub, p[2]) ? sub[p[2]] : undefined, item = p[3].item;
    return Array.isArray(arr) && arr.some(function (x) { return same(x, item); }) ? true : undefined;
  }
  function putAt(doc, path, v) {
    var p = parsePath(path);
    if (!p) return;
    var root = p[0] === "c" ? doc.c : doc.t;
    if (p.length === 2) { if (v === undefined) delete root[p[1]]; else root[p[1]] = clone(v); return; }
    if (!isObj(root[p[1]])) { if (v === undefined) return; root[p[1]] = {}; }
    var sub = root[p[1]];
    if (p.length === 3) { if (v === undefined) delete sub[p[2]]; else sub[p[2]] = clone(v); return; }
    var item = p[3].item;
    if (!Array.isArray(sub[p[2]])) { if (v === undefined) return; sub[p[2]] = []; }
    var arr = sub[p[2]], i = -1;
    arr.forEach(function (x, k) { if (i === -1 && same(x, item)) i = k; });
    if (v === undefined) { if (i !== -1) arr.splice(i, 1); } else if (i === -1) arr.push(item);
  }
  function depth(p) { return p.split(SEP).length; }
  // The fields where a differs from b.
  function diffPaths(a, b) {
    var all = {};
    pathsOf(a).concat(pathsOf(b)).forEach(function (p) { all[p] = 1; });
    return Object.keys(all).filter(function (p) { return !same(getAt(a, p), getAt(b, p)); })
      .sort(function (x, y) { return depth(x) - depth(y); });
  }
  // A _plan entry: rev * 2 + on (see "habits" below), or -1 if it isn't one.
  var PLAN_MAX = Math.pow(2, 53) - 1;
  function planEntry(v) { return typeof v === "number" && v >= 0 && v % 1 === 0 && v <= PLAN_MAX ? v : -1; }
  function isPlanPath(p) { var s = p.split(SEP); return s.length === 3 && s[0] === "t" && s[1] === "_plan"; }
  // Copy those fields from src onto a copy of dst. A _plan entry is the exception: where two copies meet, the one
  // from the newer habit definition (the larger number) stays, whichever side it is on, so a late upload of an
  // older plan can't undo a newer one, and a queued entry that loses leaves the queue once the server confirms.
  function applyPaths(paths, src, dst) {
    var out = { t: clone(obj(dst.t)), c: clone(obj(dst.c)) };
    paths.slice().sort(function (x, y) { return depth(x) - depth(y); }).forEach(function (p) {
      if (isPlanPath(p)) {
        var L = planEntry(getAt(src, p)), S = planEntry(getAt(out, p));
        if (L > S || (L === -1 && S === -1)) putAt(out, p, getAt(src, p));
        return;
      }
      putAt(out, p, getAt(src, p));
    });
    return out;
  }
  // The old cache's fields are merged gently: they fill gaps, and a completed (true) value beats a not-done
  // one, but they never remove or overwrite anything else that is already there.
  function applyUnion(paths, src, dst) {
    var out = { t: clone(obj(dst.t)), c: clone(obj(dst.c)) };
    paths.slice().sort(function (x, y) { return depth(x) - depth(y); }).forEach(function (p) {
      var L = getAt(src, p), S = getAt(out, p);
      if (L === undefined) return;
      if (isPlanPath(p)) { if (planEntry(L) > planEntry(S)) putAt(out, p, L); return; }   // the larger entry stays
      if (S === undefined || (L === true && S !== true)) putAt(out, p, L);
    });
    return out;
  }
  // A day adopted from elsewhere (a download, an acknowledged upload, the old cache) never lowers a _plan entry:
  // every valid entry of `mine` larger than doc's goes into doc (changed in place). Returns those paths, which the
  // caller queues, so the server is corrected too (for a past day as well: its own entries are the only thing
  // ever written back to a past day this way).
  function keepPlan(mine, doc) {
    var a = obj(mine && mine.t && mine.t._plan), raised = [];
    keysOf(a).forEach(function (id) {
      var v = planEntry(a[id]), p = ["t", "_plan", id].join(SEP);
      if (v !== -1 && v > planEntry(getAt(doc, p))) { putAt(doc, p, v); raised.push(p); }
    });
    return raised;
  }
  function replaceInPlace(target, key, value) {
    var cur = target[key], next = sanitize(obj(value));
    if (isObj(cur)) {
      Object.keys(cur).forEach(function (k) { delete cur[k]; });
      keysOf(next).forEach(function (k) { cur[k] = next[k]; });
    } else target[key] = next;
  }

  // ------------------------------------------------------------------------------------------- the old cache's owner
  // Older clients kept one shared cache with no owner. The first time this code runs on a device, it notes
  // whose Supabase session the old client left behind; only that account may ever adopt the cache. With no
  // session (and not on localhost, where there are no accounts) the cache is left untouched for good.
  // sessionKey is this project's own supabase-js key ("sb-<project ref>-auth-token"); other projects on the same
  // origin (GitHub Pages hosts several) never count. index.html calls this before supabase-js starts.
  function noteLegacyOwner(storage, sessionKey, local) {
    if (!storage || readJSON(storage, LEGACY_OWNER) || !(readJSON(storage, LEGACY_STORE) || readJSON(storage, LEGACY_CARDIO))) return;
    var q = readJSON(storage, LEGACY_DIRTY), sess = sessionKey ? readJSON(storage, sessionKey) : null;
    var u = sess && (sess.user || (sess.currentSession && sess.currentSession.user));
    var uid = (isObj(q) && typeof q.uid === "string" && q.uid) || (u && typeof u.id === "string" ? u.id : null) || (local ? LOCAL_ACCOUNT : null);
    writeJSON(storage, LEGACY_OWNER, { uid: uid, at: Date.now() });
  }
  function legacyOwner(storage) { var o = readJSON(storage, LEGACY_OWNER); return isObj(o) && typeof o.uid === "string" ? o.uid : null; }

  // ======================================================================================= the writer lease
  /*
   * One tab per device writes an account's data: the tab holding the Web Lock "mlg1:<account>:writer". It also
   * stores its page id under that name in localStorage (the fencing key), and every write to the account's
   * storage and every upload checks both, so a tab that was frozen and wakes after another took over goes
   * read-only before writing anything. A tab that can't store and read back its own id doesn't write at all
   * (blocked: a storage problem). Other tabs are read-only and follow the writer through storage events.
   * At most one acquisition is in flight per tab; leaving or hiding the page, or switching account, drops it,
   * and a grant that still arrives is handed straight back. A visible tab that isn't the writer waits for the
   * lease, so a lone visible tab always ends up writing. takeOver() ("Use here") takes the lock if it is free;
   * otherwise it asks the writer over BroadcastChannel to hand over and, with no answer in about 200 ms, steals
   * it. pagehide/freeze release the lease; pageshow/resume/shown/focus take it again if it is free. A crashed
   * tab's lock is released by the browser and leaves nothing to recover. Without Web Locks the fencing key
   * alone decides: the last tab to claim it writes.
   */
  function createWriter(storage, win) {
    var doc = win.document, locks = win.navigator && win.navigator.locks, chan = null;
    if (!locks || typeof locks.request !== "function") locks = null;
    try { if (typeof win.BroadcastChannel === "function") chan = new win.BroadcastChannel(NS + ":writer"); } catch (e) {}
    var acct = null, writer = false, release = null, holdNo = 0, answered = null, listeners = [];
    var attempt = 0, pending = null, waiting = null, followTimer = null, blocked = false, retryTimer = null;
    var settled = Promise.resolve(false);
    function fenceKey(a) { return NS + ":" + a + ":writer"; }
    function fence(a) { try { return storage ? storage.getItem(fenceKey(a)) : null; } catch (e) { return null; } }
    function shown() { return !doc || doc.visibilityState !== "hidden"; }
    function emit(on, why) { listeners.slice().forEach(function (fn) { try { fn(on, why); } catch (e) { console.error(e); } }); }
    function letGo() { var r = release; release = null; holdNo++; if (r) r(); }
    function lose(why) {
      letGo();
      if (writer) { writer = false; emit(false, why); }
      if (why === "taken") follow(0);                 // wait behind the new writer
      else if (why === "handed-over") follow(1000);   // give the taker time to get it first
    }
    // Drop the acquisition in flight: a waiting request is withdrawn, and a grant that still arrives is handed back.
    function abandon() {
      attempt++; pending = null; answered = null; clearTimeout(followTimer);
      if (waiting) { var w = waiting; waiting = null; try { w.abort(); } catch (e) {} }
    }
    function become(a) {
      if (a !== acct) { letGo(); return false; }
      var ok = false;
      try { storage.setItem(fenceKey(a), TAB); ok = storage.getItem(fenceKey(a)) === TAB; } catch (e) {}
      if (!ok) {
        // Can't fence this claim (storage full or blocked): never write without it. Release the lock for
        // another tab, and report a storage problem rather than "open in another tab".
        letGo();
        blocked = true;
        emit(false, "storage");
        // Try again a little later while on screen (and at the next write attempt, see canWrite).
        clearTimeout(retryTimer);
        retryTimer = setTimeout(function () { if (blocked) back(); }, 5000);
        return false;
      }
      blocked = false;
      clearTimeout(retryTimer);
      if (!writer) { writer = true; emit(true, "claimed"); }
      return true;
    }
    // Resolves true once the lock is held for acquisition n. It stays held until letGo(), or until another tab
    // steals it. A grant for an acquisition that is no longer current is handed straight back.
    function hold(a, opts, n) {
      return new Promise(function (resolve) {
        var mine = 0;
        try {
          Promise.resolve(locks.request(fenceKey(a), opts, function (lock) {
            if (!lock || n !== attempt || a !== acct || release || writer) { resolve(false); return null; }
            mine = ++holdNo;
            return new Promise(function (r) { release = r; resolve(true); });
          })).then(null, function () {
            resolve(false);
            if (mine && mine === holdNo) { release = null; holdNo++; if (a === acct) lose("taken"); }   // stolen
          });
        } catch (e) { resolve(false); }
      });
    }
    // The end of acquisition n: become the writer if it is still current, otherwise hand back what it got.
    function settle(a, n, ok) {
      if (n === attempt) pending = null;
      if (ok && n === attempt) return become(a);
      if (ok) letGo();
      if (n === attempt && !blocked) follow(0);
      return false;
    }
    function claim(start) {
      var a = acct;
      if (!a || writer) return Promise.resolve(writer);
      // Without locks only a start-up claim (or one storage refused) takes the key; coming back only resumes
      // this tab's own claim.
      if (!locks) return Promise.resolve(start || blocked || fence(a) === TAB ? become(a) : false);
      if (pending) return pending;                   // one acquisition at a time
      if (waiting) return Promise.resolve(false);    // already queued for the lease
      abandon();
      var n = attempt;
      pending = hold(a, { ifAvailable: true }, n).then(function (ok) { return settle(a, n, ok); });
      return pending;
    }
    // A visible tab that isn't the writer queues for the lease, and gets it as soon as it is free.
    function follow(delay) {
      clearTimeout(followTimer);
      followTimer = setTimeout(function () {
        var a = acct;
        if (!a || writer || !locks || pending || waiting || blocked || !shown()) return;
        abandon();
        var n = attempt, ac = typeof AbortController === "function" ? new AbortController() : null;
        waiting = ac || { abort: function () {} };
        hold(a, ac ? { signal: ac.signal } : {}, n).then(function (ok) {
          if (n === attempt) waiting = null;
          if (ok && n === attempt) become(a); else if (ok) letGo();
        });
      }, delay);
    }
    function back() {
      if (!acct || writer || !shown()) return;
      settled = claim(false).then(function (ok) { if (!ok && !blocked) emit(false, "busy"); return ok; });
    }
    function away() { abandon(); if (writer || release) lose("away"); }
    if (chan) chan.onmessage = function (e) {
      var m = e && e.data;
      if (!isObj(m) || !acct || m.acct !== acct || m.from === TAB) return;
      if (m.type === "release" && writer) { lose("handed-over"); chan.postMessage({ type: "released", acct: acct, from: TAB }); }
      else if (m.type === "released" && answered) answered();
    };
    if (win.addEventListener) {
      win.addEventListener("storage", function (e) {
        if (!acct || !e || e.key !== fenceKey(acct)) return;
        if (writer && fence(acct) !== TAB) lose("taken");
        else if (!writer) follow(0);                 // someone else writes now: wait behind them
      });
      win.addEventListener("pagehide", away);
      win.addEventListener("pageshow", back);
      win.addEventListener("focus", back);
    }
    if (doc && doc.addEventListener) {
      doc.addEventListener("freeze", away);
      doc.addEventListener("resume", back);
      doc.addEventListener("visibilitychange", function () { if (shown()) back(); else if (!writer) abandon(); });
    }
    return {
      // Work as this account (null: signed out). Resolves once it is known whether this tab writes now.
      useAccount: function (a) {
        if ((a || null) === acct) return settled;
        abandon();
        lose("account");
        acct = a || null;
        blocked = false;
        return (settled = claim(true));
      },
      takeOver: function () {
        var a = acct;
        if (!a || writer) return Promise.resolve(writer);
        if (!locks) return Promise.resolve(become(a));
        abandon();                                   // replaces any acquisition in flight
        var n = attempt;
        pending = hold(a, { ifAvailable: true }, n).then(function (free) {
          if (free || n !== attempt) return free;
          return new Promise(function (resolve) {
            var go = function () {
              go = function () {}; answered = null;
              if (n !== attempt) { resolve(false); return; }   // abandoned meanwhile
              hold(a, { ifAvailable: true }, n).then(function (ok) {
                return ok || n !== attempt ? ok : hold(a, { steal: true }, n);
              }).then(resolve);
            };
            answered = function () { go(); };
            if (chan) chan.postMessage({ type: "release", acct: a, from: TAB });
            setTimeout(function () { go(); }, chan ? 200 : 0);
          });
        }).then(function (ok) { return settle(a, n, ok); });
        return (settled = pending);
      },
      // May this tab write account a now? A failed fencing check drops writer status at once.
      canWrite: function (a) {
        if (!writer && blocked && a && a === acct) back();   // storage refused the claim: try again now
        if (!writer || !a || a !== acct) return false;
        if (fence(a) !== TAB) { lose("taken"); return false; }
        return true;
      },
      // A write outside AppState and DaySync (localStorage key k), fenced the same way.
      setItem: function (k, v) {
        if (!this.canWrite(acct)) return false;
        try { storage.setItem(k, v); return true; } catch (e) { return false; }
      },
      isWriter: function () { return writer; },
      blocked: function () { return blocked; },
      account: function () { return acct; },
      settled: function () { return settled; },
      onChange: function (fn) { if (typeof fn === "function") listeners.push(fn); }
    };
  }

  // ======================================================================================= DaySync
  /*
   * DaySync.create(o) with o: {
   *   client, userId        optional; usually given later through attach()
   *   store, cardio         the app's objects keyed by date; filled and updated in place, never replaced
   *   storage               localStorage (or a stand-in)
   *   onMerged(dates)       days changed by another device, by the writer tab or by an upload's merge: repaint them
   *   onSaveError(err)      a day could not be saved on this device (storage full or blocked)
   *   onSaved()             a day was saved on this device
   *   onStatus()            what status() reports may have changed
   *   onReadOnly()          a change was refused: another tab writes (see the writer lease)
   * }
   * Returns { attach(client, account), persist(date) -> accepted?, flush(), pull(), dirtyDates(), status(),
   * isConnected(), account() }. Only the writer tab stores or uploads anything.
   */
  function createDaySync(o) {
    var storage = o.storage;
    var store = o.store, cardio = o.cardio;
    var win = o.win || (typeof window !== "undefined" ? window : {});
    var acct = null, client = null, gen = 0, inflight = [];
    // Days whose change this device refused to store (full): { doc, paths }, kept and put back over anything
    // that arrives for that day (a download, a reload, an acknowledgement) until it is stored.
    var unsaved = {};
    var flushing = null, flushGen = -1, again = false, timer = null, fails = 0, reason = null;

    function prefix() { return NS + ":" + acct + ":d:"; }
    function keyOf(d) { return prefix() + d; }
    function readRec(d) { var r = readJSON(storage, keyOf(d)); return isObj(r) && typeof r.r === "number" ? r : null; }
    function queued(rec) { return !!rec && ((Array.isArray(rec.q) && rec.q.length > 0) || (Array.isArray(rec.u) && rec.u.length > 0)); }
    function tracking() { return acct !== LOCAL_ACCOUNT; }   // local preview has no server: nothing to queue
    function canWrite() { return !!acct && writer.canWrite(acct); }
    function memDoc(d) { return { t: sanitize(obj(store[d])), c: sanitize(obj(cardio[d])) }; }
    function make(doc, q, u, r) {
      var rec = { t: doc.t, c: doc.c, r: r, w: token() };
      if (q && q.length) rec.q = q;
      if (u && u.length) rec.u = u;
      return rec;
    }
    function tell(fn, arg) { if (fn) { try { fn(arg); } catch (e) { console.error(e); } } }
    // The only way a day reaches storage: by the writer tab, checked at the moment of writing.
    function writeRec(d, rec) {
      if (!canWrite()) return false;
      if (writeJSON(storage, keyOf(d), rec)) return true;
      tell(o.onSaveError, new Error("could not save " + d));
      return false;
    }
    // Put a refused change back on top of what is stored for day d, queued, and store it. Returns whether it is
    // stored now; if not, it stays on screen (and in `unsaved`).
    function resave(d) {
      var u = unsaved[d];
      if (!u) return true;
      var rec = readRec(d), doc = applyPaths(u.paths, u.doc, rec ? docOf(rec) : emptyDoc());
      var next = make(doc, tracking() ? union(validPaths(rec && rec.q), u.paths) : [], validPaths(rec && rec.u), (rec ? rec.r : 0) + 1);
      var ok = writeRec(d, next);
      if (ok) delete unsaved[d];
      if (writer.isWriter() && show(d, next)) notify([d]);
      return ok;
    }
    function notify(dates) { if (dates.length) tell(o.onMerged, dates); }
    // Show a stored record (in place). Returns whether the screen changed.
    function show(d, rec) {
      var doc = docOf(rec);
      if (same(memDoc(d), doc)) return false;
      replaceInPlace(store, d, doc.t); replaceInPlace(cardio, d, doc.c);
      return true;
    }
    function localDates() {
      var p = prefix();
      return storageKeys(storage).filter(function (k) { return k.indexOf(p) === 0; }).map(function (k) { return k.slice(p.length); }).filter(isDayKey);
    }
    // Everything stored for this account, into the app's objects (in place), with refused changes put back.
    function reload() {
      var changed = localDates().filter(function (d) { var rec = readRec(d); return !unsaved[d] && !!rec && show(d, rec); });
      Object.keys(unsaved).forEach(resave);
      return changed;
    }

    // ---- the old shared cache: only for the account the old client was signed in as (noteLegacyOwner), and
    // only by the writer. Every day in it (from the tasks or the cardio cache) is merged gently (applyUnion),
    // never over a field already queued, and queued as such. The old cache is removed only once every one of
    // those days is stored with nothing left in its queue or its unconfirmed set.
    function claimKey() { return NS + ":" + acct + ":legacy"; }
    function claimLegacy() {
      var rawStore = readJSON(storage, LEGACY_STORE), rawCardio = readJSON(storage, LEGACY_CARDIO);
      if (!(isObj(rawStore) || isObj(rawCardio)) || legacyOwner(storage) !== acct || !canWrite()) return;
      var claim = readJSON(storage, claimKey());
      if (isObj(claim) && claim.merged) { retireLegacy(); return; }
      var oldStore = obj(rawStore), oldCardio = obj(rawCardio), used = [], ok = true, changed = [];
      union(Object.keys(oldStore).filter(isDayKey), Object.keys(oldCardio).filter(isDayKey)).forEach(function (d) {
        var doc = { t: sanitize(obj(oldStore[d])), c: sanitize(obj(oldCardio[d])) };
        if (isEmptyDoc(doc)) return;
        used.push(d);
        if (unsaved[d]) { ok = false; return; }      // a refused change is put back first
        var rec = readRec(d), cur = rec ? docOf(rec) : emptyDoc(), qNow = validPaths(rec && rec.q);
        // Never over a field already queued, except a _plan entry: applyUnion keeps the larger of the two.
        var paths = pathsOf(doc).filter(function (p) { return isPlanPath(p) || qNow.indexOf(p) === -1; });
        var next = applyUnion(paths, doc, cur), u = tracking() ? union(validPaths(rec && rec.u), paths) : [];
        if (rec && same(next, cur) && same(u, validPaths(rec.u))) return;
        var nrec = make(next, qNow, u, (rec ? rec.r : 0) + 1);
        if (writeRec(d, nrec)) { if (show(d, nrec)) changed.push(d); } else ok = false;
      });
      notify(changed);
      if (!ok || !canWrite()) return;                // storage full: the claim waits for next time
      writeJSON(storage, claimKey(), { merged: true, dates: used, at: Date.now() });
      retireLegacy();
    }
    function retireLegacy() {
      var claim = readJSON(storage, claimKey());
      if (!isObj(claim) || !claim.merged || !(readJSON(storage, LEGACY_STORE) || readJSON(storage, LEGACY_CARDIO))) return;
      var waiting = (Array.isArray(claim.dates) ? claim.dates : []).some(function (d) {
        var r = isDayKey(d) ? readRec(d) : null;
        return !r || queued(r);
      });
      if (waiting || !canWrite()) return;
      removeKey(storage, LEGACY_STORE);
      removeKey(storage, LEGACY_CARDIO);
      removeKey(storage, LEGACY_DIRTY);
    }

    // ---- saving on the device: the writer only, synchronously, before anything else happens
    function persist(d) {
      if (!acct || !isDayKey(d)) return false;
      var rec = readRec(d);
      if (!canWrite()) {
        // Another tab writes: refuse, and put back what is stored.
        var changed = false;
        if (rec) changed = show(d, rec);
        else if (Object.keys(obj(store[d])).length || Object.keys(obj(cardio[d])).length) { replaceInPlace(store, d, {}); replaceInPlace(cardio, d, {}); changed = true; }
        if (changed) notify([d]);
        tell(o.onReadOnly);
        return false;
      }
      // What changed is the difference from the stored record (only this tab writes it). If the device refuses
      // the write, the record stays as it was: the change stays on screen, the next save finds it again, and the
      // warning stays on.
      var mem = memDoc(d);
      var mine = diffPaths(mem, rec ? docOf(rec) : emptyDoc());
      var next = make(mem, tracking() ? union(validPaths(rec && rec.q), mine) : [], validPaths(rec && rec.u), (rec ? rec.r : 0) + 1);
      if (writeRec(d, next)) { delete unsaved[d]; tell(o.onSaved); schedule(); }
      else unsaved[d] = { doc: clone(mem), paths: union(unsaved[d] ? unsaved[d].paths : [], mine) };
      tell(o.onStatus);
      return true;
    }
    function schedule(delay) {
      if (!client || !acct || !tracking() || !writer.isWriter()) return;
      clearTimeout(timer);
      timer = setTimeout(function () { timer = null; flush(); }, delay == null ? DAY_PUSH_DELAY : Math.max(delay, DAY_PUSH_DELAY));
    }
    function dirtyDates() { return localDates().filter(function (d) { return queued(readRec(d)); }).sort(); }

    if (win.addEventListener) {
      // The writer tab stored a day of this account (so this tab is read-only): show it.
      win.addEventListener("storage", function (e) {
        if (!acct || !e || typeof e.key !== "string" || e.key.indexOf(prefix()) !== 0) return;
        var d = e.key.slice(prefix().length), rec = isDayKey(d) ? readRec(d) : null;
        if (rec && show(d, rec)) notify([d]);
      });
    }
    writer.onChange(function (on) {
      if (!acct || writer.account() !== acct) return;
      gen++;
      cancelAll(inflight);
      clearTimeout(timer);
      flushing = null;
      if (on) {
        // Now the writer: start again from exactly what is stored.
        notify(reload());
        claimLegacy();
        fails = 0; reason = null;
        schedule(0);
      }
      tell(o.onStatus);
    });

    // ---- uploading (the writer only)
    function fail(why) { reason = why; return false; }
    function readOne(ctx, d) {
      return request(ctx.client.from(TABLE).select("log_date, tasks, cardio, updated_at").eq("user_id", ctx.acct).eq("log_date", d), inflight)
        .then(function (res) {
          if (res.error || !Array.isArray(res.data)) { reason = reasonOf(res); return { ok: false }; }
          return { ok: true, row: res.data.filter(function (r) { return r && r.log_date === d; })[0] || null };
        });
    }
    function onto(s, doc) {
      var gentle = s.u.filter(function (p) { return s.q.indexOf(p) === -1; });
      return applyPaths(s.q, s.doc, applyUnion(gentle, s.doc, doc));
    }
    // The server confirmed `merged` for day d. Fields sent and not changed since leave the queue. Returns whether
    // that was stored; if not, the fields stay queued and the next flush redoes it (a read and this step).
    function ack(ctx, d, s, merged) {
      if (ctx.gen !== gen || ctx.acct !== acct) return false;
      if (!resave(d)) return fail("storage");
      var rec = readRec(d), cur = rec ? docOf(rec) : s.doc;
      var q = validPaths(rec && rec.q).filter(function (p) { return !(s.q.indexOf(p) !== -1 && same(getAt(cur, p), getAt(s.doc, p))); });
      var u = validPaths(rec && rec.u).filter(function (p) { return s.u.indexOf(p) === -1; });
      var doc = applyPaths(q, cur, applyUnion(u, cur, merged)), raised = keepPlan(cur, doc);
      if (tracking()) q = union(q, raised);
      var next = make(doc, q, u, (rec ? rec.r : 0) + 1);
      if (!writeRec(d, next)) return fail(writer.isWriter() ? "storage" : "read-only");
      if (show(d, next)) notify([d]);
      if (raised.length) schedule();                       // the server held an older _plan entry: send ours
      return true;
    }
    // Apply the queued fields to the row as it is on the server and write it back only if the row is exactly as
    // read. Losing means read again; after CAS_TRIES, or a refusal, give up for now (the fields stay queued).
    // Never an unconditional write. plain: match on updated_at only (the day is too large to match as JSON).
    function casDay(ctx, d, s, tries, plain) {
      return readOne(ctx, d).then(function (r) {
        if (!r.ok || ctx.gen !== gen) return false;
        var row = r.row, server = row ? rowDoc(row) : emptyDoc();
        var merged = onto(s, server);
        // Written even when the row already holds these values: moving updated_at on makes any older write
        // still on its way (from a tab that has since handed over) fail its compare-and-swap.
        if (!canWrite()) return fail("read-only");
        var write;
        if (row) {
          write = ctx.client.from(TABLE).update({ tasks: merged.t, cardio: merged.c, updated_at: nextStamp(row.updated_at) })
            .eq("user_id", ctx.acct).eq("log_date", d);
          write = row.updated_at == null ? write.is("updated_at", null) : write.eq("updated_at", row.updated_at);
          // Also require the day itself unchanged (jsonb equality), which catches a writer that leaves updated_at
          // alone; skipped when that would make the request URL too long.
          var tj = JSON.stringify(row.tasks == null ? {} : row.tasks), cj = JSON.stringify(row.cardio == null ? {} : row.cardio);
          if (!plain && matchSize(tj, cj) <= URL_LIMIT) write = write.eq("tasks", tj).eq("cardio", cj);
          write = write.select("log_date");
        } else {
          write = ctx.client.from(TABLE).insert({ user_id: ctx.acct, log_date: d, tasks: merged.t, cardio: merged.c, updated_at: nextStamp(null) }).select("log_date");
        }
        return request(write, inflight).then(function (res) {
          if (ctx.gen !== gen) return false;
          if (tooLarge(res)) return plain ? fail("too-large") : casDay(ctx, d, s, tries, true);
          var lost = row ? !res.error && Array.isArray(res.data) && res.data.length === 0 : isDuplicate(res.error);
          if (lost) return tries > 1 ? casDay(ctx, d, s, tries - 1, plain) : fail("conflict");
          if (res.error) return fail(reasonOf(res));
          return ack(ctx, d, s, merged);
        });
      });
    }
    function pushDay(ctx, d) {
      if (ctx.gen !== gen || !canWrite()) return Promise.resolve(false);
      var rec = readRec(d);
      if (!queued(rec)) return Promise.resolve(true);
      return casDay(ctx, d, { doc: docOf(rec), q: validPaths(rec.q), u: validPaths(rec.u) }, CAS_TRIES, false);
    }
    function flushNow() {
      if (!client || !acct || !tracking() || !canWrite()) return Promise.resolve(false);
      if (flushing && flushGen === gen) { again = true; return flushing; }
      var ctx = { client: client, acct: acct, gen: gen };
      // A change this device refused to store (storage full) exists only in memory: store it first, so a first
      // edit on a new day is queued like any other. While one still cannot be stored, the flush has not succeeded.
      Object.keys(unsaved).forEach(resave);
      var stuck = Object.keys(unsaved).length > 0;
      var dates = dirtyDates();
      if (!dates.length) {
        if (stuck) { reason = "storage"; tell(o.onStatus); return Promise.resolve(false); }
        retireLegacy(); fails = 0; reason = null; tell(o.onStatus); return Promise.resolve(true);
      }
      flushGen = gen;
      var run = dates.reduce(function (p, d) {
        return p.then(function (ok) { return pushDay(ctx, d).then(function (one) { return ok && one; }); });
      }, Promise.resolve(true)).then(function (ok) {
        if (flushing === run) flushing = null;
        if (ctx.gen !== gen) return false;
        // A day that could not be stored when this run began (or was refused during it) is tried once more here:
        // a caller that joined this run must not be told "saved" while that day never left this device.
        var held = Object.keys(unsaved);
        held.forEach(resave);
        if (ok && Object.keys(unsaved).length) { ok = false; reason = "storage"; }
        if (ok) { fails = 0; reason = null; retireLegacy(); }
        else { fails++; schedule(backoff(fails)); }   // still queued: try again later, waiting longer each time
        tell(o.onStatus);
        if (again || held.length) { again = false; if (ok && dirtyDates().length) return flushNow(); }
        return ok;
      }, function (e) { if (flushing === run) flushing = null; console.error(e); fails++; reason = reason || "refused"; schedule(backoff(fails)); tell(o.onStatus); return false; });
      flushing = run;
      return run;
    }
    function flush() { return writer.settled().then(flushNow); }

    // ---- downloading (the writer only; the other tabs follow it through storage events)
    // Every day row, oldest first, in pages that follow log_date. Starting after 1970-01-01 leaves the AppState
    // row out of the query itself.
    function fetchAll(ctx) {
      var rows = [], after = SENTINEL, pages = 0;
      function page() {
        return request(ctx.client.from(TABLE).select("log_date, tasks, cardio").eq("user_id", ctx.acct)
          .gt("log_date", after).order("log_date", { ascending: true }).limit(PAGE), inflight).then(function (res) {
          if (ctx.gen !== gen) return { rows: null };
          if (res.error || !Array.isArray(res.data)) { reason = reasonOf(res); return { rows: pages ? rows : null, complete: false }; }
          pages++;
          var got = res.data.filter(function (r) { return r && isDayKey(r.log_date) && r.log_date > after; });
          if (!got.length) return { rows: rows, complete: true };
          rows = rows.concat(got);
          after = got[got.length - 1].log_date;
          return pages > 2000 ? { rows: rows, complete: false } : page();
        });
      }
      return page();
    }
    // ok is true only if every queued day went up and every row came down and was stored; error says why not.
    function pull() {
      return writer.settled().then(function () {
        if (!client || !acct || !tracking()) return { ok: false, changed: [] };
        if (!canWrite()) return { ok: false, error: "read-only", changed: [] };
        var ctx = { client: client, acct: acct, gen: gen };
        return flushNow().then(function (pushed) {
          if (ctx.gen !== gen) return { ok: false, changed: [] };
          var pushReason = pushed ? null : reason;
          var startRev = {};
          localDates().forEach(function (d) { var r = readRec(d); startRev[d] = r ? r.r : 0; });
          return fetchAll(ctx).then(function (res) {
            if (ctx.gen !== gen || !res.rows) return { ok: false, error: pushReason || reason, changed: [] };
            var changed = [], failed = false, correct = false;
            res.rows.forEach(function (row) {
              var d = row.log_date, doc = rowDoc(row), rec = readRec(d), cur = rec ? rec.r : 0;
              if (unsaved[d]) { if (!resave(d)) failed = true; return; }   // a refused change goes first (queued)
              if (queued(rec)) return;                             // waiting to go up: ours is newer
              if (cur !== (startRev[d] || 0)) return;              // changed since this download began
              var raised = rec ? keepPlan(docOf(rec), doc) : [];    // never lower a _plan entry we hold
              if (rec && same(docOf(rec), doc) && !raised.length) return;
              var next = make(doc, tracking() ? raised : null, null, cur + 1);
              if (!writeRec(d, next)) { failed = true; return; }
              if (raised.length) correct = true;
              if (show(d, next)) changed.push(d);
            });
            notify(changed);
            if (correct) schedule();
            var ok = pushed !== false && res.complete && !failed;
            tell(o.onStatus);
            return { ok: ok, error: ok ? null : (pushReason || (failed ? (writer.isWriter() ? "storage" : "read-only") : reason)), changed: changed };
          });
        });
      });
    }

    var api = {
      // Work as this account (null: signed out). A different account reloads the store from its own records.
      attach: function (c, userId) {
        gen++;
        cancelAll(inflight);
        clearTimeout(timer);
        client = c || null;
        var next = userId || null;
        if (next !== acct) {
          acct = next;
          Object.keys(store).forEach(function (d) { delete store[d]; });
          Object.keys(cardio).forEach(function (d) { delete cardio[d]; });
          unsaved = {};
          if (acct) reload();
        }
        flushing = null; fails = 0; reason = null;
        writer.useAccount(acct);
        claimLegacy();
        schedule(0);
        tell(o.onStatus);
      },
      persist: persist,
      flush: flush,
      pull: pull,
      dirtyDates: dirtyDates,
      // pending: days not yet confirmed by the server; unsaved: days not stored on this device; failing: uploads
      // that failed in a row; reason: why (offline, signed-out, refused, too-large, conflict, storage, read-only);
      // readOnly: another tab is the writer.
      status: function () {
        return { pending: acct && tracking() ? dirtyDates().length : 0, unsaved: Object.keys(unsaved).length, failing: fails, reason: reason,
          connected: !!(client && acct && tracking()), readOnly: !!acct && !writer.isWriter() };
      },
      isUnsaved: function (d) { return has(unsaved, d); },
      clearUnsaved: function (d) { if (has(unsaved, d)) { delete unsaved[d]; tell(o.onStatus); } },
      isConnected: function () { return !!(client && acct && tracking()); },
      account: function () { return acct; }
    };
    if (o.userId) api.attach(o.client, o.userId);
    return api;
  }

  // ======================================================================================= merges for AppState
  function posInt(v) { return typeof v === "number" && v % 1 === 0 && v > 0 && v < 100000 ? v : 0; }
  // The newer of two values by a timestamp field; equal stamps fall back to a fixed order so every device
  // picks the same one.
  function newest(x, y, tx, ty) {
    if (tx > ty) return x;
    if (ty > tx) return y;
    return canon(x === undefined ? null : x) >= canon(y === undefined ? null : y) ? x : y;
  }
  function maxStamps(a, b) {
    var out = dict();
    [a, b].forEach(function (m) {
      keysOf(m).forEach(function (k) { var t = num(m[k]); if (!has(out, k) || t > out[k]) out[k] = t; });
    });
    return out;
  }
  // { key: [0 or 1, t] } maps (explicit off/on with a stamp): the newest per key; at the same stamp, off wins.
  function mergeToggles(a, b) {
    var out = dict();
    [a, b].forEach(function (x) {
      keysOf(x).forEach(function (k) {
        var e = x[k];
        if (!Array.isArray(e) || (e[0] !== 0 && e[0] !== 1)) return;
        if (!has(out, k) || num(e[1]) > out[k][1] || (num(e[1]) === out[k][1] && e[0] < out[k][0])) out[k] = [e[0], num(e[1])];
      });
    });
    return out;
  }
  function planKey(p) { return p.i ? "i:" + p.i : "o:" + [p.id, p.start, p.book || "", p.per || ""].join("|"); }
  /*
   * "bible" (bible.js). Shape, all fields optional:
   *   last  { book, chapter, verse, done?, t }    where you are; the newest t wins
   *   read  { book: [chapters] }                  union across devices...
   *   rx    { "book|chapter": [0 or 1, t] }       ...then each explicit un-mark (0) or re-mark (1), newest per chapter
   *   marks [{ book, chapter, verse, t }]          union by verse; t = when it was added
   *   mx    { "book|chapter|verse": t }           deletions; a bookmark goes if deleted at or after it was added
   *   plan  { id, start, done: [days], dx?: { day: [0 or 1, t] }, i?, book?, per? } | null
   *         tp: when the plan was set, changed or stopped. The same plan instance (same i; without i, same id,
   *         start, book and per) merges its days: union, then each explicit untick/retick, newest per day.
   *         Different instances (a plan restarted) take the newest by tp.
   *   prefs { size, numbers, t }                  newest t
   *   ps    number, tps: t                        the Psalter cursor; newest
   * Saved state from before timestamps (no t) still merges: it counts as oldest.
   */
  function mergeBible(a, b) {
    a = obj(a); b = obj(b);
    var out = {};
    var last = newest(a.last, b.last, num(obj(a.last).t), num(obj(b.last).t));
    out.last = isObj(last) ? clone(last) : null;

    var read = dict();
    [a.read, b.read].forEach(function (r) {
      keysOf(r).forEach(function (book) {
        if (Array.isArray(r[book])) r[book].forEach(function (c) { if (posInt(c)) { if (!has(read, book)) read[book] = dict(); read[book][c] = 1; } });
      });
    });
    var rx = mergeToggles(a.rx, b.rx);
    Object.keys(rx).forEach(function (k) {
      var cut = k.lastIndexOf("|"), book = k.slice(0, cut), c = posInt(+k.slice(cut + 1));
      if (!safeKey(book) || !c) return;
      if (rx[k][0] === 0) { if (has(read, book)) delete read[book][c]; }
      else { if (!has(read, book)) read[book] = dict(); read[book][c] = 1; }
    });
    out.read = {};
    Object.keys(read).sort().forEach(function (book) {
      var list = Object.keys(read[book]).map(Number).sort(function (x, y) { return x - y; });
      if (list.length) out.read[book] = list;
    });
    if (Object.keys(rx).length) out.rx = plain(rx);

    var mx = maxStamps(a.mx, b.mx);
    var marks = dict();
    [a.marks, b.marks].forEach(function (list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (m, i) {
        if (!isObj(m) || !safeKey(m.book) || !posInt(m.chapter) || !posInt(m.verse)) return;
        var k = m.book + "|" + m.chapter + "|" + m.verse;
        var t = typeof m.t === "number" ? m.t : -(i + 1);        // old bookmarks keep their order, oldest last
        if (!has(marks, k) || t > marks[k].t) marks[k] = { book: m.book, chapter: m.chapter, verse: m.verse, t: t };
      });
    });
    out.marks = Object.keys(marks).filter(function (k) { return !has(mx, k) || mx[k] < marks[k].t; })
      .map(function (k) { return marks[k]; })
      .sort(function (x, y) { return y.t - x.t || (x.book + x.chapter + "|" + x.verse < y.book + y.chapter + "|" + y.verse ? -1 : 1); });
    var mxKeys = Object.keys(mx).sort(function (x, y) { return mx[y] - mx[x] || (x < y ? -1 : 1); }).slice(0, 500);
    if (mxKeys.length) { out.mx = {}; mxKeys.forEach(function (k) { out.mx[k] = mx[k]; }); }

    var tpa = num(a.tp) || num(obj(a.plan).t), tpb = num(b.tp) || num(obj(b.plan).t);
    var pa = isObj(a.plan) ? a.plan : null, pb = isObj(b.plan) ? b.plan : null;
    if (pa && pb && planKey(pa) === planKey(pb)) {
      var days = dict();
      [pa.done, pb.done].forEach(function (l) { if (Array.isArray(l)) l.forEach(function (d) { if (typeof d === "number" && d >= 0 && d % 1 === 0) days[d] = 1; }); });
      var dx = mergeToggles(pa.dx, pb.dx);
      Object.keys(dx).forEach(function (d) { if (dx[d][0] === 0) delete days[d]; else if (/^\d+$/.test(d)) days[d] = 1; });
      out.plan = clone(newest(pa, pb, tpa, tpb));
      out.plan.done = Object.keys(days).map(Number).sort(function (x, y) { return x - y; });
      if (Object.keys(dx).length) out.plan.dx = plain(dx); else delete out.plan.dx;
    } else out.plan = clone(newest(pa, pb, tpa, tpb)) || null;
    if (tpa || tpb) out.tp = Math.max(tpa, tpb);

    var prefs = newest(a.prefs, b.prefs, num(obj(a.prefs).t), num(obj(b.prefs).t));
    if (isObj(prefs)) out.prefs = clone(prefs);
    var tsa = num(a.tps), tsb = num(b.tps);
    out.ps = tsa === tsb ? Math.max(num(a.ps), num(b.ps)) : tsa > tsb ? num(a.ps) : num(b.ps);
    if (tsa || tsb) out.tps = Math.max(tsa, tsb);
    return out;
  }
  /*
   * "srs" (deck.js). Shape:
   *   v 1
   *   c  { id: [due, box, lapses?, suspended?, t?] }  per card the entry with the latest t (review or change) wins
   *   m  { id: [French, English, t?] }                hand-added cards, per id, newest t
   *   x  [ids], xt { id: t }                          deleted cards (union); a hand card re-added after its deletion
   *                                                   (m t > xt) comes back, with only a schedule newer than that
   *   a  { story id: day }                            stories added; union, earliest day
   *   s  { n, r, t? }                                 settings; newest t
   *   dd { device: [day, new words introduced, cards graded] }   per device, today's counters (they add up);
   *                                                   same device: the later day, then the larger of each
   *   d  [day, introduced, graded]                    the single counter older versions kept; the larger of each
   */
  function mergeSrs(a, b) {
    a = obj(a); b = obj(b);
    var out = { v: 1, c: {}, m: {}, a: {}, x: [] };
    var ca = obj(a.c), cb = obj(b.c);
    keysOf(ca).concat(keysOf(cb)).forEach(function (id) {
      if (has(out.c, id)) return;
      var ea = has(ca, id) ? ca[id] : null, eb = has(cb, id) ? cb[id] : null;
      if (!Array.isArray(ea)) { if (Array.isArray(eb)) out.c[id] = clone(eb); return; }
      if (!Array.isArray(eb)) { out.c[id] = clone(ea); return; }
      var ta = num(ea[4]), tb = num(eb[4]);
      if (ta !== tb) { out.c[id] = clone(ta > tb ? ea : eb); return; }
      out.c[id] = clone(num(ea[1]) !== num(eb[1]) ? (num(ea[1]) > num(eb[1]) ? ea : eb)
        : num(ea[0]) !== num(eb[0]) ? (num(ea[0]) > num(eb[0]) ? ea : eb) : newest(ea, eb, 0, 0));
    });
    var ma = obj(a.m), mb = obj(b.m);
    keysOf(ma).concat(keysOf(mb)).forEach(function (id) {
      if (has(out.m, id)) return;
      var ea = has(ma, id) ? ma[id] : null, eb = has(mb, id) ? mb[id] : null;
      var v = !Array.isArray(ea) ? eb : !Array.isArray(eb) ? ea : newest(ea, eb, num(ea[2]), num(eb[2]));
      if (Array.isArray(v)) out.m[id] = clone(v);
    });
    var xt = maxStamps(a.xt, b.xt);
    var x = dict();
    [a.x, b.x].forEach(function (l) { if (Array.isArray(l)) l.forEach(function (id) { if (safeKey(id)) x[id] = 1; }); });
    Object.keys(x).sort().forEach(function (id) {
      var when = num(xt[id]);
      if (out.m[id] && num(out.m[id][2]) > when) {
        // Re-added by hand after the deletion: keep it, but never a schedule from before the deletion.
        if (out.c[id] && num(out.c[id][4]) <= when) delete out.c[id];
        delete xt[id];
        return;
      }
      out.x.push(id);
      delete out.m[id];
      delete out.c[id];
    });
    Object.keys(xt).forEach(function (id) { if (out.x.indexOf(id) === -1) delete xt[id]; });
    if (Object.keys(xt).length) out.xt = plain(xt);
    [a.a, b.a].forEach(function (s) {
      keysOf(s).forEach(function (id) { var d = num(s[id]); if (!has(out.a, id) || d < out.a[id]) out.a[id] = d; });
    });
    var sa = obj(a.s), sb = obj(b.s);
    var s = Object.keys(sa).length || Object.keys(sb).length ? newest(sa, sb, num(sa.t), num(sb.t)) : null;
    if (isObj(s) && Object.keys(s).length) out.s = clone(s);
    var da = Array.isArray(a.d) ? a.d : null, db = Array.isArray(b.d) ? b.d : null;
    if (da || db) {
      if (!da) out.d = clone(db);
      else if (!db) out.d = clone(da);
      else if (num(da[0]) === num(db[0])) out.d = [num(da[0]), Math.max(num(da[1]), num(db[1])), Math.max(num(da[2]), num(db[2]))];
      else out.d = clone(num(da[0]) > num(db[0]) ? da : db);
    }
    var dd = dict(), latest = 0;
    [a.dd, b.dd].forEach(function (m) {
      keysOf(m).forEach(function (dev) {
        var e = m[dev];
        if (!Array.isArray(e)) return;
        var v = [num(e[0]), num(e[1]), num(e[2])], cur = dd[dev];
        if (!cur || v[0] > cur[0]) dd[dev] = v;
        else if (v[0] === cur[0]) dd[dev] = [v[0], Math.max(v[1], cur[1]), Math.max(v[2], cur[2])];
        latest = Math.max(latest, v[0]);
      });
    });
    Object.keys(dd).forEach(function (dev) { if (dd[dev][0] < latest - 7) delete dd[dev]; });
    if (Object.keys(dd).length) out.dd = plain(dd);
    return out;
  }
  /*
   * "habits" (index.html: the editable daily list). Shape:
   *   items { <id>: { label, emoji, days, order, hidden, del, t } }
   *     id      one of the 14 built-in ids (HABIT_IDS) or a custom id "c-" + 4 to 16 of [a-z0-9]
   *     label   1 to 60 characters (trimmed); required for a custom habit, an override for a built-in
   *     emoji   up to 16 characters; optional
   *     days    the weekdays it is on the list, ints 0 (Sunday) to 6; absent = every day
   *     order   a number from -1e9 to 1e9; the list is sorted by order, then built-in position, then id (so
   *             ties are always in the same order); a built-in without one keeps its place in HABIT_IDS
   *     hidden  true: kept but off the list
   *     del     true: a deleted custom habit (a tombstone: label and emoji stay so History can name it);
   *             built-ins are never deleted, only hidden
   *     t       ms (a whole number up to 2^51); every change stamps the item it changes, at least one past its
   *             previous t
   * A built-in with no item has its defaults (every day, shown, original place, label and emoji). Per id the
   * item with the newest t wins; equal stamps pick by content, so every device ends with the same one. The merge
   * is commutative, associative and idempotent: it never drops an accepted item or tombstone because of the order
   * copies arrive in. Anything invalid is dropped. The app refuses to add a task once the map holds HABITS_LIMIT
   * items (tombstones included); HABITS_HARD is only a bound against hostile data, and it keeps the built-ins and
   * the lowest custom ids, a choice that depends on the ids alone, never on merge order.
   *
   * Each day's tasks._plan records which habits were on that day's list, one entry per habit this device knows
   * (all built-ins, custom habits including deleted ones, and anything the day already listed): the number
   * rev * 2 + on, where rev is the habit item's t (0 for a built-in with no item) and on is 1 if it was on the
   * list, else 0. A habit's place on a given day follows from its definition and the weekday, so the entry from
   * the newer definition is simply the larger number: wherever two copies of an entry meet (an upload,
   * applyPaths; an adopted download, acknowledgement or old cache, keepPlan and applyUnion; a new save, planMap)
   * the larger stays, whatever order they arrive in, and an entry never goes down. A plain 1 or 0
   * reads the same way (on or off, rev 0). Counting takes entries whose low bit is 1. A day with nothing on its
   * list is still a non-empty map (all even numbers), so it survives field-level sync. An id this device
   * doesn't know keeps the value the day already had. A day without _plan is from before the list was editable
   * and counts the 14 built-ins.
   */
  var HABITS_LIMIT = 200, HABITS_HARD = 1000, HABIT_T_MAX = Math.pow(2, 51);
  function cleanHabit(id, e) {
    if (!safeKey(id) || !isObj(e)) return null;
    var builtin = HABIT_IDS.indexOf(id) !== -1;
    if (!builtin && !CUSTOM_HABIT.test(id)) return null;
    var out = {};
    var label = typeof e.label === "string" ? e.label.trim().slice(0, 60).trim() : "";
    if (label) out.label = label; else if (!builtin) return null;
    var emoji = typeof e.emoji === "string" ? e.emoji.trim() : "";
    if (emoji && emoji.length <= 16) out.emoji = emoji;
    if (Array.isArray(e.days)) {
      var seen = {};
      e.days.forEach(function (d) { if (typeof d === "number" && d % 1 === 0 && d >= 0 && d <= 6) seen[d] = 1; });
      out.days = Object.keys(seen).map(Number).sort(function (x, y) { return x - y; });
    }
    if (typeof e.order === "number" && isFinite(e.order) && Math.abs(e.order) <= 1e9) out.order = e.order;
    if (["morning","daytime","evening","anytime"].indexOf(e.period) !== -1) out.period = e.period;
    if (e.hidden === true) out.hidden = true;
    if (e.del === true && !builtin) out.del = true;
    out.t = typeof e.t === "number" && e.t > 0 && e.t <= HABIT_T_MAX ? Math.floor(e.t) : 0;
    return out;
  }
  // The hard bound: built-ins, then custom ids in id order. Keeping "the N lowest ids" of a union gives the same
  // set however the union was built, so bounding inside every merge stays order independent.
  function boundHabits(byId) {
    var ids = Object.keys(byId), custom = ids.filter(function (id) { return HABIT_IDS.indexOf(id) === -1; }).sort();
    var keep = ids.filter(function (id) { return HABIT_IDS.indexOf(id) !== -1; }).concat(custom).slice(0, HABITS_HARD).sort();
    var out = { items: {} };
    keep.forEach(function (id) { out.items[id] = byId[id]; });
    return out;
  }
  function cleanHabits(v) {
    var items = obj(obj(v).items), byId = dict();
    keysOf(items).forEach(function (id) { var e = cleanHabit(id, items[id]); if (e) byId[id] = e; });
    return boundHabits(byId);
  }
  function mergeHabits(a, b) {
    var ia = cleanHabits(a).items, ib = cleanHabits(b).items, byId = dict();
    keysOf(ia).concat(keysOf(ib)).forEach(function (id) {
      if (byId[id]) return;
      var x = has(ia, id) ? ia[id] : undefined, y = has(ib, id) ? ib[id] : undefined;
      byId[id] = clone(x === undefined ? y : y === undefined ? x : newest(x, y, x.t, y.t));
    });
    return boundHabits(byId);
  }
  // Every habit that can be on the list (all built-ins, and custom habits not deleted), in list order:
  // [{ id, builtin, idx, order, days (null = every day), hidden }]. items: a cleaned "habits" value's items.
  // An optional presentation order lets Today and Edit list share a default without reordering historical plans.
  function habitList(items, presentation) {
    items = obj(items);
    var out = [];
    HABIT_IDS.forEach(function (id, i) {
      var it = has(items, id) && isObj(items[id]) ? items[id] : {};
      var rank = Array.isArray(presentation) ? presentation.indexOf(id) : i;
      if (rank < 0) rank = i;
      out.push({ id: id, builtin: true, idx: rank, order: typeof it.order === "number" ? it.order : rank, days: Array.isArray(it.days) ? it.days : null, hidden: !!it.hidden });
    });
    keysOf(items).forEach(function (id) {
      var it = items[id];
      if (HABIT_IDS.indexOf(id) !== -1 || !CUSTOM_HABIT.test(id) || !isObj(it) || it.del) return;
      out.push({ id: id, builtin: false, idx: HABIT_IDS.length, order: typeof it.order === "number" ? it.order : 1000, days: Array.isArray(it.days) ? it.days : null, hidden: !!it.hidden });
    });
    return out.sort(function (a, b) { return a.order - b.order || a.idx - b.idx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
  }
  function isHabitId(id) { return typeof id === "string" && (HABIT_IDS.indexOf(id) !== -1 || CUSTOM_HABIT.test(id)); }
  function weekdayOf(dateKey) { return new Date(dateKey + "T00:00:00").getDay(); }
  // The habits that count on dateKey, in list order. Today (todayKey): the live list for today's weekday. A past
  // day: its _plan entries with the low bit set (an empty or all-off _plan: nothing); without _plan: the 14 built-ins.
  function planFor(items, dateKey, todayKey, day) {
    var list = habitList(items);
    if (dateKey === todayKey) {
      var wd = weekdayOf(dateKey);
      return list.filter(function (h) { return !h.hidden && (!h.days || h.days.indexOf(wd) !== -1); }).map(function (h) { return h.id; });
    }
    var p = isObj(day) ? day._plan : null;
    if (!isObj(p)) return HABIT_IDS.slice();
    var rank = dict();
    list.forEach(function (h, i) { rank[h.id] = i; });
    return Object.keys(p).filter(function (id) { var v = planEntry(p[id]); return v !== -1 && v % 2 === 1 && isHabitId(id); }).sort(function (a, b) {
      var ra = has(rank, a) ? rank[a] : 1e6, rb = has(rank, b) ? rank[b] : 1e6;
      return ra - rb || (a < b ? -1 : a > b ? 1 : 0);
    });
  }
  // The _plan to store for today, given what the day has now (see the note above): each known habit's entry from
  // the current definition, unless the day already holds a larger one (from a newer definition elsewhere).
  function planMap(items, todayKey, prev) {
    items = obj(items);
    var next = {}, on = dict();
    planFor(items, todayKey, todayKey, null).forEach(function (id) { on[id] = 1; });
    var known = HABIT_IDS.concat(keysOf(items).filter(function (id) { return CUSTOM_HABIT.test(id); }));
    function rev(id) { return has(items, id) && isObj(items[id]) ? num(items[id].t) : 0; }
    known.forEach(function (id) { next[id] = rev(id) * 2 + (on[id] ? 1 : 0); });
    if (isObj(prev)) keysOf(prev).forEach(function (id) {
      var v = planEntry(prev[id]);
      if (v === -1 || !isHabitId(id)) return;
      if (!has(next, id) || v > next[id]) next[id] = v;     // unknown here, or from a newer definition: kept
    });
    var out = {};
    Object.keys(next).sort().forEach(function (id) { out[id] = next[id]; });
    return out;
  }
  // Has anything been saved for this day (tasks or cardio)? A day nobody has touched stays empty.
  function daySaved(day, cardio) { return (isObj(day) && Object.keys(day).length > 0) || (isObj(cardio) && Object.keys(cardio).length > 0); }
  // Today's saved day brought in line with the list: sets day._plan and returns true if it changed. Only for a
  // day with something saved, in tasks or cardio (an untouched day gets its _plan with its first save).
  function reconcileDay(items, todayKey, day, cardio) {
    if (!isObj(day) || !daySaved(day, cardio)) return false;
    var next = planMap(items, todayKey, day._plan);
    if (isObj(day._plan) && same(day._plan, next)) return false;
    day._plan = next;
    return true;
  }
  // items with changes applied: patches { id: { field: value } } (undefined, null or false removes a field), each
  // changed item stamped t = max(now, previous t + 1, rev of today's _plan entry for it + 1), so an edit always
  // outranks the definition today's saved plan was made from, even one that hasn't arrived here yet (a slow clock
  // can't lose it). plan: today's tasks._plan, optional. Returns a new map (the input is not changed), or null if
  // a stamp would pass the 2^51 ceiling (the caller refuses the edit rather than store a stamp of 0).
  function editHabits(items, patches, now, plan) {
    var overflow = false;
    var out = {};
    keysOf(obj(items)).forEach(function (id) { out[id] = items[id]; });
    keysOf(obj(patches)).forEach(function (id) {
      if (!isHabitId(id)) return;
      var prev = has(out, id) && isObj(out[id]) ? out[id] : {}, next = {};
      Object.keys(prev).forEach(function (k) { next[k] = prev[k]; });
      keysOf(patches[id]).forEach(function (k) {
        var v = patches[id][k];
        if (v === undefined || v === null || v === false) delete next[k]; else next[k] = v;
      });
      var planned = planEntry(isObj(plan) && has(plan, id) ? plan[id] : undefined);
      next.t = Math.max(Math.floor(num(now)), num(prev.t) + 1, planned === -1 ? 0 : Math.floor(planned / 2) + 1);
      if (next.t > HABIT_T_MAX) overflow = true;
      out[id] = next;
    });
    return overflow ? null : out;
  }
  // Is this device's definition of habit id older than the one today's saved plan was made from (the day arrived
  // before the list)?
  function isStale(items, id, plan) {
    var v = planEntry(isObj(plan) && has(plan, id) ? plan[id] : undefined);
    if (v === -1 || !isHabitId(id)) return false;
    var it = has(obj(items), id) && isObj(items[id]) ? items[id] : null, rev = Math.floor(v / 2);
    return it ? rev > num(it.t) : rev > 0;
  }
  // May an edit to an existing habit go ahead now? Decided at once, never by waiting:
  //   "stale"    online and isStale: refuse (change nothing); the page fetches the list in the background and the
  //              user repeats the edit against the newer definition
  //   "deleted"  the habit is deleted here: an ordinary edit is skipped (the tombstone's label stays); only
  //              undo (restoring it) may change it
  //   "ok"       otherwise; offline (online false) a stale definition is edited as is: the newest change wins
  function checkEdit(items, id, plan, online, undo) {
    var it = has(obj(items), id) && isObj(items[id]) ? items[id] : null;
    if (it && it.del && !undo) return "deleted";
    if (online !== false && isStale(items, id, plan)) return "stale";
    return "ok";
  }
  // Habits whose entry in today's saved plan has the same rev as the live definition but the other on/off bit:
  // two different definitions were stamped with the same t (the list merge picked one, the plan the larger
  // entry). The writer settles it by stamping each again, unchanged, at rev + 1 (editHabits with now 0), which
  // every device does identically from the merged list, and saving today's plan from that.
  function planConflicts(items, todayKey, day) {
    var p = isObj(day) ? day._plan : null;
    if (!isObj(p)) return [];
    var want = planMap(items, todayKey, null);
    return keysOf(p).filter(function (id) {
      var v = planEntry(p[id]), w = has(want, id) ? want[id] : -1;
      return v !== -1 && w !== -1 && Math.floor(v / 2) === Math.floor(w / 2) && v !== w;
    });
  }
  // Moving list[i] one place up (dir -1) or down (+1): { id: { order } } for the fewest items that need a new
  // order, so the moved habit lands exactly one place over. If the two items it moves between share an order
  // (two devices appended at once), that tied group is first spread out within the gap after it.
  function moveHabit(list, i, dir) {
    var j = i + dir;
    if (!list[i] || j < 0 || j >= list.length) return null;
    var rest = list.filter(function (h, k) { return k !== i; }).map(function (h) { return { id: h.id, order: h.order, was: h.order }; });
    var bi = dir < 0 ? j : j - 1;               // the passed neighbour's index in rest
    var ai = bi + dir;                          // the one beyond it, if any
    // A finite order strictly beyond the edge, or strictly between both neighbours; null if there is none.
    function place() {
      var b = rest[bi], a = rest[ai], o = a ? (a.order + b.order) / 2 : b.order + dir;
      if (!isFinite(o) || Math.abs(o) > 1e9) return null;           // outside what validation accepts
      if (!a) return dir < 0 ? (o < b.order ? o : null) : (o > b.order ? o : null);
      var lo = Math.min(a.order, b.order), hi = Math.max(a.order, b.order);
      return o > lo && o < hi ? o : null;
    }
    var o = place();
    if (o === null) {
      var x = rest[bi].order, group = rest.filter(function (h) { return h.order === x; });
      var after = rest.filter(function (h) { return h.order > x; }).reduce(function (m, h) { return Math.min(m, h.order); }, Infinity);
      var step = ((after === Infinity ? x + group.length : after) - x) / group.length;
      var spread = group.map(function (h, k) { return x + k * step; });
      // Every spread order must itself be valid, or validation would drop it and move the task elsewhere.
      if (isFinite(step) && step > 0 && spread.every(function (v) { return isFinite(v) && Math.abs(v) <= 1e9; })) {
        group.forEach(function (h, k) { h.order = spread[k]; });
        o = place();
      } else o = null;
      if (o === null) { rest.forEach(function (h, k) { h.order = k; }); o = place(); }   // out of precision: renumber
    }
    var out = {};
    out[list[i].id] = { order: o };
    rest.forEach(function (h) { if (h.order !== h.was) out[h.id] = { order: h.order }; });
    return out;
  }
  // May task id be saved as a new task (see HABITS_LIMIT)? Only an id that already is an item bypasses the limit.
  function canAddHabit(items, id) {
    items = obj(items);
    if (typeof id === "string" && has(items, id) && isObj(items[id])) return true;
    return keysOf(items).length < HABITS_LIMIT;
  }
  var Habits = {
    HABIT_IDS: HABIT_IDS.slice(), CUSTOM_RE: CUSTOM_HABIT, LIMIT: HABITS_LIMIT, HARD: HABITS_HARD,
    clean: cleanHabits, merge: mergeHabits, list: habitList, isId: isHabitId, planFor: planFor, planMap: planMap,
    reconcileDay: reconcileDay, planConflicts: planConflicts, isStale: isStale, checkEdit: checkEdit, daySaved: daySaved, planEntry: planEntry, edit: editHabits, move: moveHabit, canAdd: canAddHabit
  };

  // ======================================================================================= AppState
  // env: { storage, win }
  // Civil-day arithmetic on whole UTC days, with no Date object (so years 0 to 99 and 9999 are safe).
  function civilNum(y, m, d) {
    y -= m <= 2 ? 1 : 0;
    var era = Math.floor(y / 400), yoe = y - era * 400;
    var doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
  }
  function dayNum(s) { return civilNum(+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10)); }
  function pad(n, w) { var s = String(n); while (s.length < w) s = "0" + s; return s; }
  // A day number back to "YYYY-MM-DD", or "" outside the years 0000 to 9999.
  function numDay(z) {
    z += 719468;
    var era = Math.floor(z / 146097), doe = z - era * 146097;
    var yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    var doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)), mp = Math.floor((5 * doy + 2) / 153);
    var d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp + (mp < 10 ? 3 : -9), y = yoe + era * 400 + (m <= 2 ? 1 : 0);
    return y < 0 || y > 9999 ? "" : pad(y, 4) + "-" + pad(m, 2) + "-" + pad(d, 2);
  }
  function monthLen(y, m) { return m === 2 ? (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].indexOf(m) !== -1 ? 30 : 31; }
  // One-off plans live across dates. A change to a single item never overwrites
  // edits to other items. Order-independent ties make replays converge.
  var Agenda = (function () {
    var upper = Math.pow(2, 51);
    var idRE = /^(?:p-[a-f0-9]{24}|d-\d{8}-[a-z0-9-]{1,52})$/;
    function dateOK(d) {
      if (typeof d !== "string" || !/^\d{4}-\d\d-\d\d$/.test(d)) return false;
      var n = Date.parse(d + "T12:00:00Z");
      return isFinite(n) && new Date(n).toISOString().slice(0, 10) === d;
    }
    function eastern(at) {
      var m = {};
      new Intl.DateTimeFormat("en-US", { timeZone:"America/New_York", year:"numeric", month:"2-digit", day:"2-digit" })
        .formatToParts(new Date(at === undefined ? Date.now() : at)).forEach(function (p) { m[p.type] = p.value; });
      return m.year + "-" + m.month + "-" + m.day;
    }
    // The Someday sentinel: a task filed under Someday has this day and nothing else marks it (spec section 4).
    var SOMEDAY = "9999-12-31", LAST_REAL = "9999-12-30", NOTE_MAX = 2000, DEADLINE_SOON = 3;
    // n days after d. Past year 9999 the result is not a valid day (dateOK refuses it): edit() never shifts to
    // or from SOMEDAY, and the new model code uses civil-day numbers (dayNum / numDay) instead.
    function shift(d, n) {
      return new Date(Date.parse(d + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
    }
    // n (>= 0) days after a valid day d, for upper bounds: never past SOMEDAY, so it always compares correctly.
    function upTo(d, n) { return numDay(dayNum(d) + n) || SOMEDAY; }
    // Each field changed by the user gets its own clock. A duplicate import
    // starts with zero clocks, so it cannot erase an edit from another device.
    var fields = ["title", "day", "star", "done", "period", "kind", "time", "endTime", "end", "tags", "note", "deadline", "skip", "rec"];
    // Anytime has no required field or clock on tasks from earlier releases.
    var periods = ["morning", "daytime", "evening", ""];
    // Planner fields (optional, each with its own clock, absent on rows from earlier releases):
    //   kind      "" (task) | "event"
    //   time, endTime  "" | "HH:MM" (24-hour Eastern)
    //   end       "" | inclusive last day
    //   tags      sorted unique list of up to 8 context names
    //   note      a string of at most NOTE_MAX characters, newlines allowed, no other control characters
    //   deadline  "" | a day other than SOMEDAY (tasks only; independent of day)
    //   skip      false | true: a closed occurrence that was skipped rather than completed (read with done)
    //   rec       null | a repeat rule (recOK, "Recurring tasks" below), one clocked unit
    // A field at its default with no clock is omitted, so an old row stays byte-for-byte what it was. A
    // non-default value always carries a clock (the row's t when none was given), so a copy from a release that
    // does not know the field (which drops it) never beats it.
    //   steps     { <sid>: { text, order, t, del?, on?, onAt? } }: a checklist merged step by step (mergeSteps),
    //             not in `fields` and with no row-level clock: a union cannot be erased by a copy without it.
    // valid() checks each field on its own; rules between fields (endTime needs time, end not before day, events
    // are not completed) are checked by edit() for the fields a patch touches. Merging edits from two devices can
    // still combine them, so readers use span() and the selectors below, which tolerate that (they ignore
    // deadline, rec and steps on events, and time and end on Someday rows).
    var OPTIONAL = { period: 1, kind: 1, time: 1, endTime: 1, end: 1, tags: 1, note: 1, deadline: 1, skip: 1, rec: 1 };
    var PLANNER = ["kind", "time", "endTime", "end", "tags", "note", "deadline", "skip", "rec"];
    var timeRE = /^(?:[01]\d|2[0-3]):[0-5]\d$/, tagRE = /^[a-z0-9][a-z0-9-]{0,23}$/, TAGS_MAX = 8;
    var noteBadRE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/, ctrlRE = /[\u0000-\u001f\u007f-\u009f]/;
    var KINDS = ["", "event"];
    function fieldOK(key, v) {
      if (key === "kind") return KINDS.indexOf(v) !== -1;
      if (key === "time" || key === "endTime") return v === "" || (typeof v === "string" && timeRE.test(v));
      if (key === "end") return v === "" || dateOK(v);
      if (key === "tags") return Array.isArray(v) && v.length <= TAGS_MAX && v.every(function (x, i) {
        return typeof x === "string" && tagRE.test(x) && (i === 0 || v[i - 1] < x);   // sorted, no repeats
      });
      if (key === "note") return typeof v === "string" && v.length <= NOTE_MAX && !noteBadRE.test(v);
      if (key === "deadline") return v === "" || (dateOK(v) && v !== SOMEDAY);
      if (key === "skip") return v === true || v === false;
      if (key === "rec") return v === null || !!recOK(v);
      return false;
    }
    // The value an absent optional field reads as.
    function defaultOf(key) { return key === "tags" ? [] : key === "skip" ? false : key === "rec" ? null : ""; }
    function blank(key, v) { return key === "tags" ? v.length === 0 : v === defaultOf(key); }
    // A tag list as given in a patch: any order, repeats dropped; null if a tag is malformed, there are too many,
    // the array has holes or more than TAGS_RAW entries before repeats are dropped. Never throws.
    var TAGS_RAW = TAGS_MAX * 8;
    function cleanTags(v) {
      try {
        if (!Array.isArray(v) || v.length > TAGS_RAW) return null;
        for (var i = 0; i < v.length; i++) if (!(i in v) || typeof v[i] !== "string" || !tagRE.test(v[i])) return null;
        var out = v.filter(function (x, i) { return v.indexOf(x) === i; }).sort();
        return out.length <= TAGS_MAX ? out : null;
      } catch (e) { return null; }
    }
    function wholeIn(v, lo, hi) { return typeof v === "number" && v % 1 === 0 && v >= lo && v <= hi; }

    // ---- recurring tasks (spec section 2). One real row per occurrence; closing one (complete or skip) creates
    // the next with a derived id, so two devices that both close it offline produce the same row.
    //   rec = { s, n, at, unit, every, days?, dom?, month?, after?, until?, g? }
    //     s      series id, 16 hex (seriesOf the first occurrence's id)
    //     n      this occurrence's sequence, 0 to REC_N_MAX (the first is 0)
    //     at     this occurrence's nominal date (moving day leaves it, so a one-off move never shifts the series)
    //     unit   "day" | "week" | "month" | "year";  every  1 to 999
    //     days   week only: 1 to 7 weekdays 0 (Sunday) to 6, strictly ascending; absent: the weekday of at
    //     dom    anchor day of month 1 to 31 (month and year rules, required unless after)
    //     month  anchor month 1 to 12 (year rules, required unless after)
    //     after  true: count from the completion day; never with days, dom or month
    //     until  inclusive last day an occurrence may fall on
    //     g      the stamp the row was generated at; rec.g === t means it has not been edited since ("pristine")
    var REC_UNITS = ["day", "week", "month", "year"], REC_N_MAX = 4294967294, serRE = /^[a-f0-9]{16}$/;
    // A clean rule in key order, or null. Unknown keys are dropped; a known key with a bad value (null included)
    // makes the whole rule invalid. Never throws.
    function recOK(v) {
      try {
        if (!isObj(v)) return null;
        var g = function (k) { return has(v, k) ? v[k] : undefined; };
        var s = g("s"), n = g("n"), at = g("at"), unit = g("unit"), every = g("every");
        if (typeof s !== "string" || !serRE.test(s) || !wholeIn(n, 0, REC_N_MAX) || !dateOK(at) || at === SOMEDAY ||
            REC_UNITS.indexOf(unit) === -1 || !wholeIn(every, 1, 999)) return null;
        var out = { s: s, n: n, at: at, unit: unit, every: every };
        var days = g("days"), dom = g("dom"), month = g("month"), after = g("after"), until = g("until"), gen = g("g");
        if (after !== undefined && after !== true) return null;
        if (days !== undefined) {
          if (unit !== "week" || after || !Array.isArray(days) || days.length < 1 || days.length > 7) return null;
          for (var i = 0; i < days.length; i++) if (!(i in days) || !wholeIn(days[i], 0, 6) || (i && days[i] <= days[i - 1])) return null;
          out.days = days.slice();
        }
        var monthly = unit === "month" || unit === "year";
        if (dom !== undefined) { if (after || !monthly || !wholeIn(dom, 1, 31)) return null; out.dom = dom; }
        else if (monthly && !after) return null;
        if (month !== undefined) { if (after || unit !== "year" || !wholeIn(month, 1, 12)) return null; out.month = month; }
        else if (unit === "year" && !after) return null;
        if (after) out.after = true;
        if (until !== undefined) { if (!dateOK(until)) return null; out.until = until; }
        if (gen !== undefined) { if (!wholeIn(gen, 1, upper)) return null; out.g = gen; }
        return out;
      } catch (e) { return null; }
    }
    function fnv(str, h) {
      for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
      return ("0000000" + (h >>> 0).toString(16)).slice(-8);
    }
    // The series id of a row id: derived, never random, so two devices that add a repeat to the same task
    // offline agree on the series.
    function seriesOf(id) { return typeof id === "string" ? fnv(id, 0x811c9dc5) + fnv(id, 0x9e3779b9) : ""; }
    // The id of occurrence n (n >= 1) of series s. It matches the existing idRE (a "p-" id).
    function occId(s, n) {
      if (typeof s !== "string" || !serRE.test(s) || !wholeIn(n, 1, REC_N_MAX + 1)) return "";
      return "p-" + s + ("0000000" + n.toString(16)).slice(-8);
    }
    function weekday(z) { return ((z % 7) + 11) % 7; }          // day 0 (1970-01-01) was a Thursday
    // The day number of y-m (month index y*12 + m - 1) on day dom, clamped to the month's length; Infinity past 9999.
    function monthDay(idx, dom) {
      var y = Math.floor(idx / 12), m = idx - y * 12 + 1;
      return y > 9999 ? Infinity : civilNum(y, m, Math.min(dom, monthLen(y, m)));
    }
    // The next occurrence's day after the occurrence was closed on ref, or null (spec 2.3). Whole UTC days, O(1).
    // A schedule rule keeps its phase when a task is done late or early, and never lands on a day already past.
    function nextDay(rec, ref) {
      var r = recOK(rec);
      if (!r || !dateOK(ref) || ref === SOMEDAY) return null;
      var at = dayNum(r.at), rf = dayNum(ref), lo = Math.max(at, rf), e = r.every, res = null, k;
      if (r.after) {
        if (r.unit === "day" || r.unit === "week") res = rf + e * (r.unit === "week" ? 7 : 1);
        else res = monthDay(+ref.slice(0, 4) * 12 + (+ref.slice(5, 7) - 1) + e * (r.unit === "year" ? 12 : 1), +ref.slice(8, 10));
      } else if (r.unit === "day" || (r.unit === "week" && !r.days)) {
        var p = e * (r.unit === "week" ? 7 : 1);
        res = at + p * (Math.floor((lo - at) / p) + 1);
      } else if (r.unit === "week") {
        var w0 = at - (weekday(at) + 6) % 7, per = 7 * e, j = Math.floor((lo - w0) / per);
        var offs = r.days.map(function (d) { return (d + 6) % 7; }).sort(function (x, y) { return x - y; });
        for (var jj = j; jj <= j + 1 && res === null; jj++) {
          for (var i = 0; i < offs.length; i++) { var c = w0 + per * jj + offs[i]; if (c > lo) { res = c; break; } }
        }
      } else {
        var loS = numDay(lo), ya = +r.at.slice(0, 4), yl = +loS.slice(0, 4);
        if (r.unit === "month") {
          var ma = ya * 12 + (+r.at.slice(5, 7) - 1), ml = yl * 12 + (+loS.slice(5, 7) - 1);
          k = Math.max(1, Math.ceil((ml - ma) / e));
          res = monthDay(ma + e * k, r.dom);
          if (res <= lo) res = monthDay(ma + e * (k + 1), r.dom);
        } else {
          k = Math.max(1, Math.ceil((yl - ya) / e));
          res = monthDay((ya + e * k) * 12 + r.month - 1, r.dom);
          if (res <= lo) res = monthDay((ya + e * (k + 1)) * 12 + r.month - 1, r.dom);
        }
      }
      if (res === null || !isFinite(res)) return null;
      var out = numDay(res);
      if (!out || out > LAST_REAL || (r.until && out > r.until)) return null;
      return out;
    }
    // The row for the occurrence after P on day D, generated at stamp g (spec 2.4): a pure function of its inputs.
    // Inherited fields keep P's own field clocks (<= g) so a second device generating this occurrence at a later
    // completion stamp never overwrites genuine user edits made to the successor on another device. When regenerating
    // over a retracted (void) copy prev, fields or steps cleared on P get explicit defaults/tombstones past prev's
    // clocks so merging with an older copy of prev cannot bring them back.
    function inheritAt(P, k, g) {
      var c = num(P[k + "At"]);
      return c > 0 && c <= g ? c : Math.min(g, num(P.t) || 1);
    }
    function successor(P, D, g, prev) {
      var row = { title: P.title, day: D, done: "", star: false, issue: "", t: g, genDayAt: g };
      var tat = num(P.titleAt) > 0 ? Math.min(g, num(P.titleAt)) : 0;
      if (prev) {
        var ptat = num(prev.titleAt);
        if (prev.title !== P.title) tat = Math.min(g, Math.max(tat, ptat + 1));
        else if (ptat > tat) tat = Math.min(g, ptat);
      }
      if (tat > 0) row.titleAt = tat;
      ["period", "time", "endTime", "tags", "note"].forEach(function (k) {
        var v = P[k];
        var empty = v === undefined || v === null || blank(k, v);
        if (!empty) {
          var val = k === "tags" ? v.slice() : v;
          var at = inheritAt(P, k, g);
          if (prev && has(prev, k)) {
            var pat = num(prev[k + "At"]);
            at = !same(prev[k], val) ? Math.min(g, Math.max(at, pat + 1)) : Math.min(g, Math.max(at, pat));
          }
          row[k] = val;
          row[k + "At"] = at;
        } else if (num(P[k + "At"]) > 0 || (prev && has(prev, k))) {
          var cat = num(P[k + "At"]) > 0 ? Math.min(g, num(P[k + "At"])) : 1;
          if (prev && has(prev, k)) {
            var pcat = num(prev[k + "At"]);
            cat = !same(prev[k], defaultOf(k)) ? Math.min(g, Math.max(cat, pcat + 1)) : Math.min(g, Math.max(cat, pcat));
          }
          row[k] = defaultOf(k);
          row[k + "At"] = cat;
        }
      });
      var sp = span(P);
      var end = sp.last > P.day ? numDay(dayNum(D) + dayNum(sp.last) - dayNum(P.day)) : "";
      if (end) {
        var eat = inheritAt(P, "end", g);
        if (prev && has(prev, "end")) {
          var peat = num(prev.endAt);
          eat = prev.end !== end ? Math.min(g, Math.max(eat, peat + 1)) : Math.min(g, Math.max(eat, peat));
        }
        row.end = end; row.endAt = eat;
      } else if (num(P.endAt) > 0 || (prev && has(prev, "end"))) {
        var ceat = num(P.endAt) > 0 ? Math.min(g, num(P.endAt)) : 1;
        if (prev && has(prev, "end")) {
          var pceat = num(prev.endAt);
          ceat = prev.end !== "" ? Math.min(g, Math.max(ceat, pceat + 1)) : Math.min(g, Math.max(ceat, pceat));
        }
        row.end = ""; row.endAt = ceat;
      }
      var dl = (P.deadline && dateOK(P.deadline)) ? numDay(dayNum(D) + dayNum(P.deadline) - dayNum(P.rec.at)) : "";
      if (dl === SOMEDAY) dl = "";
      if (dl) {
        var dat = inheritAt(P, "deadline", g);
        if (prev && has(prev, "deadline")) {
          var pdat = num(prev.deadlineAt);
          dat = prev.deadline !== dl ? Math.min(g, Math.max(dat, pdat + 1)) : Math.min(g, Math.max(dat, pdat));
        }
        row.deadline = dl; row.deadlineAt = dat; row.dlAuto = dat;
      } else if (num(P.deadlineAt) > 0 || (prev && has(prev, "deadline"))) {
        var cdat = num(P.deadlineAt) > 0 ? Math.min(g, num(P.deadlineAt)) : 1;
        if (prev && has(prev, "deadline")) {
          var pcdat = num(prev.deadlineAt);
          cdat = prev.deadline !== "" ? Math.min(g, Math.max(cdat, pcdat + 1)) : Math.min(g, Math.max(cdat, pcdat));
        }
        row.deadline = ""; row.deadlineAt = cdat; row.dlAuto = cdat;
      }
      var st = {};
      if (isObj(P.steps)) {
        Object.keys(P.steps).sort().forEach(function (sid) {
          var x = P.steps[sid];
          if (!isObj(x) || x.del) return;
          var sat = Math.min(g, num(x.t) || 1);
          if (prev && isObj(prev.steps) && isObj(prev.steps[sid])) {
            var ps = prev.steps[sid];
            sat = (ps.text !== x.text || ps.order !== x.order || !!ps.del)
              ? Math.min(g, Math.max(sat, num(ps.t) + 1))
              : Math.min(g, Math.max(sat, num(ps.t)));
          }
          st[sid] = { text: x.text, order: x.order, t: sat };
        });
      }
      if (prev && isObj(prev.steps)) {
        Object.keys(prev.steps).sort().forEach(function (sid) {
          if (has(st, sid)) return;
          var px = prev.steps[sid];
          if (!isObj(px)) return;
          var pt = isObj(P.steps) && isObj(P.steps[sid]) ? num(P.steps[sid].t) : 0;
          var dt = px.del ? Math.min(g, Math.max(pt || 1, num(px.t))) : Math.min(g, Math.max(pt || 1, num(px.t) + 1));
          st[sid] = { text: px.text, order: px.order, del: true, t: dt };
        });
      }
      if (Object.keys(st).length) row.steps = st;
      row.rec = recOK(Object.assign({}, P.rec, { n: P.rec.n + 1, at: D, g: g }));
      row.recAt = g;
      var gc = null;
      GC_FIELDS.forEach(function (k) {
        var at = Math.max(num(row[k + "At"]), prev && isObj(prev.gc) ? Math.min(g, num(prev.gc[k])) : 0);
        if (at > 0) { if (!gc) gc = {}; gc[k] = at; }
      });
      if (gc) row.gc = gc;
      return row;
    }

    // ---- the checklist (spec section 3): steps { <sid>: { text, order, t, del?, on?, onAt? } }. Two registers per
    // step: the definition (text, order, del) from the copy with the larger t, the tick (on) from the copy with the
    // larger onAt (missing counts as 0; equal stamps: ticked wins).
    var STEPS_LIMIT = 40, STEPS_HARD = 80, STEP_TEXT_MAX = 140, stepRE = /^s[a-f0-9]{8}$/;
    function stepText(v) {
      if (typeof v !== "string") return "";
      var s = v.trim();
      return s && s.length <= STEP_TEXT_MAX && !ctrlRE.test(s) ? s : "";
    }
    function orderOK(v) { return typeof v === "number" && isFinite(v) && Math.abs(v) <= 1e9; }
    function stampIn(v, max) { return Number.isSafeInteger(v) && v >= 1 && v <= max; }
    function cleanStep(e, rowT) {
      if (!isObj(e)) return null;
      var text = stepText(e.text);
      if (!text || !orderOK(e.order) || !stampIn(e.t, rowT)) return null;
      var out = { text: text, order: e.order, t: e.t };
      if (e.del === true) out.del = true;
      if (e.on === true) out.on = true;
      if (stampIn(e.onAt, rowT)) out.onAt = e.onAt;
      return out;
    }
    // The hostile-data bound: the STEPS_HARD lowest ids, a choice that depends on the ids alone. null when empty.
    function boundSteps(m) {
      var ids = Object.keys(m).sort().slice(0, STEPS_HARD);
      if (!ids.length) return null;
      var out = {};
      ids.forEach(function (sid) { out[sid] = m[sid]; });
      return out;
    }
    function cleanSteps(raw, rowT) {
      if (!isObj(raw)) return null;
      var m = dict();
      keysOf(raw).forEach(function (sid) {
        if (!stepRE.test(sid)) return;
        var s = cleanStep(raw[sid], rowT);
        if (s) m[sid] = s;
      });
      return boundSteps(m);
    }
    function combineStep(x, y) {
      var dx = { text: x.text, order: x.order, del: !!x.del }, dy = { text: y.text, order: y.order, del: !!y.del };
      var def = x.t !== y.t ? (x.t > y.t ? x : y) : (newest(dx, dy, 0, 0) === dx ? x : y);
      var ox = num(x.onAt), oy = num(y.onAt);
      var tick = ox !== oy ? (ox > oy ? x : y) : (x.on ? x : y);
      var out = { text: def.text, order: def.order, t: def.t };
      if (def.del) out.del = true;
      if (tick.on) out.on = true;
      if (num(tick.onAt)) out.onAt = tick.onAt;
      return out;
    }
    // Two cleaned step maps merged per step id. Commutative, associative and idempotent.
    function mergeSteps(a, b) {
      var m = dict();
      [a, b].forEach(function (src) {
        if (!isObj(src)) return;
        Object.keys(src).forEach(function (sid) { m[sid] = has(m, sid) ? combineStep(m[sid], src[sid]) : src[sid]; });
      });
      return boundSteps(m);
    }

    var GC_FIELDS = ["title", "period", "kind", "time", "endTime", "tags", "end"];
    function cleanGc(raw, rowT) {
      if (!isObj(raw)) return null;
      var out = null;
      GC_FIELDS.forEach(function (k) {
        var v = raw[k];
        if (Number.isSafeInteger(v) && v > 0 && v <= rowT) {
          if (!out) out = {};
          out[k] = v;
        }
      });
      return out;
    }
    function mergeGc(a, b) {
      if (!isObj(a) && !isObj(b)) return null;
      var out = null;
      GC_FIELDS.forEach(function (k) {
        var v = Math.max(isObj(a) ? num(a[k]) : 0, isObj(b) ? num(b[k]) : 0);
        if (v > 0) { if (!out) out = {}; out[k] = v; }
      });
      return out;
    }
    function setGc(row, k, at) {
      if (GC_FIELDS.indexOf(k) === -1 || !(at > 0)) return;
      if (!isObj(row.gc)) row.gc = {};
      if (at > num(row.gc[k])) row.gc[k] = at;
    }
    function hasGcEdit(r) {
      if (!isObj(r) || !r.rec || !num(r.rec.g)) return false;
      var gc = isObj(r.gc) ? r.gc : null;
      for (var i = 0; i < GC_FIELDS.length; i++) {
        var k = GC_FIELDS[i], at = num(r[k + "At"]);
        if (at > 0 && at > (gc ? num(gc[k]) : 0)) return true;
      }
      return false;
    }
    function isRetracted(r) {
      return isObj(r) && !r.removed && !r.det && num(r.retract) > 0 && !num(r.editAt) && !num(r.doneAt) && !num(r.starAt) && !num(r.dayAt) &&
        !hasGcEdit(r) && num(r.retract) >= num(r.rev) && r.t <= Math.max(num(r.rec && r.rec.g), num(r.retract));
    }
    function valid(v) {
      if (!isObj(v) || !Number.isSafeInteger(v.t) || v.t < 1 || v.t > upper) return null;
      if (v.removed === true) {
        return v.end === true ? { removed: true, t: v.t, end: true } : { removed: true, t: v.t };
      }
      var effDay = dateOK(v.day) ? v.day : (Number.isSafeInteger(v.retract) && v.retract > 0 && dateOK(v.rday) ? v.rday : "");
      if (!effDay || typeof v.title !== "string" || !v.title.trim() || v.title.length > 180) return null;
      var row = { title: v.title.trim(), day: effDay, done: dateOK(v.done) ? v.done : "",
        star: v.star === true, issue: dateOK(v.issue) ? v.issue : "", t: v.t };
      // Omit zero clocks. This also accepts a row from before per-field clocks.
      ["titleAt", "dayAt", "genDayAt", "starAt", "doneAt", "restoredAt", "rev", "retract", "editAt", "detachAt"].forEach(function (k) {
        if (Number.isSafeInteger(v[k]) && v[k] > 0 && v[k] <= v.t) row[k] = v[k];
      });
      if (row.dayAt) delete row.genDayAt;
      if (v.det === true) row.det = true;
      if (row.done && !row.doneAt) row.doneAt = v.t;
      if (row.star && !row.starAt) row.starAt = v.t;
      if (row.star && dateOK(v.starDay)) row.starDay = v.starDay;
      if (periods.indexOf(v.period) !== -1) {
        var at = Number.isSafeInteger(v.periodAt) && v.periodAt > 0 && v.periodAt <= v.t ? v.periodAt : 0;
        if (v.period || at) {
          row.period = v.period;
          row.periodAt = at || v.t;
        }
      }
      // A malformed planner field is dropped with its clock; the rest of the row stays.
      PLANNER.forEach(function (key) {
        var val = v[key];
        if (key === "tags" && Array.isArray(val)) val = val.slice();
        if (key === "rec" && isObj(val)) { val = recOK(val); if (!val) return; }
        if (!fieldOK(key, val)) return;
        var k = key + "At", c = Number.isSafeInteger(v[k]) && v[k] > 0 && v[k] <= v.t ? v[k] : 0;
        if (blank(key, val) && !c) return;
        row[key] = val;
        row[k] = c || v.t;
      });
      if (row.rec === null && Number.isSafeInteger(v.recAuto) && v.recAuto > 0 && v.recAuto === row.recAt) row.recAuto = row.recAt;
      if (row.rec === null && typeof v.stopId === "string" && idRE.test(v.stopId)) row.stopId = v.stopId;
      if (has(row, "deadline") && Number.isSafeInteger(v.dlAuto) && v.dlAuto > 0 && v.dlAuto === row.deadlineAt) row.dlAuto = row.deadlineAt;
      if (row.star && row.starDay) {
        var slv = span(row).last;
        if (row.starDay === slv) delete row.starDay;
      }
      var steps = cleanSteps(v.steps, v.t);
      if (steps) row.steps = steps;
      var gc = cleanGc(v.gc, v.t);
      if (gc) row.gc = gc;
      // Retracted occurrences store their date under rday and omit day so older releases drop them cleanly
      // (zero phantom tasks and never converted into explicit deletes) while remaining full join-semilattice rows.
      if (isRetracted(row)) { row.rday = row.day; delete row.day; }
      return row;
    }
    function combine(a,b) {
      if (!a) return b;
      // Exact acc9f52 explicit-lifetime rule: explicit deletion ({ removed: true, t }) ends its lifetime, while
      // every non-removed row in the same explicit lifetime (restoredAt) merges field-by-field and step-by-step
      // so old-release edits/completions, offline user edits, and automatic retractions compose as a true CRDT.
      var ax = a.removed ? a.t : num(a.restoredAt), bx = b.removed ? b.t : num(b.restoredAt);
      if (ax !== bx) return ax > bx ? a : b;
      if (a.removed && b.removed) return (a.end ? 1 : 0) >= (b.end ? 1 : 0) ? a : b;
      if (a.removed || b.removed) return a.removed ? a : b;
      var row = { t: Math.max(a.t,b.t), issue: a.issue > b.issue ? a.issue : b.issue };
      if (ax) row.restoredAt = ax;
      var rv = Math.max(num(a.rev), num(b.rev));
      if (rv) row.rev = rv;
      var rt = Math.max(num(a.retract), num(b.retract));
      if (rt) row.retract = rt;
      var ea = Math.max(num(a.editAt), num(b.editAt));
      if (ea) row.editAt = ea;
      var deta = Math.max(num(a.detachAt), num(b.detachAt));
      if (deta) row.detachAt = deta;
      if (a.det || b.det) row.det = true;
      var aDay = a.day || a.rday, bDay = b.day || b.rday;
      fields.forEach(function (key) {
        var k = key + "At", at = num(a[k]), bt = num(b[k]);
        if (OPTIONAL[key] && !at && !bt) return;
        if (key === "day") {
          // Any explicit user day move (on a current client or an older release) carries dayAt > 0 (rank 1) and
          // outranks an auto-generated occurrence day (dayAt omitted, rank 0, ordered by genDayAt). Because old
          // releases keep dayAt absent on unmoved generated rows and stamp dayAt > 0 when they reschedule, both
          // current and old-release reschedules share rank 1 with strict total order (rank, clock, day).
          var da = at > 0 ? 1 : 0, db = bt > 0 ? 1 : 0;
          if (da !== db) {
            row.day = da > db ? aDay : bDay;
            row.dayAt = da > db ? at : bt;
            return;
          }
          if (da === 1) {
            row.day = newest(aDay, bDay, at, bt);
            row.dayAt = Math.max(at, bt);
            return;
          }
          var ga = num(a.genDayAt), gb = num(b.genDayAt);
          row.day = newest(aDay, bDay, ga, gb);
          if (ga || gb) row.genDayAt = Math.max(ga, gb);
          return;
        }
        if (key === "rec") {
          // A user-edited rule (or explicit user stop) outranks an untouched auto-generated copy (rec.g === recAt)
          // and an auto-cleared inherited stop (rec === null && recAuto === recAt). Total order (rank, clock, content)
          // stays commutative, associative, idempotent.
          var ra0 = at && ((a.rec && num(a.rec.g) === at) || (a.rec === null && num(a.recAuto) === at)) ? 0 : 1;
          var rb0 = bt && ((b.rec && num(b.rec.g) === bt) || (b.rec === null && num(b.recAuto) === bt)) ? 0 : 1;
          if (at && bt && ra0 !== rb0) {
            var winR = ra0 > rb0 ? a : b;
            row.rec = winR.rec;
            row.recAt = ra0 > rb0 ? at : bt;
            if (row.rec === null && winR.stopId) row.stopId = winR.stopId;
            return;
          }
          row.rec = newest(a.rec, b.rec, at, bt);
          if (at || bt) row.recAt = Math.max(at, bt);
          if (row.rec === null) {
            if ((at && bt && ra0 === 0 && rb0 === 0) || (at && !bt && ra0 === 0) || (!at && bt && rb0 === 0)) {
              row.recAuto = row.recAt;
            }
            var sid = at > bt ? a.stopId : bt > at ? b.stopId : ((a.stopId || "") >= (b.stopId || "") ? a.stopId : b.stopId);
            if (sid) row.stopId = sid;
          }
          return;
        }
        if (key === "deadline") {
          // An explicit user deadline edit (no dlAuto, rank 1) outranks an auto-generated or heal-shifted
          // deadline (dlAuto === deadlineAt, rank 0) so healing before syncing never overwrites another device's
          // explicit deadline. Older releases drop deadline entirely, so dlAuto cannot be stripped by acc9f52.
          var da0 = at && num(a.dlAuto) === at ? 0 : 1;
          var db0 = bt && num(b.dlAuto) === bt ? 0 : 1;
          if (at && bt && da0 !== db0) {
            row.deadline = da0 > db0 ? a.deadline : b.deadline;
            row.deadlineAt = da0 > db0 ? at : bt;
            return;
          }
          row.deadline = newest(a.deadline, b.deadline, at, bt);
          if (at || bt) row.deadlineAt = Math.max(at, bt);
          if ((at && bt && da0 === 0 && db0 === 0) || (at && !bt && da0 === 0) || (!at && bt && db0 === 0)) {
            row.dlAuto = row.deadlineAt;
          }
          return;
        }
        if (key === "star") {
          row.star = newest(a.star, b.star, at, bt);
          if (at || bt) row.starAt = Math.max(at, bt);
          if (row.star) {
            var sda = a.star ? (a.starDay || span(a).last) : "";
            var sdb = b.star ? (b.starDay || span(b).last) : "";
            var sd = at > bt ? sda : bt > at ? sdb : (sda && sdb ? (sda < sdb ? sda : sdb) : (sda || sdb));
            if (sd) row.starDay = sd;
          }
          return;
        }
        row[key] = newest(a[key], b[key], at, bt);
        if (at || bt) row[k] = Math.max(at,bt);
      });
      if (row.star && row.starDay) {
        var slm = span(row).last;
        if (row.starDay === slm) delete row.starDay;
      }
      var steps = mergeSteps(a.steps, b.steps);
      if (steps) row.steps = steps;
      var gc = mergeGc(a.gc, b.gc);
      if (gc) row.gc = gc;
      if (isRetracted(row)) { row.rday = row.day; delete row.day; }
      return row;
    }
    function merge(a, b) {
      var out = {};
      [a,b].forEach(function (src) {
        keysOf(src).forEach(function (k) {
          if (!idRE.test(k)) return;
          var v = valid(src[k]);
          if (v) out[k] = combine(out[k],v);
        });
      });
      return out;
    }
    // A step patch { <sid>: { text?, order?, del?, on? } } checked and cleaned (text trimmed), or null for an
    // unknown key, a bad id or a bad value. Never throws.
    function stepPatch(p) {
      try {
        if (!isObj(p)) return null;
        var out = dict(), ok = true;
        Object.keys(p).forEach(function (sid) {
          var e = p[sid];
          if (!ok || !stepRE.test(sid) || !isObj(e)) { ok = false; return; }
          var c = {};
          Object.keys(e).forEach(function (k) {
            var v = e[k];
            if (k === "text") { v = stepText(v); if (!v) ok = false; }
            else if (k === "order") { if (!orderOK(v)) ok = false; }
            else if (k === "del" || k === "on") { if (v !== true && v !== false) ok = false; }
            else ok = false;
            c[k] = v;
          });
          out[sid] = c;
        });
        return ok ? out : null;
      } catch (e) { return null; }
    }
    // cur (a row's steps) with patch p applied at stamp: { changed, map } or null if refused (a new step without
    // text, deleted at birth, or past limit). Normal edits cap at STEPS_LIMIT (40); restore allows STEPS_HARD (80)
    // so Undo of Remove can restore a valid merged checklist with >40 steps.
    function applySteps(cur, p, stamp, limit) {
      var cap = limit || STEPS_LIMIT;
      var m = {}, changed = false;
      if (isObj(cur)) Object.keys(cur).forEach(function (sid) { m[sid] = Object.assign({}, cur[sid]); });
      var count = Object.keys(m).length;
      function nextOrder() {
        var hi = -Infinity;
        Object.keys(m).forEach(function (sid) { if (!m[sid].del && m[sid].order > hi) hi = m[sid].order; });
        return hi === -Infinity ? 0 : Math.min(hi + 1, 1e9);
      }
      var sids = Object.keys(p);
      for (var i = 0; i < sids.length; i++) {
        var sid = sids[i], e = p[sid], s = has(m, sid) ? m[sid] : null;
        if (!s) {
          if (!has(e, "text") || e.del === true || count >= cap) return null;
          count++;
          s = { text: e.text, order: has(e, "order") ? e.order : nextOrder(), t: stamp };
          if (e.on === true) { s.on = true; s.onAt = stamp; }
          m[sid] = s; changed = true;
          continue;
        }
        var def = false;
        if (has(e, "text") && e.text !== s.text) { s.text = e.text; def = true; }
        if (has(e, "order") && e.order !== s.order) { s.order = e.order; def = true; }
        if (has(e, "del") && e.del !== !!s.del) { if (e.del) s.del = true; else delete s.del; def = true; }
        if (def) { s.t = stamp; changed = true; }
        if (has(e, "on") && e.on !== !!s.on) { if (e.on) s.on = true; else delete s.on; s.onAt = stamp; changed = true; }
      }
      return { changed: changed, map: Object.keys(m).length ? m : null };
    }
    // Simple actions can supply an expected timestamp. A rendered task can
    // also supply the row, catching a stale edit even if a merge left t equal.
    //   patch.only === true on an open occurrence of a series: "this one only" (detach, spec 2.7).
    // Recurrence hooks run after the row validates: completing or skipping an occurrence creates the next one
    // (advance), reopening it removes that one while it is pristine (retract).
    function edit(src, id, patch, expected, now) {
      if (typeof id !== "string" || !idRE.test(id) || !isObj(patch)) return null;
      // A new key given as undefined is left out (quick add passes rec: undefined when there is no repeat).
      var drop = ["note", "deadline", "skip", "rec", "steps", "only"].filter(function (k) { return has(patch, k) && patch[k] === undefined; });
      if (drop.length) { patch = Object.assign({}, patch); drop.forEach(function (k) { delete patch[k]; }); }
      if (has(patch,"period") && periods.indexOf(patch.period) === -1) return null;
      if (has(patch,"tags")) {
        var tags = cleanTags(patch.tags);
        if (!tags) return null;
        patch = Object.assign({}, patch, { tags: tags });
      }
      var checked = ["kind", "time", "endTime", "end", "note", "deadline", "skip"];
      for (var f = 0; f < checked.length; f++) {
        if (has(patch, checked[f]) && !fieldOK(checked[f], patch[checked[f]])) return null;
      }
      if (has(patch, "rec") && patch.rec !== null) {
        var rc = recOK(patch.rec);
        if (!rc) return null;
        patch = Object.assign({}, patch, { rec: rc });
      }
      var sp = null;
      if (has(patch, "steps")) { sp = stepPatch(patch.steps); if (!sp) return null; }
      var out = merge(src), old = out[id];
      if (isObj(expected)) {
        if (expected.focusOverflow) expected = Object.assign({}, expected, {star: true});
        if (!old || expected.id !== id || !same(valid(expected),old)) return null;
        expected = expected.t;
      }
      if ((old ? old.t : 0) !== expected || (old && isGone(old) && !patch.restore)) return null;
      var restoring = old && isGone(old);
      var fresh = !old || restoring;
      var stamp = Math.max(now, expected + 1);
      if (!Number.isSafeInteger(stamp) || stamp < 1 || stamp > upper) return null;
      // "This one only": the series carries on from the unedited row and this row becomes an ordinary task.
      var detach = patch.only === true && !fresh && !old.done && !isEvent(old) && !isSomeday(old) && !!old.rec;
      if (detach) patch = Object.assign({}, patch, { rec: null });
      // Starting a new series (n === 0) on a row whose default seriesOf(id) already has a successor (e.g. after
      // "This one only") picks the first free deterministic series id so the new repeat never collides with the old.
      // Never reassign when restoring a removed occurrence (its existing successor belongs to the restored row).
      var firstOcc = !restoring && !detach && has(patch, "rec") && patch.rec && patch.rec.n === 0 && (fresh || !old.rec) ? occId(patch.rec.s, 1) : "";
      if (firstOcc && has(out, firstOcc)) {
        var sk = 1, altS = seriesOf(id + "#" + sk);
        while (has(out, occId(altS, 1)) && sk < 1000) altS = seriesOf(id + "#" + (++sk));
        if (has(out, occId(altS, 1))) return null;
        patch = Object.assign({}, patch, { rec: Object.assign({}, patch.rec, { s: altS }) });
      }
      var row = fresh ? { issue: patch.issue } : Object.assign({},old);
      row.t = stamp;
      if (patch.removed === true) row.removed = true;
      if (restoring) {
        row.restoredAt = stamp;
      }
      if (detach) row.detachAt = stamp;
      // Any user edit on a generated occurrence stamps editAt so it outranks automatic retractions in the same
      // explicit lifetime without altering restoredAt (which stays strictly equal to explicitLife for old clients).
      if (!fresh && !patch.removed && old.rec && num(old.rec.g) > 0) row.editAt = stamp;
      // Undo supplies the previous completion. Choosing "Add to today" on a
      // removed story supplies only title/day/issue, intentionally reopening it.
      var gaveEnd = has(patch, "end");
      // Moving a multi-day item keeps its length unless the patch sets end itself. An end before the day (a
      // merge can leave one) already reads as a one-day span, so a move clears it. Not to or from Someday: a move
      // to Someday clears end below, and an end a merge left on a Someday row is ignored there, so it is cleared.
      if (has(patch,"day") && !has(patch,"end") && row.end && dateOK(patch.day) && dateOK(row.day) && patch.day !== row.day && patch.day !== SOMEDAY) {
        patch = Object.assign({}, patch, { end: row.day === SOMEDAY || row.end < row.day ? "" :
          shift(row.end, Math.round((Date.parse(patch.day) - Date.parse(row.day)) / 86400000)) });
      }
      // changed: the fields this patch really changes. Editors submit whole forms, so a field merely present
      // with its current value is not a change. On a new or restored row every field given counts.
      var changed = {};
      fields.forEach(function (key) {
        if (!has(patch,key)) return;
        var was = OPTIONAL[key] && !has(row, key) ? defaultOf(key) : row[key];
        if (fresh || !same(patch[key], was)) {
          changed[key] = true;
          if (!fresh) row[key + "At"] = stamp;
          if (key === "rec") { delete row.recAuto; delete row.stopId; }
          if (key === "deadline") delete row.dlAuto;
        } else if (!fresh && key === "star") {
          // Callers that explicitly pass star: false (rollover, tomorrow/next week/Someday moves, complete/skip)
          // assert the task must stay unstarred even if another offline device starred it earlier; passing star: true
          // re-anchors the star to the row's current day even if a stale star from an earlier day was stored.
          row.starAt = stamp;
        }
        row[key] = key === "tags" ? patch[key].slice() : patch[key];
      });
      // Changing or stopping repetition (including "This one only") on a generated occurrence anchors its
      // planned day, auto-shifted deadline, and auto-generated span to this occurrence so an earlier heal on
      // another device from a concurrent parent rule edit cannot shift it onto the old rule's schedule.
      if (!fresh && !patch.removed && changed.rec && !isEvent(row) && (num(old.genDayAt) > 0 || (old.rec && num(old.rec.g) > 0))) {
        if (!num(row.dayAt)) {
          row.dayAt = stamp;
          delete row.genDayAt;
        }
        if (num(row.deadlineAt) > 0 && num(row.dlAuto) === num(row.deadlineAt)) {
          row.deadlineAt = stamp;
          delete row.dlAuto;
        }
        var ogc = isObj(old.gc) ? old.gc : null;
        if (!changed.end && num(old.endAt) <= num(ogc && ogc.end)) {
          row.end = row.end || "";
          row.endAt = stamp;
        }
      }
      // Moving a Someday row to a real day drops any star, span or times an offline merge left on it
      // (unless the patch explicitly sets them).
      if (!fresh && changed.day && old.day === SOMEDAY && old.kind !== "event" && row.day !== SOMEDAY) {
        if (!has(patch, "star") && row.star) {
          row.star = false;
          row.starAt = stamp;
          changed.star = true;
        }
        ["end", "time", "endTime"].forEach(function (key) {
          if (!has(patch, key) && row[key]) {
            row[key] = "";
            row[key + "At"] = stamp;
            changed[key] = true;
          }
        });
      }
      // Bind a star to the day it was starred for so an offline star on today never carries onto tomorrow after a
      // rollover on another device. Moving an already-starred task forward without clearing its star updates starDay
      // and advances starAt together so merges remain strictly monotonic.
      if (row.star) {
        var sl = span(row).last;
        if (dateOK(sl) && sl !== SOMEDAY) {
          if (changed.star || (has(patch, "star") && patch.star === true)) {
            row.starDay = sl;
          } else if ((changed.day || changed.end) && !has(patch, "star") && row.starDay !== sl) {
            row.starDay = sl;
            if (!fresh) row.starAt = stamp;
          }
        }
      } else delete row.starDay;
      // Same stamp as the edit: set one of these on the row, as a change.
      function adjust(key, value) {
        row[key] = value;
        if (!fresh) row[key + "At"] = stamp;
        changed[key] = true;
      }
      // Filing a task under Someday clears its span, times and star (Someday rows hold none of them).
      if (changed.day && row.day === SOMEDAY) {
        ["end", "time", "endTime"].forEach(function (key) { if (row[key]) adjust(key, ""); });
        if (row.star) adjust("star", false);
      }
      // Reopening or re-closing a skipped occurrence without saying otherwise makes it an ordinary one again.
      if (changed.done && !has(patch, "skip") && row.skip === true) adjust("skip", false);
      // Saving an event (a patch that gives kind) clears a star it carries, and, when it already was an event,
      // a completion a merge or an old client left on it. Turning a completed task into an event is refused below.
      if (row.kind === "event" && has(patch, "kind")) {
        ["done", "star"].forEach(function (key) {
          var none = key === "star" ? false : "";
          if (changed[key] || row[key] === none || (key === "done" && changed.kind)) return;
          row[key] = none;
          if (!fresh) row[key + "At"] = stamp;
        });
      }
      if (sp) {
        var res = applySteps(fresh ? null : row.steps, sp, stamp, restoring ? STEPS_HARD : STEPS_LIMIT);
        if (!res) return null;
        if (res.changed) {
          changed.steps = true;
          if (res.map) row.steps = res.map; else delete row.steps;
        }
      }
      if (!fresh && !detach && !patch.removed && old.rec && !row.rec && !isEvent(row) && old.rec.n + 1 <= REC_N_MAX) {
        row.stopId = occId(old.rec.s, old.rec.n + 1);
      }
      if (gaveEnd && changed.end) changed.span = true;   // end set by the patch, not just carried along by a move
      if (!rulesOK(row, changed, fresh, restoring)) return null;
      var v = valid(row);
      if (!v) return null;
      out[id] = v;
      if (v.removed) {
        // Removing an open repeating occurrence (or one whose repeat was just stopped / moved to Someday) ends
        // the series: tombstone an absent/retracted/pristine successor so an offline completion racing this
        // deletion cannot leave a live successor behind.
        var delS = "", delSeries = "";
        if (!fresh && !old.done && !isEvent(old)) {
          if (!isSomeday(old) && old.rec && old.rec.n + 1 <= REC_N_MAX) {
            delS = occId(old.rec.s, old.rec.n + 1);
            delSeries = old.rec.s;
          } else if (!old.rec && num(old.recAt) > 0 && num(old.detachAt) !== num(old.recAt)) {
            var po = parseOcc(id);
            delS = old.stopId || (po ? (po.n + 1 <= REC_N_MAX ? occId(po.s, po.n + 1) : "") : occId(seriesOf(id), 1));
          }
        }
        if (delS) {
          var curS = out[delS];
          if (!curS || isRetracted(curS) || (isPristine(curS, delSeries) && !hasExternalEdit(curS, old, curS.day))) {
            var delT = curS ? Math.max(stamp, num(curS.restoredAt) + 1) : stamp;
            if (delT > upper) return null;
            out[delS] = { removed: true, t: delT, end: true };
          } else if (curS && isLive(curS) && !curS.det && curS.rec && (!delSeries || curS.rec.s === delSeries) && curS.rec.g === num(curS.recAt)) {
            // Preserve an already-edited next occurrence (e.g. its note) while ending its inherited repeat.
            var stopT = Math.max(stamp, curS.t + 1);
            if (stopT > upper) return null;
            var snDel = valid(Object.assign({}, curS, { rec: null, recAt: stopT, recAuto: stopT, t: stopT }));
            if (snDel) out[delS] = snDel;
          }
        }
        return out;
      }
      if (detach) {
        if (!addNext(out, old, nextDay(old.rec, old.day), stamp, true)) return null;
      } else if (!fresh && !old.done && v.done && !isEvent(v) && !isSomeday(v) && v.rec) {
        if (!addNext(out, v, nextDay(v.rec, v.done), v.doneAt, false)) return null;
      } else if (!fresh && old.done && !v.done && old.rec && !isEvent(old) && !isSomeday(old)) {
        var S = old.rec.n + 1 <= REC_N_MAX ? occId(old.rec.s, old.rec.n + 1) : "", cur = S && out[S];
        if (cur && isPristine(cur, old.rec.s) && !hasExternalEdit(cur, old, cur.day)) {
          var gone = retractRow(cur);
          if (!gone) return null;
          out[S] = gone;
        }
      } else if (!fresh && !detach && old.rec && !v.rec && !isEvent(v) && old.rec.n + 1 <= REC_N_MAX) {
        // Stopping repetition ("All upcoming"): preserve an already-edited next occurrence (e.g. a note added
        // before an Undo) while clearing its repeat rule; retract an untouched pristine successor.
        var NS = occId(old.rec.s, old.rec.n + 1), nc = out[NS];
        if (nc && isLive(nc) && !nc.det && nc.rec && nc.rec.s === old.rec.s) {
          if (isPristine(nc, old.rec.s) && !hasExternalEdit(nc, old, nc.day)) {
            var rnc = retractRow(nc);
            if (!rnc) return null;
            out[NS] = rnc;
          } else if (nc.rec.g === num(nc.recAt)) {
            var nt = Math.max(stamp, nc.t + 1);
            if (nt > upper) return null;
            var snv = valid(Object.assign({}, nc, { rec: null, recAt: nt, recAuto: nt, t: nt }));
            if (snv) out[NS] = snv;
          }
        }
      }
      return out;
    }
    // Automatic retraction advances the row's retract counter past rev and moves day -> rday (omitting day) so older
    // releases drop it (zero phantom tasks and never converted into an explicit delete), while keeping all fields
    // mergeable so offline user edits and old-release completions survive any number of Undos.
    function retractRow(cur) {
      if (!isLive(cur)) return null;
      var rt = Math.max(num(cur.retract), num(cur.rev)) + 1;
      var nt = Math.max(cur.t, rt);
      if (nt > upper) return null;
      return valid(Object.assign({}, cur, { retract: rt, rday: cur.day, day: undefined, t: nt }));
    }
    function isGone(r) { return !r || r.removed || isRetracted(r); }
    function isLive(r) { return isObj(r) && !r.removed && !isRetracted(r); }
    // The occurrence after P on day D (spec 2.4), into out. Absent: generated at g. A retracted row: revived at
    // rev = cur.retract + 1 (keeping the same explicit life in restoredAt, 0 when never explicitly restored). An
    // explicit delete tombstone: revived at restoredAt = max(g, cur.t + 1) starting a new explicit life. Live: kept.
    function addNext(out, P, D, g, det) {
      if (!D || !P.rec || P.rec.n + 1 > REC_N_MAX) return true;
      var S = occId(P.rec.s, P.rec.n + 1), cur = out[S];
      if (cur && isLive(cur)) {
        if (det && !cur.det) {
          var dt = Math.max(g, cur.t + 1);
          if (dt > upper) return false;
          var dv = valid(Object.assign({}, cur, { det: true, t: dt }));
          if (dv) out[S] = dv;
        }
        return true;
      }
      var at = g, rev = 0, retract = 0, explicitLife = 0, prev = null;
      if (cur && isRetracted(cur)) {
        retract = num(cur.retract);
        rev = retract + 1;
        explicitLife = num(cur.restoredAt);
        at = Math.max(g, cur.t + 1, rev);
        prev = cur;
      } else if (cur && cur.removed) {
        explicitLife = Math.max(g, cur.t + 1);
        at = explicitLife;
      }
      if (!Number.isSafeInteger(at) || at < 1 || at > upper) return false;
      var row = successor(P, D, at, prev);
      if (det || (cur && cur.det)) row.det = true;
      if (retract) row.retract = retract;
      if (rev) row.rev = rev;
      if (explicitLife) row.restoredAt = explicitLife;
      var sv = valid(row);
      if (sv) out[S] = sv;
      return true;
    }
    // heal(src): for every live, closed, non-event, non-Someday occurrence with a rule, in id order, the next
    // occurrence where it is missing or retracted (spec 2.5). Reads no clock, so devices write identical rows.
    // An explicit user deletion tombstone ({ removed: true }) is NEVER resurrected by heal().
    function isPristine(cur, s) {
      return isLive(cur) && !cur.det && !cur.done && !num(cur.doneAt) && !num(cur.starAt) && !num(cur.dayAt) &&
        cur.rec && (!s || cur.rec.s === s) && cur.rec.g === cur.t && !num(cur.editAt) && !hasGcEdit(cur);
    }
    // Detects field edits made by an older release (which lacks editAt) so a later regeneration never treats an
    // old-client-edited occurrence as pristine and overwrites its title, time, tags, period, end, or deadline.
    function hasExternalEdit(cur, P, D) {
      if (!cur || !P) return false;
      var gc = isObj(cur.gc) ? cur.gc : null;
      var plain = ["title", "period", "time", "endTime", "tags", "note"];
      for (var i = 0; i < plain.length; i++) {
        var k = plain[i];
        var cat = num(cur[k + "At"]);
        if (cat > num(P[k + "At"]) && !(gc && cat <= num(gc[k]))) {
          var cv = has(cur, k) ? cur[k] : defaultOf(k);
          var pv = has(P, k) ? P[k] : defaultOf(k);
          if (!same(cv, pv)) return true;
        }
      }
      var cg = cur.rec ? num(cur.rec.g) : 0;
      if (D && num(cur.endAt) > num(P.endAt) && num(cur.endAt) !== cg && !(gc && num(cur.endAt) <= num(gc.end))) {
        var spP = span(P);
        var nend = spP.last > P.day ? numDay(dayNum(D) + dayNum(spP.last) - dayNum(P.day)) : "";
        if ((cur.end || "") !== nend) return true;
      }
      if (D && P.rec && num(cur.deadlineAt) > num(P.deadlineAt) && num(cur.deadlineAt) !== cg && num(cur.dlAuto) !== num(cur.deadlineAt)) {
        var ndl = (P.deadline && dateOK(P.deadline)) ? numDay(dayNum(D) + dayNum(P.deadline) - dayNum(P.rec.at)) : "";
        if (ndl === SOMEDAY) ndl = "";
        if ((cur.deadline || "") !== ndl) return true;
      }
      return false;
    }
    function sameRule(a, b) {
      return !!a && !!b && same(repeatSpec(a), repeatSpec(b)) &&
        (a.dom || 0) === (b.dom || 0) && (a.month || 0) === (b.month || 0);
    }
    function parseOcc(id) {
      var m = /^p-([a-f0-9]{16})([a-f0-9]{8})$/.exec(id);
      if (!m) return null;
      var n = parseInt(m[2], 16);
      return n >= 1 && n <= REC_N_MAX + 1 ? { s: m[1], n: n } : null;
    }
    function heal(src) {
      try {
        var out = merge(src), changed = false;
        for (var pass = 0; pass < 8; pass++) {
          var step = false;
          var ids = Object.keys(out).sort();
          // Pass 0: an open-series removal writes { removed: true, end: true } on the next occurrence. Propagate
          // that series-end tombstone in ascending occurrence order per series so chains settle in a single pass,
          // never touching a series explicitly restored afterwards.
          var occBySeries = dict();
          ids.forEach(function (id) {
            var o = parseOcc(id);
            if (!o) return;
            if (!occBySeries[o.s]) occBySeries[o.s] = [];
            occBySeries[o.s].push({ id: id, n: o.n });
          });
          Object.keys(occBySeries).sort().forEach(function (s) {
            var list = occBySeries[s].sort(function (a, b) { return a.n - b.n; });
            var endT = 0;
            for (var i = 0; i < list.length; i++) {
              var oid = list[i].id, cur = out[oid];
              if (endT) {
                if (cur.removed) {
                  var nt = Math.max(cur.t, endT);
                  if (!cur.end || cur.t < nt) {
                    out[oid] = cur = { removed: true, t: nt, end: true };
                    step = true;
                  }
                } else if (num(cur.restoredAt) < endT) {
                  out[oid] = cur = { removed: true, t: endT, end: true };
                  step = true;
                }
              }
              if (cur.removed && cur.end === true && cur.t > endT) endT = cur.t;
            }
          });
          // Pass 1: for every live, non-event, non-Someday repeating occurrence, reconcile its next occurrence.
          // Skip any corrupt duplicate (series, n) claimant so hostile data can never cause a heal loop.
          var claims = dict(), activeNext = dict();
          ids.forEach(function (id) {
            var P = out[id];
            if (isGone(P) || isEvent(P) || isSomeday(P) || !P.rec) return;
            if (P.rec.n >= 1 && id !== occId(P.rec.s, P.rec.n)) return;
            var ck = P.rec.s + ":" + P.rec.n;
            claims[ck] = (claims[ck] || 0) + 1;
          });
          ids.forEach(function (id) {
            var P = out[id];
            if (isGone(P) || isEvent(P) || isSomeday(P) || !P.rec) return;
            if (P.rec.n >= 1 && id !== occId(P.rec.s, P.rec.n)) return;
            if (claims[P.rec.s + ":" + P.rec.n] > 1) return;
            if (P.rec.n + 1 > REC_N_MAX) return;
            var S = occId(P.rec.s, P.rec.n + 1), cur = out[S];
            if (!P.done) {
              // Parent is open and still repeating (not detached): retract any stale pristine successor.
              if (cur && isPristine(cur, P.rec.s) && !hasExternalEdit(cur, P, cur.day)) {
                var ro = retractRow(cur);
                if (ro) { out[S] = ro; step = true; }
              }
              return;
            }
            var g = num(P.doneAt);
            var D = nextDay(P.rec, P.done);
            if (!D) {
              // Winning completion or rule edit ended the series (past until): retract an untouched live successor,
              // or clear the untouched inherited rule on an edited successor while preserving its edits.
              if (cur && isPristine(cur, P.rec.s) && !hasExternalEdit(cur, P, cur.day)) {
                var r0 = retractRow(cur);
                if (r0) { out[S] = r0; step = true; }
              } else if (cur && isLive(cur) && !cur.det && cur.rec && cur.rec.s === P.rec.s && cur.rec.g === num(cur.recAt)) {
                var h0e = Math.max(g, num(P.recAt), cur.t + 1);
                if (h0e <= upper) {
                  var endEd = valid(Object.assign({}, cur, { rec: null, recAt: h0e, recAuto: h0e, t: h0e }));
                  if (endEd) { out[S] = endEd; step = true; }
                }
              }
              return;
            }
            activeNext[S] = id;
            if (cur && isPristine(cur, P.rec.s) && !hasExternalEdit(cur, P, D)) {
              var h1 = Math.max(g, P.t);
              if (cur.t >= h1) h1 = cur.t + 1;
              if (h1 <= upper) {
                var upd = successor(P, D, h1, cur);
                if (upd.end || cur.end) {
                  var pRest0 = num(P.restoredAt), pEnd0 = num(P.endAt) > pRest0 ? num(P.endAt) : 0;
                  var eAt0 = Math.min(h1, Math.max(pEnd0, num(cur.endAt) + 1));
                  upd.endAt = eAt0;
                  setGc(upd, "end", eAt0);
                }
                if (cur.det) upd.det = true;
                if (cur.restoredAt) upd.restoredAt = cur.restoredAt;
                if (cur.retract) upd.retract = cur.retract;
                if (cur.rev) upd.rev = cur.rev;
                var usv = valid(upd);
                if (usv && (
                  usv.title !== cur.title || usv.day !== cur.day ||
                  (usv.period || "") !== (cur.period || "") ||
                  (usv.time || "") !== (cur.time || "") ||
                  (usv.endTime || "") !== (cur.endTime || "") ||
                  (usv.end || "") !== (cur.end || "") ||
                  (usv.note || "") !== (cur.note || "") ||
                  (usv.deadline || "") !== (cur.deadline || "") ||
                  !same(usv.tags || [], cur.tags || []) ||
                  !sameRule(usv.rec, cur.rec) ||
                  usv.rec.at !== cur.rec.at ||
                  !same(stepList(usv), stepList(cur))
                )) {
                  out[S] = usv; step = true;
                }
              }
              return;
            }
            // Edited live non-detached successor: reconcile each inherited field and step independently by clock
            // so offline parent changes (e.g. rule change, stop+restart, or step deletion) land without touching user edits.
            var autoStopped = !!(cur && isLive(cur) && !cur.det && cur.rec === null && num(cur.recAuto) > 0 && num(cur.recAuto) === num(cur.recAt));
            if (cur && isLive(cur) && !cur.det && ((cur.rec && cur.rec.s === P.rec.s) || autoStopped)) {
              var ed = Object.assign({}, cur), edChanged = false, maxT = cur.t;
              if (isObj(cur.gc)) ed.gc = Object.assign({}, cur.gc);
              var shiftedDates = false, shiftedEnd = false;
              var pRest = num(P.restoredAt), cRest = num(cur.restoredAt);
              var pEndAt = num(P.endAt) > pRest ? num(P.endAt) : 0;
              var pDlAt = num(P.deadlineAt) > pRest ? num(P.deadlineAt) : 0;
              var cEndAt = Math.max(num(cur.endAt), cRest);
              var cDlAt = Math.max(num(cur.deadlineAt), cRest);
              var oldG = cur.rec ? num(cur.rec.g) : num(cur.recAuto);
              var hasAutoRec = !!(cur.rec && cur.rec.g === num(cur.recAt));
              var canSyncRec = autoStopped || (hasAutoRec && (!sameRule(cur.rec, P.rec) || cur.rec.at !== D));
              var cgc = isObj(cur.gc) ? cur.gc : null;
              var spP = span(P);
              var expEnd = spP.last > P.day ? numDay(dayNum(D) + dayNum(spP.last) - dayNum(P.day)) : "";
              var endInh = (canSyncRec || hasAutoRec) && !num(cur.dayAt) && (!cEndAt || cEndAt <= pEndAt || (!cRest && (num(cur.endAt) === oldG || (cgc && num(cur.endAt) <= num(cgc.end)))));
              var expDl = (P.deadline && dateOK(P.deadline)) ? numDay(dayNum(D) + dayNum(P.deadline) - dayNum(P.rec.at)) : "";
              if (expDl === SOMEDAY) expDl = "";
              var dlWasAuto = !cDlAt || (!cRest && num(cur.deadlineAt) > 0 && num(cur.dlAuto) === num(cur.deadlineAt));
              var dlInh = (canSyncRec || hasAutoRec) && (dlWasAuto || cDlAt <= pDlAt);
              var needEndShift = endInh && (cur.end || "") !== expEnd;
              var needDlShift = dlInh && (cur.deadline || "") !== expDl;
              if (canSyncRec || needEndShift || needDlShift) {
                var hr = Math.max(g, num(P.recAt), cur.t + 1);
                if (hr <= upper) {
                  var nrec = recOK(Object.assign({}, P.rec, { n: P.rec.n + 1, at: D, g: hr }));
                  if (nrec) {
                    ed.rec = nrec; ed.recAt = hr; delete ed.recAuto;
                    if (!num(cur.dayAt) && (canSyncRec || cur.day !== D)) {
                      if (cur.star && !cur.starDay) { var slc = span(cur).last; if (dateOK(slc)) ed.starDay = slc; }
                      ed.day = D; ed.genDayAt = hr;
                    }
                    if (endInh && needEndShift) {
                      if (cur.star && !cur.starDay) { var slce = span(cur).last; if (dateOK(slce)) ed.starDay = slce; }
                      var eAt = Math.min(hr, Math.max(pEndAt, num(cur.endAt) + 1));
                      ed.end = expEnd; ed.endAt = eAt;
                      setGc(ed, "end", eAt);
                      if (eAt > maxT) maxT = eAt;
                      shiftedEnd = true;
                    }
                    if (dlInh && (needDlShift || (num(cur.deadlineAt) > 0 && num(cur.dlAuto) === num(cur.deadlineAt)))) {
                      ed.deadline = expDl; ed.deadlineAt = hr;
                      if (dlWasAuto) ed.dlAuto = hr; else delete ed.dlAuto;
                      shiftedDates = true;
                    }
                    if (hr > maxT) maxT = hr;
                    edChanged = true;
                  }
                }
              }
              ["title", "period", "time", "endTime", "tags", "note"].forEach(function (k) {
                var pat = num(P[k + "At"]), cat = Math.max(num(cur[k + "At"]), cRest);
                if (pat <= cat || pat <= pRest) return;
                var pv = has(P, k) ? P[k] : defaultOf(k);
                var cv = has(cur, k) ? cur[k] : defaultOf(k);
                if (same(pv, cv)) return;
                ed[k] = k === "tags" ? pv.slice() : pv;
                ed[k + "At"] = pat;
                setGc(ed, k, pat);
                if (pat > maxT) maxT = pat;
                edChanged = true;
              });
              if (!shiftedEnd && !isSomeday(cur)) {
                var peat = num(P.endAt), ceat = Math.max(num(cur.endAt), cRest);
                var spanMismatch = !cRest && num(cur.dayAt) > 0 && peat > pRest && peat === num(cur.endAt);
                if ((peat > ceat && peat > pRest) || spanMismatch) {
                  var spP2 = span(P);
                  var nend2 = spP2.last > P.day ? numDay(dayNum(ed.day) + dayNum(spP2.last) - dayNum(P.day)) : "";
                  if ((cur.end || "") !== nend2) {
                    var pe2 = spanMismatch ? Math.max(peat, cur.t + 1) : peat;
                    if (pe2 <= upper) {
                      if (cur.star && !cur.starDay) { var slc2 = span(cur).last; if (dateOK(slc2) && slc2 !== SOMEDAY) ed.starDay = slc2; }
                      ed.end = nend2; ed.endAt = pe2;
                      setGc(ed, "end", pe2);
                      if (pe2 > maxT) maxT = pe2;
                      edChanged = true;
                    }
                  }
                }
              }
              if (!shiftedDates) {
                var pdat = num(P.deadlineAt), cdat = Math.max(num(cur.deadlineAt), cRest);
                if (pdat > cdat && pdat > pRest) {
                  var dl = (P.deadline && dateOK(P.deadline)) ? numDay(dayNum(D) + dayNum(P.deadline) - dayNum(P.rec.at)) : "";
                  if (dl === SOMEDAY) dl = "";
                  if ((cur.deadline || "") !== dl) {
                    ed.deadline = dl; ed.deadlineAt = pdat; delete ed.dlAuto;
                    if (pdat > maxT) maxT = pdat;
                    edChanged = true;
                  }
                }
              }
              if (isObj(P.steps)) {
                var st = isObj(cur.steps) ? Object.assign({}, cur.steps) : {};
                var stCh = false;
                Object.keys(P.steps).sort().forEach(function (sid) {
                  var ps = P.steps[sid], cs = has(st, sid) ? st[sid] : null;
                  if (!isObj(ps) || num(ps.t) <= pRest || num(ps.t) <= cRest) return;
                  if (ps.del) {
                    if (cs && !cs.del && num(ps.t) > num(cs.t)) {
                      var ds = { text: ps.text, order: ps.order, del: true, t: ps.t };
                      if (cs.on) ds.on = true;
                      if (cs.onAt) ds.onAt = cs.onAt;
                      st[sid] = ds; stCh = true;
                      if (ps.t > maxT) maxT = ps.t;
                    }
                  } else if (!cs) {
                    if (Object.keys(st).length < STEPS_HARD) {
                      st[sid] = { text: ps.text, order: ps.order, t: ps.t }; stCh = true;
                      if (ps.t > maxT) maxT = ps.t;
                    }
                  } else if (num(ps.t) > num(cs.t) && (cs.text !== ps.text || cs.order !== ps.order || !!cs.del)) {
                    var us = { text: ps.text, order: ps.order, t: ps.t };
                    if (cs.on) us.on = true;
                    if (cs.onAt) us.onAt = cs.onAt;
                    st[sid] = us; stCh = true;
                    if (ps.t > maxT) maxT = ps.t;
                  }
                });
                if (stCh) { ed.steps = st; edChanged = true; }
              }
              if (edChanged && maxT <= upper) {
                ed.t = maxT;
                var ev = valid(ed);
                if (ev) { out[S] = ev; step = true; }
              }
              return;
            }
            var supersededEnd = !!(cur && cur.removed && cur.end === true && num(P.restoredAt) > cur.t);
            if (cur && !isRetracted(cur) && !supersededEnd) return;
            // Absent, automatically retracted (isRetracted), or a series-end tombstone superseded by restoring P — never an explicit user deletion of S.
            var retract = cur && !supersededEnd ? num(cur.retract) : 0;
            var rev = cur && !supersededEnd ? retract + 1 : 0;
            var life = supersededEnd ? Math.max(g, cur.t + 1) : (cur ? num(cur.restoredAt) : 0);
            var hg = supersededEnd ? Math.max(life, P.t) : (cur ? Math.max(g, P.t, cur.t + 1, rev) : g);
            if (hg > upper) return;
            var row = successor(P, D, hg, supersededEnd ? null : (cur || null));
            if (cur && !supersededEnd && cur.det) row.det = true;
            if (retract) row.retract = retract;
            if (rev) row.rev = rev;
            if (life) row.restoredAt = life;
            var sv = valid(row);
            if (sv) { out[S] = sv; step = true; }
          });
          // Pass 2: if a parent stopped repeating offline (rec: null, not detached via "This one only"), switched
          // to a new series (stop + restart on occurrence n >= 1), or was filed under Someday, retract any untouched
          // non-detached successor from the obsolete series and clear the inherited rule on an edited one.
          // Never touch a row actively claimed by Pass 1 so corrupt duplicate data can never ping-pong.
          var ids2 = Object.keys(out).sort();
          var liveParents = [], bySeries = dict();
          ids2.forEach(function (id) {
            var P = out[id];
            if (isGone(P)) return;
            liveParents.push(id);
            bySeries[seriesOf(id)] = id;
          });
          if (liveParents.length) {
            var byAltSeries = null;
            function altParent(s) {
              if (!byAltSeries) {
                byAltSeries = dict();
                liveParents.forEach(function (lid) {
                  var lp = out[lid];
                  if (!num(lp.detachAt) && !num(lp.recAt)) return;
                  for (var k = 1; k <= 50; k++) byAltSeries[seriesOf(lid + "#" + k)] = lid;
                });
              }
              return byAltSeries[s] || "";
            }
            ids2.forEach(function (S) {
              if (activeNext[S]) return;
              var cur = out[S];
              if (!isLive(cur) || cur.det || !cur.rec || cur.rec.n < 1) return;
              var pid = cur.rec.n >= 2 ? occId(cur.rec.s, cur.rec.n - 1) : (bySeries[cur.rec.s] || altParent(cur.rec.s));
              var P = pid ? out[pid] : null;
              if (!P || isGone(P)) return;
              var stoppedRec = isEvent(P) || (!P.rec && num(P.recAt) > 0 && num(P.detachAt) !== num(P.recAt));
              var switched = !isEvent(P) && !!P.rec && (P.rec.s !== cur.rec.s || P.rec.n !== cur.rec.n - 1);
              if (!stoppedRec && !switched && !(isSomeday(P) && P.done)) return;
              if (cur.rec.g === num(P.detachAt)) return;
              if (isPristine(cur, "") && !hasExternalEdit(cur, P, cur.day)) {
                if (!P.done && !stoppedRec && !switched) return;
                var r2 = retractRow(cur);
                if (r2) { out[S] = r2; step = true; }
              } else if ((stoppedRec || switched) && cur.rec.g === num(cur.recAt)) {
                var h3 = Math.max(num(P.recAt), num(P.kindAt), cur.t + 1);
                if (h3 <= upper) {
                  var sn = valid(Object.assign({}, cur, { rec: null, recAt: h3, recAuto: h3, t: h3 }));
                  if (sn) { out[S] = sn; step = true; }
                }
              }
            });
          }
          if (!step) break;
          changed = true;
        }
        return changed ? out : null;
      } catch (e) { return null; }
    }
    // Rules between fields, checked only where the patch changed one of them (every rule on a new or restored
    // row), so a combination a merge produced never blocks an unrelated edit or a whole-form save that leaves
    // those fields as they are (marking it done, renaming it). Events are never completed or starred, and hold
    // no deadline, rule, checklist change or Someday day; a Someday row holds no rule; skip needs done.
    function rulesOK(r, changed, fresh, restoring) {
      var touched = function () { return fresh || Array.prototype.some.call(arguments, function (k) { return changed[k]; }); };
      var time = r.time || "", endTime = r.endTime || "", end = r.end || "", ev = r.kind === "event";
      if (touched("endTime", "time") && endTime && !time) return false;
      if (touched("end", "day") && end && end < r.day) return false;
      // A day change alone moves end with it (or clears a bad end, already read as one day), so it never turns
      // a span into one day: only an end the patch sets counts here.
      if (touched("endTime", "time", "span") && endTime && time && (!end || end <= r.day) && endTime <= time) return false;
      if (touched("done", "kind") && ev && r.done) return false;
      if (touched("star", "kind") && ev && r.star) return false;
      if (touched("deadline", "kind") && ev && r.deadline) return false;
      if (touched("rec", "kind") && ev && r.rec) return false;
      if (touched("rec", "day") && r.day === SOMEDAY && r.rec) return false;
      if (touched("star", "day") && r.day === SOMEDAY && r.star) return false;
      if (touched("day", "kind") && ev && r.day === SOMEDAY) return false;
      if (touched("skip", "done") && r.skip === true && !r.done) return false;
      if (changed.steps && ev && !restoring) return false;
      return true;
    }
    // The three-star focus cap, shared by groups() and focus() so the desk and Focus agree. rows: open items
    // planned on or before the day, as copies. Events never hold a star (a merge can leave one: one device
    // stars a task while another makes it an event). Two disconnected devices can both fill the last slot, so
    // in the view only the three most recently starred tasks keep it, deterministically. A row that loses its
    // star here gets focusOverflow, which edit() reads back when the row is passed as `expected`.
    function capStars(rows) {
      var keep = rows.filter(function (r) { return r.star && r.kind !== "event" && (!r.starDay || r.day <= r.starDay); })
        .sort(function (a,b) { return num(b.starAt)-num(a.starAt) || a.id.localeCompare(b.id); }).slice(0,3);
      rows.forEach(function (r) {
        if (r.star && keep.indexOf(r) === -1) { r.focusOverflow = true; r.star = false; }
      });
      return rows;
    }
    function periodOrder(a,b) {
      return periods.indexOf(a.period || "") - periods.indexOf(b.period || "");
    }
    // Someday (spec section 4): the sentinel day is the whole marker. Events are never Someday.
    function isSomeday(r) { return isObj(r) && r.day === SOMEDAY && r.kind !== "event"; }
    function openSomeday(r) { return isSomeday(r) && !r.done; }
    // A closed occurrence that was skipped rather than completed. When both clocks are present, an older skip
    // cannot override a newer ordinary completion merged from another device.
    function skipped(r) {
      if (!isObj(r) || !r.done || r.skip !== true) return false;
      var da = num(r.doneAt), sa = num(r.skipAt);
      return !da || !sa || sa >= da;
    }
    // Plain code-unit order by title, then id (no locale collation, so every device sorts alike).
    function byTitle(a, b) {
      return a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }
    function groups(src, day) {
      var cleaned = merge(src);
      var rows = Object.keys(cleaned).map(function (id) { return Object.assign({ id: id }, cleaned[id]); })
        .filter(function (v) { return !isGone(v); });
      var today = capStars(rows.filter(function (v) { return !v.done && v.day <= day; }));
      return {
        today: today.sort(function (a,b) { return Number(b.star)-Number(a.star) || periodOrder(a,b) || a.day.localeCompare(b.day) || a.t-b.t || a.id.localeCompare(b.id); }),
        later: rows.filter(function (v) { return !v.done && v.day > day && !isSomeday(v); })
          .sort(function (a,b) { return a.day.localeCompare(b.day) || periodOrder(a,b) || a.t-b.t || a.id.localeCompare(b.id); }),
        someday: rows.filter(openSomeday).sort(byTitle),
        done: rows.filter(function (v) { return v.done; }).sort(function (a,b) { return b.t-a.t; })
      };
    }
    // ---- selectors for the planner screens: pure, (src, ...) -> plain rows { id, ...fields, last }.
    // last is the item's effective last day (end when it is valid, else day). Manual rows are copies: hand one back to
    // edit() as `expected` unchanged (extra keys are ignored).
    function live(src, overlay, from, to) {
      var cleaned = merge(src);
      var rows = Object.keys(cleaned).filter(function (id) { return !isGone(cleaned[id]); })
        .map(function (id) { var r = Object.assign({ id: id }, cleaned[id]); r.last = span(r).last; return r; });
      // Only Focus and Month opt in. Keep read-only events out of merge, edit and saved data.
      if (Array.isArray(overlay)) overlay.forEach(function (r) {
        if (!r || !r.readonly || !isEvent(r) || r.day > to || (r.end || r.day) < from) return;
        if (dateOK(r.day)) rows.push(Object.assign({}, r, { last: span(r).last }));
      });
      return rows;
    }
    function span(r) {
      return { first: r.day, last: r.end && dateOK(r.end) && r.end >= r.day ? r.end : r.day };
    }
    function isEvent(r) { return r.kind === "event"; }
    // Items with a start time first on their start day only; a continuing day of a multi-day item is all-day.
    function clockOn(r, day) { return r.time && r.day === day ? r.time : ""; }
    function byTime(day) {
      return function (a, b) {
        var ta = clockOn(a, day), tb = clockOn(b, day);
        if (!ta !== !tb) return ta ? 1 : -1;                   // all-day first
        return ta.localeCompare(tb) || (a.endTime || "").localeCompare(b.endTime || "") ||
          a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
      };
    }
    // Timed tasks first, by start time ("HH:MM" compares as plain text), then untimed ones.
    function clockOrder(a, b) {
      var ta = a.time || "", tb = b.time || "";
      if (!ta !== !tb) return ta ? -1 : 1;
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    }
    function taskOrder(a, b) {
      return Number(b.star) - Number(a.star) || periodOrder(a, b) || clockOrder(a, b) ||
        a.day.localeCompare(b.day) || a.t - b.t || a.id.localeCompare(b.id);
    }
    // Deadline (spec section 5): a second date beside the planned day. It never makes a task due or overdue.
    //   deadlineState(row, today): "" (none, an event, done or removed) | "late" (before today) | "today" |
    //   "soon" (within DEADLINE_SOON days) | "later".
    function deadlineState(r, today) {
      if (!isObj(r) || isGone(r) || isEvent(r) || r.done || !r.deadline || !dateOK(r.deadline) || !dateOK(today)) return "";
      if (r.deadline < today) return "late";
      if (r.deadline === today) return "today";
      return r.deadline <= upTo(today, DEADLINE_SOON) ? "soon" : "later";
    }
    // focus(src, today): what matters on one day.
    //   events:    events whose span covers today, all-day (or continuing) first, then by start time. Each has
    //              allDay (no start time today) and continues (started before today).
    //   due:       open tasks whose span covers today (a task without end is due on its day).
    //   overdue:   open tasks whose last day is before today, oldest first.
    //   done:      tasks completed today, newest first.
    //   deadlines: open tasks not in due or overdue (later or Someday) whose deadline is on or before today +
    //              DEADLINE_SOON, by deadline, then as due. None of them can hold a star on screen: a stored star
    //              (a merge can leave one) comes back as star false with focusOverflow, as the cap does.
    // Events are never due, overdue or done, and never starred. Stars on due and overdue tasks follow the same
    // three-star cap as groups(). Open Someday rows are never due, overdue or events. An invalid today gives
    // empty lists.
    function focus(src, today, overlay) {
      var out = { events: [], due: [], overdue: [], done: [], deadlines: [] };
      if (!dateOK(today)) return out;
      var rows = live(src, overlay, today, today), soon = upTo(today, DEADLINE_SOON);
      capStars(rows.filter(function (r) { return !r.done && r.day <= today && !isSomeday(r); }));
      rows.forEach(function (r) {
        if (isEvent(r)) {
          if (r.day <= today && today <= r.last) {
            r.allDay = !clockOn(r, today); r.continues = r.day < today;
            out.events.push(r);
          }
        } else if (r.done) {
          if (r.done === today) out.done.push(r);
        } else if (!isSomeday(r) && r.last < today) out.overdue.push(r);
        else if (!isSomeday(r) && r.day <= today) out.due.push(r);
        else if (r.deadline && r.deadline <= soon) {
          if (r.star) { r.star = false; r.focusOverflow = true; }
          out.deadlines.push(r);
        }
      });
      out.events.sort(byTime(today));
      out.due.sort(taskOrder);
      out.overdue.sort(function (a, b) { return a.last.localeCompare(b.last) || taskOrder(a, b); });
      out.done.sort(function (a, b) { return num(b.doneAt) - num(a.doneAt) || a.id.localeCompare(b.id); });
      out.deadlines.sort(function (a, b) { return a.deadline < b.deadline ? -1 : a.deadline > b.deadline ? 1 : taskOrder(a, b); });
      return out;
    }
    function rangeOK(from, to) {
      return dateOK(from) && dateOK(to) && from <= to && Date.parse(to) - Date.parse(from) <= 400 * 86400000;
    }
    // between(src, from, to): every live item (tasks open or done, and events) whose span overlaps from..to
    // inclusive, sorted by first day, then all-day first, then start time. Open Someday rows never appear.
    // Invalid or reversed dates, or a range over 400 days, give [].
    function between(src, from, to, overlay) {
      if (!rangeOK(from, to)) return [];
      return live(src, overlay, from, to).filter(function (r) { return r.day <= to && r.last >= from && !openSomeday(r); })
        .sort(function (a, b) { return a.day.localeCompare(b.day) || byTime(a.day)(a, b); });
    }
    // deadlinesBetween(src, from, to): open tasks (Someday ones included) whose deadline is in from..to, by
    // deadline, then title, then id (plain order). Same bounds as between().
    function deadlinesBetween(src, from, to) {
      if (!rangeOK(from, to)) return [];
      return live(src).filter(function (r) { return !isEvent(r) && !r.done && r.deadline && r.deadline >= from && r.deadline <= to; })
        .sort(function (a, b) { return a.deadline < b.deadline ? -1 : a.deadline > b.deadline ? 1 : byTitle(a, b); });
    }
    // ---- contexts and smart filters (AGENTS.md, "Contexts and filters").
    // The parts of the Eastern day, by start time: morning from 00:00, daytime from DAYTIME_START, evening from
    // EVENING_START to midnight. "HH:MM" compares as plain text. Used only by the "can do now" rule.
    var DAYTIME_START = "12:00", EVENING_START = "17:00";
    function periodAt(time) {
      if (typeof time !== "string" || !timeRE.test(time)) return "";
      return time >= EVENING_START ? "evening" : time >= DAYTIME_START ? "daytime" : "morning";
    }
    // A filter spec: a closed, plain object. Every key is optional and every key narrows (they combine with AND):
    //   any, all, none  tag lists (any order, repeats dropped, at most TAGS_MAX each): has at least one of / every
    //                   one of / none of these tags
    //   untagged        true: only items without tags
    //   kind            "all" (default) | "task" | "event"
    //   status          "open" (default: tasks not done, events not yet over) | "done" (completed tasks) | "all"
    //   star            true: only starred tasks (after the three-star cap)
    //   when            "any" (default) | "overdue" | "today" | "due" (today and overdue) | "week" (today and the
    //                   next 6 days). A completed task is placed by the day it was completed instead of its span.
    //   periods         subset of "morning", "daytime", "evening", "anytime" (no period)
    //   now             true: "can do now" (see canDoNow)
    //   someday         true: only open Someday tasks. Without it, open Someday tasks never match.
    //   deadline        "any" (default) | "set" | "none" (by presence; an event has none) | "late" (open task,
    //                   deadline before today) | "today" (open task, deadline today) | "week" (open task, deadline
    //                   on or before today + 6, late ones included)
    //   steps           "any" (default) | "has" (at least one live step) | "open" (at least one unticked) | "none"
    //   repeat          true: only tasks with a repeat rule
    // validSpec(spec) returns the cleaned spec with defaults and empty lists left out, so equal filters compare
    // equal. Unknown keys are dropped (a spec from a newer release runs here without them); a known key with a
    // bad value makes the whole spec invalid (null), as does anything that is not a plain object. Never throws.
    var SPEC_KINDS = ["all", "task", "event"], SPEC_STATUS = ["open", "done", "all"];
    var SPEC_WHEN = ["any", "overdue", "today", "due", "week"], SPEC_PERIODS = ["morning", "daytime", "evening", "anytime"];
    var SPEC_DEADLINE = ["any", "set", "none", "late", "today", "week"], SPEC_STEPS = ["any", "has", "open", "none"];
    // A plain object: no prototype, or one whose own prototype is null (Object.prototype of any realm).
    function plainObj(v) {
      if (!isObj(v) || Object.prototype.toString.call(v) !== "[object Object]") return false;
      var p = Object.getPrototypeOf(v);
      return p === null || Object.getPrototypeOf(p) === null;
    }
    function validSpec(spec) {
      try {
        if (!plainObj(spec)) return null;
        var out = {}, bad = false;
        var get = function (k) { var v = has(spec, k) ? spec[k] : undefined; return v === null ? undefined : v; };
        ["any", "all", "none"].forEach(function (k) {
          var v = get(k);
          if (v === undefined) return;
          var t = cleanTags(v);
          if (!t) bad = true; else if (t.length) out[k] = t;
        });
        ["untagged", "star", "now", "someday", "repeat"].forEach(function (k) {
          var v = get(k);
          if (v === undefined || v === false) return;
          if (v === true) out[k] = true; else bad = true;
        });
        [["kind", SPEC_KINDS], ["status", SPEC_STATUS], ["when", SPEC_WHEN], ["deadline", SPEC_DEADLINE], ["steps", SPEC_STEPS]].forEach(function (p) {
          var v = get(p[0]);
          if (v === undefined) return;
          if (typeof v !== "string" || p[1].indexOf(v) === -1) bad = true;
          else if (v !== p[1][0]) out[p[0]] = v;
        });
        var ps = get("periods");
        if (ps !== undefined) {
          var okPs = Array.isArray(ps) && ps.length <= SPEC_PERIODS.length * 2;
          for (var i = 0; okPs && i < ps.length; i++) okPs = i in ps && SPEC_PERIODS.indexOf(ps[i]) !== -1;
          if (!okPs) bad = true;
          else {
            var keep = SPEC_PERIODS.filter(function (x) { return ps.indexOf(x) !== -1; });
            if (keep.length) out.periods = keep;
          }
        }
        return bad ? null : out;
      } catch (e) { return null; }
    }
    // "Can do now": an open task (never an event) whose day has arrived (today or earlier, so overdue and
    // multi-day tasks through and past their end count), whose start time, on its start day, is not later than
    // now.time (on a later day it has passed), and whose period, if any, is the current one or earlier. The
    // period is read on each day the task is due (day through last); an overdue task's period was on an earlier
    // day, so it has already come and the task counts whatever the time.
    function canDoNow(r, today, time) {
      if (isEvent(r) || r.done || r.day > today) return false;
      if (r.time && r.day === today && r.time > time) return false;
      if (!r.period || r.last < today) return true;
      return periods.indexOf(r.period) <= periods.indexOf(periodAt(time));
    }
    function hasTag(r, t) { return (r.tags || []).indexOf(t) !== -1; }
    function inWhen(r, when, today, weekEnd) {
      if (when === "any") return true;
      if (!isEvent(r) && r.done) return when === "week" ? r.done >= today && r.done <= weekEnd : when !== "overdue" && r.done === today;
      var overdue = !isEvent(r) && r.last < today, covers = r.day <= today && today <= r.last;
      if (when === "overdue") return overdue;
      if (when === "today") return covers;
      if (when === "due") return covers || overdue;
      return r.day <= weekEnd && r.last >= today;                // week
    }
    function matches(r, s, today, time, weekEnd) {
      var tags = r.tags || [], ev = isEvent(r), done = !ev && !!r.done;
      if (!!s.someday !== openSomeday(r)) return false;
      if (s.repeat && (ev || !r.rec)) return false;
      if (s.deadline) {
        var dl = ev ? "" : r.deadline || "", open = !ev && !done;
        if (s.deadline === "set" ? !dl : s.deadline === "none" ? !!dl :
          !open || !dl || (s.deadline === "late" ? dl >= today : s.deadline === "today" ? dl !== today : dl > weekEnd)) return false;
      }
      if (s.steps) {
        var ls = ev ? [] : stepList(r);
        if (s.steps === "has" ? !ls.length : s.steps === "none" ? ls.length > 0 : !ls.some(function (x) { return !x.on; })) return false;
      }
      if (s.any && !s.any.some(function (t) { return hasTag(r, t); })) return false;
      if (s.all && !s.all.every(function (t) { return hasTag(r, t); })) return false;
      if (s.none && s.none.some(function (t) { return hasTag(r, t); })) return false;
      if (s.untagged && tags.length) return false;
      if ((s.kind === "task" && ev) || (s.kind === "event" && !ev)) return false;
      var status = s.status || "open";
      if (status === "open" && (done || (ev && r.last < today))) return false;
      if (status === "done" && !done) return false;
      // Only stars a star control can show and clear: open tasks on or before today that kept theirs after the
      // cap. A merge can leave a star on a future or completed task; those have no star control.
      if (s.star && (ev || done || r.day > today || !r.star)) return false;
      if (s.periods && s.periods.indexOf(r.period || "anytime") === -1) return false;
      if (!inWhen(r, s.when || "any", today, weekEnd)) return false;
      return !s.now || canDoNow(r, today, time);
    }
    // Where a row sits relative to today, which sets its place in the result.
    var BUCKETS = ["event", "due", "overdue", "later", "someday", "past", "done"];
    function bucketOf(r, today) {
      if (isEvent(r)) return r.last < today ? "past" : r.day > today ? "later" : "event";
      if (r.done) return "done";
      if (isSomeday(r)) return "someday";
      if (r.day > today) return "later";
      return r.last < today ? "overdue" : "due";
    }
    // filter(src, spec, now): the live items matching spec, as copies with id, last and bucket. now = { today:
    // "YYYY-MM-DD", time: "HH:MM" }, the Eastern day and time from the caller (this never reads the clock; time
    // is needed only by now: true). Stars follow the same three-star cap as focus(). Order, by bucket:
    //   event    events covering today, as focus() (all-day first, then start time; with allDay and continues)
    //   due      open tasks covering today, as focus()
    //   overdue  open tasks past their last day, oldest first, as focus()
    //   later    tasks and events starting after today, as between()
    //   someday  open Someday tasks (someday: true only), by title then id
    //   past     events that are over (status "all" only), most recent first
    //   done     completed tasks, latest completion day first, then as focus()
    // An invalid spec or now gives [].
    function filter(src, spec, now) {
      var s = validSpec(spec);
      if (!s || !isObj(now) || !dateOK(now.today)) return [];
      var today = now.today, time = typeof now.time === "string" && timeRE.test(now.time) ? now.time : "";
      if (s.now && !time) return [];
      var weekEnd = upTo(today, 6), rows = live(src);
      capStars(rows.filter(function (r) { return !r.done && r.day <= today; }));
      var out = rows.filter(function (r) { return matches(r, s, today, time, weekEnd); });
      out.forEach(function (r) {
        r.bucket = bucketOf(r, today);
        if (r.bucket === "event") { r.allDay = !clockOn(r, today); r.continues = r.day < today; }
      });
      var events = byTime(today);
      return out.sort(function (a, b) {
        var d = BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket);
        if (d) return d;
        switch (a.bucket) {
          case "event": return events(a, b);
          case "due": return taskOrder(a, b);
          case "overdue": return a.last.localeCompare(b.last) || taskOrder(a, b);
          case "later": return a.day.localeCompare(b.day) || byTime(a.day)(a, b);
          case "someday": return byTitle(a, b);
          case "past": return b.last.localeCompare(a.last) || a.day.localeCompare(b.day) || byTime(a.day)(a, b);
          default: return b.done.localeCompare(a.done) || num(b.doneAt) - num(a.doneAt) || a.id.localeCompare(b.id);
        }
      });
    }
    // tagCounts(src, today): [{ tag, count }] for every tag on live open items (tasks not done, events not yet
    // over), most used first, then by name. An invalid today gives [].
    function tagCounts(src, today) {
      if (!dateOK(today)) return [];
      var n = dict();
      live(src).forEach(function (r) {
        if (isEvent(r) ? r.last < today : r.done) return;
        (r.tags || []).forEach(function (t) { n[t] = (n[t] || 0) + 1; });
      });
      return Object.keys(n).map(function (t) { return { tag: t, count: n[t] }; })
        .sort(function (a, b) { return b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0); });
    }
    // ---- checklist readers and helpers (AppState.agenda.steps). Events hold no checklist for readers.
    function stepList(r) {
      if (!isObj(r) || isEvent(r)) return [];
      var m = cleanSteps(r.steps, upper);
      if (!m) return [];
      return Object.keys(m).filter(function (sid) { return !m[sid].del; })
        .map(function (sid) { return { id: sid, text: m[sid].text, on: !!m[sid].on, order: m[sid].order }; })
        .sort(function (a, b) { return a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
    }
    function newStepId(rand) {
      var bytes = null;
      if (typeof rand === "function") bytes = rand();
      else { try { if (typeof crypto !== "undefined" && crypto.getRandomValues) bytes = crypto.getRandomValues(new Uint8Array(4)); } catch (e) {} }
      var s = "s";
      for (var i = 0; i < 4; i++) {
        var b = bytes && typeof bytes[i] === "number" ? bytes[i] & 255 : Math.floor(Math.random() * 256);
        s += (b < 16 ? "0" : "") + b.toString(16);
      }
      return s;
    }
    var Steps = {
      LIMIT: STEPS_LIMIT, HARD: STEPS_HARD, TEXT_MAX: STEP_TEXT_MAX, ID_RE: stepRE,
      list: stepList,
      progress: function (r) { var l = stepList(r); return { done: l.filter(function (x) { return x.on; }).length, total: l.length }; },
      // Moving list[i] (from list()) one place: { <sid>: { order } } patches for edit()'s steps, or null.
      move: function (list, i, dir) { return moveHabit(list, i, dir); },
      newId: newStepId,
      merge: mergeSteps
    };

    // ---- repeat rules for editors and the parser.
    // rule(spec, day, id, prev): a full rec from { unit, every?, days?, after?, until? } (every defaults to 1):
    // at = day, dom and month from day where the rule needs them, and s, n, g from prev (the row's current rec)
    // when given, else a new series from the row id (seriesOf(id), n 0). null for an invalid spec, a Someday or
    // invalid day, or until before day.
    function rule(spec, day, id, prev) {
      try {
        if (!isObj(spec) || !dateOK(day) || day === SOMEDAY) return null;
        var unit = spec.unit, every = spec.every === undefined ? 1 : spec.every;
        if (REC_UNITS.indexOf(unit) === -1 || !wholeIn(every, 1, 999)) return null;
        if (spec.after !== undefined && spec.after !== true && spec.after !== false) return null;
        var after = spec.after === true, p = prev ? recOK(prev) : null;
        if (!p && (typeof id !== "string" || !idRE.test(id))) return null;
        var r = { s: p ? p.s : seriesOf(id), n: p ? p.n : 0, at: day, unit: unit, every: every };
        if (spec.days !== undefined && spec.days !== null) {
          var ds = spec.days;
          if (unit !== "week" || after || !Array.isArray(ds) || ds.length > 14) return null;
          for (var i = 0; i < ds.length; i++) if (!(i in ds) || !wholeIn(ds[i], 0, 6)) return null;
          ds = ds.filter(function (x, i) { return ds.indexOf(x) === i; }).sort(function (x, y) { return x - y; });
          if (ds.length) r.days = ds;
        }
        if (!after && (unit === "month" || unit === "year")) r.dom = +day.slice(8, 10);
        if (!after && unit === "year") r.month = +day.slice(5, 7);
        if (after) r.after = true;
        if (spec.until !== undefined && spec.until !== null && spec.until !== "") {
          if (!dateOK(spec.until) || spec.until < day) return null;
          r.until = spec.until;
        }
        if (p && p.g !== undefined) r.g = p.g;
        return recOK(r);
      } catch (e) { return null; }
    }
    // repeatSpec(rec): the editor spec { unit, every, days?, after?, until? } of a rule, or null.
    function repeatSpec(rec) {
      var r = recOK(rec);
      if (!r) return null;
      var out = { unit: r.unit, every: r.every };
      if (r.days) out.days = r.days.slice();
      if (r.after) out.after = true;
      if (r.until) out.until = r.until;
      return out;
    }

    // ---- notes: noteParts(text) -> [{ text } | { text, href }] for display with textContent and createElement.
    // A link is "https://" then characters other than whitespace and <>"'`, with trailing .,;:!?)]} trimmed. It
    // is kept only if URL parses it with protocol https:, a hostname, no username and no password, and it is at
    // most LINK_MAX characters; at most LINKS_MAX links, the rest stay text. href is the parsed URL's href.
    var LINK_MAX = 2048, LINKS_MAX = 20;
    function safeHttps(s) {
      try {
        if (s.length > LINK_MAX || typeof URL !== "function") return "";
        var u = new URL(s);
        return u.protocol === "https:" && u.hostname && !u.username && !u.password && u.href.length <= LINK_MAX ? u.href : "";
      } catch (e) { return ""; }
    }
    function noteParts(text) {
      if (typeof text !== "string" || !text) return [];
      var out = [], links = 0, last = 0, m, re = /https:\/\/[^\s<>"'`]+/gi;
      function push(t) {
        if (!t) return;
        var p = out[out.length - 1];
        if (p && !p.href) p.text += t; else out.push({ text: t });
      }
      while ((m = re.exec(text))) {
        var cut = m[0].replace(/[.,;:!?)\]}]+$/, "");
        var href = links < LINKS_MAX ? safeHttps(cut) : "";
        if (!href) continue;                           // stays text
        push(text.slice(last, m.index));
        out.push({ text: cut, href: href });
        links++;
        last = m.index + cut.length;
      }
      push(text.slice(last));
      return out;
    }

    // ---- several edits as one: batch(src, [{ id, patch, expected }], now) applies each through edit() on the
    // running map, at most BATCH_MAX. Any refusal gives null (all or nothing).
    var BATCH_MAX = 200;
    function batch(src, edits, now) {
      try {
        if (!Array.isArray(edits) || edits.length > BATCH_MAX) return null;
        var cur = merge(src);
        for (var i = 0; i < edits.length; i++) {
          var e = edits[i];
          if (!isObj(e)) return null;
          cur = edit(cur, e.id, e.patch, e.expected, now);
          if (!cur) return null;
        }
        return cur;
      } catch (err) { return null; }
    }
    // rollover(src, today): the evening shutdown's moves, [{ id, patch: { day: tomorrow, end: "", star: false },
    // expected: row }] for every overdue task and every due task whose last day is today (a multi-day task still
    // running past today stays). Never events or Someday rows. Every patch clears the star, so nothing planned for
    // tomorrow holds one. A repeating occurrence only moves its day (its rule and nominal date stay).
    function isOvernight(r) { return !!(r.end && r.end > r.day && r.time && r.endTime && r.endTime <= r.time); }
    function rollover(src, today) {
      if (!dateOK(today) || today >= LAST_REAL) return [];
      var f = focus(src, today), tomorrow = shift(today, 1);
      return f.overdue.concat(f.due.filter(function (r) { return r.last <= today; }))
        .filter(function (r) { return !isEvent(r) && !isSomeday(r); })
        .map(function (r) {
          var patch = { day: tomorrow, star: false };
          var badOneDayTime = !!(r.end && dateOK(r.end) && r.end <= r.day && (r.end < r.day || (r.time && r.endTime && r.endTime <= r.time)));
          if (!badOneDayTime) {
            if (isOvernight(r)) {
              if (tomorrow < LAST_REAL) patch.end = shift(tomorrow, 1);
              else { patch.end = ""; patch.endTime = ""; }
            } else patch.end = "";
          }
          return { id: r.id, patch: patch, expected: r };
        });
    }
    // rolloverUndo(rows, next): the reverse edits for batch(): each row's { day, end, star } as they were (rows:
    // rollover()'s result, or the rows themselves; a capped star, focusOverflow, was stored as a star), with
    // expected = the moved row as it is in next (the map the roll-over saved).
    function rolloverUndo(rows, next) {
      if (!Array.isArray(rows)) return [];
      var cur = merge(next);
      return rows.map(function (x) {
        var r = isObj(x) && isObj(x.expected) ? x.expected : x;
        if (!isObj(r) || typeof r.id !== "string" || !dateOK(r.day)) return null;
        var now = has(cur, r.id) && !isGone(cur[r.id]) ? Object.assign({ id: r.id }, cur[r.id]) : null;
        var badOneDayTime = !!(r.end && dateOK(r.end) && r.end === r.day && r.time && r.endTime && r.endTime <= r.time);
        var end = r.end && dateOK(r.end) && r.end >= r.day ? r.end : "";
        var patch = { day: r.day, star: !!(r.star || (r.focusOverflow && (!r.starDay || r.day <= r.starDay))) };
        if (!badOneDayTime) patch.end = end;
        if (now && isOvernight(r) && !now.endTime && r.endTime) patch.endTime = r.endTime;
        return { id: r.id, patch: patch, expected: now };
      }).filter(Boolean);
    }
    return { merge: merge, edit: edit, groups: groups, eastern: eastern, shift: shift, dateOK: dateOK,
      focus: focus, between: between, span: span, cleanTags: cleanTags, TAGS_MAX: TAGS_MAX, TAG_RE: tagRE, TIME_RE: timeRE,
      filter: filter, validSpec: validSpec, tagCounts: tagCounts, periodAt: periodAt,
      DAYTIME_START: DAYTIME_START, EVENING_START: EVENING_START,
      SOMEDAY: SOMEDAY, NOTE_MAX: NOTE_MAX, DEADLINE_SOON: DEADLINE_SOON,
      isLive: isLive, isSomeday: isSomeday, skipped: skipped, deadlineState: deadlineState, deadlinesBetween: deadlinesBetween,
      nextDay: nextDay, rule: rule, repeatSpec: repeatSpec, recOK: recOK, seriesOf: seriesOf, occId: occId,
      successor: successor, heal: heal, steps: Steps, noteParts: noteParts, batch: batch,
      rollover: rollover, rolloverUndo: rolloverUndo, BATCH_MAX: BATCH_MAX, REC_N_MAX: REC_N_MAX };
  })();

  /*
   * "filters" (saved smart filters over the agenda). Shape:
   *   items { <id>: { name, spec, order, hidden, del, t } }
   *     id      a built-in id (FILTER_BUILTINS) or a saved filter "f-" + 12 of [a-f0-9]
   *     name    1 to 40 characters of plain text (trimmed, no control characters); required on a saved filter.
   *             Built-ins keep the name in code.
   *     spec    a filter spec (Agenda.validSpec) whose known keys are valid; required on a saved filter. Keys a
   *             newer release added are kept as stored (bounded to 1000 characters of JSON), so this release
   *             never erases them; filter() ignores them. Built-ins keep their spec in code.
   *     order   a number from -1e9 to 1e9; sorted by order, then built-in position, then id; a built-in without
   *             one keeps its place in FILTER_BUILTINS, a saved filter without one goes to 1000
   *     hidden  true: kept but off the chip row (the way to remove a built-in)
   *     del     true: a deleted saved filter (a tombstone; name and spec stay for undo). Built-ins are never deleted.
   *     t       ms (a whole number up to 2^51); every change stamps the item, at least one past its previous t
   * A built-in with no item is shown with its defaults. Per id the newest t wins, equal stamps pick by content;
   * the merge is commutative, associative and idempotent. Anything invalid is dropped. The app refuses to add a
   * saved filter once the map holds FILTERS_LIMIT items (tombstones included); FILTERS_HARD only bounds hostile
   * data, keeping the built-ins and the lowest saved ids, a choice that depends on the ids alone.
   */
  var FILTERS_LIMIT = 60, FILTERS_HARD = 300, FILTER_RE = /^f-[a-f0-9]{12}$/;
  var FILTER_BUILTINS = [
    { id: "do-now", name: "Do now", spec: { now: true } },
    { id: "overdue", name: "Overdue", spec: { kind: "task", when: "overdue" } },
    { id: "calls", name: "Calls", spec: { any: ["calls"] } },
    { id: "errands", name: "Errands", spec: { any: ["errands"] } },
    { id: "study", name: "Study", spec: { any: ["study"] } },
    { id: "training", name: "Training", spec: { any: ["training"] } },
    { id: "deadlines", name: "Deadlines", spec: { kind: "task", deadline: "week" } },
    { id: "someday", name: "Someday", spec: { someday: true } }
  ];
  var FILTER_BUILTIN_IDS = FILTER_BUILTINS.map(function (b) { return b.id; });
  function isBuiltinFilter(id) { return FILTER_BUILTIN_IDS.indexOf(id) !== -1; }
  function isFilterId(id) { return typeof id === "string" && (isBuiltinFilter(id) || FILTER_RE.test(id)); }
  function cleanFilterName(v) {
    if (typeof v !== "string" || /[\u0000-\u001f\u007f]/.test(v)) return "";
    var s = v.trim();
    return s.length <= 40 ? s : "";
  }
  // A spec as stored: known keys cleaned by validSpec, unknown keys kept (sanitized after a JSON round trip, so
  // NaN and Infinity become null exactly as storage would make them). null if invalid, too big, cyclic or
  // unreadable (a throwing getter or toJSON). Never throws.
  var SPEC_KNOWN = ["any", "all", "none", "untagged", "kind", "status", "star", "when", "periods", "now", "someday", "deadline", "steps", "repeat"];
  function storeSpec(v) {
    try {
      var s = Agenda.validSpec(v);
      if (!s) return null;
      var json = JSON.parse(JSON.stringify(v));
      if (!isObj(json)) return null;
      var out = sanitize(json);
      SPEC_KNOWN.forEach(function (k) { if (has(s, k)) out[k] = s[k]; else delete out[k]; });
      return canon(out).length <= 1000 ? out : null;
    } catch (e) { return null; }
  }
  function cleanFilter(id, e) {
    try { return cleanFilterItem(id, e); } catch (err) { return null; }
  }
  function cleanFilterItem(id, e) {
    if (!safeKey(id) || !isObj(e) || !isFilterId(id)) return null;
    var builtin = isBuiltinFilter(id), out = {};
    if (!builtin) {
      var name = cleanFilterName(e.name), spec = storeSpec(e.spec);
      if (name) out.name = name;
      if (spec) out.spec = spec;
      if (e.del === true) out.del = true;
      else if (!name || !spec) return null;
    }
    if (typeof e.order === "number" && isFinite(e.order) && Math.abs(e.order) <= 1e9) out.order = e.order;
    if (e.hidden === true) out.hidden = true;
    out.t = typeof e.t === "number" && e.t > 0 && e.t <= HABIT_T_MAX ? Math.floor(e.t) : 0;
    return out;
  }
  function boundFilters(byId) {
    var ids = Object.keys(byId);
    var keep = ids.filter(isBuiltinFilter).concat(ids.filter(function (id) { return !isBuiltinFilter(id); }).sort())
      .slice(0, FILTERS_HARD).sort();
    var out = { items: {} };
    keep.forEach(function (id) { out.items[id] = byId[id]; });
    return out;
  }
  function cleanFilters(v) {
    var items = obj(obj(v).items), byId = dict();
    keysOf(items).forEach(function (id) { var e = cleanFilter(id, items[id]); if (e) byId[id] = e; });
    return boundFilters(byId);
  }
  function mergeFilters(a, b) {
    var ia = cleanFilters(a).items, ib = cleanFilters(b).items, byId = dict();
    keysOf(ia).concat(keysOf(ib)).forEach(function (id) {
      if (byId[id]) return;
      var x = has(ia, id) ? ia[id] : undefined, y = has(ib, id) ? ib[id] : undefined;
      byId[id] = clone(x === undefined ? y : y === undefined ? x : newest(x, y, x.t, y.t));
    });
    return boundFilters(byId);
  }
  // Every filter that is not deleted, built-ins first by default, in chip order:
  // [{ id, builtin, name, spec, order, hidden }] (hidden ones included, flagged; spec as validSpec cleans it).
  // items: a cleaned "filters" value's items. The objects are fresh copies.
  function filterList(items) {
    items = obj(items);
    var out = [];
    FILTER_BUILTINS.forEach(function (b, i) {
      var it = has(items, b.id) && isObj(items[b.id]) ? items[b.id] : {};
      out.push({ id: b.id, builtin: true, idx: i, name: b.name, spec: clone(b.spec),
        order: typeof it.order === "number" ? it.order : i, hidden: !!it.hidden });
    });
    keysOf(items).forEach(function (id) {
      var it = items[id];
      if (!FILTER_RE.test(id) || !isObj(it) || it.del) return;
      var spec = Agenda.validSpec(it.spec), name = cleanFilterName(it.name);
      if (!spec || !name) return;
      out.push({ id: id, builtin: false, idx: FILTER_BUILTINS.length, name: name, spec: spec,
        order: typeof it.order === "number" ? it.order : 1000, hidden: !!it.hidden });
    });
    return out.sort(function (a, b) { return a.order - b.order || a.idx - b.idx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
  }
  // items with changes applied: patches { id: { field: value } } (undefined, null or false removes a field; a
  // built-in takes only hidden and order). Each changed item is stamped t = max(now, previous t + 1). Undo of a
  // delete is { del: false }. Returns a new map (the input is not changed), or null if any patch is refused: an
  // unknown id, a field a built-in does not take, a saved filter left without a valid name and spec, deleting a
  // built-in, or a stamp past 2^51. A new saved filter also needs canAdd (the caller checks it).
  function editFilters(items, patches, now) {
    try { return editFilterItems(items, patches, now); } catch (e) { return null; }
  }
  function editFilterItems(items, patches, now) {
    var ok = true, out = {};
    keysOf(obj(items)).forEach(function (id) { out[id] = items[id]; });
    keysOf(obj(patches)).forEach(function (id) {
      if (!ok) return;
      var p = patches[id];
      if (!isFilterId(id) || !isObj(p)) { ok = false; return; }
      var prev = has(out, id) && isObj(out[id]) ? out[id] : {}, next = {};
      Object.keys(prev).forEach(function (k) { next[k] = prev[k]; });
      keysOf(p).forEach(function (k) {
        var v = p[k];
        if (isBuiltinFilter(id) && k !== "hidden" && k !== "order") { ok = false; return; }
        if (k === "name") v = typeof v === "string" ? v.trim() : v;
        if (k === "spec" && v !== undefined && v !== null) { v = storeSpec(v); if (!v) { ok = false; return; } }
        if (v === undefined || v === null || v === false) delete next[k]; else next[k] = v;
      });
      next.t = Math.max(Math.floor(num(now)), num(prev.t) + 1);
      if (next.t > HABIT_T_MAX) { ok = false; return; }
      var clean = cleanFilter(id, next);
      // Every field given must survive validation as given (nothing dropped silently).
      if (!clean || keysOf(p).some(function (k) { return has(next, k) ? !same(clean[k], next[k]) : has(clean, k); })) { ok = false; return; }
      out[id] = clean;
    });
    return ok ? out : null;
  }
  // May filter id be saved as a new filter (see FILTERS_LIMIT)? An id that already is an item, or a built-in,
  // always may.
  function canAddFilter(items, id) {
    items = obj(items);
    if (typeof id === "string" && (isBuiltinFilter(id) || (has(items, id) && isObj(items[id])))) return true;
    return keysOf(items).length < FILTERS_LIMIT;
  }
  // A fresh saved-filter id. rand: optional function returning 6 random bytes (tests).
  function newFilterId(rand) {
    var bytes = null;
    if (typeof rand === "function") bytes = rand();
    else {
      try { if (typeof crypto !== "undefined" && crypto.getRandomValues) bytes = crypto.getRandomValues(new Uint8Array(6)); } catch (e) {}
    }
    var s = "";
    for (var i = 0; i < 6; i++) {
      var b = bytes && typeof bytes[i] === "number" ? bytes[i] & 255 : Math.floor(Math.random() * 256);
      s += (b < 16 ? "0" : "") + b.toString(16);
    }
    return "f-" + s;
  }
  var Filters = {
    BUILTINS: FILTER_BUILTINS.map(function (b) { return clone(b); }), ID_RE: FILTER_RE, LIMIT: FILTERS_LIMIT, HARD: FILTERS_HARD,
    clean: cleanFilters, merge: mergeFilters, list: filterList, isId: isFilterId, isBuiltin: isBuiltinFilter,
    edit: editFilters, move: moveHabit, canAdd: canAddFilter, newId: newFilterId, cleanName: cleanFilterName
  };

  /*
   * The evening reflection line (spec 8.2): tasks._journal in that day's row, { text, t } or null (removed),
   * saved through persistDay. Not in MAP_KEYS: it merges as a whole value. AppState.journal.clean is the only
   * reader; anything it refuses reads as no entry.
   *   text  1 to JOURNAL_MAX characters, one line, trimmed, no control characters
   *   t     ms, a whole number from 1 to 2^51 (each save at least one past the previous t)
   */
  var JOURNAL_MAX = 280, lineBadRE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
  var Journal = {
    MAX: JOURNAL_MAX,
    clean: function (v) {
      try {
        if (!isObj(v) || typeof v.text !== "string" || !Number.isSafeInteger(v.t) || v.t < 1 || v.t > HABIT_T_MAX) return null;
        var text = v.text.trim();
        return text && text.length <= JOURNAL_MAX && !lineBadRE.test(text) ? { text: text, t: v.t } : null;
      } catch (e) { return null; }
    }
  };

  /*
   * "streak" (the streak pause, spec section 9). Shape: { paused: { "YYYY-MM-DD": [1 | 0, t] } }, one entry per
   * day, on or off, with a stamp. Per day the newest stamp wins; at the same stamp off wins (mergeToggles), so the
   * merge is commutative, associative and idempotent. Hostile data is bounded at STREAK_HARD days, keeping the
   * latest dates (a choice that depends on the dates alone).
   */
  var STREAK_HARD = 800, STREAK_SPAN = 62, STREAK_LIMIT = 366, STREAK_STEPS = 20000;
  function streakDay(d) { return isDayKey(d) && Agenda.dateOK(d); }
  function cleanStreak(v) {
    var out = { paused: {} }, keep = [];
    try {
      var p = obj(obj(v).paused);
      keysOf(p).forEach(function (d) {
        var e = p[d];
        if (!streakDay(d) || !Array.isArray(e) || (e[0] !== 0 && e[0] !== 1) || !Number.isSafeInteger(e[1]) || e[1] < 1 || e[1] > HABIT_T_MAX) return;
        keep.push([d, e[0], e[1]]);
      });
    } catch (e) { return out; }
    keep.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; }).slice(-STREAK_HARD)
      .forEach(function (x) { out.paused[x[0]] = [x[1], x[2]]; });
    return out;
  }
  function mergeStreak(a, b) {
    return cleanStreak({ paused: mergeToggles(cleanStreak(a).paused, cleanStreak(b).paused) });
  }
  // Is day paused in v? Reads v as given: pass a value read through clean() (AppState values set on this device
  // are not cleaned until they sync).
  function streakPaused(v, day) {
    var p = isObj(v) && isObj(v.paused) ? v.paused : null;
    if (!p || !streakDay(day) || !has(p, day)) return false;
    var e = p[day];
    return Array.isArray(e) && e[0] === 1 && Number.isSafeInteger(e[1]) && e[1] >= 1 && e[1] <= HABIT_T_MAX;
  }
  // v with from..to (inclusive) paused (on) or resumed. Stamps only the days it changes, t = max(now, previous
  // t + 1). null for bad dates, from after to, a span over STREAK_SPAN days, more than STREAK_LIMIT paused days
  // after the change, or a stamp past 2^51.
  function setStreak(v, from, to, on, now) {
    try {
      var want = on === true || on === 1 ? 1 : 0;
      if (!streakDay(from) || !streakDay(to) || from > to || dayNum(to) - dayNum(from) + 1 > (want ? STREAK_SPAN : STREAK_HARD)) return null;
      var cur = cleanStreak(v), p = cur.paused, n = Math.floor(num(now));
      for (var z = dayNum(from), last = dayNum(to); z <= last; z++) {
        var d = numDay(z), e = has(p, d) ? p[d] : null;
        if ((e ? e[0] : 0) === want) continue;
        var t = Math.max(n, e ? e[1] + 1 : 1, 1);
        if (t > HABIT_T_MAX) return null;
        p[d] = [want, t];
      }
      if (want && Object.keys(p).filter(function (d) { return p[d][0] === 1; }).length > STREAK_LIMIT) return null;
      var out = { paused: {} };
      Object.keys(p).sort().forEach(function (d) { out.paused[d] = p[d]; });
      return out;
    } catch (e) { return null; }
  }
  // The paused runs in date order: [{ from, to, days }].
  function streakRanges(v) {
    var p = cleanStreak(v).paused, out = [];
    Object.keys(p).filter(function (d) { return p[d][0] === 1; }).sort().forEach(function (d) {
      var run = out[out.length - 1];
      if (run && dayNum(d) === dayNum(run.to) + 1) { run.to = d; run.days++; }
      else out.push({ from: d, to: d, days: 1 });
    });
    return out;
  }
  // The streak, counting back from today in civil days down to floor (the earliest recorded day), at most
  // STREAK_STEPS days. An unfinished today never breaks it; a completed day counts, paused or not; a paused day
  // neither breaks it nor counts. done(day) and paused(day) are callbacks. Never throws (a failing callback ends
  // the count there).
  function computeStreak(o) {
    var n = 0;
    try {
      if (!isObj(o) || !Agenda.dateOK(o.today) || typeof o.done !== "function") return 0;
      var paused = typeof o.paused === "function" ? o.paused : function () { return false; };
      var floor = Agenda.dateOK(o.floor) ? o.floor : "", z = dayNum(o.today), d = o.today, steps = 0;
      if (!o.done(d)) d = numDay(--z);
      while (d && d >= floor && steps++ < STREAK_STEPS) {
        if (o.done(d)) n++;
        else if (!paused(d)) break;
        d = numDay(--z);
      }
      return n;
    } catch (e) { return n; }
  }
  var Streak = {
    HARD: STREAK_HARD, SPAN: STREAK_SPAN, LIMIT: STREAK_LIMIT, STEPS: STREAK_STEPS,
    clean: cleanStreak, merge: mergeStreak, isPaused: streakPaused, set: setStreak, ranges: streakRanges, compute: computeStreak
  };

  // Notes and schedules share one AppState key. Text never enters a day log or
  // a review record. A deletion permanently retires its random id, even when a
  // disconnected device edits its old copy later.
  const Vault = (function () {
    const noteId = /^n-[a-f0-9]{24}$/;
    const questionId = /^[a-z0-9-]+\/[a-z0-9-]+#\d{1,3}$/;
    const fields = ["text","subject","tags","source","href","prompt"];
    const stamp = t => Number.isSafeInteger(t) && t > 0 && t <= 2**51;
    const day = d => Agenda.dateOK(d) && d !== SENTINEL;
    const line = (s,n) => typeof s === "string" && s.length <= n && !/[\x00-\x1f]/.test(s);
    function validLink(s) {
      if (!line(s,1024)) return false;
      if (/^#learn\/cases\/[a-z0-9-]+\/\d{4}-\d\d-\d\d$/.test(s)) return day(s.slice(-10));
      if (!s || /^#(?:learn\/[a-z0-9-]+\/[a-z0-9-]+|story\/[a-z0-9-]+|bible\/[a-z0-9-]+\/\d{1,3}(?:\/\d{1,3})?|dispatch\/\d{4}-\d\d-\d\d(?:\/[a-z0-9-]+)?)$/.test(s)) return true;
      if (!/^https:\/\/[^/]/i.test(s) || /[\s\\<>"`]/.test(s)) return false;
      try {
        const u = new URL(s);
        return !!u.hostname && !u.username && !u.password;
      } catch (_) { return false; }
    }
    function note(v) {
      if (!isObj(v) || !stamp(v.t)) return null;
      if (v.removed === true) return {removed:true,t:v.t};
      if (!day(v.day) || typeof v.text !== "string" || !v.text.trim() || v.text.length > 4000 ||
          !line(v.subject,80) || !v.subject.trim() || !line(v.prompt,300) || !line(v.source,240) ||
          !Array.isArray(v.tags) || v.tags.length > 12 || !v.tags.every(x => line(x,48) && x.trim())) return null;
      const out = {day:v.day,t:v.t,at:{}};
      for (const k of fields) {
        out[k] = k === "tags" ? v.tags.slice() : k === "href" && !validLink(v.href) ? "" : v[k];
        const t = v.at?.[k];
        out.at[k] = stamp(t) && t <= v.t ? t : v.t;
      }
      return out;
    }
    function combineNotes(a,b) {
      if (a.removed || b.removed) return a.removed && b.removed ? newest(a,b,a.t,b.t) : a.removed ? a : b;
      const out = {day:a.day < b.day ? a.day : b.day,t:Math.max(a.t,b.t),at:{}};
      for (const k of fields) {
        out[k] = newest(a[k],b[k],a.at[k],b.at[k]);
        out.at[k] = Math.max(a.at[k],b.at[k]);
      }
      return out;
    }
    // One first answer per card per day for retention. Merging the small
    // rolling window separately keeps two devices' history without double counts.
    function history(a,b) {
      const out = {};
      for (const log of [a,b]) for (const d of keysOf(log)) {
        const pair = log[d];
        if (!day(d) || !Array.isArray(pair) || !stamp(pair[0]) || ![1,2,3,4].includes(pair[1])) continue;
        const row = [pair[0],pair[1]];
        if (!out[d] || row[0] < out[d][0] || row[0] === out[d][0] && row[1] < out[d][1]) out[d] = row;
      }
      return Object.fromEntries(Object.keys(out).sort().slice(-28).map(d=>[d,out[d]]));
    }
    function review(v) {
      if (!isObj(v) || !stamp(v.t) || !stamp(v.basis) || !day(v.due) ||
          ![1,2,3,4,5,6,7].includes(v.box) || !Number.isSafeInteger(v.lapses) || v.lapses < 0) return null;
      return {t:v.t,basis:v.basis,due:v.due,box:v.box,lapses:v.lapses,passed:v.passed===true,log:history(v.log)};
    }
    function combineReviews(a,b) {
      const {log:la,...x}=a, {log:lb,...y}=b;
      return {...newest(x,y,x.t,y.t),log:history(la,lb)};
    }
    function merge(a,b) {
      const notes={}, reviews={}, activity=new Set();
      for (const src of [a,b]) {
        // Keep streak dates independently of the rolling per-card stats. A
        // deleted note leaves no text, id or grade in this list.
        if (Array.isArray(src?.activity)) for (const d of src.activity) if (day(d)) activity.add(d);
        for (const id of keysOf(src?.notes)) {
          if (!noteId.test(id)) continue;
          const n = note(src.notes[id]);
          if (n) notes[id] = notes[id] ? combineNotes(notes[id],n) : n;
        }
        for (const id of keysOf(src?.reviews)) {
          if (!noteId.test(id) && !questionId.test(id)) continue;
          const r = review(src.reviews[id]);
          if (r) reviews[id] = reviews[id] ? combineReviews(reviews[id],r) : r;
        }
      }
      for (const id of Object.keys(notes)) if (notes[id].removed) delete reviews[id];
      return {notes,reviews,activity:[...activity].sort()};
    }
    // Refuse stale forms, including equal-clock conflicts. Always edit a fresh copy.
    function edit(src,id,expected,values,today,now=Date.now()) {
      if (!noteId.test(id) || !day(today)) return null;
      const data=merge(src), old=data.notes[id];
      if (old?.removed || !same(old,expected)) return null;
      const t=Math.max(now,(old?.t || 0)+1);
      if (!stamp(t)) return null;
      if (!values) {
        if (!old) return null;
        data.notes[id]={removed:true,t};
        delete data.reviews[id];
      } else {
        if (!validLink(values.href)) return null;
        const at={};
        for (const k of fields) at[k]=old && same(values[k],old[k]) ? old.at[k] : t;
        const n=note({...values,t,day:old?.day || today,at});
        if (!n || n.removed) return null;
        data.notes[id]=n;
      }
      return data;
    }
    return {merge,edit,validLink};
  })();

  function createAppState(env) {
    var storage = env.storage, win = env.win || {};
    var acct = null, client = null, gen = 0, inflight = [];
    var mem = { entries: {}, dirty: false };
    var unsavedKeys = {}, reason = null, statusFn = null, readOnlyFn = null, saveErrorFn = null;
    var changeNo = 0;                       // bumps on every local set(); a sync only clears dirty if none came in
    var merges = {};
    var listeners = [];
    var saveListeners = [];
    var timer = null, syncing = null, syncGen = -1, again = false, fails = 0, connects = 0;
    var resolveReady, readyDone = false;
    var ready = new Promise(function (r) { resolveReady = r; });
    function markReady() { if (!readyDone) { readyDone = true; resolveReady(); } }
    setTimeout(markReady, READY_TIMEOUT);

    function keyOf() { return NS + ":" + acct + ":state"; }
    function canWrite() { return !!acct && writer.canWrite(acct); }
    function readStored() {
      var s = readJSON(storage, keyOf());
      return isObj(s) && isObj(s.entries) && s.acct === acct ? { entries: s.entries, dirty: !!s.dirty, w: s.w || null } : null;
    }
    function notify(keys) {
      keys.forEach(function (k) {
        listeners.slice().forEach(function (fn) { try { fn(k); } catch (e) { console.error(e); } });
      });
    }
    // Merge two { key: { v, t } } maps key by key: a registered merge where there is one, else the newer copy.
    function mergeEntries(local, remote) {
      var out = {}, keys = {};
      keysOf(local).concat(keysOf(remote)).forEach(function (k) { keys[k] = 1; });
      Object.keys(keys).forEach(function (k) {
        var L = has(local, k) && isObj(local[k]) ? local[k] : null, R = has(remote, k) && isObj(remote[k]) ? remote[k] : null;
        if (!R) { out[k] = L; return; }
        if (!L) { out[k] = { v: clone(R.v), t: num(R.t) }; return; }
        if (num(L.t) === num(R.t) && same(L.v, R.v)) { out[k] = L; return; }   // the same copy: nothing to merge
        if (has(merges, k)) {
          try { out[k] = { v: merges[k](clone(L.v), clone(R.v)), t: Math.max(num(L.t), num(R.t)) }; return; }
          catch (e) { console.error("merge " + k + " failed:", e); }
        }
        out[k] = newest(L, R, num(L.t), num(R.t));
      });
      return out;
    }
    function changedKeys(before, after) {
      var keys = {};
      keysOf(before).concat(keysOf(after)).forEach(function (k) { keys[k] = 1; });
      return Object.keys(keys).filter(function (k) { return !same(before[k] && before[k].v, after[k] && after[k].v); });
    }
    function tellStatus() { if (statusFn) { try { statusFn(); } catch (e) {} } }
    // Take the stored copy (written by this account's writer tab). Values this device refused to store
    // (unsavedKeys: key -> { v, t }) go back on top, as the writer, until they are stored.
    function adopt(stored) {
      var before = mem.entries, keep = keysOf(unsavedKeys);
      mem = stored ? { entries: sanitize(stored.entries), dirty: stored.dirty } : { entries: {}, dirty: false };
      if (keep.length && canWrite()) {
        mem.entries = mergeEntries(mem.entries, unsavedKeys);
        if (acct !== LOCAL_ACCOUNT) mem.dirty = true;
        save(keep);
      }
      notify(changedKeys(before, mem.entries));
    }
    // Saving (the writer only): the whole state, synchronously. If the device refuses, the keys stay marked
    // unsaved, the warning stays on, and they go with the next save.
    function save(keys) {
      if (!canWrite()) return false;
      if (writeJSON(storage, keyOf(), { acct: acct, dirty: mem.dirty, entries: mem.entries, w: token() })) { unsavedKeys = {}; tellStatus(); return true; }
      (keys || []).forEach(function (k) { if (has(mem.entries, k)) unsavedKeys[k] = mem.entries[k]; });
      if (saveErrorFn) { try { saveErrorFn(new Error("state not saved")); } catch (e) {} }
      tellStatus();
      return false;
    }
    if (win.addEventListener) {
      // The writer tab saved this account's state (so this tab is read-only): show it.
      win.addEventListener("storage", function (e) {
        if (acct && e && e.key === keyOf() && !canWrite()) adopt(readStored());
      });
    }
    // An AppState cache from before accounts were kept apart: only for the account it recorded, or, with no
    // owner recorded, for the owner of the old shared cache (see noteLegacyOwner); removed once merged and stored.
    function claimLegacy() {
      var old = readJSON(storage, LEGACY_STATE);
      if (!isObj(old) || !isObj(old.entries) || !canWrite()) return;
      var owner = typeof old.uid === "string" ? old.uid : legacyOwner(storage);
      if (owner !== acct) return;
      var before = mem.entries;
      mem.entries = mergeEntries(mem.entries, sanitize(old.entries));
      mem.dirty = mem.dirty || !!old.dirty;
      if (save(keysOf(old.entries))) removeKey(storage, LEGACY_STATE);
      notify(changedKeys(before, mem.entries));
    }
    writer.onChange(function (on) {
      if (!acct || writer.account() !== acct) return;
      gen++;
      cancelAll(inflight);
      clearTimeout(timer); timer = null;
      syncing = null;
      if (on) {
        adopt(readStored());                 // now the writer: start again from exactly what is stored
        claimLegacy();
        fails = 0; reason = null;
        if (mem.dirty) schedule(0);
      }
      tellStatus();
    });

    function readRow(ctx) {
      return request(ctx.client.from(TABLE).select("tasks, cardio, updated_at").eq("user_id", ctx.acct).eq("log_date", SENTINEL), inflight)
        .then(function (res) {
          if (res.error || !Array.isArray(res.data)) { reason = reasonOf(res); return { ok: false }; }
          return { ok: true, row: res.data[0] || null };
        });
    }
    // Read the 1970-01-01 row, merge, and write the merge back only if the row is unchanged since the read.
    // Losing every try (or a refusal) leaves it for later: never an unconditional write.
    function casState(ctx, startNo, tries) {
      return readRow(ctx).then(function (r) {
        if (!r.ok || ctx.gen !== gen) return false;
        var row = r.row, tasks = row ? obj(row.tasks) : {}, remote = sanitize(obj(tasks._state));
        var before = mem.entries;
        mem.entries = mergeEntries(mem.entries, remote);
        var heard = changedKeys(before, mem.entries);
        if (heard.length) { save(heard); notify(heard); }
        // Nothing to send only when this device has no unconfirmed change. A dirty state is written even if the
        // server already matches: that write moves updated_at on, so a delayed older request loses its check.
        if (!mem.dirty && !changedKeys(remote, mem.entries).length && keysOf(remote).length === keysOf(mem.entries).length) return true;
        if (!canWrite()) { reason = "read-only"; return false; }
        var nextTasks = Object.assign(sanitize(tasks), { _state: clone(mem.entries) });
        var write;
        if (row) {
          write = ctx.client.from(TABLE).update({ tasks: nextTasks, updated_at: nextStamp(row.updated_at) })
            .eq("user_id", ctx.acct).eq("log_date", SENTINEL);
          write = (row.updated_at == null ? write.is("updated_at", null) : write.eq("updated_at", row.updated_at)).select("log_date");
        } else {
          write = ctx.client.from(TABLE).insert({ user_id: ctx.acct, log_date: SENTINEL, tasks: nextTasks, cardio: {}, updated_at: nextStamp(null) }).select("log_date");
        }
        return request(write, inflight).then(function (res) {
          if (ctx.gen !== gen) return false;
          var lost = row ? !res.error && Array.isArray(res.data) && res.data.length === 0 : isDuplicate(res.error);
          if (lost) { if (tries > 1) return casState(ctx, startNo, tries - 1); reason = "conflict"; return false; }
          if (res.error) { reason = reasonOf(res); return false; }
          if (changeNo === startNo) { mem.dirty = false; save([]); }
          return true;
        });
      });
    }
    function syncNow() {
      if (!client || !acct || !canWrite()) return Promise.resolve(false);
      // One sync at a time per connection; a new account (or connection) starts its own at once.
      if (syncing && syncGen === gen) { again = true; return syncing; }
      var ctx = { client: client, acct: acct, gen: gen };
      syncGen = gen;
      var run = casState(ctx, changeNo, CAS_TRIES).then(function (ok) {
        if (syncing === run) syncing = null;
        if (ctx.gen !== gen) return false;
        if (ok) { fails = 0; reason = null; } else { fails++; schedule(backoff(fails)); }
        tellStatus();
        if (again) { again = false; schedule(); }
        return ok;
      }, function (e) { if (syncing === run) syncing = null; console.error(e); fails++; schedule(backoff(fails)); tellStatus(); return false; });
      syncing = run;
      return run;
    }
    function sync() { return writer.settled().then(syncNow); }
    function schedule(delay) {
      if (!client || !acct || !writer.isWriter()) return;
      clearTimeout(timer);
      timer = setTimeout(function () { timer = null; sync(); }, delay == null ? STATE_PUSH_DELAY : Math.max(delay, STATE_PUSH_DELAY));
    }

    var api = {
      ready: ready,
      get: function (key) {
        var e = acct && has(mem.entries, key) ? mem.entries[key] : null;
        return e ? (e.v === undefined ? null : clone(e.v)) : undefined;
      },
      // Returns the stored value, or undefined when refused (signed out, or another tab writes).
      set: function (key, value) {
        if (!safeKey(key)) throw new Error("AppState.set needs a plain string key");
        if (!acct) return undefined;
        if (!canWrite()) { if (readOnlyFn) { try { readOnlyFn(key); } catch (e) {} } return undefined; }
        var prev = has(mem.entries, key) ? mem.entries[key] : null;
        mem.entries[key] = { v: value === undefined ? null : clone(value), t: Math.max(Date.now(), prev ? num(prev.t) + 1 : 0) };
        if (acct !== LOCAL_ACCOUNT) mem.dirty = true;
        changeNo++;
        save([key]);
        schedule();
        tellStatus();
        saveListeners.slice().forEach(function (fn) { try { fn(key); } catch (e) {} });
        return api.get(key);
      },
      subscribe: function (fn) {
        if (typeof fn !== "function") return function () {};
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
      },
      onSave: function (fn) {
        if (typeof fn !== "function") return function () {};
        saveListeners.push(fn);
        return function () { saveListeners = saveListeners.filter(function (f) { return f !== fn; }); };
      },
      registerMerge: function (key, fn) { if (safeKey(key) && typeof fn === "function") merges[key] = fn; },
      keys: function () { return keysOf(mem.entries); },
      // Whether this tab may change state now (it is the device's writer for the signed-in account).
      canWrite: canWrite,
      // Whether everything set here is stored on this device.
      isSaved: function () { return !Object.keys(unsavedKeys).length; },
      status: function () {
        return { pending: acct && acct !== LOCAL_ACCOUNT && mem.dirty ? 1 : 0, unsaved: Object.keys(unsavedKeys).length, failing: fails, reason: reason,
          connected: !!(client && acct), readOnly: !!acct && !writer.isWriter() };
      },
      onStatus: function (fn) { statusFn = typeof fn === "function" ? fn : null; },
      onReadOnly: function (fn) { readOnlyFn = typeof fn === "function" ? fn : null; },

      // ---- shell only (index.html) ----
      // connect(client, account): work as this account (client null = no server: local preview, offline or
      // signed out). The first call resolves `ready` once the server has answered or failed.
      connect: function (c, userId) {
        gen++;
        cancelAll(inflight);
        clearTimeout(timer); timer = null;
        syncing = null;
        client = c || null;
        fails = 0;
        var next = userId || null;
        if (next !== acct) {
          acct = next;
          unsavedKeys = {}; reason = null;
          adopt(acct ? readStored() : null);
        }
        var lease = writer.useAccount(acct);
        claimLegacy();
        var no = ++connects;
        // Merges registered by deferred modules are in place once the document has loaded.
        return Promise.all([lease, onDomReady(win)]).then(function () {
          return no === connects && client && acct ? syncNow() : false;
        }).then(function (ok) { markReady(); return ok; });
      },
      sync: sync,
      flush: function () { if (timer) { clearTimeout(timer); timer = null; } return mem.dirty ? sync() : Promise.resolve(true); },
      saveNow: function () { var keep = keysOf(unsavedKeys); if (keep.length && canWrite()) { mem.entries = mergeEntries(mem.entries, unsavedKeys); save(keep); } },
      // Drop a change to key that this device could not store: the value goes back to what is stored here (as the
      // writer stored it), so the page never shows something that is not on disk. Returns whether it did.
      revert: function (key) {
        if (!acct || !has(unsavedKeys, key)) return false;
        var s = readStored(), e = s && isObj(s.entries) && has(s.entries, key) && isObj(s.entries[key]) ? sanitize(s.entries[key]) : null;
        if (e) mem.entries[key] = e; else delete mem.entries[key];
        delete unsavedKeys[key];
        tellStatus();
        notify([key]);
        return true;
      },
      isDirty: function () { return mem.dirty; },
      account: function () { return acct; },
      onSaveError: function (fn) { saveErrorFn = typeof fn === "function" ? fn : null; },
      SENTINEL: SENTINEL
    };
    api.registerMerge("bible", mergeBible);
    api.registerMerge("srs", mergeSrs);
    api.registerMerge("habits", mergeHabits);
    api.registerMerge("agenda", Agenda.merge);
    api.registerMerge("vault", Vault.merge);
    api.registerMerge("filters", mergeFilters);
    api.registerMerge("streak", mergeStreak);
    api.vault = Vault;
    api.agenda = Agenda;
    api.filters = Filters;
    api.journal = Journal;
    api.streak = Streak;
    api.cleanHabits = cleanHabits;
    api.habits = Habits;
    api._merges = { bible: mergeBible, srs: mergeSrs, habits: mergeHabits, streak: mergeStreak };   // for tests
    return api;
  }

  var storage = null;
  try { storage = window.localStorage; } catch (e) {}
  TAB = token().replace(/\./g, "");
  if (typeof window.__DB_REQ_TIMEOUT__ === "number" && window.__DB_REQ_TIMEOUT__ > 0) REQ_TIMEOUT = window.__DB_REQ_TIMEOUT__;   // tests
  var writer = createWriter(storage, window);
  var AppState = createAppState({ storage: storage, win: window });
  window.AppState = AppState;
  window.Writer = {
    takeOver: writer.takeOver,
    isWriter: writer.isWriter,
    canWrite: function (account) { return writer.canWrite(account); },
    blocked: writer.blocked,
    setItem: function (k, v) { return writer.setItem(k, v); },
    account: writer.account,
    settled: writer.settled,
    onChange: writer.onChange
  };
  window.DaySync = { SENTINEL: SENTINEL, LOCAL_ACCOUNT: LOCAL_ACCOUNT, isDayKey: isDayKey, create: createDaySync,
    noteLegacyOwner: noteLegacyOwner, _sanitize: sanitize };
})();
