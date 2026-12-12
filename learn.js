/*
 * Learning center for Daily Briefing. Plain script, no dependencies.
 *
 * index.html talks to it only through window.Learn:
 *   Learn.init(options)              once, after the Today tiles exist (options documented in init below)
 *   Learn.show(parts | null)         on every route change: the path after "#learn/" as an array, or null when leaving
 *   Learn.mountNextLesson(el, id)    paint a course's next lesson into el (kept fresh); false if that course isn't loaded
 *   Learn.historyHTML(dayTasks)      the lessons finished on one day, as HTML for the History tab ("" if none)
 *   Learn.suggestNext()              { href, title, course } of the lesson Learn leads with, or null
 *   Learn.hasLesson(course, lesson)  whether the loaded catalogue has it (null while loading)
 *   Learn.refresh()                  repaint the Today tile and mounts (after remote progress arrives)
 *   Learn.fmt / listenHTML / say / stopSpeech / quiz   shared pieces for Today's French story (see the bottom)
 *
 * Progress lives inside each day's tasks object so it syncs through the app's existing persistDay path:
 *   store[day]._learn["<course>/<lesson>"] = { s: score, t: total, m: [missed question indexes], at: ms, b?: best earlier that day }
 *   store[day]._review = { cleared: ["<course>/<lesson>#<question index>", ...] }
 */
