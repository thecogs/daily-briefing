/*
 * Learning center for Daily Briefing. Plain script, no dependencies.
 *
 * index.html talks to it only through window.Learn:
 *   Learn.init(options)              once, after the Today tiles exist (options documented in init below)
 *   Learn.show(parts | null)         on every route change: the path after "#learn/" as an array, or null when leaving
 *   Learn.mountNextLesson(el, id)    paint a course's next lesson into el (kept fresh); false if that course isn't loaded
 *   Learn.historyHTML(dayTasks)      the lessons finished on one day, as HTML for the History tab ("" if none)
 *   Learn.suggestNext()              { href, title, course } for Today's short routine, or null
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
  const MARKETS_ID = "markets-mental-models";
  const SECOND_VOLUME = "-part-2";
  var REVIEW_ROUND = 10;
  var RING_C = 2 * Math.PI * 34;
  var LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

  var opts = null;
  var status = "idle";       // idle | loading | ready | failed
  var courses = [];
  var byId = Object.create(null);
  const stories = new Map();
  var route = null;          // path parts while the Learn tab is showing, null otherwise
  var routeKey = null;
  var lastReading = null;  // In this session only. The stored history remains course-level.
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
    "system-architecture": {label:"Architecture",path:"M10 3H22V11H10ZM16 11V17M6 22V17H26V22M2 22H10V29H2ZM22 22H30V29H22ZM13 7H19M16 17V25M14 25H18"},
    "system-architecture-part-2": {
      label:"Architecture II",
      path:"M16 2 26 7 16 12 6 7Z M6 7V17L16 22 26 17V7M16 12V22M6 13 1 16 11 21V30L21 25V20M1 16V25L11 30M26 13 31 16V25L21 30 16 27.5M31 16 21 21V30"
    },
    "markets-mental-models": {
      label:"Market models", book:"Markets",
      path:"M16 3V27M6 8H26M12 27H20M9 30H23M6 8 1 20H11ZM26 8 21 20H31ZM1 20Q6 28 11 20M21 20Q26 28 31 20M13 8A3 3 0 1 1 19 8A3 3 0 1 1 13 8"
    },
    "systems-thinking": {label:"Systems",path:"M3 15A13 13 0 0 1 26 8L26 3M26 8H20M29 17A13 13 0 0 1 6 24L6 29M6 24H12M11 16A5 5 0 1 1 21 16A5 5 0 1 1 11 16Z"},
    "greek-mythology": {label:"Mythology",path:"M2 10L16 2L30 10ZM4 13H28M6 13V25M10 13V25M14 13V25M18 13V25M22 13V25M26 13V25M4 26H28M2 29H30"},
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
    "history-and-big-ideas-part-2": {
      label:"History II",
      path:"M3 16A13 13 0 1 0 29 16A13 13 0 1 0 3 16M16 3C7 9 7 23 16 29C25 23 25 9 16 3M16 3V29M3 16H29M6 8Q16 12 26 8M6 24Q16 20 26 24"
    },
    "biology-how-life-works": {
      label: "Biology",
      path: "M8 2C8 16 24 16 24 30M24 2C24 16 8 16 8 30M9 5H23M11 9H21M14 13H18M14 19H18M11 23H21M9 27H23"
    },
    "biology-how-life-works-part-2": {
      label:"Biology II",
      path:"M5 28 25 8M9 24C0 5 20 8 29 2 27 17 23 29 9 24ZM13 20 13 14M17 16 18 10M13 20 21 20M17 16 24 15"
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

  // The same brass stamps as Today's spines, set in a different rosette for
  // each volume. All the lettering is live text, including on new courses.
  function cover(c) {
    const mark = SPINES[c.id];
    const label = (mark?.book || mark?.label || c.title).replace(/ II$/, "\nII");
    const motifs = {
      "french-b1-b2": [8, "M0 -22Q-19 -31 0 -46Q19 -31 0 -22M0 -26V-41"],
      "system-architecture": [12, "M-13 -19V-34H13V-19M-8 -34V-39H8V-34M0 -39V-45"],
      "system-architecture-part-2": [8, "M-8 -25L0 -40 8 -25M-8 -33L0 -46 8 -33M0 -22V-32"],
      "markets-mental-models": [24, "M-3 -24L0 -43 3 -24M0 -28V-37"],
      "systems-thinking": [6, "M0 -22C42 -23 14 -61 -13 -34S-10 -18 0 -22Z"],
      "greek-mythology": [24, "M0 -22L-4 -36H4L0 -22M0 -38V-45"],
      "poetry-and-literature": [10, "M0 -22C-21 -33 0 -48 12 -42C-1 -41 8 -29 0 -22Z"],
      "scripture-study": [32, "M0 -23V-46M-2 -24L-3 -37"],
      "history-and-big-ideas": [4, "M-17 -17Q-28 -42 0 -42T17 -17M-13 -19Q-24 -38 0 -38T13 -19"],
      "history-and-big-ideas-part-2": [8, "M-8 -21L0 -46 8 -21 0 -33ZM0 -46V-33"],
      "biology-how-life-works": [16, "M0 -22Q-14 -38 0 -44Q14 -38 0 -22"],
      "biology-how-life-works-part-2": [10, "M0 -22Q-14 -40 7 -44Q13 -28 0 -22M0 -22L5 -40"],
      "medicine-how-the-body-works": [12, "M-6 -23C-22 -45 16 -50 6 -23M0 -30V-46"]
    };
    const [n, path] = motifs[c.id] || [16, "M0 -22V-42"];
    const petals = Array.from({length:n}, (_,i) =>
      '<path transform="rotate(' + i*360/n + ')" d="' + path + '"/>').join("");
    return '<span class="ln-cover" aria-hidden="true"><span class="ln-binding">' +
      '<span class="ln-stamp"><svg viewBox="-50 -50 100 100" stroke="currentColor" stroke-width=".65" fill="none">' +
      '<circle r="47" stroke-dasharray="1 2"/><circle r="22"/><circle r="20"/>' + petals + '</svg>' +
      engraving(mark) + '</span><span class="ln-volume' + (label.length > 10 ? ' small' : '') + '">' +
      esc(label) + '</span></span></span>';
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
    if (reduced() || root === opts.todayTile) apply();
    else requestAnimationFrame(function () { requestAnimationFrame(apply); });
  }
  function materialize(root) {
    if (window.BriefMotion) window.BriefMotion.enter(root,
      ".ln-page > header, .ln-page > .cb-offer, .ln-page > .cb-stats, .ln-page > .ln-top," +
      ".ln-page > .ln-unit, .ln-reader > .ln-lesson-title, .ln-reader > .ln-hook," +
      ".ln-page > .ln-empty, .cb-grid > .cb-card, .cb-split > section");
  }

  // ---------------------------------------------------------------- spring (Apple-style damping ratio + response)
  // Integrates a damped spring from the current value and velocity, so it can be interrupted and re-targeted.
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
        return { type: b.type, items: pairs, lang: str(b.lang) && LANG_RE.test(b.lang) ? b.lang : "",
          secondLang: str(b.secondLang) && LANG_RE.test(b.secondLang) ? b.secondLang : "" };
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
          if (!u.username && !u.password && (u.protocol === "http:" || u.protocol === "https:")) { out.href = u.href; out.host = u.hostname.replace(/^www\./, ""); }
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
      level: str(raw.level) ? raw.level : "", units: [], lessons: [], lessonById: Object.create(null),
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
    courseIndex=null;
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
        byId = Object.create(null);
        courses.forEach(function (c) { byId[c.id] = c; });
        // Either volume remains readable if the other failed to download.
        for (const c of courses) if (c.id.endsWith(SECOND_VOLUME)) {
          c.first = byId[c.id.slice(0,-SECOND_VOLUME.length)];
          if (c.first) c.first.sequel = c;
        }
        status = "ready";
      })
      .catch(function () { courses = []; byId = Object.create(null); status = "failed"; })
      .then(function () {
        refreshOutside();
        if (route && opts.view.querySelector(".mk-page")) linkMarketLesson();
        else if (route && !opts.view.querySelector(".kv-page")) render(false);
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
    var lessons = Object.create(null), qstate = Object.create(null), active = {}, answered = 0, correct = 0;
    const misses=new Map();
    function attempt(id,r,day,quiz) {
      const missed=Array.isArray(r.m) ? r.m : [];
      for (const q of quiz) {
        const key=id+"#"+q.i;
        qstate[key]=missed.includes(q.i);
        if (qstate[key]) misses.set(key,{day,at:Number.isSafeInteger(r.at) && r.at>0 && r.at<=2**51 ? r.at : Date.parse(day+"T12:00:00Z")});
      }
    }
    days.forEach(function (k) {
      var day = s[k] || {}, l = learnOf(day);
      if(day._cases && cases.some(c=>caseEntry(day,c))) active[k]=true;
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
        const les=lessonFromKey(id);
        if (les) attempt(id,r,k,les.quiz);
      });
      const story=stories.get(day._story?.id);
      if (story && validRec(day._story)) attempt("story/"+story.id,day._story,k,story.quiz);
      var cleared = clearedOf(day);
      cleared.forEach(function (q) { if (typeof q === "string") qstate[q] = false; });
      if (cleared.length) active[k] = true;
    });
    return { lessons, qstate, misses, active, answered, correct };
  }
  function learningStreak(p) {
    if (window.Vault) for (const d of window.Vault.read().activity) p.active[d]=true;
    var d = new Date(opts.today() + "T00:00:00"), n = 0;
    if (!p.active[opts.dayKey(d)]) d.setDate(d.getDate() - 1);
    while (p.active[opts.dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function subject(c) { return SPINES[c.id]?.label || c.title; }
  function question(key) {
    const hash=key.lastIndexOf("#"), path=key.slice(0,hash), index=Number(key.slice(hash+1));
    const story=path.startsWith("story/") && stories.get(path.slice(6));
    const lesson=story || lessonFromKey(path);
    const q=lesson?.quiz.find(row=>row.i===index);
    if (!q) return null;
    return {key,q,lesson,course:lesson.course,subject:subject(lesson.course),
      source:plain(lesson.title),href:story ? "#story/"+story.id : lessonHref(lesson)};
  }
  // A previous client may have cleared a miss in _review. Only unsolved
  // misses or already-scheduled questions enter the daily queue.
  function knowledge(data,p=progress()) {
    const questions=[];
    for (const key of new Set([...p.misses.keys(),...Object.keys(data.reviews)])) {
      if (!key.includes("#")) continue;
      const r=data.reviews[key], miss=p.misses.get(key);
      if (!r && !p.qstate[key]) continue;
      const item=question(key);
      if (item) questions.push({...item,basis:p.qstate[key] && miss ? miss.at : r.basis,
        day:miss?.day || r.due,review:r});
    }
    const subjects=courses.map(c=>({name:subject(c),color:c.color,href:courseHref(c),length:c.lessons.length,
      done:c.lessons.filter(l=>p.lessons[c.id+"/"+l.id]).length}));
    if (window.MarketStudy) subjects.push({name:"Markets",href:"#learn/markets",length:window.MarketStudy.readings.length,
      done:window.MarketStudy.done(allDays()).size});
    const plan=casePlan();
    return {today:opts.today(),subjects,questions,cases:plan.due,caseHref:plan.due ? caseLink(plan.pick.c) : "#learn/cases"};
  }
  function reviewPool(p) {
    const out=[], reviews=window.Vault?.read().reviews || {};
    for (const [key,miss] of p.misses) {
      const r=reviews[key];
      if (!p.qstate[key] || (r?.basis===miss.at && r.passed)) continue;
      const item=question(key);
      if (item) out.push({...item,basis:miss.at,day:miss.day,review:r});
    }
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
    const touched = Math.max(at, (rec || recent())[c.id] || 0);
    // Completing the first volume hands off its place in the queue. Never
    // mark the second one started until it has actually been opened.
    const prior = c.first?.lessons.map(l=>p.lessons[c.first.id+"/"+l.id]);
    const finished = prior?.every(Boolean);
    const priority = finished ? Math.max(touched,...prior.map(e=>e.at)) : touched;
    return { done, total:c.lessons.length, next, touched, priority,
      suggest:!prior || finished || touched>0 || done>0 };
  }
  function nextCourses(p) {
    const rec=recent();
    // Both parts can be in progress. Offer the most recent one in a mix
    // and leave both available in the subject picker.
    const choices=courses.map(c=>({c,st:courseState(c,p,rec)}))
      .filter(x=>x.st.next && x.st.suggest).sort((a,b)=>b.st.priority-a.st.priority);
    const seen=new Set();
    return choices.filter(({c})=>{
      const series=c.first || c;
      if (seen.has(series)) return false;
      seen.add(series);
      return true;
    });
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
    const last=prev?.at;
    var rec = { s: score, t: total, m: missed, at: Math.max(Date.now(), Number.isSafeInteger(last) && last < 2**51 ? last + 1 : 0) };
    var prevBest = prev ? Math.max(prev.s, isFinite(prev.b) ? prev.b : 0) : 0;
    if (prevBest > score) rec.b = prevBest;
    learn[id] = rec;
    // This attempt is newer than anything cleared in review earlier today for the same lesson.
    if (day._review && Array.isArray(day._review.cleared)) {
      day._review.cleared = day._review.cleared.filter(function (q) { return String(q).indexOf(id + "#") !== 0; });
    }
    // Refused because another tab writes (the stored day is put back on screen): report it, record nothing more.
    if (opts.persist(t.key) === false) return false;
    opts.setTaskDone("fact", true);
    if (l.course.id === FRENCH_ID) opts.setTaskDone("french", true);
    touch(l.course.id);
    refreshOutside();
    if (opts.onLesson) opts.onLesson();
    return true;
  }
  // Under the button that couldn't save: why, and what to do.
  function refusedNote(where,message) {
    if (!where) return;
    var note = where.querySelector(".ln-ro");
    if (!note) { note = document.createElement("p"); note.className = "ln-ro"; note.setAttribute("role", "status"); where.appendChild(note); }
    note.textContent = message || (window.Writer && !window.Writer.isWriter()
      ? "Not saved. Daily Briefing is open in another tab. Press “Use here”, then try again."
      : "Not saved. Check storage on this device, then try again.");
  }
  function recordCleared(key) {
    var t = todayRecord(), day = t.day;
    var r = day._review && typeof day._review === "object" && !Array.isArray(day._review) ? day._review : (day._review = {});
    if (!Array.isArray(r.cleared)) r.cleared = [];
    if (r.cleared.indexOf(key) === -1) r.cleared.push(key);
    if (!opts.persist(t.key) || opts.unsaved()) return false;
    refreshOutside();
    return true;
  }

  // ---------------------------------------------------------------- speech
  function voiceFor(lang, localOnly) {
    try {
      var voices = window.speechSynthesis.getVoices() || [], low = lang.toLowerCase(), base = low.split("-")[0];
      if (localOnly) voices = voices.filter(v => v.localService === true);
      const locale=v=>String(v.lang).toLowerCase().replace("_","-");
      for (const tag of base==="fr" ? ["fr-ca","fr-fr"] : [low]) {
        const exact=voices.filter(v=>locale(v)===tag);
        if (exact.length) return exact.find(v=>v.localService) || exact[0];
      }
      return voices.find(v=>locale(v).split("-")[0]===base) || null;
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
  function sayText(text, lang, btn, onPart, speed) {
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
        u.lang = v ? v.lang : /^fr(?:-|$)/i.test(lang) ? "fr-CA" : lang;
        u.rate = [0.75, 0.92, 1].includes(speed) ? speed : 0.92;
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
    if (was && was.stop) was.stop();
    if (was) { setSpeaking(was.btn, false); if (was.onPart) was.onPart(-1); }
    try {
      const ss = window.speechSynthesis;
      if (ss) {
        ss.cancel();
        // Some browsers keep the entire queue paused after canceling.
        if (was && was.stop && ss.paused) ss.resume();
      }
    } catch (e) {}
  }
  // Only visible reading content goes into narration. Quiz questions, hidden
  // translations, interactive cases and controls never enter this list.
  function readingParts(root) {
    const parts = [];
    const content = ".ln-lesson-title,.ln-hook,.ln-p,.ln-h,.ln-list li,.ln-prose p,.ln-vl,.ln-cite," +
      ".ln-callout-label,.ln-callout p,.ln-term dt,.ln-term dd,.ln-pair-orig,.ln-pair-tr,.ln-say-text,.ln-takeaways li > span";
    root.querySelectorAll(content).forEach(node => {
      if (node.closest("[hidden],.is-omit")) return;
      // Keep utterances short, preferring sentence breaks to a mid-sentence cut.
      let text = node.innerText.trim();
      while (text) {
        let end = text.length;
        if (end > 190) {
          const head = text.slice(0,190);
          end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "));
          if (end < 0) end = head.lastIndexOf(" ");
          end = end < 0 ? 190 : end+1;
        }
        parts.push({node, text:text.slice(0,end).trim(), lang:node.closest("[lang]")?.lang || "en-US"});
        text = text.slice(end).trim();
      }
    });
    return parts;
  }

  function bindNarration(root) {
    const player = root.querySelector(".ln-audio");
    const ss = window.speechSynthesis;
    if (!ss || !window.SpeechSynthesisUtterance) {
      player.textContent = "Lesson audio isn’t available in this browser.";
      return;
    }
    const parts = readingParts(root);
    if (!parts.length) { player.hidden = true; return; }
    const play = '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M5 3Q5 1 7 2L18 9Q19 10 18 11L7 18Q5 19 5 17Z"/></svg>';
    const pause = '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M4 3h4v14H4zm8 0h4v14h-4z"/></svg>';
    player.innerHTML = '<div class="ln-transport"><button type="button" class="ln-play"></button>' +
      '<button type="button" aria-label="Previous passage" data-back>' + ICON.back + '</button>' +
      '<button type="button" aria-label="Next passage" data-forward>' + ICON.next + '</button>' +
      '<select aria-label="Listening speed">' + [.75,1,1.25,1.5,2].map(n =>
        '<option value="' + n + '"' + (n === 1 ? ' selected' : '') + '>' + n + '×</option>').join("") +
      '</select></div><div class="ln-position"><span role="status"></span><span class="ln-part"></span></div>' +
      '<input type="range" min="1" max="' + parts.length + '" aria-label="Passage">';
    const toggle = player.querySelector(".ln-play"), back = player.querySelector("[data-back]"),
      forward = player.querySelector("[data-forward]"), rate = player.querySelector("select"),
      slider = player.querySelector("input"), status = player.querySelector("[role=status]"),
      count = player.querySelector(".ln-part");
    let index = 0, current = null, highlighted = null, timer, done = false, paused = false;
    const session = { stop() {
      clearTimeout(timer);
      current = null;
      paused = false;
      paint();
    }};
    function paint(message) {
      const active = speaking === session;
      const label = active && !paused ? "Pause" : paused ? "Resume" : done ? "Replay" : "Listen";
      toggle.innerHTML = (active && !paused ? pause : play) + label;
      toggle.setAttribute("aria-label", label + " lesson");
      player.classList.toggle("is-active",active);
      slider.value = index+1;
      count.textContent = (index+1) + " of " + parts.length;
      slider.setAttribute("aria-valuetext","Passage " + count.textContent);
      back.disabled = !index;
      forward.disabled = index === parts.length-1;
      const note = message || (done ? "Listening complete" : paused ? "Paused" : "On this device");
      if (status.textContent !== note) status.textContent = note;
      if (highlighted) highlighted.classList.remove("ln-narrating");
      highlighted = active ? parts[index].node : null;
      if (highlighted) highlighted.classList.add("ln-narrating");
    }
    function fail(message) {
      stopSpeech();
      paint(message || "Audio stopped. Try Listen again.");
    }
    function watch(u, delay) {
      clearTimeout(timer);
      timer = setTimeout(() => { if (current === u && !paused) fail(); }, delay);
    }
    function read() {
      const part = parts[index], voice = voiceFor(part.lang,true);
      if (!voice) { fail("No local voice for " + part.lang + ". Install one, then retry."); return; }
      try {
        const u = current = new SpeechSynthesisUtterance(part.text);
        u.voice = voice;
        if (u.voice?.localService !== true) { fail("Choose a local voice on your device, then retry."); return; }
        u.lang = voice.lang;
        u.rate = Number(rate.value);
        // Canceled utterances may send a late end or error event.
        u.onstart = () => { if (current === u) watch(u,60000); };
        u.onerror = () => { if (current === u) fail(); };
        u.onend = () => {
          if (current !== u) return;
          clearTimeout(timer);
          current = null;
          if (index === parts.length-1) {
            done = true;
            speaking = null;
            paused = false;
            paint();
          } else {
            index++;
            if (!paused) read(); else paint();
          }
        };
        paint();
        watch(u,10000);
        ss.speak(u);
      } catch (e) { fail(); }
    }
    function start() {
      stopSpeech();
      speaking = session;
      if (done) index = 0;
      done = false;
      try {
        if (ss.paused) ss.resume();
        read();
      } catch (e) { fail(); }
    }
    function seek(to) {
      const playing = speaking === session && !paused;
      if (speaking === session) stopSpeech();
      index = to;
      done = false;
      if (playing) start(); else paint();
    }
    toggle.onclick = () => {
      if (speaking !== session || !current) { start(); return; }
      try {
        paused = !paused;
        if (paused) { clearTimeout(timer); ss.pause(); }
        else { watch(current,60000); ss.resume(); }
        paint();
      } catch (e) { fail(); }
    };
    back.onclick = () => seek(index-1);
    forward.onclick = () => seek(index+1);
    slider.onchange = () => seek(Number(slider.value)-1);
    rate.onchange = () => { if (speaking === session) seek(index); };
    paint();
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
      var secondLang = b.secondLang ? ' lang="' + esc(b.secondLang) + '"' : "";
      switch (b.type) {
        case "p": return '<p class="ln-p">' + fmt(b.text) + '</p>';
        case "h": return '<h3 class="ln-h">' + fmt(b.text) + '</h3>';
        case "list": return '<ul class="ln-list">' + b.items.map(function (i) { return '<li>' + fmt(i) + '</li>'; }).join("") + '</ul>';
        case "quote": return quoteHTML(b);
        case "callout":
          var tone = calloutTone(b.label);
          return '<aside class="ln-callout ' + tone.cls + '"><div class="ln-callout-label"><span aria-hidden="true">' + tone.icon + '</span>' + fmt(b.label) + '</div><p>' + fmt(b.text) + '</p></aside>';
        case "terms":
          return '<dl class="ln-terms">' + b.items.map(function (p) { return '<div class="ln-term"><dt' + lang + '>' + fmt(p[0]) + '</dt><dd' + secondLang + '>' + fmt(p[1]) + '</dd></div>'; }).join("") + '</dl>';
        case "pairs":
          return '<div class="ln-pairs">' + b.items.map(function (p) {
            return '<div class="ln-pair"><div class="ln-pair-text"><div class="ln-pair-orig"' + lang + '>' + fmt(p[0]) + '</div><div class="ln-pair-tr"' + secondLang + '>' + fmt(p[1]) + '</div></div>' + listenBtn(p[0], b.lang, true) + '</div>';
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
    var p = progress();
    const picks = nextCourses(p).slice(0,3);
    var pool = reviewPool(p).length;
    var html = head + caseTeaser(true);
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
      : '<p class="ln-today-review quiet">' + ICON.review + '<span>No missed questions to drill</span></p>';
    if (window.Recall) html+='<div class="kv-today"></div>';
    el.innerHTML = html;
    window.Recall?.refresh();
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
    const market=(window.MarketStudy?.readings||[]).filter(r=>day?._markets?.[r.id]===true);
    const marks=market.length ? '<div class="ln-hist"><div class="ln-hist-label">Markets</div><div class="hist-chips">'+market.map(r=>'<a class="ln-hist-chip" href="#learn/markets/'+r.id+'">'+esc(r.title)+'</a>').join("")+'</div></div>' : "";
    return caseHistory(day)+marks+lessonHistoryHTML(day);
  }
  function lessonHistoryHTML(day) {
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
  // The casebook is a set of small, deterministic thought experiments.
  // All quantities are illustrative. Every assumption is visible before the learner moves the dial.
  const cases = [
    {
      id:"receipts", title:"One tap, two receipts", topic:"Reliable delivery", course:"system-architecture", lesson:"u3-l2",
      lead:"A café’s tablet loses its connection just after an order is accepted. The waiter taps again. Two tickets reach the kitchen.",
      question:"What should identify the order when the tablet tries again?",
      choices:[
        ["The table number and total","Two friends might order identical coffees separately. Matching the contents could erase a legitimate second sale."],
        ["A unique order ID kept across attempts","Yes. Reserve a key for this intent before sending. The receiver can recognize a retry and return the first result."],
        ["A new request ID on every tap","Useful for tracing attempts, but both attempts still look like new orders to the kitchen."]],
      right:1, dial:"Orders with a lost reply", min:0,max:50,start:12,unit:"of 100",
      rules:"100 different orders are accepted. Each lost reply causes exactly one retry. Each accepted order creates one kitchen ticket.",
      measure:"Kitchen tickets", labels:["New ID each time","One ID per order"], limit:150,
      compute:n=>[100+n,100],
      explain:"The missing reply leaves the sender unsure whether the work happened. Give each order a stable key. Store the key and the order together under a uniqueness rule. If a retry finds that key, return the original result. If a printer is a separate service, the handoff to it needs protection too.",
      prompt:"A second coffee may be intentional. Explain how you distinguish that from a retry.",
      mechanism:"A second intentional coffee gets its own order ID. A retry keeps the first one, even if the tablet has restarted.",
      transfer:"A ‘Publish’ button creates a daily edition. What must be shared by the scheduled run and a manual retry?",
      answer:"Give both attempts the same publication identity, such as publication and issue date. Keep a revision separate for a deliberate correction. Let the database enforce one current edition."
    },
    {
      id:"gates", title:"The queue after the concert", topic:"Bottlenecks", course:"systems-thinking",lesson:"u3-l1",
      lead:"A garage opens another exit gate after a sold-out show. Drivers pass the gate faster. The last car still gets home just as late.",
      question:"Which observation would best explain the result?",
      choices:[
        ["The street can take fewer cars than the original gates release","Exactly. Opening another gate can move the line onto the ramp without increasing departures from the whole site."],
        ["Average gate time fell","A faster gate tells you about one step. You still need the rate at the property boundary."],
        ["More people paid before walking to their cars","That could speed up the gate. It leaves the downstream constraint unmeasured."]],
      right:0,dial:"Open gates",min:1,max:6,start:3,unit:"gates",
      rules:"There is always a line. Each gate can release 6 cars per minute. The street accepts 14 per minute. Ignore temporary storage and turning delays.",
      measure:"Cars per minute",labels:["Gate capacity","Site departures"],limit:36,compute:n=>[6*n, Math.min(6*n,14)],
      explain:"Follow a car past the last step you control. With two gates the site can release 12 cars a minute. The third adds only two actual departures a minute. A fourth adds none. The line may shift location while total throughput stays flat.",
      prompt:"Why can drivers report a shorter wait at the gate while the trip out takes just as long?",
      mechanism:"The gate queue shrank because cars moved into the street queue. Once the street is full, departures stay at 14 per minute.",
      transfer:"An automation drafts 60 reports an hour. A reviewer signs 12. Where would you measure the effect of a faster draft generator?",
      answer:"Count signed reports and track the age of unsigned work. More drafts alone grow the queue. Improve review capacity or remove unnecessary review work while monitoring quality."
    },
    {
      id:"archives", title:"The report that grew 100 arms", topic:"API design",course:"system-architecture",lesson:"u3-l1",
      lead:"A report loads a list, then fetches each row’s details one by one. The demo with five rows felt instant. A monthly export now crawls.",
      question:"Which change cuts network round trips while keeping every detail?",
      choices:[
        ["Start every detail request in parallel","This may cut elapsed time, but you still send a request per row and could overwhelm the service."],
        ["Render an empty table immediately","This improves perceived responsiveness. It does not reduce how many calls the report needs."],
        ["Request groups of row IDs in one call","Yes. A bounded batch amortizes the cost of a round trip. The response must still match each detail to the correct row."]],
      right:2,dial:"Details per batch",min:1,max:50,start:10,unit:"rows",
      rules:"One request lists 100 rows. A second endpoint accepts up to 50 IDs per request. Count calls only. Payload size and processing time are outside this model.",
      measure:"Total requests",labels:["One row at a time","With batching"],limit:101,compute:n=>[101,1+Math.ceil(100/n)],
      explain:"The original pattern makes one request for the list and another for each item. This is called N+1. Batching changes the unit of work. A final partial batch still costs a call. Permissions, maximum payload and partial failures should be part of the batch contract.",
      prompt:"Explain why batching by 30 still needs five calls including the list.",
      mechanism:"At 30 per batch you need four batches of 30, 30, 30 and 10, plus the original list request.",
      transfer:"A reading app loads 40 book covers. Could a single metadata call make the cover images free?",
      answer:"No. Metadata can list the image locations in one response. The image bytes still need to arrive unless cached. Measure requests and bytes separately."
    },
    {
      id:"maple",title:"The syrup that never sold out",topic:"Feedback delay",course:"systems-thinking",lesson:"u2-l2",
      lead:"A shop wants 100 bottles on hand. It has 60 and orders the difference every morning. The first delivery takes several days. Then the stockroom fills.",
      question:"What information is the buyer missing?",
      choices:[
        ["The quantity ordered but still in transit","Right. A decision based on the shelf alone corrects the same shortage again every day."],
        ["The exact number of shelves","Shelf capacity can limit storage, but the repeated orders would still happen."],
        ["Last winter’s average price","Price might change the target. It cannot explain why the same shortage triggers multiple identical orders."]],
      right:0,dial:"Ordering mornings before first arrival",min:1,max:7,start:3,unit:"days",
      rules:"Start with 60 bottles. No sales or cancellations. Each morning, order enough to reach 100. Compare final stock once all outstanding orders arrive.",
      measure:"Bottles after delivery",labels:["Count shelf only","Include in transit"],limit:340,compute:n=>[60+n*40,100],
      explain:"The shelf is a stock. An order is a commitment that changes a future stock. Each morning the buyer sees 60 and sends another order for 40. Counting confirmed inbound units immediately closes that information gap, even though the delivery delay remains.",
      prompt:"How can a perfectly accurate inventory reading produce a terrible order?",
      mechanism:"The shelf count is right but incomplete. It leaves out the bottles already ordered, so the same shortfall triggers another order.",
      transfer:"Two people follow up on the same support ticket while a reply is awaiting approval. What is the equivalent of inventory in transit?",
      answer:"The pending reply and its owner. Make outstanding commitments visible, add an expiry or escalation rule and distinguish a draft from a delivered answer."
    },
    {
      id:"signal",title:"The file that arrived late",topic:"Concurrent edits",course:"system-architecture",lesson:"u2-l4",
      lead:"A supervisor changes a site assignment. An offline tablet later uploads the previous assignment along with a new comment. The change vanishes.",
      question:"How can you prevent a silent overwrite and keep the comment available?",
      choices:[
        ["Accept whichever device reports the latest clock time","Clocks may disagree. Even an accurate timestamp tells you when the edit was made, not what information the author saw."],
        ["Reject all offline edits","That avoids this conflict by losing legitimate work. A draft can be preserved until its assumptions are checked."],
        ["Send the version the editor saw and retain conflicting drafts","Yes. An atomic version check spots a newer record. The user can reapply the comment to that version."]],
      right:2,dial:"Offline edits based on an old version",min:0,max:20,start:6,unit:"of 20",
      rules:"20 different records receive edits. For each stale one, an assignment has changed since download. Compare blind whole-record replacement against an atomic version check that queues conflicts.",
      measure:"Silent overwrites",labels:["Blind replacement","Version check"],limit:20,compute:n=>[n,0],
      explain:"A conditional update includes the version read earlier. If it no longer matches, the write affects no rows. Keep the draft and reconcile. A version check turns hidden loss into visible work. A separate comment record often avoids a conflict entirely.",
      prompt:"What happens to the six drafts when the version check refuses six writes?",
      mechanism:"With six stale edits, six drafts wait for reconciliation. The current assignments survive and the comments are still available.",
      transfer:"One device edits a task’s title and another changes its time of day. What can safely merge?",
      answer:"Independent title and schedule changes can merge if they have separate change histories. Two different edits to the title need a deliberate conflict rule."
    },
    {
      id:"hydra",title:"The Hydra in the workflow",topic:"Reinforcing loops",course:"systems-thinking",lesson:"u2-l1",
      lead:"An intake rule creates two follow-ups. Each follow-up qualifies as a fresh intake. By lunch almost every task on the board came from the rule itself.",
      question:"How do you stop the multiplication while keeping the first two follow-ups?",
      choices:[
        ["Process the queue twice as fast","The same rule will create two tasks per qualifying task. More speed can accelerate the growth."],
        ["Restrict the rule to original requests","Yes. Label the origin so generated children cannot trigger this particular rule. Each true intake still gets its two follow-ups."],
        ["Give each task a unique ID","These are distinct children. A duplicate check on individual IDs will miss the loop."]],
      right:1,dial:"Generations after the first request",min:1,max:8,start:4,unit:"rounds",
      rules:"One original request. Each eligible task creates exactly two new tasks once. Count all tasks ever created, including the original. In the guarded version only the original qualifies.",
      measure:"Total tasks created",labels:["Any task qualifies","Original requests only"],limit:511,compute:n=>[2**(n+1)-1,3],
      explain:"The first rounds create 1, 2, 4 and 8 tasks. That is 15 in all. The feedback path is a rule that treats its own output as eligible input. Rate limits buy time. Changing eligibility breaks the loop at its source.",
      prompt:"Explain why deduplication alone cannot tame this Hydra.",
      mechanism:"Each child has a new identity. A perfect duplicate check would accept every child. Eligibility has to depend on its origin.",
      transfer:"A notification service opens a ticket for every failed send. Every ticket sends a notification. Where can you break the cycle?",
      answer:"Route failures from that notification channel to a separate incident log or digest. Keep them visible without feeding them back through the failing path."
    },
    {
      id:"edition",title:"The morning paper is blank",topic:"Failure boundaries",course:"system-architecture",lesson:"u1-l4",
      lead:"The paper is ready. The crossword supplier is slow. Readers see neither, because one screen waits for every dependency to finish.",
      question:"What gets the news on screen fastest without pretending the puzzle is ready?",
      choices:[
        ["Render the paper as soon as it arrives and load the puzzle separately","Right. Separate the independent sections and give the puzzle a visible loading or retry state."],
        ["Request the puzzle first","Now the slow dependency sits in front of everything else."],
        ["Start both together and wait for both","Parallelism helps, but the slower response still decides when the first story appears."]],
      right:0,dial:"Puzzle response time",min:1,max:12,start:7,unit:"seconds",
      rules:"The news always takes 2 seconds. Both requests start at the same instant. Ignore rendering costs. Measure time to the first readable story.",
      measure:"Seconds to read",labels:["Wait for both","Independent sections"],limit:12,compute:n=>[Math.max(2,n),2],
      explain:"A dependency belongs on a critical path only when the result requires it. Splitting independent panels lets each make progress. A loading state is honest. A cached edition also needs a visible date so readers know what they have.",
      prompt:"Why does making both requests at once still leave the reader waiting seven seconds?",
      mechanism:"Parallel requests still meet at a shared finish line. With a seven-second puzzle and two-second news, that last five seconds buys the reader nothing.",
      transfer:"A report has a total and a breakdown that must reconcile. Is showing each as soon as it arrives always safe?",
      answer:"Only if the versions are compatible or clearly labeled. When readers must reconcile them, show a consistent snapshot or wait for matching versions."
    },
    {
      id:"metric",title:"The vanishing backlog",topic:"Incentives",course:"systems-thinking",lesson:"u4-l1",
      lead:"A team closes every case by Friday. Customers keep calling on Monday. The dashboard congratulates everyone.",
      question:"Which change would expose the gap between a closed ticket and a solved problem?",
      choices:[
        ["Count the number of replies per person","That measures activity. A difficult handoff can generate more replies than a complete resolution."],
        ["Shorten the deadline again","A tighter deadline makes an early close more attractive without checking whether the problem was solved."],
        ["Follow the original group of tickets for seven days","Exactly. Link repeat contacts to the same underlying issue, even if a new ticket number is created."]],
      right:2,dial:"Issues reopened within a week",min:0,max:50,start:18,unit:"of 100",
      rules:"100 original issues are marked closed on Friday. Each repeat contact represents one distinct unresolved issue. In this example every unresolved issue generates a repeat contact.",
      measure:"Issues counted",labels:["Marked closed","Stayed closed"],limit:100,compute:n=>[100,100-n],
      explain:"The count at Friday’s cutoff rewards a status change. A follow-up window reveals rework. In real operations, silence is imperfect evidence. Customers may give up. Sample a few outcomes directly before attaching rewards to the new measure.",
      prompt:"Why could both dashboards be accurate while telling different stories?",
      mechanism:"One dashboard counts the act of closing. The other observes what happened afterwards. A ticket can close on Friday and reopen on Monday.",
      transfer:"A study app measures success by lessons opened. Propose a better measure and one way it could mislead.",
      answer:"Try a new application question a week later. Track who returns to answer it as well as who succeeds. Strong scores among a shrinking group may hide declining participation."
    }
  ];
  // Each trace follows one instance through the system. The dial above changes the scale.
  const traces = {
    receipts:[
      ["Tablet","Before sending, the tablet records order 47 locally. A deliberate second order would get 48."],
      ["Database","Order 47 commits. The reply is lost on the way back. A timeout describes the tablet’s uncertainty."],
      ["Retry","The tablet resends 47. A uniqueness rule finds the first order. Sending 48 here would create a second sale."],
      ["Kitchen","The printer also needs to recognize ticket 47. Protecting the database alone leaves this last handoff exposed."]
    ],
    gates:[
      ["Garage","Imagine a minute with a steady line of cars and room between the gates and the street."],
      ["Gates","Three gates can move 18 cars in that minute. Four can move 24."],
      ["Street","Only 14 can leave. At four gates, up to ten extra cars pile up in the space between in that first minute."],
      ["Spillback","That space fills. Now the gates must slow down too. Count the cars that make it onto the street."]
    ],
    archives:[
      ["List","One request returns 100 IDs. The screen still needs a detail for each one."],
      ["Group","With a limit of 30, split the IDs into four groups. Keep an ID alongside each result so order does not matter."],
      ["Fetch","Four requests fetch the details. If one group fails, retry just that group, respecting any version requirements."],
      ["Display","Join details back to the original list by ID. Distinguish a missing detail from a real zero."]
    ],
    maple:[
      ["Shelf","Monday opens with 60 bottles. The shop orders 40. None arrive that day."],
      ["Transit","Tuesday still shows 60 on the shelf. The supplier has already confirmed the first 40."],
      ["Decision","Using the shelf alone produces another order. Counting confirmed stock in transit gives 60 + 40 = 100."],
      ["Arrival","With two orders the final count is 140. With one it is 100. A cancellation would need to reopen the gap."]
    ],
    signal:[
      ["Download","The tablet reads assignment A at version 8. A worker adds a comment offline."],
      ["Office","A supervisor changes the assignment to B. The shared record is now version 9."],
      ["Sync","The tablet offers its update only if the record is still at version 8. The check fails and the local draft stays intact."],
      ["Resolve","Show the current assignment alongside the comment. If the comment still applies, attach it without replacing B."]
    ],
    hydra:[
      ["Intake","Request A starts a rule. It creates tasks B and C."],
      ["Trigger","The rule watches every new task. B and C both satisfy it, even though neither is an original request."],
      ["Loop","B creates D and E. C creates F and G. Each task is unique. Each creation feeds the same trigger."],
      ["Break","Mark B and C as follow-ups at creation. Only original requests may start the rule. A still gets both tasks."]
    ],
    edition:[
      ["Start","At zero seconds the screen requests the news and the puzzle in parallel."],
      ["News","At two seconds the news is ready. An independent news panel can show the edition with its date."],
      ["Barrier","A shared loading screen still waits for the puzzle. Nothing in the news depends on that result."],
      ["Puzzle","At seven seconds the puzzle appears. A separate failure state would also let the news survive a puzzle outage."]
    ],
    metric:[
      ["Friday","One hundred tickets are marked closed. Freeze this group so the denominator stays the same."],
      ["Monday","Eighteen customers return about those same issues. Count each original issue once."],
      ["Check","At the end of the week, 82 of the original 100 have stayed closed. New issues belong to another group."],
      ["Audit","Look at a sample of the 82. Some customers may have given up. A quiet inbox alone cannot establish resolution."]
    ]
  };
  function traceHTML(c) {
    const steps=traces[c.id];
    return '<section class="cb-trace"><div class="cb-label">Trace one example · tap a step</div>'+
      '<div class="cb-flow">'+steps.map(([name],i)=>'<button type="button" data-trace="'+i+'" aria-pressed="'+(i===0)+'"><small>0'+(i+1)+'</small>'+esc(name)+'</button>').join("")+
      '</div><p aria-live="polite">'+esc(steps[0][1])+'</p></section>';
  }

  // Case progress has its own namespace. A case never impersonates a course quiz or a habit.
  function caseDate(key, delta) {
    return new Date(Date.parse(key+"T12:00:00Z")+delta*86400000).toISOString().slice(0,10);
  }
  function shortDate(key) {
    return new Date(key+"T12:00:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
  }
  function caseEntry(day,c) {
    const r=day && day._cases && day._cases[c.id];
    if (!r || !Number.isInteger(r.pick) || !c.choices[r.pick] || ![1,3,7,21].includes(r.gap)) return null;
    return {pick:r.pick,gap:r.gap,note:typeof r.note==="string"?r.note.slice(0,420):""};
  }
  function casePlan() {
    const now=opts.today(), days=allDays();
    const keys=Object.keys(days).filter(k=>DAY_RE.test(k) && k!=="1970-01-01" && k<=now && days[k]?._cases && Number.isFinite(Date.parse(k+"T12:00:00Z"))).sort().reverse();
    const list=cases.map((c,i)=>{
      const past=keys.filter(k=>caseEntry(days[k],c));
      const last=past[0], info=caseEntry(days[last],c);
      const due=info ? caseDate(last,info.gap):"";
      const previous=past.find(k=>k<now);
      const before=previous && caseEntry(days[previous],c);
      const gap=before ? (before.gap===1 ? 3 : before.gap===3 ? 7 : 21) : 3;
      return {c,i,info,last,due,gap,past,ready:!!due && due<=now};
    });
    const pending=list.filter(x=>x.ready).sort((a,b)=>a.due.localeCompare(b.due));
    const pick=pending[0] || list.find(x=>!x.info) || list.slice().sort((a,b)=>a.due.localeCompare(b.due))[0];
    return {list,pick,now,finished:list.filter(x=>x.info).length,due:pending.length};
  }
  function caseLink(c) { return "#learn/cases/"+c.id; }
  function caseNo(i) {return String(i+1).padStart(2,"0");}
  function caseBadge(x) { return x.ready?"Recall due":x.info?"Review "+shortDate(x.due):"New case"; }
  function caseTeaser(small) {
    const plan=casePlan(),x=plan.pick,c=x.c;
    if(plan.finished===cases.length && !plan.due)
      return '<a class="cb-quick" href="#learn/cases"><span>Casebook</span><strong>All eight explored · next recall '+shortDate(x.due)+'</strong>'+ICON.next+'</a>';
    if(small) return '<a class="cb-quick" href="'+caseLink(c)+'"><span>'+ (x.ready?"Recall":"Case "+caseNo(x.i))+'</span><strong>'+esc(c.title)+'</strong>'+ICON.next+'</a>';
    return '<section class="cb-offer"><div><div class="cb-label">'+(x.ready?"Recall due":"Case "+caseNo(x.i))+' · '+esc(c.topic)+'</div>'+
      '<h3>'+esc(c.title)+'</h3><p>'+esc(c.lead)+'</p><div class="cb-links"><a class="cb-ink" href="'+caseLink(c)+'">'+(x.ready?"Try from memory":"Make a decision")+' →</a>'+
      '<a href="#learn/cases">Casebook · '+plan.finished+'/'+cases.length+'</a></div></div>'+
      '<div class="cb-plate" aria-hidden="true">'+casePlate()+'</div></section>';
  }
  // An original line engraving of a pair of meshing wheels for the casebook cover.
  function casePlate() {
    function gear(x,y,r,n,turn) {
      let d="";
      for (let t=0;t<n;t++) for (const [u,scale] of [[0,.91],[.17,.91],[.25,1.07],[.61,1.07],[.69,.91]]) {
        const a=2*Math.PI*(t+u)/n;
        d+=(d?"L":"M")+(scale*r*Math.cos(a)).toFixed(1)+" "+(scale*r*Math.sin(a)).toFixed(1);
      }
      function circle(rad,attr=""){return '<circle r="'+rad+'" '+attr+'/>';}
      let spokes="";
      for (let k=0;k<6;k++) spokes+='<path transform="rotate('+k*60+')" d="M-3 -'+(.22*r)+'L-2 -'+(.76*r)+' M3 -'+(.22*r)+'L2 -'+(.76*r)+'"/>';
      return '<g transform="translate('+x+' '+y+') rotate('+turn+')"><path d="'+d+'Z"/>'+circle(.82*r)+circle(.76*r)+circle(.21*r)+circle(.11*r)+circle(.95*r,'stroke-dasharray="1 3" opacity=".6"')+spokes+'</g>';
    }
    return '<svg viewBox="0 0 300 194" fill="none" stroke="currentColor" stroke-width="1.25"><g opacity=".55" stroke-width=".8"><path d="M13 97H287M102 8V184M224 18V175M11 13H27M19 5V21M275 181H291M283 173V189"/><circle cx="102" cy="97" r="87" stroke-dasharray="4 4"/><circle cx="224" cy="97" r="60" stroke-dasharray="3 3"/></g>'+gear(102,97,73,24,1)+gear(224,97,49,16,2)+'<path d="M27 68Q43 24 85 18L78 15M85 18l-5 6M239 149Q271 140 278 110l-6 5M278 110l3 7"/></svg>';
  }
  function caseIndex() {
    const plan=casePlan(),days=allDays();
    return crumb("#learn","Learn")+'<main class="ln-page cb-index"><header><div class="cb-label">Applied systems · '+plan.finished+' of '+cases.length+' explored</div><h2 class="page-title" data-focus tabindex="-1">The casebook</h2>'+
      '<p class="ln-sub">Make a call, test it, then explain what caused the result. Your next recall date follows your own assessment.</p></header>'+
      '<div class="cb-grid">'+plan.list.map(x=>{
        const c=x.c;
        const notes=x.past.filter(date=>caseEntry(days[date],c).note);
        return '<article class="cb-card"><a href="'+caseLink(c)+'"><span class="cb-label">'+caseNo(x.i)+' · '+esc(c.topic)+'</span><h3>'+esc(c.title)+'</h3>'+
          '<span class="cb-tag">'+caseBadge(x)+' →</span></a>'+
          (notes.length?'<details><summary>'+plural(notes.length,"field note","field notes")+'</summary>'+notes.map(k=>'<p data-case-note="'+c.id+'/'+k+'"><b>'+esc(k)+'</b> <span>'+esc(caseEntry(days[k],c).note)+'</span></p>').join("")+'</details>':"")+'</article>';
      }).join("")+'</div></main>';
  }
  function showCases(root,id,date,fresh) {
    root.innerHTML=caseIndex();
    let target;
    for (const row of root.querySelectorAll("[data-case-note]")) {
      const [key,day]=row.dataset.caseNote.split("/");
      const c=cases.find(x=>x.id===key);
      if (window.Vault) row.append(document.createElement("br"),window.Vault.captureButton({
        source:c.title+" · "+day,href:caseLink(c)+"/"+day,subject:SPINES[c.course]?.label || "Casebook",
        text:row.querySelector("span").textContent,tags:["Casebook"]
      },row,"Copy to Notes"));
      if (key===id && day===date) {
        row.closest("details").open=true;
        row.tabIndex=-1; target=row;
      }
    }
    after(fresh,true);
    if (target) { target.focus({preventScroll:true}); target.scrollIntoView({block:"center"}); }
  }
  function caseHistory(day) {
    const saved=cases.filter(c=>caseEntry(day,c));
    return saved.length ? '<div class="ln-hist"><div class="ln-hist-label">Casebook</div><div class="hist-chips">'+saved.map(c=>'<a class="ln-hist-chip" href="'+caseLink(c)+'">'+esc(c.title)+'</a>').join("")+'</div></div>':"";
  }
  function runCase(root,key) {
    const plan=casePlan(), x=plan.list.find(x=>x.c.id===key);
    if(!x){root.innerHTML=notFoundHTML("That case");return;}
    const c=x.c, lesson=lessonFromKey(c.course+"/"+c.lesson);
    root.innerHTML=crumb("#learn/cases","Casebook")+'<article class="ln-page cb-run"><header><div class="cb-label">Case '+caseNo(x.i)+' · '+esc(c.topic)+'</div><h2 class="page-title" data-focus tabindex="-1">'+esc(c.title)+'</h2>'+
      '<p class="cb-lead">'+esc(c.lead)+'</p></header><div class="cb-split">'+
      '<section class="cb-question"><h3>'+esc(c.question)+'</h3><div class="cb-options">'+c.choices.map((a,i)=>'<button type="button" data-pick="'+i+'"><span>'+String.fromCharCode(65+i)+'</span>'+esc(a[0])+'</button>').join("")+'</div>'+
      '<div class="cb-response" role="status"></div></section>'+
      '<section class="cb-lab"><div class="cb-label">Working model · '+esc(c.measure)+'</div><div class="cb-bars">'+c.labels.map((label,i)=>'<div><div class="cb-row"><span>'+esc(label)+'</span><strong></strong></div><div class="cb-track"><i></i></div></div>').join("")+'</div>'+
      '<label class="cb-row" for="case-dial">'+esc(c.dial)+' <output for="case-dial"></output></label>'+
      '<input type="range" id="case-dial" min="'+c.min+'" max="'+c.max+'" value="'+c.start+'">'+
      '<p>'+esc(c.rules)+'</p><button type="button" class="cb-reset">Reset model</button></section></div>'+
      '<section class="cb-after" hidden>'+traceHTML(c)+'<h3>What happened</h3><p>'+esc(c.explain)+'</p>'+
      '<div class="cb-teach"><div class="cb-label">Explain it back</div><h3>'+esc(c.prompt)+'</h3><p><strong>Now apply it. </strong>'+esc(c.transfer)+'</p>'+
      '<label for="case-note">Your field note · optional</label><textarea id="case-note" maxlength="420" rows="3" placeholder="Say it aloud or write a few lines here."></textarea>'+
      '<button type="button" class="cb-ink" data-reveal>Compare with the model answer →</button>'+
      '<div class="cb-model" hidden><div class="cb-label">Model answer</div><p>'+esc(c.mechanism)+'</p><p>'+esc(c.answer)+'</p>'+
      (x.info?.note?'<details><summary>Your last note · '+shortDate(x.last)+'</summary><p>'+esc(x.info.note)+'</p></details>':"")+
      '<p class="cb-small">Save this attempt and your note to your signed-in casebook. One entry per case per day. Saving again replaces today’s entry.</p>'+
      '<div class="cb-links"><button type="button" data-case-save="1">Revisit tomorrow</button><button type="button" class="cb-ink" data-case-save="'+x.gap+'">Got it · review in '+x.gap+' days</button></div></div>'+
      '<div role="status" class="cb-saved"></div></div></section>'+
      '<footer class="cb-links">'+(lesson?'<a href="'+lessonHref(lesson)+'">Read the lesson · '+esc(lesson.title)+' →</a>':"")+'<a href="#learn/cases">All cases</a></footer></article>';
    const get=sel=>root.querySelector(sel), dial=get("#case-dial"), note=get("#case-note");
    const bars=[...root.querySelectorAll(".cb-bars > div")];
    function plot(){
      const n=Number(dial.value);
      get(".cb-lab output").textContent=n+" "+(n===1 ? c.unit.replace(/s$/,""):c.unit);
      dial.setAttribute("aria-valuetext",get(".cb-lab output").textContent);
      c.compute(n).forEach((v,i)=>{
        bars[i].querySelector("strong").textContent=v;
        bars[i].querySelector("i").style.width=(100*v/c.limit)+"%";
      });
    }
    dial.oninput=plot;
    get(".cb-reset").onclick=()=>{dial.value=c.start;plot();};
    plot();
    const traceButtons=root.querySelectorAll("[data-trace]");
    traceButtons.forEach((button,i)=>button.onclick=()=>{
      traceButtons.forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
      get(".cb-trace p").textContent=traces[c.id][i][1];
      if (window.BriefMotion) window.BriefMotion.enter(root,".cb-trace p");
    });
    let pick=null;
    const reveal=get("[data-reveal]"), saved=get(".cb-saved");
    function bring(node) {
      node.tabIndex=-1;node.focus({preventScroll:true});
      node.scrollIntoView({block:"nearest",behavior:reduced()?"auto":"smooth"});
    }
    root.querySelectorAll("[data-pick]").forEach((b,i)=>b.onclick=()=>{
      if(pick!==null) return;
      pick=i;
      root.querySelectorAll("[data-pick]").forEach((k,j)=>{
        k.disabled=true;
        if(j===c.right) k.classList.add("cb-right");
        if(i===j) k.classList.add("cb-picked");
        if(j===c.right) k.querySelector("span").textContent="✓";
        else if(i===j) k.querySelector("span").textContent="×";
      });
      const result=get(".cb-response");
      result.textContent=c.choices[i][1]+(i===c.right?"":" The better choice is "+String.fromCharCode(65+c.right)+".");
      get(".cb-after").hidden=false;
      if(plan.now===x.last)note.value=x.info.note;
      bring(result);
      if (window.BriefMotion) window.BriefMotion.enter(root,".cb-response, .cb-trace");
    });
    reveal.onclick=()=>{
      reveal.hidden=true;get(".cb-model").hidden=false;
      bring(get(".cb-model"));
      if (window.BriefMotion) window.BriefMotion.enter(root,".cb-model");
    };
    root.querySelectorAll("[data-case-save]").forEach(b=>b.onclick=()=>{
      if(pick===null || note.readOnly || !root.contains(b))return;
      if(window.Writer && !window.Writer.isWriter()){refusedNote(get(".cb-teach"));return;}
      const t=todayRecord(), gap=Number(b.dataset.caseSave);
      if(![1,3,7,21].includes(gap))return;
      if(!t.day._cases || typeof t.day._cases!=="object" || Array.isArray(t.day._cases)) t.day._cases={};
      const current=caseEntry(t.day,c);
      if(current && (t.key!==x.last || current.note!==x.info?.note || current.pick!==x.info?.pick || current.gap!==x.info?.gap)){
        saved.textContent="This case changed elsewhere. Copy your draft and reopen the case to compare.";return;
      }
      const record={pick,gap,note:note.value.trim().slice(0,420)};
      t.day._cases[c.id]=record;
      if(opts.persist(t.key)===false){
        saved.textContent="Couldn’t save yet. Keep this open and try again when storage is available.";
        if(t.day._cases?.[c.id]===record){x.last=t.key;x.info=record;}
        return;
      }
      note.readOnly=true;
      get(".cb-model .cb-links").hidden=true;
      refreshOutside();
      const updated=casePlan(), next=updated.finished===cases.length && !updated.due ? x : updated.pick;
      saved.innerHTML="Saved · Review "+shortDate(caseDate(t.key,gap))+'<br><a href="'+(next.c===c?"#learn/cases":caseLink(next.c))+'">'+(next.c===c?"Open casebook":"Next · "+esc(next.c.title))+' →</a>';
      bring(saved);
    });
  }
  // Build the lesson search index lazily. Only authored course material is searched.
  let courseIndex=null;
  function courseSearchTerms(c) {
    const title=c.title.replace(/\band\b/gi,"&");
    return c.title+" "+subject(c)+(c.sequel?" Part 1":"")+(title===c.title ? "" : " "+title);
  }
  function searchLessons(words) {
      words=words.map(plain).filter(Boolean);
      if (!words.length) return [];
      if(!courseIndex)courseIndex=courses.flatMap(c=>c.lessons.map(l=>({
        l,c,title:norm(plain(l.title)),topic:norm(plain(courseSearchTerms(c)+" "+l.unit.title+" "+l.hook)),
        body:norm(plain(l.body.map(b=>[b.text,b.label,b.items?.flat().join(" ")].filter(Boolean).join(" ")).join(" ")+" "+l.takeaways.join(" ")))
      })));
      return courseIndex.map(({l,c,title,topic,body})=>({l,c,score:words.reduce((n,w)=>n<0 ? -1 : title.includes(w)?n+6:topic.includes(w)?n+3:body.includes(w)?n+1:-1,0)}))
        .filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
  }
  function findStudy(term) {
    const words=norm(term).split(" ").filter(Boolean);
    if (!words.length || status!=="ready") return [];
    const includes=s=>words.every(w=>norm(s).includes(w));
    const books=courses.filter(c=>includes(courseSearchTerms(c))).map(c=>({label:c.title,detail:"Course",href:courseHref(c)}));
    const worked=cases.filter(c=>includes(c.topic+" "+c.title+" "+c.lead)).map(c=>({label:c.title,detail:"Casebook",href:caseLink(c)}));
    const days=allDays(), fields=[];
    for (const {c,past} of casePlan().list) for (const date of past) {
      const text=caseEntry(days[date],c).note;
      if (text && includes(text)) fields.push({label:c.title,detail:"Field note · "+date,href:caseLink(c)+"/"+date});
    }
    const reading=searchLessons(words).map(({l,c})=>({label:plain(l.title),detail:c.title+" · "+l.minutes+" min",href:lessonHref(l)}));
    const market=(window.MarketStudy?.readings||[]).filter(r=>includes(r.title+" "+r.source+" "+r.publisher)).map(r=>({label:r.title,detail:"Markets · "+r.publisher,href:"#learn/markets/"+r.id}));
    const story=[...stories.values()].filter(s=>includes(s.title)).map(s=>({label:plain(s.title),detail:"French story",href:"#story/"+s.id}));
    return books.concat(fields,worked,market,story,reading);
  }
  function bindSearch(root) {
    const field=root.querySelector(".cb-search input"), results=root.querySelector(".cb-results");
    if(!field)return;
    field.oninput=()=>{
      const words=norm(field.value).split(" ").filter(Boolean);
      results.hidden=!words.length;
      if(!words.length){results.replaceChildren();return;}
      const matches=searchLessons(words);
      let count=0;
      function paint(){
        count+=8;
        results.innerHTML='<div class="cb-label">'+(matches.length?plural(matches.length,"lesson","lessons"):"No lessons found. Try a shorter term.")+'</div>'+
          matches.slice(0,count).map(({l,c})=>'<a href="'+lessonHref(l)+'"><span>'+fmt(l.title)+'</span><small>'+esc(c.title)+' · '+l.minutes+' min</small></a>').join("")+
          (count<matches.length?'<button class="ln-btn" type="button">More results</button>':"");
        const more=results.querySelector("button");
        if(more)more.onclick=paint;
      }
      paint();
    };
  }

  function shelfFilters(states) {
    return '<div class="ln-filters"><h3 class="ln-section" tabindex="-1">Library <span role="status"></span></h3>' +
      '<div class="ln-choices"><select aria-label="Course progress" data-progress>' +
      '<option value="">All courses</option><option value="started">In progress</option>' +
      '<option value="new">Not started</option><option value="complete">Finished</option></select>' +
      '<select aria-label="Time for the next lesson" data-duration><option value="">Any length</option>' +
      '<option value="5">Up to 5 min</option><option value="6">Up to 6 min</option>' +
      '<option value="8">Up to 8 min</option>' +
      (states.some(x => x.st.next?.kind === "deep") ? '<option value="deep">Deep dives</option>' : '') +
      '</select></div></div>';
  }

  function bindShelf(root) {
    const heading = root.querySelector(".ln-section");
    const progress = root.querySelector("[data-progress]");
    const duration = root.querySelector("[data-duration]");
    const empty = root.querySelector(".ln-no-match");
    const cards = root.querySelectorAll(".ln-catalogue .ln-card");
    root.querySelector("[data-shelf]").onclick = () => {
      if (cards.length) {
        progress.value = duration.value = "";
        filter();
      }
      heading.focus({preventScroll:true});
      heading.scrollIntoView({block:"start"});
    };
    if (!cards.length) {
      root.querySelector(".ln-choices").hidden = true;
      return;
    }
    function filter() {
      // Match the lesson that the card actually opens, without searching
      // ahead for a shorter one.
      let count = 0;
      cards.forEach(card => {
        const {stage, minutes, kind} = card.dataset;
        const fits = !duration.value || (duration.value === "deep" ? kind === "deep" : Number(minutes) <= Number(duration.value));
        card.hidden = !(fits && (!progress.value || stage === progress.value));
        if (!card.hidden) count++;
      });
      heading.querySelector("[role=status]").textContent = plural(count,"course","courses");
      empty.hidden = !!count;
    }
    progress.onchange = duration.onchange = filter;
    empty.querySelector("button").onclick = () => {
      progress.value = duration.value = "";
      filter();
      progress.focus();
    };
    filter();
  }

  // A short, tab-local queue. Session membership never implies a completion.
  // Keep the chosen list stable as lessons finish, including after Back.
  let study = null;
  function studyPage(host) {
    const p=progress(), mix=nextCourses(p);
    function candidates(subject) {
      if (!subject) return mix.map(x=>x.st.next);
      return byId[subject]?.lessons.filter(l=>!p.lessons[subject+"/"+l.id]) || [];
    }
    function choose(minutes, subject) {
      let available=minutes;
      const lessons=[];
      for (const l of candidates(subject)) {
        if (l.minutes>available) {
          if (subject) break;
          continue;
        }
        lessons.push(l);
        available-=l.minutes;
      }
      study={minutes,subject,lessons};
    }
    if (!study) choose(15,"");
    host.innerHTML=crumb("#learn","Learn")+'<div class="ln-page narrow study-page">'+
      '<header><h2 class="page-title" tabindex="-1" data-focus>Study session</h2>'+
      '<p class="ln-sub">Choose a course or mix subjects. A mix starts with recent study and takes one lesson per subject.</p></header>'+
      '<div class="study-pickers"><div role="group" aria-label="Time available">'+
      [5,10,15,30].map(n=>'<button type="button" data-budget="'+n+'">'+n+' min</button>').join("")+
      '</div><select aria-label="Study subject"><option value="">Mix subjects</option>'+
      courses.map(c=>'<option value="'+esc(c.id)+'" title="'+esc(c.title)+'">'+esc(SPINES[c.id]?.label || c.title)+'</option>').join("")+'</select></div>'+
      '<div role="status" class="study-count"></div><div class="study-queue"></div>'+
      '<div class="study-footer"><button type="button" class="ln-btn">Build a new session</button><span>Saved lessons sync. This list stays in this tab.</span></div></div>';
    const subject=host.querySelector(".study-pickers select");
    const buttons=host.querySelectorAll("[data-budget]");
    const queue=host.querySelector(".study-queue");
    const count=host.querySelector(".study-count");
    function draw() {
      subject.value=study.subject;
      buttons.forEach(b=>b.setAttribute("aria-pressed",String(+b.dataset.budget===study.minutes)));
      const done=l=>!!p.lessons[l.course.id+"/"+l.id];
      const total=study.lessons.reduce((n,l)=>n+l.minutes,0);
      const remaining=study.lessons.filter(l=>!done(l));
      count.textContent=total ? (remaining.length ? (study.lessons.length-remaining.length)+" of "+study.lessons.length+" finished" : "Session complete")+
        " · "+total+" min planned" : "";
      queue.innerHTML=study.lessons.map(l=>
        '<a class="study-entry" href="'+lessonHref(l)+'"'+subjAttr(l.course)+'>'+cover(l.course)+
        '<span><small>'+esc(l.course.title)+'</small><strong>'+fmt(l.title)+'</strong><span>'+
        (done(l)?"✓ Finished · ":"")+l.minutes+' min</span></span>'+ICON.next+'</a>').join("");
      if (!total) {
        const options=candidates(study.subject);
        const shortest=study.subject ? options[0] : options.sort((a,b)=>a.minutes-b.minutes)[0];
        queue.innerHTML='<div class="ln-empty glass">'+(shortest ?
          'The next lesson needs '+shortest.minutes+' minutes. Try a longer session or <a href="#deck">review French words</a>.' :
          'No unfinished lessons here. <a href="#learn">Browse the library</a>.')+'</div>';
      }
    }
    const reset=minutes=>{choose(minutes,subject.value);draw();};
    buttons.forEach(b=>b.onclick=()=>reset(+b.dataset.budget));
    subject.onchange=()=>reset(study.minutes);
    host.querySelector(".study-footer button").onclick=()=>reset(study.minutes);
    draw();
  }

  // Decorative: Lake Kawaguchi and Fuji (fuji.svg, #night in dark) with the app's quill as a seal.
  const BANNER = '<div class="ln-banner" aria-hidden="true"><span class="ln-seal">' +
    '<svg viewBox="0 0 40 44" fill="currentColor" focusable="false"><path d="M3 40c4-10 14-22 27-32C18 15 12 22 8 28 8 13 20 5 37 2c-1 6-3 11-6 15l-8 2 6 1a29 29 0 0 1-10 7l-4-.2 2.5 1.7-8 3.5-5 9z"/><path d="M7 39h25v1H7z"/></svg>' +
    '</span></div>';
  function homeHTML() {
    const p = progress(), rec = recent();
    const done = Object.keys(p.lessons).length, streak = learningStreak(p), pool = reviewPool(p).length;
    // Keep each card's time, progress filter and action in agreement with
    // the featured lesson, even when the reader browsed out of order.
    const states = courses.map(c => {
      const st = courseState(c, p, rec);
      const resume = c === lastReading?.course && !p.lessons[c.id + "/" + lastReading.id];
      if (resume) st.next = lastReading;
      const stage = !st.next ? "complete" : st.done || st.touched || resume ? "started" : "new";
      return {c, st, stage, resume};
    });
    // The illustrated banner is always in the markup but only shows in the workspace style
    // (learn.css), so switching styles takes effect without a re-render.
    let html = '<div class="ln-page ln-library">' + BANNER + '<header class="cb-heading"><h2 class="page-title" tabindex="-1" data-focus><span class="ln-heading">Learn</span><span class="ln-library-heading">Course library</span></h2>'+
      '<div class="cb-search"><input type="search" maxlength="80" placeholder="Search lessons…" aria-label="Search lessons"><div class="cb-results" hidden aria-live="polite"></div></div></header>' +
      '<div class="cb-stats">'+(done || p.answered || streak ? '<span><strong>'+done+'</strong> '+(done === 1 ? "lesson" : "lessons")+' finished</span>' +
      '<span><strong>'+streak+'</strong> day streak</span><span>'+
      (p.answered ? '<strong>'+Math.round(p.correct/p.answered*100)+'%</strong> accuracy' : '<strong>0</strong> quizzes taken')+'</span>' : '')+'<a href="#learn/study" class="study-link">'+(study ? 'My study session' : 'Plan a study session')+'</a>'+
      '<button type="button" data-shelf>All courses ↓</button></div>';

    if (window.Recall) html+='<section class="kv-dashboard glass-thick" aria-label="Locked in"></section>';
    // Prefer the unfinished lesson the reader actually opened in this tab.
    // After a completion, use the next outstanding lesson in course order.
    const open = states.filter(x=>x.st.next);
    const touched = open.filter(x=>x.st.priority).sort((a,b)=>b.st.priority-a.st.priority)[0];
    const hero = open.find(x=>x.resume) || touched || open.find(x=>x.c.id==="system-architecture") || open[0];
    html += '<section class="ln-top" aria-label="Up next">';
    if (hero) {
      const l = hero.st.next;
      html += '<a class="ln-hero"' + subjAttr(hero.c) + ' href="' + lessonHref(l) + '">' + cover(hero.c) +
        '<span class="ln-feature-text"><span class="ln-hero-eyebrow">' + esc(hero.c.title) + '</span>' +
        '<span class="ln-hero-title">' + fmt(l.title) + '</span>' +
        (l.hook ? '<span class="ln-hero-hook">' + fmt(l.hook) + '</span>' : "") +
        '<span class="ln-hero-meta">Lesson ' + l.n + ' of ' + hero.st.total + ' · ' + kindLabel(l) + ' · ' + l.minutes + ' min</span>' +
        bar(hero.st.done / hero.st.total) +
        '<span class="ln-hero-cta">' + (hero.resume ? "Resume lesson" : hero.stage === "started" ? "Continue learning" : "Start lesson") + ICON.next + '</span></span></a>';
    } else if (states.length) {
      html += '<div class="ln-hero is-done"><span class="ln-hero-eyebrow">All caught up</span><span class="ln-hero-title">Every lesson, finished.</span>' +
        '<span class="ln-hero-hook">Tell your agent what you’d like to learn next and a new course will appear here.</span></div>';
    }
    html += caseTeaser(false) + '</section>';
    if (window.MarketStudy) {
      const count=window.MarketStudy.done(allDays()).size;
      html+='<a class="mk-teaser" href="#learn/markets"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16v5" /><path d="M16 14.639V21" /><path d="M20 10.656V21" /><path d="m22 3-8.646 8.646a.5.5 0 0 1-.708 0L9.354 8.354a.5.5 0 0 0-.707 0L2 15" /><path d="M4 18.463V21" /><path d="M8 14.656V21" /></svg><span><strong>Markets</strong><span>From cash flow to the yield curve · SEC and St. Louis Fed</span></span><b>'+count+' / '+window.MarketStudy.readings.length+'</b>'+ICON.next+'</a>';
    }
    html += pool
      ? '<a class="ln-today-review" href="#learn/review">' + ICON.review + '<span><strong>Review ' + plural(pool, "missed question", "missed questions") + '</strong> · Correct answers leave the pile.</span>' + ICON.next + '</a>'
      : '<p class="ln-today-review quiet">' + ICON.review + '<span>No missed questions. Quiz mistakes also join your daily Recall queue.</span></p>';
    html += shelfFilters(states) + '<div class="ln-catalogue">';
    states.forEach(({c,st,stage,resume}) => {
      const cta = resume ? "Resume" : { started:"Continue", new:"Start", complete:"Review course" }[stage];
      html += '<article class="ln-card"' + subjAttr(c) + ' data-stage="' + stage + '"' +
        (st.next ? ' data-minutes="' + st.next.minutes + '" data-kind="' + st.next.kind + '"' : "") + '>' +
        '<a class="ln-card-main" href="' + courseHref(c) + '">' + cover(c) +
        '<span class="ln-card-text"><span class="ln-card-title">' + esc(c.title) + '</span>' +
        (c.tagline ? '<span class="ln-card-tag">' + fmt(c.tagline) + '</span>' : "") +
        (c.level ? '<span class="ln-level">' + (c.sequel ? "Part 1 · " : "") + esc(c.level) + '</span>' : "") + '</span></a>' +
        bar(st.done / st.total) +
        '<div class="ln-card-foot"><div class="ln-card-meta"><span class="ln-card-count">' + st.done + ' of ' + st.total + ' lessons</span>' +
        (st.next ? '<span class="ln-next-time">Next · ' + st.next.minutes + ' min</span>' : '<span class="ln-chip ok">' + ICON.check + 'Complete</span>') + '</div>' +
        '<a class="ln-btn' + (st.next ? " primary" : "") + '" href="' + (st.next ? lessonHref(st.next) : courseHref(c)) + '" aria-label="' + esc(cta + ": " + c.title) + '">' + cta + '</a></div>' +
        '</article>';
    });
    html += '</div>';
    html += courses.length ? '<div class="ln-empty ln-no-match" hidden><p>No courses match these filters. Length applies to the next unfinished lesson.</p><button class="ln-btn" type="button">Clear filters</button></div>' :
      '<div class="ln-empty glass"><p>No courses are available right now.</p></div>';
    return html + '</div>';
  }
  // A reading can open before the courses finish loading. Attach the
  // companion link in place so the reader keeps any answer already given.
  function linkMarketLesson() {
    const article=opts.view.querySelector(".mk-article");
    const course=byId[MARKETS_ID], lesson=course?.lessonById[article?.dataset.lesson];
    if (!article || !lesson || article.querySelector(".ln-series")) return;
    const link=document.createElement("a");
    link.className="ln-series";
    link.href=lessonHref(lesson);
    link.textContent=course.title+" · "+plain(lesson.title)+" →";
    article.append(link);
  }
  function relatedVolume(c) {
    if (c.first) return '<a class="ln-series" href="'+courseHref(c.first)+'">'+ICON.back+'<span>Part 1 · '+esc(c.first.title)+'</span></a>';
    if (c.sequel) return '<a class="ln-series" href="'+courseHref(c.sequel)+'"><span>Continue to Part 2</span>'+ICON.next+'</a>';
    if (c.id===MARKETS_ID && window.MarketStudy) return '<a class="ln-series" href="#learn/markets"><span>Companion readings · SEC and St. Louis Fed</span>'+ICON.next+'</a>';
    return "";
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
      relatedVolume(c) + '</header>';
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
  // Keep bibliographies separate from the plain-text course format. Load
  // once on demand, with no effect on reading or grading if unavailable.
  let bibliography;
  function bindSources(root,l) {
    const panel=root.querySelector(".ln-lesson-sources");
    if (!panel) return;
    const list=panel.querySelector("ol");
    panel.ontoggle=async()=>{
      if (!panel.open) return;
      list.textContent="Loading sources…";
      bibliography ??= fetch("data/lesson-sources.json",{cache:"no-cache"})
        .then(r=>r.ok ? r.json() : null).catch(()=>null);
      const data=await bibliography;
      const items=cleanSources(data?.[l.course.id+"/"+l.id]).filter(s=>s.work && s.href.startsWith("https:"));
      if (!items.length) {
        // A cached copy from a different release may lack just this lesson.
        bibliography=null;
        list.textContent="Sources unavailable. Reopen this section when online.";
        return;
      }
      list.innerHTML=items.map(s=>'<li><a href="'+esc(s.href)+'" target="_blank" rel="noopener noreferrer">'+
        '<cite>'+esc(s.work)+'</cite><span>'+esc(s.host)+' ↗</span></a></li>').join("");
      panel.ontoggle=null;
    };
  }
  function lessonHTML(c, l) {
    var p = progress(), e = p.lessons[c.id + "/" + l.id], anthology = isAnthology(l);
    var prev = c.lessons[l.n - 2], next = c.lessons[l.n];
    var html = crumb(courseHref(c), c.title) + '<div class="ln-page narrow">';
    if (study?.lessons.includes(l)) html += '<a class="study-link" href="#learn/study">‹ Study session · '+(study.lessons.indexOf(l)+1)+' of '+study.lessons.length+'</a>';
    html += '<article class="ln-reader glass-thick">' +
      '<div class="ln-eyebrow">Unit ' + l.unit.n + ' · Lesson ' + l.n + ' of ' + c.lessons.length + '</div>' +
      '<h2 class="ln-lesson-title" tabindex="-1" data-focus>' + fmt(l.title) + '</h2>' +
      (l.hook ? '<p class="ln-hook">' + fmt(l.hook) + '</p>' : "") +
      '<div class="ln-chips">' + kindChip(l) + '<span class="ln-chip">' + l.minutes + ' min</span>' +
      (e ? '<span class="ln-chip ok">' + ICON.check + 'Done · best ' + e.best + '/' + e.t + '</span>' : "") + '</div>' +
      '<div class="ln-audio" role="group" aria-label="Listen to this lesson"></div>' +
      '<div class="ln-body' + (anthology ? " anthology" : "") + '">' + blocksHTML(l.body) + '</div>';
    if (c.id===MARKETS_ID && l.id==="u3-l5") html+='<div class="ln-sequence"></div>';
    if (l.takeaways.length) {
      html += '<section class="ln-takeaways' + (anthology ? " verbatim" : "") + '"><h3>Takeaways</h3><ul>' + l.takeaways.map(function (t) {
        return '<li>' + ICON.check + '<span>' + fmtLines(t) + '</span></li>';
      }).join("") + '</ul></section>';
    }
    if (c.id===MARKETS_ID || c.id.endsWith(SECOND_VOLUME)) {
      html+='<details class="ln-sources ln-lesson-sources"><summary>Sources for this lesson</summary><ol></ol></details>';
    }
    if (c.id===MARKETS_ID) {
      const reading=window.MarketStudy?.readings.find(r=>r.lesson===l.id);
      if (reading) html+='<a class="cb-quick" href="#learn/markets/'+enc(reading.id)+'"><span>Reading</span><strong>'+esc(reading.title)+'</strong>'+ICON.next+'</a>';
    }
    const worked=cases.find(x=>x.course===c.id && x.lesson===l.id);
    if(worked) html+='<a class="cb-quick" href="'+caseLink(worked)+'"><span>Try the case</span><strong>'+esc(worked.title)+'</strong>'+ICON.next+'</a>';
    html += l.quiz.length
      ? '<section class="ln-cta"><div class="ln-cta-text"><strong>' + (e ? "Have another go?" : "Ready for the quiz?") + '</strong><span>' + plural(l.quiz.length, "question", "questions") + ', one at a time. Misses wait for you in Review.</span></div>' +
        '<button type="button" class="ln-btn primary lg" data-act="quiz">' + (e ? "Retake quiz" : "Start quiz") + '</button></section>'
      : '<section class="ln-cta"><div class="ln-cta-text"><strong>All read?</strong><span>This lesson has no quiz.</span></div><button type="button" class="ln-btn primary lg" data-act="finish">Mark as done</button></section>';
    if (!next && c.sequel) html+=relatedVolume(c);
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
      var w = st.width || 300;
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
      if (!reduced()) card.classList.add(entering ? "ln-fade-in" : "materialize");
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
      if (cfg.onAnswer) {
        const saveAnswer=()=>{
          const result=cfg.onAnswer(st.item,ok);
          if (result===true) return true;
          refusedNote(nextWrap,result);
          return false;
        };
        if (!saveAnswer()) st.retry=saveAnswer;
      }
      var btn = nextWrap.querySelector("[data-next]");
      try { btn.focus({ preventScroll: true }); } catch (e) {}
      nextWrap.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
    }
    function advance(st, velocity) {
      if (st !== current || st.leaving || !st.answered) return;
      if (st.retry && st.retry()===false) return;
      st.leaving = true;
      if (st.anim) { st.anim.stop(); st.anim = null; }
      if (i + 1 >= items.length) {
        // A finish that couldn't be saved (another tab writes) keeps this card and its results for another try.
        if (cfg.onDone(results) === false) {
          st.leaving=false;
          if (!cfg.handlesError) refusedNote(st.el.querySelector(".ln-qnext"));
        }
        return;
      }
      i++;
      var el = st.el;
      if (reduced()) { el.remove(); show(true); return; }
      el.classList.add("is-leaving");
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
      if (window.BriefMotion) window.BriefMotion.leaveCard(el,st.x,-1,velocity);
      else el.remove();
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
        if (reduced() || e.pointerType === "mouse" || !e.isPrimary || st.leaving) return;
        if (e.target.closest && e.target.closest("input")) return;
        id = e.pointerId; sx = e.clientX; sy = e.clientY; axis = null; hist = [];
        if (st.anim) { st.anim.stop(); st.anim = null; }   // caught mid-flight: carry on from where it is
        st.width = el.offsetWidth || 300;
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
        var w = st.width, raw = origin + dx, x;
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
        if (reduced()) { setX(st,0); return; }
        st.anim = spring(st.x, 0, v, .95, .26, function (x) { setX(st, x); }, function () { st.anim = null; });
      }
      function end(e, cancelled) {
        if (e.pointerId !== id) return;
        id = null;
        if (!axis) { if (st.x) settle(0); return; }
        el.classList.remove("is-dragging");
        draggedAt = performance.now();
        var v = velocity(), w = st.width;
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
    stopSpeech();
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
      (study?.lessons.includes(l) ? '<a class="ln-btn lg" href="#learn/study">Back to study session</a>' : '') +
      (next ? '<a class="ln-btn primary lg" href="' + lessonHref(next) + '">Next lesson' + ICON.next + '</a>' :
        (c.sequel ? '<a class="ln-btn primary lg" href="'+courseHref(c.sequel)+'">Continue to Part 2'+ICON.next+'</a>' : "") +
        '<a class="ln-btn lg'+(c.sequel ? "" : " primary")+'" href="#learn">All courses</a>') +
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
      onAnswer: function (item, ok) {
        if (!window.Recall) return !ok || recordCleared(item.key);
        const error=window.Recall.grade(item,ok ? 3 : 1,true);
        if (error) return error;
        refreshOutside();
        return true;
      },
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
    if (route[0]==="notes" && route.length<=2 && window.Vault) {
      root.innerHTML=crumb("#learn","Learn");
      window.Vault.notes(root,route[1]);
    }
    else if (route[0]==="recall" && route.length===1 && window.Recall && status!=="loading") {
      root.innerHTML=crumb("#learn","Learn");
      window.Recall.show(root);
    }
    else if(route[0]==="markets" && route.length<=2 && window.MarketStudy) {
      if(route[1] && !window.MarketStudy.readings.some(r=>r.id===route[1])) root.innerHTML=notFoundHTML("That reading");
      else {
        window.MarketStudy.show(root,route[1],opts);
        linkMarketLesson();
      }
    }
    else if (status !== "ready") root.innerHTML = statusHTML();
    else if (!route.length) {
      root.innerHTML=homeHTML();
      bindSearch(root);
      bindShelf(root);
      window.Recall?.refresh();
    }
    else if(route[0]==="study" && route.length===1) studyPage(root);
    else if(route[0]==="cases" && (route.length===1 || route.length===3)) {
      showCases(root,route[1],route[2],fresh); return;
    }
    else if(route[0]==="cases" && route.length===2) runCase(root,route[1]);
    else if (route[0] === "review" && route.length === 1) { startReview(); after(fresh, false); return; }
    else {
      var cl = currentCourseLesson();
      if (!cl.c) root.innerHTML = notFoundHTML("That course");
      else if (route.length === 1) root.innerHTML = courseHTML(cl.c);
      else if (!cl.l) root.innerHTML = notFoundHTML("That lesson");
      else {
        root.innerHTML=lessonHTML(cl.c,cl.l);
        const sequence=root.querySelector(".ln-sequence");
        if (sequence) window.MarketStudy?.sequence?.(sequence);
        bindNarration(root);
        bindSources(root,cl.l);
        window.Vault?.lesson(root,{source:plain(cl.l.title),subject:subject(cl.c),href:lessonHref(cl.l)});
        lastReading=cl.l; touch(cl.c.id);
      }
    }
    after(fresh, true);
  }
  function after(fresh, decorate) {
    var root = opts.view;
    if (decorate) animateFills(root);
    if (fresh) {
      window.scrollTo(0, 0);
      if (decorate) materialize(root);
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
    findStudy: findStudy,
    subjects: ()=>courses.map(subject),
    reloadRoute: ()=>{ if (route && !opts.view.querySelector(".kv-page,.mk-page,.kv-recall")) render(false); },
    knowledge,
    stories(list) {
      stories.clear();
      for (const s of list) stories.set(s.id,{id:s.id,title:s.title,n:stories.size+1,
        course:{id:FRENCH_ID,title:"French",emoji:"",color:"navy"},quiz:s.quiz.map(cleanQuestion).filter(Boolean)});
      if (opts && status==="ready") refreshOutside();
      window.BriefFinder?.refreshStudy?.();
    },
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
      lastReading = null;
      window.addEventListener("pagehide",stopSpeech);
      document.getElementById("signOutBtn")?.addEventListener("click",stopSpeech);
      opts.view.addEventListener("click", onClick);
      renderToday();
      load();
    },
    show: function (parts) {
      if (!opts) return;
      if (!parts) {
        // Opening a lesson changes the suggested course even before a quiz is saved.
        const leaving=route!==null;
        route = null;
        stopSpeech();
        if (leaving && status==="ready") renderToday();
        return;
      }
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
    // Today's routine follows recent study, including a newly available
    // second volume. Within each course keep the original lesson order.
    suggestNext: function () {
      if (!opts || status !== "ready") return null;
      const pick = nextCourses(progress())[0];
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
    voiceFor,
    stopSpeech: stopSpeech,
    // Learn.quiz(host, questions, { onDone(score, total, missed) })   run a quiz in the course
    // question format inside host with the lesson quiz runner; false if no question is usable
    quiz: function (host, questions, cfg) {
      var qs = (Array.isArray(questions) ? questions : []).map(cleanQuestion).filter(Boolean);
      if (!host || !qs.length) return false;
      runQuiz(host, qs.map(function (q) { return { q: q }; }), {
        handlesError: cfg?.handlesError,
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
