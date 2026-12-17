/*
 * riviera.js: the Riviera photo hero and its scene picker (window.Riviera).
 *
 *   Riviera.update(view, firstName)
 *     view: "today" | "focus" | "month" | "learn" (Learn home only); anything else hides.
 *     Shows #rivieraHero only while <html data-riviera> is set and the view is supported;
 *     otherwise hides it and closes #rivieraGallery. Safe to call at any time; a missing
 *     section or dialog is a no-op.
 *
 * Pure helpers (also used by tests/riviera.test.mjs):
 *   Riviera.setFor(id)            four scene ids: id first, then the rest of its group of four
 *   Riviera.defaultSet(view, day) the scheduled set for a view on an Eastern "YYYY-MM-DD"
 *   Riviera.eastern(ms)           { day: "YYYY-MM-DD", hour } in America/New_York
 *   Riviera.salutation(hour)      "Good morning" (<12) | "Good afternoon" (<18) | "Good evening"
 *   Riviera.create(env)           a separate instance; env: { window, document, now(), random() }
 *
 * Rotation: 24 scenes in six groups of four (the picker's six places). Each Eastern day every
 * view moves on one group; after six days the start moves by two scenes, so on a phone (which
 * shows the first two) both pairs of each set appear within twelve days. On 2026-12-17 Today,
 * Focus, Month and Learn show groups 0, 5, 1 and 4, as in the approved mockup, and no two views
 * share a group on any day. Same day, same pictures on every reload.
 *
 * A scene picked, shuffled or reset in the picker lasts for that view until Eastern midnight,
 * in memory only. Nothing is written to storage, AppState or the server.
 */