(function () {
  "use strict";

  var INDEX_URL = "courses/index.json";
  var RECENT_KEY = "morning-ledger-learn-recent-v1";
  var FRENCH_ID = "french-b1-b2";
  var REVIEW_ROUND = 10;
  var RING_C = 2 * Math.PI * 34;
  var LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

  var opts = null;
  var status = "idle";       // idle | loading | ready | failed
  var courses = [];
  var byId = {};
  var route = null;          // path parts while the Learn tab is showing, null otherwise
  var routeKey = null;
  var view = { mode: "read" };
  var mounts = [];
  var sayList = [];
  var speaking = null;
  var keyboardMode = false;
  var motionMQ = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  document.addEventListener("keydown", function (e) {
    if (e.key === "Tab" || e.key === "Enter" || e.key === " " || String(e.key).indexOf("Arrow") === 0) keyboardMode = true;
  }, true);
  document.addEventListener("pointerdown", function () { keyboardMode = false; }, true);

  // ---------------------------------------------------------------- small helpers
  function reduced() { return !!(motionMQ && motionMQ.matches); }
  function str(v) { return typeof v === "string" && v.trim().length > 0; }
  function clamp01(n) { return n > 1 ? 1 : n > 0 ? n : 0; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;";
    });
  }
  // Course text is escaped first; the only markup ever produced is <strong> and <em>.
  function fmt(s) {
    return esc(s)
      .replace(/\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^\s*](?:[^*\n]*?[^\s*])?)\*/g, "<em>$1</em>");
  }
  function plain(s) { return String(s).replace(/\*/g, ""); }
  // Fill answers match ignoring case, accents, surrounding spaces and curly vs straight quotes.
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
  function enc(s) { return encodeURIComponent(s); }
  function courseHref(c) { return "#learn/" + enc(c.id); }
  function lessonHref(l) { return "#learn/" + enc(l.course.id) + "/" + enc(l.id); }
  function kindLabel(l) { return l.kind === "deep" ? "Deep dive" : "Bite"; }
  function kindChip(l) { return '<span class="ln-chip ln-kind ' + l.kind + '">' + kindLabel(l) + '</span>'; }
  // A course's optional "color" names one of the subject colours defined in index.html ([data-subj="..."]).
  var SUBJECT_COLORS = ["oxblood", "navy", "plum", "gold", "forest", "teal", "brick"];
  function subjAttr(c) { return c && c.color ? ' data-subj="' + c.color + '"' : ""; }

  // Short spine titles and their engraved marks. A new course needs no new art:
  // it gets its own title, its subject's cloth colour and a fountain pen nib.
  var SPINES = {
    "french-b1-b2": {
      label: "French",
      path: "M16 2Q10 10 13.5 16L15 21H17L18.5 16Q22 10 16 2ZM16 7V20 " +
        "M13 21C11 9 1 10 2 17C2.4 20 5 20.5 6.5 19C4 16 8 14 11 21M19 21C21 9 31 10 30 17C29.6 20 27 20.5 25.5 19C28 16 24 14 21 21 " +
        "M10.5 21H21.5V23H10.5ZM14 23Q14 27 16 30Q18 27 18 23M12 23Q12 26 9 26M20 23Q20 26 23 26"
    },
    "poetry-and-literature": {
      label: "Literature",
      path: "M16 8Q11 4 3 6V23Q11 21 16 25Q21 21 29 23V6Q21 4 16 8V25M1 9V26Q10 24 16 28Q22 24 31 26V9"
    },
    "scripture-study": {
      label: "Scripture",
      path: "M26 23H9A3 3 0 0 0 9 29H26M6 26V6Q6 3 9 3H26V23M10 3V23M18 7V19M14 11H22M25 23V29M12 26H22"
    },
    "history-and-big-ideas": {
      label: "History",
      path: "M8 10C3 12 1 3 7 3H25C31 3 29 12 24 10C21 9 22 5 25 6Q27 7 25 8M24 10H8C11 9 10 5 7 6Q5 7 7 8 " +
        "M11 6H21M8 13H24M10 13V26M14 13V26M18 13V26M22 13V26M8 26H24M6 29H26"
    },
    "biology-how-life-works": {
      label: "Biology",
      path: "M8 2C8 16 24 16 24 30M24 2C24 16 8 16 8 30M9 5H23M11 9H21M14 13H18M14 19H18M11 23H21M9 27H23"
    },
    "medicine-how-the-body-works": {
      label: "Medicine",
      path: "M16 28C4 19 2 14 2 10C2 3 12 2 16 9C20 2 30 3 30 10C30 14 28 19 16 28ZM6 16H11L14 11L17 21L20 14L22 16H26"
    }
  };
  function engraving(mark) {
    var nib = "M16 2L24 17L20 24H12L8 17ZM16 2V13M16 13A2 2 0 1 0 16 17A2 2 0 1 0 16 13M11 27H21M12 30H20";
    return '<svg class="ln-engraving" aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="' +
      (mark ? mark.path : nib) + '"/></svg>';
  }
  function spine(c) {
    var mark = SPINES[c.id];
    return '<span class="ln-spine" title="' + esc(c.title) + '">' + engraving(mark) +
      '<span>' + esc(mark ? mark.label : c.title) + '</span></span>';
  }

  var ICON = {
    back: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.2 3.2L15 6.8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    cross: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    speaker: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 7.8v4.4h3l4 3.6V4.2l-4 3.6z" fill="currentColor"/><path d="M13.4 7.3a3.8 3.8 0 0 1 0 5.4M15.6 5.1a7 7 0 0 1 0 9.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    stop: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="5.5" y="5.5" width="9" height="9" rx="2" fill="currentColor"/></svg>',
    review: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10a5.5 5.5 0 0 1 9.6-3.7M15.5 10a5.5 5.5 0 0 1-9.6 3.7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M14.6 3.2v3.4h-3.4M5.4 16.8v-3.4h3.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  function ring(frac, label, cls) {
    return '<span class="ln-ring' + (cls ? " " + cls : "") + '"><svg viewBox="0 0 80 80" aria-hidden="true">' +
      '<circle class="ln-ring-track" cx="40" cy="40" r="34"/>' +
      '<circle class="ln-ring-fill" cx="40" cy="40" r="34" stroke-dasharray="' + RING_C.toFixed(2) + '" stroke-dashoffset="' + RING_C.toFixed(2) + '" data-ring="' + clamp01(frac).toFixed(4) + '"/>' +
      '</svg><span class="ln-ring-label">' + label + '</span></span>';
  }
  function bar(frac) { return '<span class="ln-bar"><span data-bar="' + clamp01(frac).toFixed(4) + '"></span></span>'; }
  // Rings and bars render empty, then fill on the next frame so the change is visible.
  function animateFills(root) {
    var rings = root.querySelectorAll("[data-ring]"), bars = root.querySelectorAll("[data-bar]");
    function apply() {
      rings.forEach(function (c) { c.style.strokeDashoffset = (RING_C * (1 - +c.getAttribute("data-ring"))).toFixed(2); });
      bars.forEach(function (b) { b.style.transform = "scaleX(" + b.getAttribute("data-bar") + ")"; });
    }
    if (reduced()) apply();
    else requestAnimationFrame(function () { requestAnimationFrame(apply); });
  }
  // Glass surfaces arrive as material (blur, scale and opacity together), a few at a time.
  function materialize(root) {
    var n = 0;
    root.querySelectorAll(".glass, .glass-thick, .tile, .ln-hero, .glass-chip").forEach(function (el) {
      el.classList.remove("materialize");
      void el.offsetWidth;
      el.style.animationDelay = Math.min(n++, 10) * 26 + "ms";
      el.classList.add("materialize");
    });
  }

  // ---------------------------------------------------------------- spring (Apple-style damping ratio + response)
  // Integrates a damped spring from the current value and velocity, so it can be interrupted and re-targeted.
  function spring(from, to, velocity, damping, response, onFrame, onDone) {
    var k = Math.pow(2 * Math.PI / response, 2), c = 4 * Math.PI * damping / response;
    var x = from, v = velocity || 0, last = null, id = 0, stopped = false;
    function tick(now) {
      if (stopped) return;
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
  // Where a flick would come to rest (Apple's projection, deceleration 0.998).
  function project(v) { return (v / 1000) * 0.998 / (1 - 0.998); }
  function rubberband(over, dim) { var c = 0.55; return (over * dim * c) / (dim + c * Math.abs(over)); }

  // ---------------------------------------------------------------- course loading
  function cleanBlock(b) {
    if (!b || typeof b !== "object") return null;
    var pairs;
    switch (b.type) {
      case "p": case "h": return str(b.text) ? { type: b.type, text: b.text } : null;
      case "quote": return str(b.text) ? { type: "quote", text: b.text, cite: str(b.cite) ? b.cite : "" } : null;
      case "callout": return str(b.text) ? { type: "callout", label: str(b.label) ? b.label : "Note", text: b.text } : null;
      case "list":
        var items = Array.isArray(b.items) ? b.items.filter(str) : [];
        return items.length ? { type: "list", items: items } : null;
      case "terms": case "pairs":
        pairs = Array.isArray(b.items) ? b.items.filter(function (p) { return Array.isArray(p) && str(p[0]) && str(p[1]); }) : [];
        if (!pairs.length) return null;
        return { type: b.type, items: pairs, lang: b.type === "pairs" && str(b.lang) && LANG_RE.test(b.lang) ? b.lang : "" };
      case "say":
        return str(b.text) ? { type: "say", text: b.text, lang: str(b.lang) && LANG_RE.test(b.lang) ? b.lang : "", translation: str(b.translation) ? b.translation : "" } : null;
      default: return null;
    }
  }
  function cleanQuestion(q, i) {
    if (!q || typeof q !== "object" || !str(q.q)) return null;
    var explain = str(q.explain) ? q.explain : "";
    if (q.type === "mcq") {
      if (!Array.isArray(q.options) || q.options.length < 2 || !q.options.every(str)) return null;
      if (typeof q.answer !== "number" || q.answer % 1 !== 0 || q.answer < 0 || q.answer >= q.options.length) return null;
      return { i: i, type: "mcq", q: q.q, options: q.options.slice(0, 6), answer: q.answer, explain: explain };
    }
    if (q.type === "fill") {
      var answers = Array.isArray(q.answers) ? q.answers.filter(str) : [];
      return answers.length ? { i: i, type: "fill", q: q.q, answers: answers, explain: explain } : null;
    }
    return null;
  }
  // Optional course.sources: [{ author, work, year, url }]. A url is only ever used as a link if it is http(s).
  function cleanSources(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function (s) {
      if (!s || typeof s !== "object") return null;
      var out = { author: str(s.author) ? s.author.trim() : "", work: str(s.work) ? s.work.trim() : "", year: "", href: "", host: "" };
      if (typeof s.year === "number" && isFinite(s.year)) out.year = String(s.year);
      else if (str(s.year)) out.year = s.year.trim();
      if (str(s.url)) {
        try {
          var u = new URL(s.url.trim());
          if (u.protocol === "http:" || u.protocol === "https:") { out.href = u.href; out.host = u.hostname.replace(/^www\./, ""); }
        } catch (e) {}
      }
      return out.author || out.work ? out : null;
    }).filter(Boolean);
  }
  // Anything malformed is dropped; a course with no usable lessons is skipped entirely.
  function cleanCourse(raw, id) {
    if (!raw || typeof raw !== "object" || !str(raw.title) || !Array.isArray(raw.units)) return null;
    var c = {
      id: id, title: raw.title, emoji: str(raw.emoji) ? raw.emoji : "📘",
      tagline: str(raw.tagline) ? raw.tagline : "", description: str(raw.description) ? raw.description : "",
      level: str(raw.level) ? raw.level : "", units: [], lessons: [], lessonById: {},
      sources: cleanSources(raw.sources),
      color: SUBJECT_COLORS.indexOf(raw.color) !== -1 ? raw.color : ""
    };
    raw.units.forEach(function (u) {
      if (!u || typeof u !== "object" || !Array.isArray(u.lessons)) return;
      var unit = { n: c.units.length + 1, title: str(u.title) ? u.title : "Unit " + (c.units.length + 1), summary: str(u.summary) ? u.summary : "", lessons: [] };
      u.lessons.forEach(function (l) {
        if (!l || typeof l !== "object" || !str(l.id) || !str(l.title) || c.lessonById[l.id]) return;
        var deep = l.kind === "deep";
        var lesson = {
          id: l.id, title: l.title, kind: deep ? "deep" : "bite",
          minutes: typeof l.minutes === "number" && l.minutes > 0 ? Math.round(l.minutes) : (deep ? 15 : 5),
          hook: str(l.hook) ? l.hook : "",
          body: (Array.isArray(l.body) ? l.body : []).map(cleanBlock).filter(Boolean),
          takeaways: Array.isArray(l.takeaways) ? l.takeaways.filter(str) : [],
          quiz: (Array.isArray(l.quiz) ? l.quiz : []).map(cleanQuestion).filter(Boolean),
          unit: unit, course: c, n: c.lessons.length + 1
        };
        unit.lessons.push(lesson);
        c.lessons.push(lesson);
        c.lessonById[lesson.id] = lesson;
      });
      if (unit.lessons.length) c.units.push(unit);
    });
    return c.lessons.length ? c : null;
  }
  function load() {
    status = "loading";
    return fetch(INDEX_URL, { cache: "no-cache" })
      .then(function (r) { if (!r.ok) throw new Error("index " + r.status); return r.json(); })
      .then(function (idx) {
        var seen = {};
        var ids = (idx && Array.isArray(idx.courses) ? idx.courses : []).filter(function (id) {
          if (!str(id) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) || seen[id]) return false;
          seen[id] = true;
          return true;
        });
        return Promise.all(ids.map(function (id) {
          return fetch("courses/" + id + ".json", { cache: "no-cache" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (raw) { return cleanCourse(raw, id); })
            .catch(function () { return null; });
        }));
      })
      .then(function (list) {
        courses = list.filter(Boolean);
        byId = {};
        courses.forEach(function (c) { byId[c.id] = c; });
        status = "ready";
      })
      .catch(function () { courses = []; byId = {}; status = "failed"; })
      .then(function () {
        refreshOutside();
        if (route) render(false);
        if (opts.onReady) { try { opts.onReady(); } catch (e) { console.error(e); } }
      });
  }

  // ---------------------------------------------------------------- progress (derived from the synced day objects)
  function allDays() { return opts.getStore() || {}; }
  function learnOf(day) { var l = day && day._learn; return l && typeof l === "object" && !Array.isArray(l) ? l : null; }
  function clearedOf(day) { var r = day && day._review; return r && typeof r === "object" && Array.isArray(r.cleared) ? r.cleared : []; }
  function validRec(r) { return !!r && typeof r === "object" && isFinite(r.s) && isFinite(r.t) && r.t >= 0; }
  function lessonFromKey(id) {
    var cut = id.indexOf("/");
    var c = cut > 0 ? byId[id.slice(0, cut)] : null;
    return c ? c.lessonById[id.slice(cut + 1)] || null : null;
  }
  function progress() {
    var s = allDays();
    // 1970-01-01 is the row that holds AppState (state.js), never a day.
    var days = Object.keys(s).filter(function (k) { return DAY_RE.test(k) && k !== "1970-01-01"; }).sort();
    var lessons = {}, qstate = {}, active = {}, answered = 0, correct = 0;
    days.forEach(function (k) {
      var day = s[k] || {}, l = learnOf(day);
      if (l) Object.keys(l).forEach(function (id) {
        var r = l[id];
        if (!validRec(r)) return;
        var t = Math.max(0, Math.floor(r.t)), sc = Math.max(0, Math.min(t, Math.floor(r.s)));
        var best = Math.max(sc, isFinite(r.b) ? Math.min(t, Math.floor(r.b)) : 0);
        var e = lessons[id] || (lessons[id] = { best: 0, t: t, at: 0 });
        e.best = Math.max(e.best, best);
        e.t = t;
        e.at = Math.max(e.at, +r.at || Date.parse(k + "T12:00:00") || 0);
        answered += t; correct += sc;
        active[k] = true;
        // Every question asked in this attempt is an event: missed ones go into review, the rest leave it.
        var missed = Array.isArray(r.m) ? r.m : [];
        var les = lessonFromKey(id);
        var idx = les ? les.quiz.map(function (q) { return q.i; }) : [];
        if (!les) for (var i = 0; i < t; i++) idx.push(i);
        idx.forEach(function (qi) { qstate[id + "#" + qi] = missed.indexOf(qi) !== -1; });
        missed.forEach(function (qi) { if (typeof qi === "number") qstate[id + "#" + qi] = true; });
      });
      var cleared = clearedOf(day);
      cleared.forEach(function (q) { if (typeof q === "string") qstate[q] = false; });
      if (cleared.length) active[k] = true;
    });
    return { lessons: lessons, qstate: qstate, active: active, answered: answered, correct: correct };
  }
  function learningStreak(p) {
    var d = new Date(opts.today() + "T00:00:00"), n = 0;
    if (!p.active[opts.dayKey(d)]) d.setDate(d.getDate() - 1);
    while (p.active[opts.dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function reviewPool(p) {
    var out = [];
    Object.keys(p.qstate).forEach(function (k) {
      if (!p.qstate[k]) return;
      var hash = k.lastIndexOf("#");
      var les = lessonFromKey(k.slice(0, hash));
      var qi = +k.slice(hash + 1);
      var q = les && les.quiz.filter(function (x) { return x.i === qi; })[0];
      if (q) out.push({ key: k, q: q, lesson: les, course: les.course });
    });
    out.sort(function (a, b) {
      return courses.indexOf(a.course) - courses.indexOf(b.course) || a.lesson.n - b.lesson.n || a.q.i - b.q.i;
    });
    return out;
  }
  // Which course was opened when, kept per account so another person on this device doesn't inherit it.
  function recentKey() { return RECENT_KEY + (opts && opts.account ? ":" + opts.account : ""); }
  function recent() {
    try { var r = JSON.parse(localStorage.getItem(recentKey())); return r && typeof r === "object" && !Array.isArray(r) ? r : {}; } catch (e) { return {}; }
  }
  function touch(id) {
    var r = recent(); r[id] = Date.now();
    // Through the writer lease's fenced write (state.js): a tab that isn't this device's writer stores nothing.
    if (window.Writer && window.Writer.setItem) { window.Writer.setItem(recentKey(), JSON.stringify(r)); return; }
    try { localStorage.setItem(recentKey(), JSON.stringify(r)); } catch (e) {}
  }
  function courseState(c, p, rec) {
    var done = 0, next = null, at = 0;
    c.lessons.forEach(function (l) {
      var e = p.lessons[c.id + "/" + l.id];
      if (e) { done++; at = Math.max(at, e.at); } else if (!next) next = l;
    });
    return { done: done, total: c.lessons.length, next: next, touched: Math.max(at, (rec || recent())[c.id] || 0) };
  }
  function todayRecord() {
    var s = allDays(), k = opts.today();
    return { key: k, day: s[k] || (s[k] = {}) };
  }
  function recordLesson(l, score, total, missed) {
    var t = todayRecord(), day = t.day;
    var learn = learnOf(day) || (day._learn = {});
    var id = l.course.id + "/" + l.id;
    var prev = validRec(learn[id]) ? learn[id] : null;
    var rec = { s: score, t: total, m: missed, at: Date.now() };
    var prevBest = prev ? Math.max(prev.s, isFinite(prev.b) ? prev.b : 0) : 0;
    if (prevBest > score) rec.b = prevBest;
    learn[id] = rec;
    // This attempt is newer than anything cleared in review earlier today for the same lesson.
    if (day._review && Array.isArray(day._review.cleared)) {
      day._review.cleared = day._review.cleared.filter(function (q) { return String(q).indexOf(id + "#") !== 0; });
    }
    // Refused because another tab writes (the stored day is put back on screen): report it, record nothing more.
    if (opts.persist(t.key) === false && window.Writer && !window.Writer.isWriter()) return false;
    opts.setTaskDone("fact", true);
    if (l.course.id === FRENCH_ID) opts.setTaskDone("french", true);
    touch(l.course.id);
    refreshOutside();
    return true;
  }
  // Under the button that couldn't save: why, and what to do.
  function refusedNote(where) {
    if (!where) return;
    var note = where.querySelector(".ln-ro");
    if (!note) { note = document.createElement("p"); note.className = "ln-ro"; note.setAttribute("role", "status"); where.appendChild(note); }
    note.textContent = "Not saved: Daily Briefing is open in another tab. Press “Use here”, then try again.";
  }
  function recordCleared(key) {
    var t = todayRecord(), day = t.day;
    var r = day._review && typeof day._review === "object" && !Array.isArray(day._review) ? day._review : (day._review = {});
    if (!Array.isArray(r.cleared)) r.cleared = [];
    if (r.cleared.indexOf(key) === -1) r.cleared.push(key);
    opts.persist(t.key);
    refreshOutside();
  }

  // ---------------------------------------------------------------- speech
  function voiceFor(lang) {
    try {
      var voices = window.speechSynthesis.getVoices() || [], low = lang.toLowerCase(), base = low.split("-")[0];
      return voices.filter(function (v) { return String(v.lang).toLowerCase().replace("_", "-") === low; })[0] ||
        voices.filter(function (v) { return String(v.lang).toLowerCase().indexOf(base) === 0; })[0] || null;
    } catch (e) { return null; }
  }
  function setSpeaking(btn, on) {
    if (!btn) return;
    btn.classList.toggle("is-speaking", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    var icon = btn.querySelector(".ln-say-icon");
    if (icon) icon.innerHTML = on ? ICON.stop : ICON.speaker;
    var label = btn.querySelector(".ln-say-label");
    if (label) label.textContent = on ? "Stop" : "Listen";
  }
  function speak(i, btn) {
    var item = sayList[i];
    if (item) sayText(item.text, item.lang, btn);
  }
  // Reads text aloud; pressing the same button again stops it. An array is read as one utterance per
  // part (long passages in one utterance can be cut off), and onPart(k) reports which part is playing
  // (-1 when it stops).
  function sayText(text, lang, btn, onPart) {
    var ss = window.speechSynthesis;
    if (!ss) return;
    if (speaking && speaking.btn === btn) { stopSpeech(); return; }
    stopSpeech();
    var parts = (Array.isArray(text) ? text : [text]).filter(str).map(plain);
    if (!parts.length) return;
    var token = speaking = { btn: btn, onPart: onPart };
    function finish() {
      if (speaking !== token) return;
      speaking = null;
      setSpeaking(btn, false);
      if (onPart) onPart(-1);
    }
    try {
      var v = voiceFor(lang);
      setSpeaking(btn, true);
      parts.forEach(function (t, k) {
        var u = new SpeechSynthesisUtterance(t);
        u.lang = lang;
        u.rate = 0.92;
        if (v) u.voice = v;
        u.onstart = function () { if (speaking === token && onPart) onPart(k); };
        u.onerror = finish;
        if (k === parts.length - 1) u.onend = finish;
        ss.speak(u);
      });
    } catch (e) { finish(); }
  }
  function stopSpeech() {
    var was = speaking;
    speaking = null;
    if (was) { setSpeaking(was.btn, false); if (was.onPart) was.onPart(-1); }
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
  }
  function listenBtn(text, lang, compact) {
    if (!lang || !window.speechSynthesis) return "";
    sayList.push({ text: text, lang: lang });
    return '<button type="button" class="ln-listen' + (compact ? " compact" : "") + '" data-act="say" data-say="' + (sayList.length - 1) + '" aria-pressed="false"' +
      (compact ? ' aria-label="Listen"' : "") + '><span class="ln-say-icon">' + ICON.speaker + '</span>' +
      (compact ? "" : '<span class="ln-say-label">Listen</span>') + '</button>';
  }

  // ---------------------------------------------------------------- lesson body blocks
  // Quotations. Verse keeps its lines (wrapped lines hang), stanzas split on blank lines, and a line
  // that is only "[...]" becomes a quiet omission mark. Prose quotations read as ordinary paragraphs.
  function isOmission(line) { return /^\s*\[\s*(?:\.\s*\.\s*\.|…)\s*\]\s*$/.test(line); }
  var OMIT_HTML = '<span class="ln-omit"><span aria-hidden="true">[…]</span><span class="sr">(passage omitted)</span></span>';
  function fmtQ(s) { return fmt(s).replace(/\[(?:\.\.\.|…)\]/g, '<span class="ln-omit-inline">[…]</span>'); }
  function fmtLines(s) { return String(s).split("\n").map(fmtQ).join("<br>"); }
  function words(s) { return (String(s).match(/\S+/g) || []).length; }
  function isVerse(text) {
    if (text.indexOf("\n") === -1) return false;
    var lines = text.split("\n").filter(function (l) { return l.trim() && !isOmission(l); });
    if (lines.length < 2) return false;
    var avg = lines.reduce(function (n, l) { return n + l.trim().length; }, 0) / lines.length;
    var consecutive = /[^\n]\n[^\n]/.test(text);
    return consecutive ? avg <= 140 : avg <= 70;
  }
  function verseHTML(text) {
    return '<div class="ln-verse">' + text.replace(/\r/g, "").split(/\n[ \t]*\n/).map(function (stanza) {
      return '<div class="ln-stanza">' + stanza.split("\n").map(function (line) {
        if (isOmission(line)) return '<span class="ln-vl is-omit">' + OMIT_HTML + '</span>';
        var lead = (line.match(/^[ \t ]*/) || [""])[0].replace(/\t/g, "    ").length;
        var ind = lead ? ' style="--ind:' + (Math.min(lead, 16) * 0.5) + 'em"' : "";
        return '<span class="ln-vl"' + ind + '>' + (line.trim() ? fmtQ(line.trim()) : "&nbsp;") + '</span>';
      }).join("") + '</div>';
    }).join("") + '</div>';
  }
  function proseHTML(text) {
    return '<div class="ln-prose">' + text.split(/\n+/).filter(function (p) { return p.trim(); }).map(function (p) {
      return isOmission(p) ? '<p class="is-omit">' + OMIT_HTML + '</p>' : '<p>' + fmtQ(p.trim()) + '</p>';
    }).join("") + '</div>';
  }
  function quoteHTML(b) {
    var verse = isVerse(b.text);
    var cls = verse ? "verse" : words(b.text) > 60 ? "prose long" : "prose";
    return '<figure class="ln-quote ' + cls + '"><blockquote>' + (verse ? verseHTML(b.text) : proseHTML(b.text)) + '</blockquote>' +
      (b.cite ? '<figcaption class="ln-cite">' + fmt(b.cite) + '</figcaption>' : "") + '</figure>';
  }
  // A lesson made of quotations with no paragraphs of its own reads as an anthology.
  function isAnthology(l) {
    var quotes = 0, prose = 0;
    l.body.forEach(function (b) { if (b.type === "quote") quotes++; else if (b.type === "p") prose++; });
    return quotes > 0 && prose === 0;
  }
  function calloutTone(label) {
    var l = label.toLowerCase();
    if (/mistake|careful|myth|watch out|warning|pitfall/.test(l)) return { cls: "warn", icon: "⚠️" };
    if (/try|practice|practise|exercise|do this/.test(l)) return { cls: "try", icon: "🧪" };
    if (/why|matters|remember|key/.test(l)) return { cls: "why", icon: "💡" };
    return { cls: "note", icon: "✦" };
  }
  var uid = 0;
  function blocksHTML(blocks) {
    return blocks.map(function (b) {
      var lang = b.lang ? ' lang="' + esc(b.lang) + '"' : "";
      switch (b.type) {
        case "p": return '<p class="ln-p">' + fmt(b.text) + '</p>';
        case "h": return '<h3 class="ln-h">' + fmt(b.text) + '</h3>';
        case "list": return '<ul class="ln-list">' + b.items.map(function (i) { return '<li>' + fmt(i) + '</li>'; }).join("") + '</ul>';
        case "quote": return quoteHTML(b);
        case "callout":
          var tone = calloutTone(b.label);
          return '<aside class="ln-callout ' + tone.cls + '"><div class="ln-callout-label"><span aria-hidden="true">' + tone.icon + '</span>' + fmt(b.label) + '</div><p>' + fmt(b.text) + '</p></aside>';
        case "terms":
          return '<dl class="ln-terms">' + b.items.map(function (p) { return '<div class="ln-term"><dt>' + fmt(p[0]) + '</dt><dd>' + fmt(p[1]) + '</dd></div>'; }).join("") + '</dl>';
        case "pairs":
          return '<div class="ln-pairs">' + b.items.map(function (p) {
            return '<div class="ln-pair"><div class="ln-pair-text"><div class="ln-pair-orig"' + lang + '>' + fmt(p[0]) + '</div><div class="ln-pair-tr">' + fmt(p[1]) + '</div></div>' + listenBtn(p[0], b.lang, true) + '</div>';
          }).join("") + '</div>';
        case "say":
          var id = "ln-tr-" + (++uid);
          return '<figure class="ln-say"><figcaption class="ln-say-cap">Listen and read</figcaption><p class="ln-say-text"' + lang + '>' + fmt(b.text) + '</p>' +
            '<div class="ln-say-actions">' + listenBtn(b.text, b.lang, false) +
            (b.translation ? '<button type="button" class="ln-btn" data-act="translate" aria-expanded="false" aria-controls="' + id + '">Show translation</button>' : "") + '</div>' +
            (b.translation ? '<p class="ln-say-tr" id="' + id + '" hidden>' + fmt(b.translation) + '</p>' : "") + '</figure>';
      }
      return "";
    }).join("");
  }

  // ---------------------------------------------------------------- Today tile, French slot, History
  function renderToday() {
    var el = opts.todayTile;
    if (!el) return;
    var head = '<div class="ln-today-head"><h3>Continue learning</h3><a class="ln-link" href="#learn">All courses' + ICON.next + '</a></div>';
    if (status === "idle" || status === "loading") { el.innerHTML = head + '<p class="ln-today-note">Loading your courses…</p>'; return; }
    if (status === "failed" || !courses.length) {
      el.innerHTML = head + '<p class="ln-today-note">' + (status === "failed" ? "Courses couldn’t load just now. They’ll be back next time you open the app." : "No courses yet. Tell your agent what you’d like to learn and it will appear here.") + '</p>';
      return;
    }
    var p = progress(), rec = recent();
    var states = courses.map(function (c) { return { c: c, st: courseState(c, p, rec) }; }).filter(function (x) { return x.st.next; });
    var going = states.filter(function (x) { return x.st.done > 0; }).sort(function (a, b) { return b.st.touched - a.st.touched; });
    var fresh = states.filter(function (x) { return x.st.done === 0; });
    var picks = going.concat(fresh).slice(0, 3);
    var pool = reviewPool(p).length;
    var html = head;
    if (!picks.length) html += '<p class="ln-today-note">You’ve finished every lesson in every course. Tell your agent what you’d like to learn next.</p>';
    else {
      html += '<div class="ln-trows">' + picks.map(function (x) {
        var l = x.st.next;
        return '<a class="ln-trow"' + subjAttr(x.c) + ' href="' + lessonHref(l) + '">' + spine(x.c) +
          (SPINES[x.c.id] ? '<span class="sr">' + esc(x.c.title) + '</span>' : "") +
          '<span class="ln-trow-text">' +
          '<span class="ln-trow-title">' + fmt(l.title) + '</span>' +
          '<span class="ln-trow-details"><span class="ln-trow-meta">' + kindLabel(l) + ' · ' + l.minutes + ' min · ' + x.st.done + ' of ' + x.st.total + ' done</span>' +
          '<span class="ln-trow-cta">' + (x.st.done ? "Continue" : "Start") + ICON.next + '</span></span>' +
          bar(x.st.done / x.st.total) + '</span></a>';
      }).join("") + '</div>';
    }
    html += pool
      ? '<a class="ln-today-review" href="#learn/review">' + ICON.review + '<span><strong>' + plural(pool, "question", "questions") + '</strong> waiting in Review</span>' + ICON.next + '</a>'
      : '<p class="ln-today-review quiet">' + ICON.review + '<span>Nothing waiting in Review</span></p>';
    el.innerHTML = html;
    animateFills(el);
  }
  function paintMount(m) {
    var c = byId[m.courseId];
    if (!c) return;
    var st = courseState(c, progress());
    if (!st.next) {
      m.el.innerHTML = '<div class="ln-mount"' + subjAttr(c) + '><div class="ln-mount-eyebrow">' + esc(c.title) + '</div><div class="ln-mount-title">Course complete</div>' +
        '<p class="ln-mount-hook">You’ve finished all ' + st.total + ' lessons. Revisit any of them, or clear your review pile.</p>' +
        '<div class="ln-mount-foot"><a class="ln-btn" href="' + courseHref(c) + '">Open course</a></div></div>';
      return;
    }
    var l = st.next;
    m.el.innerHTML = '<div class="ln-mount"' + subjAttr(c) + '><div class="ln-mount-eyebrow">' + esc(c.title) + ' · Lesson ' + l.n + ' of ' + st.total + '</div>' +
      '<div class="ln-mount-title">' + fmt(l.title) + '</div>' + (l.hook ? '<p class="ln-mount-hook">' + fmt(l.hook) + '</p>' : "") +
      '<div class="ln-mount-foot"><span class="ln-mount-meta">' + kindLabel(l) + ' · ' + l.minutes + ' min</span><a class="ln-btn primary" href="' + lessonHref(l) + '">Start lesson</a></div></div>';
  }
  function refreshOutside() {
    renderToday();
    mounts.forEach(paintMount);
  }
  function historyHTML(day) {
    var learn = learnOf(day);
    if (!learn) return "";
    var ids = Object.keys(learn).filter(function (id) { return validRec(learn[id]); })
      .sort(function (a, b) { return (+learn[a].at || 0) - (+learn[b].at || 0); });
    if (!ids.length) return "";
    return '<div class="ln-hist"><div class="ln-hist-label">Lessons</div><div class="hist-chips">' + ids.map(function (id) {
      var r = learn[id], l = lessonFromKey(id);
      var score = Math.max(0, Math.floor(+r.s) || 0) + "/" + Math.max(0, Math.floor(+r.t) || 0);
      if (!l) return '<span class="ln-hist-chip">📘 ' + esc(id) + ' <span class="ln-hist-score">' + score + '</span></span>';
      return '<a class="ln-hist-chip" href="' + lessonHref(l) + '">' + esc(l.course.emoji) + ' ' + fmt(l.title) + ' <span class="ln-hist-score">' + score + '</span></a>';
    }).join("") + '</div></div>';
  }

  // ---------------------------------------------------------------- views
  function crumb(href, label) {
    return '<nav class="ln-crumb" aria-label="Back"><a class="ln-back glass-chip" href="' + href + '">' + ICON.back + '<span>' + esc(label) + '</span></a></nav>';
  }
  function backButton(act, label) {
    return '<nav class="ln-crumb" aria-label="Back"><button type="button" class="ln-back glass-chip" data-act="' + act + '">' + ICON.back + '<span>' + esc(label) + '</span></button></nav>';
  }
  function statusHTML() {
    if (status === "failed") {
      return '<div class="ln-page"><header class="ln-head"><h2 class="page-title" tabindex="-1" data-focus>Learn</h2></header>' +
        '<div class="ln-empty glass"><p><strong>Courses couldn’t load.</strong> Check your connection, then try again.</p><button type="button" class="ln-btn primary" data-act="reload">Try again</button></div></div>';
    }
    return '<div class="ln-page"><header class="ln-head"><h2 class="page-title" tabindex="-1" data-focus>Learn</h2><p class="ln-sub">Loading your courses…</p></header>' +
      '<div class="ln-skeleton"><div class="glass"></div><div class="glass"></div><div class="glass"></div></div></div>';
  }
  function homeHTML() {
    var p = progress(), rec = recent();
    var done = Object.keys(p.lessons).length, streak = learningStreak(p);
    var acc = p.answered ? p.correct / p.answered : 0;
    var pool = reviewPool(p).length;
    var states = courses.map(function (c) { return { c: c, st: courseState(c, p, rec) }; });
    var html = '<div class="ln-page"><header class="ln-head"><h2 class="page-title" tabindex="-1" data-focus>Learn</h2>' +
      '<p class="ln-sub">Short courses that make you a little sharper every day.</p></header>';

    html += '<section class="ln-stats" aria-label="Your learning">' +
      '<div class="tile ln-stat"><div class="tile-label">Lessons</div><div class="ln-stat-num">' + done + '</div><div class="ln-stat-sub">' + (done === 1 ? "lesson finished" : "lessons finished") + '</div></div>' +
      '<div class="tile ln-stat' + (streak ? " is-hot" : "") + '"><div class="tile-label">Streak</div><div class="ln-stat-num"><svg class="ln-flame" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.5"><path d="M12 22C7 22 3 18 5 12Q6 9 10 6L11 10Q14 6 12 2C22 10 22 22 12 22ZM12 22Q7 20 12 14Q17 20 12 22Z"/></svg>' + streak + '</div><div class="ln-stat-sub">' + (streak === 1 ? "day in a row" : "days in a row") + '</div></div>' +
      '<div class="tile ln-stat"><div class="tile-label">Accuracy</div>' + ring(acc, p.answered ? Math.round(acc * 100) + '<small>%</small>' : "–", "sm") + '<div class="ln-stat-sub">' + (p.answered ? "of quiz answers" : "no quizzes yet") + '</div></div>' +
      '</section>';

    // Continue: the most recently touched unfinished course, else the first one not yet started.
    var open = states.filter(function (x) { return x.st.next; });
    var touched = open.filter(function (x) { return x.st.touched; }).sort(function (a, b) { return b.st.touched - a.st.touched; })[0];
    var hero = touched || open[0];
    html += '<section class="ln-top">';
    if (hero) {
      var l = hero.st.next;
      html += '<a class="ln-hero"' + subjAttr(hero.c) + ' href="' + lessonHref(l) + '">' +
        '<span class="ln-hero-eyebrow">' + engraving(SPINES[hero.c.id]) + (touched ? "Continue" : "Start here") + ' · ' + esc(hero.c.title) + '</span>' +
        '<span class="ln-hero-title">' + fmt(l.title) + '</span>' +
        (l.hook ? '<span class="ln-hero-hook">' + fmt(l.hook) + '</span>' : "") +
        '<span class="ln-hero-meta">Lesson ' + l.n + ' of ' + hero.st.total + ' · ' + kindLabel(l) + ' · ' + l.minutes + ' min</span>' +
        bar(hero.st.done / hero.st.total) +
        '<span class="ln-hero-cta">' + (touched ? "Continue lesson" : "Start lesson") + ICON.next + '</span></a>';
    } else {
      html += '<div class="ln-hero is-done"><span class="ln-hero-eyebrow">All caught up</span><span class="ln-hero-title">Every lesson, finished.</span>' +
        '<span class="ln-hero-hook">Tell your agent what you’d like to learn next and a new course will appear here.</span></div>';
    }
    html += '<div class="tile ln-review-card"><div class="tile-label">Review</div>' +
      (pool
        ? '<div class="ln-review-num">' + pool + '</div><p>' + (pool === 1 ? "question you missed is" : "questions you missed are") + ' waiting. Get one right and it leaves the pile.</p><a class="ln-btn primary" href="#learn/review">' + ICON.review + 'Start review</a>'
        : '<div class="ln-review-num is-zero">0</div><p>Nothing waiting. Questions you miss in a quiz come back here for another go.</p>') +
      '</div></section>';

    html += '<h3 class="ln-section">All courses</h3><div class="ln-catalogue">';
    states.forEach(function (x) {
      var c = x.c, st = x.st, cta = st.next ? (st.done ? "Continue" : "Start") : "Review course";
      html += '<article class="ln-card"' + subjAttr(c) + '>' +
        '<a class="ln-card-main" href="' + courseHref(c) + '">' + spine(c) +
        (SPINES[c.id] ? '<span class="ln-card-title">' + esc(c.title) + '</span>' : "") +
        (c.tagline ? '<span class="ln-card-tag">' + fmt(c.tagline) + '</span>' : "") + '</a>' +
        bar(st.done / st.total) +
        '<div class="ln-card-foot"><div class="ln-card-meta">' + (c.level ? '<span class="ln-chip">' + esc(c.level) + '</span>' : "") +
        '<span class="ln-card-count">' + st.done + ' of ' + st.total + ' lessons</span>' + (st.done === st.total ? '<span class="ln-chip ok">' + ICON.check + 'Complete</span>' : "") + '</div>' +
        '<a class="ln-btn' + (st.next ? " primary" : "") + '" href="' + (st.next ? lessonHref(st.next) : courseHref(c)) + '" aria-label="' + esc(cta + ": " + c.title) + '">' + cta + '</a></div>' +
        '</article>';
    });
    html += '</div>';
    if (!courses.length) html += '<div class="ln-empty glass"><p>No courses are available right now.</p></div>';
    html += '<div class="ln-add glass">' + engraving() + '<div><strong>Want to learn something else?</strong>' +
      '<p>Tell your agent what you’d like to learn, and a new course will show up here.</p></div></div>';
    return html + '</div>';
  }
  function courseHTML(c) {
    var p = progress(), st = courseState(c, p);
    var minutes = c.lessons.reduce(function (s, l) { return s + l.minutes; }, 0);
    var html = crumb("#learn", "All courses") + '<div class="ln-page narrow">';
    html += '<header class="ln-course-head glass-thick">' +
      engraving(SPINES[c.id]) +
      '<h2 class="ln-course-title" tabindex="-1" data-focus>' + esc(c.title) + '</h2>' +
      (c.tagline ? '<p class="ln-course-tag">' + fmt(c.tagline) + '</p>' : "") +
      '<div class="ln-chips">' + (c.level ? '<span class="ln-chip">' + esc(c.level) + '</span>' : "") +
      '<span class="ln-chip">' + plural(c.lessons.length, "lesson", "lessons") + '</span><span class="ln-chip">About ' + Math.max(1, Math.round(minutes / 60)) + ' h in all</span></div>' +
      (c.description ? '<p class="ln-course-desc">' + fmt(c.description) + '</p>' : "") +
      '<div class="ln-course-progress">' + ring(st.done / st.total, '<strong>' + st.done + '</strong><small>/' + st.total + '</small>', "md") +
      '<div class="ln-cp-text"><strong>' + (st.done === st.total ? "Course complete" : st.done ? Math.round(st.done / st.total * 100) + "% through" : "Not started yet") + '</strong>' +
      (st.next ? '<span>Up next: ' + fmt(st.next.title) + '</span>' : '<span>Every lesson finished. Nicely done.</span>') + '</div>' +
      (st.next ? '<a class="ln-btn primary" href="' + lessonHref(st.next) + '">' + (st.done ? "Continue" : "Start") + ICON.next + '</a>' : "") + '</div>' +
      '</header>';
    c.units.forEach(function (u) {
      var ud = u.lessons.filter(function (l) { return p.lessons[c.id + "/" + l.id]; }).length;
      html += '<section class="ln-unit glass"><div class="ln-unit-head"><span class="ln-unit-num">Unit ' + u.n + '</span><span class="ln-unit-count">' + ud + '/' + u.lessons.length + '</span></div>' +
        '<h3 class="ln-unit-title">' + fmt(u.title) + '</h3>' + (u.summary ? '<p class="ln-unit-sum">' + fmt(u.summary) + '</p>' : "") + '<ol class="ln-lessons">';
      u.lessons.forEach(function (l) {
        var e = p.lessons[c.id + "/" + l.id], isNext = st.next === l;
        html += '<li><a class="ln-lrow' + (e ? " is-done" : "") + (isNext ? " is-next" : "") + '" href="' + lessonHref(l) + '">' +
          '<span class="ln-tick" aria-hidden="true">' + (e ? ICON.check : l.n) + '</span>' +
          '<span class="ln-lrow-text"><span class="ln-lrow-title">' + fmt(l.title) + (e ? '<span class="sr"> (done)</span>' : "") + '</span>' +
          (l.hook ? '<span class="ln-lrow-hook">' + fmt(l.hook) + '</span>' : "") +
          '<span class="ln-lrow-meta">' + kindChip(l) + '<span>' + l.minutes + ' min</span>' +
          (e ? '<span class="ln-best">Best ' + e.best + '/' + e.t + '</span>' : "") + (isNext ? '<span class="ln-upnext">Up next</span>' : "") + '</span></span>' +
          '<span class="ln-chev" aria-hidden="true">' + ICON.next + '</span></a></li>';
      });
      html += '</ol></section>';
    });
    if (c.sources.length) {
      html += '<details class="ln-sources glass"><summary><span>Sources</span><span class="ln-sources-n">' + c.sources.length + '</span></summary><ol>' +
        c.sources.map(function (s) {
          var bits = [];
          if (s.author) bits.push('<span class="ln-src-author">' + esc(s.author) + '</span>');
          if (s.work) bits.push('<cite>' + esc(s.work) + '</cite>');
          return '<li>' + bits.join(", ") + (s.year ? ' <span class="ln-src-year">(' + esc(s.year) + ')</span>' : "") +
            (s.href ? ' <a class="ln-src-link" href="' + esc(s.href) + '" target="_blank" rel="noopener noreferrer">' + esc(s.host) + ' ↗</a>' : "") + '</li>';
        }).join("") + '</ol></details>';
    }
    return html + '</div>';
  }
  function lessonHTML(c, l) {
    var p = progress(), e = p.lessons[c.id + "/" + l.id], anthology = isAnthology(l);
    var prev = c.lessons[l.n - 2], next = c.lessons[l.n];
    var html = crumb(courseHref(c), c.title) + '<div class="ln-page narrow">';
    html += '<article class="ln-reader glass-thick">' +
      '<div class="ln-eyebrow">Unit ' + l.unit.n + ' · Lesson ' + l.n + ' of ' + c.lessons.length + '</div>' +
      '<h2 class="ln-lesson-title" tabindex="-1" data-focus>' + fmt(l.title) + '</h2>' +
      (l.hook ? '<p class="ln-hook">' + fmt(l.hook) + '</p>' : "") +
      '<div class="ln-chips">' + kindChip(l) + '<span class="ln-chip">' + l.minutes + ' min</span>' +
      (e ? '<span class="ln-chip ok">' + ICON.check + 'Done · best ' + e.best + '/' + e.t + '</span>' : "") + '</div>' +
      '<div class="ln-body' + (anthology ? " anthology" : "") + '">' + blocksHTML(l.body) + '</div>';
    if (l.takeaways.length) {
      html += '<section class="ln-takeaways' + (anthology ? " verbatim" : "") + '"><h3>Takeaways</h3><ul>' + l.takeaways.map(function (t) {
        return '<li>' + ICON.check + '<span>' + fmtLines(t) + '</span></li>';
      }).join("") + '</ul></section>';
    }
    html += l.quiz.length
      ? '<section class="ln-cta"><div class="ln-cta-text"><strong>' + (e ? "Have another go?" : "Ready for the quiz?") + '</strong><span>' + plural(l.quiz.length, "question", "questions") + ', one at a time. Misses wait for you in Review.</span></div>' +
        '<button type="button" class="ln-btn primary lg" data-act="quiz">' + (e ? "Retake quiz" : "Start quiz") + '</button></section>'
      : '<section class="ln-cta"><div class="ln-cta-text"><strong>All read?</strong><span>This lesson has no quiz.</span></div><button type="button" class="ln-btn primary lg" data-act="finish">Mark as done</button></section>';
    html += '</article><nav class="ln-pager" aria-label="Other lessons">' +
      (prev ? '<a class="ln-pg glass-chip" href="' + lessonHref(prev) + '"><span class="ln-pg-dir">' + ICON.back + 'Previous</span><span class="ln-pg-title">' + fmt(prev.title) + '</span></a>' : '<span></span>') +
      (next ? '<a class="ln-pg next glass-chip" href="' + lessonHref(next) + '"><span class="ln-pg-dir">Next' + ICON.next + '</span><span class="ln-pg-title">' + fmt(next.title) + '</span></a>'
        : '<a class="ln-pg next glass-chip" href="' + courseHref(c) + '"><span class="ln-pg-dir">Last lesson</span><span class="ln-pg-title">Back to the course</span></a>') +
      '</nav></div>';
    return html;
  }
  function notFoundHTML(what) {
    return crumb("#learn", "Learn") + '<div class="ln-page narrow"><div class="ln-empty glass"><h2 class="ln-empty-title" tabindex="-1" data-focus>' + what + ' isn’t here</h2>' +
      '<p>It may have been renamed or removed.</p><a class="ln-btn primary" href="#learn">Back to all courses</a></div></div>';
  }

  // ---------------------------------------------------------------- quiz runner (lesson quizzes and review share it)
  function questionHTML(item, i, n, withContext) {
    var q = item.q, html = '<div class="ln-qtop">' +
      (withContext ? '<span class="ln-qctx">' + esc(item.course.emoji) + ' ' + fmt(item.lesson.title) + '</span>' : "") +
      '<span class="ln-qnum">Question ' + (i + 1) + ' of ' + n + '</span></div>';
    if (q.type === "fill") {
      html += '<p class="ln-q">' + fmt(q.q).replace(/_{3,}/g, '<span class="ln-blank"><span class="sr">blank</span></span>') + '</p>' +
        '<form class="ln-fill" autocomplete="off"><input class="ln-input" type="text" aria-label="Your answer" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">' +
        '<button type="submit" class="ln-btn primary">Check</button></form>';
    } else {
      html += '<p class="ln-q">' + fmt(q.q) + '</p><div class="ln-opts" role="group" aria-label="Answers">' + q.options.map(function (o, k) {
        return '<button type="button" class="ln-opt" data-opt="' + k + '"><span class="ln-key" aria-hidden="true">' + "ABCDEF".charAt(k) + '</span><span class="ln-opt-text">' + fmt(o) + '</span></button>';
      }).join("") + '</div>';
    }
    html += '<div class="ln-feedback" aria-live="polite"></div>' +
      '<div class="ln-qnext" hidden><button type="button" class="ln-btn primary lg" data-next>' + (i + 1 < n ? "Next question" : "See results") + ICON.next + '</button>' +
      (i + 1 < n ? '<span class="ln-swipe-hint">or swipe the card left</span>' : "") + '</div>';
    return html;
  }
  function runQuiz(host, items, cfg) {
    var i = 0, results = [], current = null;
    host.innerHTML = '<div class="ln-qprog" aria-hidden="true">' + items.map(function () { return "<span></span>"; }).join("") + '</div><div class="ln-qstage"></div>';
    var prog = host.querySelector(".ln-qprog"), stage = host.querySelector(".ln-qstage");

    function paintProgress() {
      Array.prototype.forEach.call(prog.children, function (seg, k) {
        var r = results[k];
        seg.className = r ? (r.ok ? "ok" : "no") : k === i ? "now" : "";
      });
    }
    function setX(st, x) {
      st.x = x;
      var w = stage.clientWidth || 1;
      st.el.style.transform = Math.abs(x) > 0.01 ? "translate3d(" + x.toFixed(2) + "px,0,0)" : "";
      st.el.style.opacity = Math.abs(x) > 0.01 ? String(Math.max(0.3, 1 - Math.abs(x) / w * 0.8)) : "";
    }
    function show(entering) {
      var item = items[i];
      var card = document.createElement("div");
      card.className = "ln-qcard glass-thick";
      if (item.course && item.course.color) card.setAttribute("data-subj", item.course.color);   // review mixes courses
      card.tabIndex = -1;
      card.innerHTML = questionHTML(item, i, items.length, cfg.context);
      stage.appendChild(card);
      var st = current = { el: card, item: item, x: 0, anim: null, answered: false, leaving: false };
      wire(st);
      if (entering && !reduced()) {
        // The next card arrives from the right, the side the last one was thrown away from.
        setX(st, (stage.clientWidth || 300) * 0.5);
        st.anim = spring(st.x, 0, 0, 1, 0.42, function (x) { setX(st, x); }, function () { st.anim = null; });
      } else card.classList.add(entering ? "ln-fade-in" : "materialize");
      paintProgress();
      var target = keyboardMode ? card.querySelector(".ln-opt, .ln-input") : null;
      try { (target || card).focus({ preventScroll: true }); } catch (e) {}
    }
    function answer(st, ok, picked, typed) {
      if (st.answered) return;
      st.answered = true;
      var q = st.item.q, el = st.el;
      results.push({ item: st.item, ok: ok });
      var fb = '<div class="ln-fb ' + (ok ? "ok" : "no") + '"><div class="ln-fb-head">' + (ok ? ICON.check + "Correct" : ICON.cross + "Not quite") + '</div>';
      if (q.type === "mcq") {
        el.querySelectorAll(".ln-opt").forEach(function (b, k) {
          b.disabled = true;
          if (k === q.answer) b.classList.add("is-right");
          else if (k === picked) b.classList.add("is-wrong");
          else b.classList.add("is-dim");
          if (k === picked) b.classList.add("is-picked");
        });
        if (!ok) fb += '<div class="ln-fb-answer">Answer: <strong>' + fmt(q.options[q.answer]) + '</strong></div>';
      } else {
        var shown = typed || q.answers[0];
        var input = el.querySelector(".ln-input");
        input.readOnly = true;
        input.classList.add(ok ? "is-right" : "is-wrong");
        el.querySelector(".ln-fill button").disabled = true;
        var blank = el.querySelector(".ln-blank");
        if (blank) { blank.classList.add("is-filled", ok ? "ok" : "no"); blank.innerHTML = fmt(shown); }
        fb += '<div class="ln-fb-answer">Answer: <strong>' + fmt(shown) + '</strong></div>';
      }
      if (q.explain) fb += '<p class="ln-fb-explain">' + fmt(q.explain) + '</p>';
      el.querySelector(".ln-feedback").innerHTML = fb + '</div>';
      el.classList.add(ok ? "was-right" : "was-wrong");
      buzz(ok ? 12 : [16, 60, 16]);   // same frame as the visual change
      var nextWrap = el.querySelector(".ln-qnext");
      nextWrap.hidden = false;
      paintProgress();
      if (cfg.onAnswer) cfg.onAnswer(st.item, ok);
      var btn = nextWrap.querySelector("[data-next]");
      try { btn.focus({ preventScroll: true }); } catch (e) {}
      nextWrap.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
    }
    function advance(st, velocity) {
      if (st !== current || st.leaving || !st.answered) return;
      st.leaving = true;
      if (st.anim) { st.anim.stop(); st.anim = null; }
      if (i + 1 >= items.length) {
        // A finish that couldn't be saved (another tab writes) keeps this card and its results for another try.
        if (cfg.onDone(results) === false) { st.leaving = false; refusedNote(st.el.querySelector(".ln-qnext")); }
        return;
      }
      i++;
      var el = st.el;
      if (reduced()) { el.remove(); show(true); return; }
      // The answered card is thrown left (keeping the finger's velocity) while the next one comes in.
      el.classList.add("is-leaving");
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
      var w = stage.clientWidth || 300;
      spring(st.x, -w * 1.15, velocity || 0, 1, 0.34, function (x) { setX(st, x); }, function () { el.remove(); });
      show(true);
    }
    function wire(st) {
      var el = st.el, q = st.item.q;
      if (q.type === "mcq") {
        el.querySelectorAll(".ln-opt").forEach(function (b) {
          b.addEventListener("click", function () {
            var k = +b.getAttribute("data-opt");
            answer(st, k === q.answer, k);
          });
        });
      } else {
        var form = el.querySelector(".ln-fill"), input = el.querySelector(".ln-input");
        form.addEventListener("submit", function (e) {
          e.preventDefault();
          if (st.answered) return;
          if (!norm(input.value)) {
            input.classList.remove("is-empty"); void input.offsetWidth; input.classList.add("is-empty");
            input.setAttribute("placeholder", "Type your answer first");
            input.focus();
            return;
          }
          var n = norm(input.value), hit = null;
          q.answers.forEach(function (a) { if (!hit && norm(a) === n) hit = a; });
          answer(st, !!hit, -1, hit);
        });
      }
      el.querySelector("[data-next]").addEventListener("click", function () { advance(st, 0); });
      if (!reduced()) attachSwipe(st);
    }
    // Touch drag on the card: 1:1 from the grab point, velocity handed to the spring on release,
    // projected momentum decides advance vs. return, rubber-band where there is nothing to go to.
    function attachSwipe(st) {
      var el = st.el, id = null, sx = 0, sy = 0, origin = 0, axis = null, hist = [], draggedAt = -1e9;
      el.addEventListener("pointerdown", function (e) {
        if (e.pointerType === "mouse" || !e.isPrimary || st.leaving) return;
        if (e.target.closest && e.target.closest("input")) return;
        id = e.pointerId; sx = e.clientX; sy = e.clientY; axis = null; hist = [];
        if (st.anim) { st.anim.stop(); st.anim = null; }   // caught mid-flight: carry on from where it is
        origin = st.x;
      });
      el.addEventListener("pointermove", function (e) {
        if (e.pointerId !== id) return;
        var dx = e.clientX - sx, dy = e.clientY - sy;
        if (!axis) {
          if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
          if (Math.abs(dy) >= Math.abs(dx)) {   // vertical: it's a scroll, let the page have it
            id = null;
            if (Math.abs(st.x) > 0.5) settle(0);
            return;
          }
          axis = "x"; sx = e.clientX; dx = 0;
          try { el.setPointerCapture(id); } catch (err) {}
          el.classList.add("is-dragging");
        }
        var w = el.offsetWidth || 300, raw = origin + dx, x;
        if (!st.answered) x = rubberband(raw, w * 0.5);
        else x = raw > 0 ? rubberband(raw, w) : raw;
        setX(st, x);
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
        st.anim = spring(st.x, 0, v, 0.8, 0.36, function (x) { setX(st, x); }, function () { st.anim = null; });
      }
      function end(e, cancelled) {
        if (e.pointerId !== id) return;
        id = null;
        if (!axis) return;
        el.classList.remove("is-dragging");
        draggedAt = performance.now();
        var v = velocity(), w = el.offsetWidth || 300;
        if (!cancelled && st.answered && st.x < 0 && st.x + project(v) < -w * 0.5) advance(st, v);
        else settle(v);
      }
      el.addEventListener("pointerup", function (e) { end(e, false); });
      el.addEventListener("pointercancel", function (e) { end(e, true); });
      // A drag that ends over a button must not also press it.
      el.addEventListener("click", function (e) {
        if (performance.now() - draggedAt < 350) { e.preventDefault(); e.stopPropagation(); draggedAt = -1e9; }
      }, true);
    }
    show(false);
  }

  function startLessonQuiz(c, l) {
    view.mode = "quiz";
    stopSpeech();
    var root = opts.view;
    root.innerHTML = backButton("exit-quiz", "Back to lesson") + '<div class="ln-page narrow"><div class="ln-quiz">' +
      '<header class="ln-quiz-head"><div class="ln-eyebrow">' + esc(c.emoji) + ' Quiz · Lesson ' + l.n + '</div><h2 class="ln-quiz-title" tabindex="-1">' + fmt(l.title) + '</h2></header>' +
      '<div class="ln-quiz-host"></div></div></div>';
    window.scrollTo(0, 0);
    runQuiz(root.querySelector(".ln-quiz-host"), l.quiz.map(function (q) { return { q: q, lesson: l, course: c }; }), {
      onDone: function (results) { return finishLesson(c, l, results); }
    });
  }
  function headline(score, total) {
    if (!total) return "Lesson complete.";
    var f = score / total;
    return f === 1 ? "Flawless." : f >= 0.75 ? "Nicely done." : f >= 0.5 ? "Good going." : "Worth another look.";
  }
  function finishLesson(c, l, results) {
    var score = results.filter(function (r) { return r.ok; }).length, total = results.length;
    var missed = results.filter(function (r) { return !r.ok; }).map(function (r) { return r.item.q.i; });
    if (!recordLesson(l, score, total, missed)) return false;
    view.mode = "result";
    var p = progress(), streak = learningStreak(p), done = Object.keys(p.lessons).length;
    var next = c.lessons[l.n];
    var burst = "";
    for (var k = 0; k < 10; k++) burst += '<i style="--a:' + (k * 36) + 'deg"></i>';
    var root = opts.view;
    root.innerHTML = crumb(courseHref(c), c.title) + '<div class="ln-page narrow">' +
      '<section class="ln-result glass-thick">' +
      '<div class="ln-result-ring"><span class="ln-burst" aria-hidden="true">' + burst + '</span>' +
      ring(total ? score / total : 1, total ? '<strong>' + score + '</strong><small>of ' + total + '</small>' : ICON.check, "lg") + '</div>' +
      '<h2 class="ln-result-title" tabindex="-1" data-focus>' + headline(score, total) + '</h2>' +
      '<p class="ln-result-sub">You finished <strong>' + fmt(l.title) + '</strong>.</p>' +
      '<ul class="ln-result-stats">' +
      '<li><span class="v">' + done + '</span><span class="k">' + (done === 1 ? "lesson done" : "lessons done") + '</span></li>' +
      '<li><span class="v">🔥 ' + streak + '</span><span class="k">day streak</span></li>' +
      '<li><span class="v ok">' + ICON.check + '</span><span class="k">' + (c.id === FRENCH_ID ? "French and Learn something new ticked" : "Learn something new ticked") + '</span></li>' +
      '</ul>' +
      (missed.length ? '<p class="ln-result-note">' + ICON.review + plural(missed.length, "missed question is", "missed questions are") + ' waiting in Review.</p>' : "") +
      '<div class="ln-result-actions">' +
      (next ? '<a class="ln-btn primary lg" href="' + lessonHref(next) + '">Next lesson' + ICON.next + '</a>' : '<a class="ln-btn primary lg" href="#learn">All courses</a>') +
      '<a class="ln-btn lg" href="' + courseHref(c) + '">Back to course</a>' +
      (total ? '<button type="button" class="ln-btn lg" data-act="quiz">Retake quiz</button>' : "") +
      '</div></section></div>';
    window.scrollTo(0, 0);
    var card = root.querySelector(".ln-result");
    card.classList.add("materialize");
    var title = root.querySelector("[data-focus]");
    try { title.focus({ preventScroll: true }); } catch (e) {}
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        animateFillsNow(root);
        card.classList.add("is-in");
        buzz([18, 70, 26]);   // fires on the same frame the ring starts to fill
      });
    });
  }
  function animateFillsNow(root) {
    root.querySelectorAll("[data-ring]").forEach(function (c) { c.style.strokeDashoffset = (RING_C * (1 - +c.getAttribute("data-ring"))).toFixed(2); });
    root.querySelectorAll("[data-bar]").forEach(function (b) { b.style.transform = "scaleX(" + b.getAttribute("data-bar") + ")"; });
  }
  function startReview() {
    view.mode = "review";
    stopSpeech();
    var root = opts.view, pool = reviewPool(progress());
    if (!pool.length) {
      root.innerHTML = crumb("#learn", "Learn") + '<div class="ln-page narrow"><div class="ln-empty glass-thick ln-review-empty">' +
        '<div class="ln-review-num is-zero">0</div><h2 class="ln-empty-title" tabindex="-1" data-focus>Nothing to review</h2>' +
        '<p>Questions you miss in a lesson quiz come back here. Answer one correctly and it leaves the pile.</p><a class="ln-btn primary" href="#learn">Back to Learn</a></div></div>';
      materialize(root);
      return;
    }
    var round = pool.slice(0, REVIEW_ROUND);
    root.innerHTML = crumb("#learn", "Learn") + '<div class="ln-page narrow"><div class="ln-quiz">' +
      '<header class="ln-quiz-head"><div class="ln-eyebrow">' + ICON.review + ' Review</div><h2 class="ln-quiz-title" tabindex="-1" data-focus>' + plural(pool.length, "question", "questions") + ' waiting</h2>' +
      '<p class="ln-quiz-sub">' + (pool.length > round.length ? "Here are " + round.length + " of them. " : "") + 'Get one right and it leaves the pile.</p></header>' +
      '<div class="ln-quiz-host"></div></div></div>';
    runQuiz(root.querySelector(".ln-quiz-host"), round, {
      context: true,
      onAnswer: function (item, ok) { if (ok) recordCleared(item.key); },
      onDone: function (results) {
        var cleared = results.filter(function (r) { return r.ok; }).length;
        var left = reviewPool(progress()).length;
        root.innerHTML = crumb("#learn", "Learn") + '<div class="ln-page narrow"><section class="ln-result glass-thick">' +
          '<div class="ln-result-ring">' + ring(cleared / results.length, '<strong>' + cleared + '</strong><small>of ' + results.length + '</small>', "lg") + '</div>' +
          '<h2 class="ln-result-title" tabindex="-1" data-focus>' + (cleared === results.length ? "Pile cleared." : cleared ? "Progress." : "Sticky ones.") + '</h2>' +
          '<p class="ln-result-sub">' + plural(cleared, "question", "questions") + ' cleared. ' + (left ? plural(left, "question is", "questions are") + " still waiting." : "Nothing left to review.") + '</p>' +
          '<div class="ln-result-actions">' + (left ? '<button type="button" class="ln-btn primary lg" data-act="review-again">Another round</button>' : "") +
          '<a class="ln-btn' + (left ? "" : " primary") + ' lg" href="#learn">Back to Learn</a></div></section></div>';
        window.scrollTo(0, 0);
        root.querySelector(".ln-result").classList.add("materialize");
        try { root.querySelector("[data-focus]").focus({ preventScroll: true }); } catch (e) {}
        requestAnimationFrame(function () { requestAnimationFrame(function () { animateFillsNow(root); buzz(cleared ? 14 : [10, 40, 10]); }); });
      }
    });
    try { root.querySelector("[data-focus]").focus({ preventScroll: true }); } catch (e) {}
  }

  function currentCourseLesson() {
    var c = route && route.length ? byId[route[0]] : null;
    var l = c && route.length > 1 ? c.lessonById[route[1]] : null;
    return { c: c, l: l };
  }
  function render(fresh) {
    if (!opts || !route) return;
    stopSpeech();
    sayList = [];
    var root = opts.view;
    // A course, its lessons, quiz and result take the course's subject colour (crumb included).
    var subj = status === "ready" && route.length && byId[route[0]] ? byId[route[0]].color : "";
    if (subj) root.setAttribute("data-subj", subj); else root.removeAttribute("data-subj");
    if (status !== "ready") root.innerHTML = statusHTML();
    else if (!route.length) root.innerHTML = homeHTML();
    else if (route[0] === "review" && route.length === 1) { startReview(); after(fresh, false); return; }
    else {
      var cl = currentCourseLesson();
      if (!cl.c) root.innerHTML = notFoundHTML("That course");
      else if (route.length === 1) root.innerHTML = courseHTML(cl.c);
      else if (!cl.l) root.innerHTML = notFoundHTML("That lesson");
      else { root.innerHTML = lessonHTML(cl.c, cl.l); touch(cl.c.id); }
    }
    after(fresh, true);
  }
  function after(fresh, decorate) {
    var root = opts.view;
    if (decorate) { animateFills(root); materialize(root); }
    if (fresh) {
      window.scrollTo(0, 0);
      var f = root.querySelector("[data-focus]");
      if (f) { try { f.focus({ preventScroll: true }); } catch (e) {} }
    }
  }
  function onClick(e) {
    var t = e.target.closest ? e.target.closest("[data-act]") : null;
    if (!t || !opts.view.contains(t)) return;
    var act = t.getAttribute("data-act"), cl = currentCourseLesson();
    if (act === "say") speak(+t.getAttribute("data-say"), t);
    else if (act === "translate") {
      var tr = document.getElementById(t.getAttribute("aria-controls"));
      if (!tr) return;
      var open = tr.hidden;
      tr.hidden = !open;
      t.setAttribute("aria-expanded", open ? "true" : "false");
      t.textContent = open ? "Hide translation" : "Show translation";
    }
    else if (act === "quiz" && cl.l) startLessonQuiz(cl.c, cl.l);
    else if (act === "finish" && cl.l) { if (finishLesson(cl.c, cl.l, []) === false) refusedNote(t.closest(".ln-cta")); }
    else if (act === "exit-quiz") { view.mode = "read"; render(true); }
    else if (act === "review-again") { startReview(); window.scrollTo(0, 0); }
    else if (act === "reload") { load(); render(true); }
  }

  // ---------------------------------------------------------------- public interface
  window.Learn = {
    /*
     * options:
     *   view        element the Learn routes render into
     *   todayTile   element for the "Continue learning" tile on Today
     *   getStore()  returns the app's store: { "YYYY-MM-DD": tasks object }
     *   today()     the app's current day key
     *   dayKey(d)   Date -> "YYYY-MM-DD"
     *   persist(k)  the app's persistDay: local cache plus Supabase upsert of that day
     *   setTaskDone(id, done)  the app's habit setter (progress, chips, sync)
     *   onReady()   optional, called once courses have loaded or failed
     *   account     optional, the signed-in account (keeps the recently opened courses per account)
     */
    init: function (o) {
      opts = o;
      opts.view.addEventListener("click", onClick);
      renderToday();
      load();
    },
    show: function (parts) {
      if (!opts) return;
      if (!parts) { route = null; stopSpeech(); return; }
      var key = parts.join("/");
      var changed = route === null || key !== routeKey;
      route = parts;
      if (changed) { routeKey = key; view = { mode: "read" }; render(true); }
    },
    mountNextLesson: function (el, courseId) {
      if (!opts || !byId[courseId]) return false;
      mounts = mounts.filter(function (m) { return m.el !== el; });
      var m = { el: el, courseId: courseId };
      mounts.push(m);
      paintMount(m);
      return true;
    },
    historyHTML: function (day) { return opts ? historyHTML(day) : ""; },
    // The lesson the Learn page leads with: the next one in the course touched most recently, else the
    // first course not finished. { href, title, course } or null (courses not loaded, or all done).
    suggestNext: function () {
      if (!opts || status !== "ready") return null;
      var p = progress(), rec = recent();
      var open = courses.map(function (c) { return { c: c, st: courseState(c, p, rec) }; }).filter(function (x) { return x.st.next; });
      var pick = open.filter(function (x) { return x.st.touched; }).sort(function (a, b) { return b.st.touched - a.st.touched; })[0] || open[0];
      return pick ? { href: lessonHref(pick.st.next), title: plain(pick.st.next.title), course: pick.c.title } : null;
    },
    // Whether that lesson exists in the loaded catalogue: true or false, or null while courses are loading.
    hasLesson: function (courseId, lessonId) {
      if (!opts || status !== "ready") return null;
      var c = Object.prototype.hasOwnProperty.call(byId, courseId) ? byId[courseId] : null;
      return !!(c && Object.prototype.hasOwnProperty.call(c.lessonById, lessonId));
    },
    // Repaint what Learn shows outside its own tab (the Today tile, mounted next lessons), e.g. after
    // another device's progress was merged in.
    refresh: function () { if (opts && status === "ready") refreshOutside(); },

    // Shared pieces for content outside the Learn tab (the French story on Today). None needs init.
    // Learn.fmt(s)                         escape text and render its **bold** / *italic*
    fmt: fmt,
    // Learn.listenHTML(label | "")         a listen button (icon only when label is empty) to pass to say()
    listenHTML: function (label) {
      if (!window.speechSynthesis) return "";
      return '<button type="button" class="ln-listen' + (label ? "" : " compact") + '" aria-pressed="false"' + (label ? "" : ' aria-label="Listen"') +
        '><span class="ln-say-icon">' + ICON.speaker + '</span>' + (label ? '<span class="ln-say-label">' + esc(label) + '</span>' : "") + '</button>';
    },
    // Learn.say(text | [parts], lang, btn, onPart?)   toggle reading aloud from that button
    say: sayText,
    stopSpeech: stopSpeech,
    // Learn.quiz(host, questions, { onDone(score, total, missed) })   run a quiz in the course
    // question format inside host with the lesson quiz runner; false if no question is usable
    quiz: function (host, questions, cfg) {
      var qs = (Array.isArray(questions) ? questions : []).map(cleanQuestion).filter(Boolean);
      if (!host || !qs.length) return false;
      runQuiz(host, qs.map(function (q) { return { q: q }; }), {
        onDone: function (results) {
          var score = results.filter(function (r) { return r.ok; }).length;
          var missed = results.filter(function (r) { return !r.ok; }).map(function (r) { return r.item.q.i; });
          if (cfg && cfg.onDone) return cfg.onDone(score, results.length, missed);   // false: not saved, try again
        }
      });
      return true;
    }
  };
})();