(function () {
  "use strict";

  var PLACES = ["Cap d’Antibes", "Menton", "Saint-Tropez", "Nice", "Villefranche", "Cap-Ferrat"];
  var SCENES = ["Sailboat", "Fringed parasol", "Convertible", "Espresso", "Blue shutters", "Lemons",
    "Scooter", "Sea arch", "Wooden speedboat", "Cabana", "Striped umbrella", "Citron pressé",
    "Blue chair", "Croissant", "Palm", "Balcony", "Bougainvillea", "Harbour", "Baguettes",
    "Rowboat", "Swimming ladder", "Straw hat", "Pine cove", "Olive tree"];
  var VIEWS = { today: "Today", focus: "Focus", month: "Month", learn: "Learn" };
  var GROUP = { today: 0, focus: 5, month: 1, learn: 4 };
  var EPOCH = Date.UTC(2026, 11, 17) / 864e5;
  var SVG = "http://www.w3.org/2000/svg";
  var ICONS = {
    sun: [["circle", { cx: 12, cy: 12, r: 4 }], ["path", { d: "M12 2v2" }], ["path", { d: "M12 20v2" }],
      ["path", { d: "m4.93 4.93 1.41 1.41" }], ["path", { d: "m17.66 17.66 1.41 1.41" }], ["path", { d: "M2 12h2" }],
      ["path", { d: "M20 12h2" }], ["path", { d: "m6.34 17.66-1.41 1.41" }], ["path", { d: "m19.07 4.93-1.41 1.41" }]],
    focus: [["circle", { cx: 12, cy: 12, r: 3 }], ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
      ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }], ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
      ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }]],
    "calendar-days": [["path", { d: "M8 2v4" }], ["path", { d: "M16 2v4" }],
      ["rect", { width: 18, height: 18, x: 3, y: 4, rx: 2 }], ["path", { d: "M3 10h18" }],
      ["path", { d: "M8 14h.01" }], ["path", { d: "M12 14h.01" }], ["path", { d: "M16 14h.01" }],
      ["path", { d: "M8 18h.01" }], ["path", { d: "M12 18h.01" }], ["path", { d: "M16 18h.01" }]],
    "book-open": [["path", { d: "M12 7v14" }],
      ["path", { d: "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" }]],
    images: [["path", { d: "M18 22H4a2 2 0 0 1-2-2V6" }], ["path", { d: "m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18" }],
      ["circle", { cx: 12, cy: 8, r: 2 }], ["rect", { width: 16, height: 16, x: 6, y: 2, rx: 2 }]],
    shuffle: [["path", { d: "m18 14 4 4-4 4" }], ["path", { d: "m18 2 4 4-4 4" }],
      ["path", { d: "M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22" }],
      ["path", { d: "M2 6h1.972a4 4 0 0 1 3.6 2.2" }], ["path", { d: "M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45" }]],
    x: [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]]
  };
  var HERO_ICON = { today: "sun", focus: "focus", month: "calendar-days", learn: "book-open" };

  function setFor(id) {
    var base = id - id % 4;
    return [0, 1, 2, 3].map(function (k) { return base + (id + k) % 4; });
  }
  function mod(a, n) { return ((a % n) + n) % n; }
  function validDay(day) {
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    var t = Date.parse(day + "T00:00:00Z");
    return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
  }
  function defaultSet(view, day) {
    if (!Object.hasOwn(GROUP, view) || !validDay(day)) return null;
    var d = Date.parse(day + "T00:00:00Z") / 864e5 - EPOCH;
    var group = mod(GROUP[view] + d, 6), phase = mod(Math.floor(d / 6), 2);
    return setFor(group * 4 + phase * 2);
  }
  var easternFormat = null;
  function eastern(ms) {
    easternFormat = easternFormat || new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    var p = {};
    easternFormat.formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    return { day: p.year + "-" + p.month + "-" + p.day, hour: Number(p.hour) % 24 };
  }
  function salutation(hour) { return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"; }
  function dateText(day, opts) {
    var o = { timeZone: "UTC" };
    for (var k in opts) o[k] = opts[k];
    return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", o);
  }
  function cleanName(name) {
    if (typeof name !== "string") return "";
    name = name.trim();
    return name.length > 32 || name.indexOf("@") >= 0 ? "" : name;
  }

  function create(env) {
    env = env || {};
    var win = env.window || (typeof window !== "undefined" ? window : {});
    var doc = env.document || (typeof document !== "undefined" ? document : null);
    var now = env.now || function () { return Date.now(); };
    var random = env.random || Math.random;
    var view = "other", first = "", shownKey = "", timer = null, listening = false;
    var picks = { day: "", map: {} };

    function el(tag, cls, text) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    }
    function icon(name) {
      var s = doc.createElementNS(SVG, "svg");
      s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("fill", "none");
      s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.7");
      s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
      ICONS[name].forEach(function (part) {
        var c = doc.createElementNS(SVG, part[0]);
        for (var k in part[1]) c.setAttribute(k, String(part[1][k]));
        s.appendChild(c);
      });
      return s;
    }
    function button(cls, act) {
      var b = el("button", cls);
      b.type = "button";
      if (act) b.setAttribute("data-riviera", act);
      return b;
    }
    function picture(n, node) {
      node.className = (node.className ? node.className + " " : "") + "picture pic" + n;
      if (node.style) node.style.backgroundImage = 'url("riviera/' + n + '.webp")';
      return node;
    }
    function parts() {
      if (!doc || typeof doc.getElementById !== "function") return null;
      var hero = doc.getElementById("rivieraHero"), dialog = doc.getElementById("rivieraGallery");
      return hero ? { hero: hero, dialog: dialog } : null;
    }
    function enabled() {
      var root = doc && doc.documentElement;
      return !!(root && root.hasAttribute && root.hasAttribute("data-riviera")) && Object.hasOwn(VIEWS, view);
    }
    function today() {
      var e = eastern(now());
      if (picks.day !== e.day) picks = { day: e.day, map: {} };
      return e;
    }
    function current() {
      var e = today();
      return picks.map[view] ? picks.map[view].slice() : defaultSet(view, e.day);
    }
    function closePicker(dialog) {
      if (dialog && dialog.open) { if (typeof dialog.close === "function") dialog.close(); else dialog.open = false; }
    }

    function heroText(e) {
      var page = VIEWS[view], label, h1 = el("h1");
      var long = dateText(e.day, { weekday: "long", month: "long", day: "numeric" });
      if (view === "today") {
        label = salutation(e.hour) + (first ? ", " + first : "");
        h1.appendChild(doc.createTextNode(dateText(e.day, { weekday: "long" }) + ","));
        h1.appendChild(el("i", "", dateText(e.day, { month: "long", day: "numeric" })));
      } else if (view === "focus") {
        label = long;
        h1.appendChild(doc.createTextNode("In "));
        h1.appendChild(el("i", "inline", "focus"));
      } else if (view === "month") {
        label = "Your calendar"; h1.textContent = page;
      } else {
        var n = 0;
        try { var list = win.Learn && win.Learn.subjects && win.Learn.subjects(); n = list && list.length || 0; } catch (err) { n = 0; }
        label = n ? n + (n === 1 ? " course" : " courses") : "Course library";
        h1.textContent = page;
      }
      var tag = el("div", "tag");
      tag.appendChild(icon(HERO_ICON[view]));
      tag.appendChild(doc.createTextNode(label));
      var box = el("div", "heroText");
      box.appendChild(tag); box.appendChild(h1);
      return box;
    }
    function strip(set) {
      var b = button("strips", "photos");
      b.setAttribute("aria-haspopup", "dialog");
      b.setAttribute("title", "Choose Riviera scenes");
      b.setAttribute("aria-label", "Choose Riviera scenes for " + VIEWS[view] + ". " +
        set.map(function (n) { return SCENES[n]; }).join(", "));
      set.forEach(function (n) { b.appendChild(picture(n, el("span"))); });
      var badge = el("span", "photoIcon");
      badge.appendChild(icon("images"));
      b.appendChild(badge);
      b.addEventListener("click", openPicker);
      return b;
    }
    function render() {
      var p = parts();
      if (!p) return;
      if (!enabled()) {
        if (!p.hero.hidden) p.hero.hidden = true;
        if (p.hero.replaceChildren) p.hero.replaceChildren();
        closePicker(p.dialog);
        shownKey = "";
        stopTimer();
        return;
      }
      var e = today(), set = current();
      var hadFocus = doc.activeElement && p.hero.contains && p.hero.contains(doc.activeElement);
      p.hero.className = view === "today" ? "hero" : "hero compact";
      p.hero.setAttribute("data-view", view);
      var s = strip(set);
      p.hero.replaceChildren(heroText(e), s);
      p.hero.hidden = false;
      shownKey = key(e);
      if (hadFocus) s.focus({ preventScroll: true });
      if (p.dialog && p.dialog.open) {
        var action = doc.activeElement?.getAttribute("data-riviera");
        fillPicker(p.dialog);
        (find(p.dialog, action || "close") || find(p.dialog, "close")).focus({ preventScroll: true });
      }
      schedule();
    }
    function key(e) { return view + "|" + first + "|" + e.day + "|" + salutation(e.hour); }

    function fillPicker(dialog) {
      var set = current(), lead = set[0];
      var mixed = set.some(function (n, i) { return n !== setFor(lead)[i]; });
      var head = el("div", "spread");
      var title = el("h3", "", "Côte d’Azur");
      title.id = "rivieraGalleryTitle";
      var close = button("icon", "close");
      close.setAttribute("aria-label", "Close"); close.setAttribute("title", "Close");
      close.appendChild(icon("x"));
      head.appendChild(title); head.appendChild(close);
      var sets = el("div", "sets");
      PLACES.forEach(function (place, j) {
        var box = el("div"), previews = el("div", "previews");
        box.appendChild(el("div", "setName", place));
        setFor(j * 4).forEach(function (n) {
          var b = picture(n, button("", "pick:" + n));
          b.setAttribute("title", SCENES[n]);
          b.setAttribute("aria-label", place + " · Start with " + SCENES[n]);
          b.setAttribute("aria-pressed", String(!mixed && lead === n));
          previews.appendChild(b);
        });
        box.appendChild(previews);
        sets.appendChild(box);
      });
      var row = el("div", "actionsRow");
      var reset = button("pill", "reset");
      reset.textContent = "Reset";
      var mix = button("pill solid", "shuffle");
      mix.appendChild(icon("shuffle"));
      mix.appendChild(doc.createTextNode("Shuffle"));
      row.appendChild(reset); row.appendChild(mix);
      dialog.setAttribute("aria-labelledby", "rivieraGalleryTitle");
      dialog.replaceChildren(head, el("div", "small", "Pick the first scene for " + VIEWS[view] + ". Your choice lasts until reload or midnight Eastern."), sets, row);
      if (!dialog.rivieraBound) {
        dialog.rivieraBound = true;
        dialog.addEventListener("click", onPicker);
      }
    }
    function openPicker() {
      var p = parts();
      if (!p || !p.dialog || !enabled()) return;
      fillPicker(p.dialog);
      if (!p.dialog.open) {
        if (typeof p.dialog.showModal === "function") p.dialog.showModal(); else p.dialog.open = true;
      }
      p.dialog.scrollTop = 0;
      var close = find(p.dialog, "close");
      if (close) close.focus();
    }
    function find(node, act) {
      if (node.getAttribute && node.getAttribute("data-riviera") === act) return node;
      var kids = node.children || [];
      for (var i = 0; i < kids.length; i++) { var f = find(kids[i], act); if (f) return f; }
      return null;
    }
    function onPicker(ev) {
      var n = ev.target, act = null;
      while (n && n !== ev.currentTarget) {
        if (n.getAttribute && n.getAttribute("data-riviera")) { act = n.getAttribute("data-riviera"); break; }
        n = n.parentNode;
      }
      if (!act) return;
      var p = parts();
      if (!p || !enabled()) { closePicker(p && p.dialog); return; }
      today();
      if (act === "close") return closePicker(p.dialog);
      if (act.indexOf("pick:") === 0) {
        var id = Number(act.slice(5));
        if (!(id >= 0 && id < 24 && id % 1 === 0)) return;
        picks.map[view] = setFor(id);
      } else if (act === "reset") {
        delete picks.map[view];
      } else if (act === "shuffle") {
        var cur = current(), pool = [], out = [];
        for (var i = 0; i < 24; i++) if (cur.indexOf(i) < 0) pool.push(i);
        while (out.length < 4) out.push(pool.splice(Math.min(pool.length - 1, Math.floor(random() * pool.length)), 1)[0]);
        picks.map[view] = out;
      } else return;
      closePicker(p.dialog);
      render();
      var s = find(p.hero, "photos");
      if (s) s.focus({ preventScroll: true });
    }

    function stopTimer() { if (timer != null) { clearTimeout(timer); timer = null; } }
    function hidden() { return !!(doc && doc.hidden); }
    function schedule() {
      stopTimer();
      if (hidden() || !shownKey) return;
      var wait = 60000 - mod(now(), 60000) + 50;
      timer = setTimeout(function () { timer = null; tick(); }, wait);
    }
    // Midnight, the greeting's hour boundaries and a return to the tab all land here.
    function tick() {
      if (!enabled()) return render();
      if (hidden()) return stopTimer();
      var e = today();
      if (key(e) !== shownKey) render(); else schedule();
    }
    function listen() {
      if (listening) return;
      listening = true;
      if (doc && doc.addEventListener) doc.addEventListener("visibilitychange", tick);
      if (win && win.addEventListener) { win.addEventListener("pageshow", tick); win.addEventListener("focus", tick); }
    }

    function update(nextView, firstName) {
      try {
        view = typeof nextView === "string" && Object.hasOwn(VIEWS, nextView) ? nextView : "other";
        first = cleanName(firstName);
        if (!doc) return;
        listen();
        render();
      } catch (err) {
        if (win.console && win.console.error) win.console.error("Riviera", err);
      }
    }
    return { update: update, _tick: tick, _picks: function () { return picks; } };
  }

  var api = create();
  var root = typeof window !== "undefined" ? window : this;
  root.Riviera = {
    update: api.update,
    create: create,
    setFor: setFor,
    defaultSet: defaultSet,
    eastern: eastern,
    salutation: salutation,
    SCENES: SCENES.slice(),
    PLACES: PLACES.slice()
  };
})();
