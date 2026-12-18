/*
 * streak.js: the streak pause dialog (architecture spec section 9). window.Streak = { init, open }.
 *
 *   Streak.init({ state, today, useHere, onChange })
 *     state     window.AppState (get, set, isSaved, revert, account, and state.streak or AppState.streak)
 *     today()   the shell's day key, "YYYY-MM-DD" (the day the habit store and the streak count use)
 *     useHere(btn)  the shell's "Use here" handler, for the read-only note inside the dialog
 *     onChange()    runs after a pause or a resume is stored (the shell repaints the Streak tile and History)
 *   Streak.open(trigger) -> boolean
 *     Shows the dialog: From and To (both default to today), "Pause streak", and the paused ranges, each with
 *     "Resume". Closing returns focus to trigger. Opening works in a read-only tab; the two saving controls carry
 *     data-streak-write and the form is .sk-form, so the shell's fences block them there.
 *
 * All saved state is the AppState key "streak", changed only through AppState.streak.set. A paused day neither
 * breaks the streak nor counts toward it; a completed day still counts. No innerHTML: createElement and
 * textContent only.
 */
(() => {
  "use strict";

  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const MIN = "1900-01-01", MAX = "9999-12-30";
  let cfg = null, dialog = null, trigger = null, parts = null;

  const rules = () => cfg?.state?.streak || window.AppState?.streak || null;
  function realDay(key) {
    if (typeof key !== "string" || !DAY_RE.test(key) || key < MIN || key > MAX) return false;
    const d = new Date(key + "T12:00:00Z");
    return !isNaN(d) && d.toISOString().slice(0, 10) === key;
  }
  const dayNum = key => Math.floor(Date.parse(key + "T12:00:00Z") / 86400000);
  function todayKey() {
    try {
      const t = cfg?.today?.();
      if (realDay(t)) return t;
    } catch (e) {}
    const now = new Date();
    return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  }
  function dayLabel(key, withYear) {
    const options = {timeZone:"UTC", weekday:"short", month:"short", day:"numeric"};
    if (withYear) options.year = "numeric";
    return new Date(key + "T12:00:00Z").toLocaleDateString("en-US", options);
  }
  function rangeLabel(range, today) {
    const withYear = range.from.slice(0, 4) !== today.slice(0, 4) || range.to.slice(0, 4) !== today.slice(0, 4);
    const from = dayLabel(range.from, withYear);
    return range.from === range.to ? from : from + " – " + dayLabel(range.to, withYear);
  }
  const daysText = n => n + (n === 1 ? " day" : " days");

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(text, className, onClick) {
    const b = el("button", className, text);
    b.type = "button";
    if (onClick) b.onclick = onClick;
    return b;
  }

  function current() {
    const S = rules();
    let raw;
    try { raw = cfg.state.get("streak"); } catch (e) { raw = undefined; }
    return S ? S.clean(raw) : {paused:{}};
  }
  function say(text, isError) {
    parts.error.textContent = isError ? text : "";
    parts.status.textContent = isError ? "" : text;
    return false;
  }
  // Store next under "streak": refused in a read-only tab or when signed out, put back when the device couldn't
  // store it. Returns whether it is stored.
  function store(next) {
    const state = cfg.state;
    let account = null;
    try { account = typeof state.account === "function" ? state.account() : null; } catch (e) { account = null; }
    if (!account) return say("Sign in to save a pause.", true);
    let result;
    try { result = state.set("streak", next); } catch (e) { result = undefined; }
    if (result === undefined) return say("This tab is read-only. Choose Use here to save in this tab.", true);
    let saved = true;
    try { saved = typeof state.isSaved !== "function" || state.isSaved(); } catch (e) { saved = false; }
    if (!saved) {
      try { state.revert?.("streak"); } catch (e) {}
      paintRanges();
      return say("Couldn’t save on this device. Free some space and try again.", true);
    }
    try { cfg.onChange?.(); } catch (e) {}
    return true;
  }

  function pause(event) {
    event?.preventDefault?.();
    const S = rules();
    if (!S) return say("The streak pause isn’t available. Reload the app.", true);
    const from = String(parts.from.value || "").trim(), to = String(parts.to.value || "").trim();
    if (!realDay(from) || !realDay(to)) return say("Choose a From date and a To date.", true);
    if (from > to) return say("Choose a To date on or after the From date.", true);
    const span = dayNum(to) - dayNum(from) + 1;
    if (span > S.SPAN) return say("Pause at most " + S.SPAN + " days at a time.", true);
    const cur = current();
    let fresh = 0;
    for (let z = dayNum(from); z <= dayNum(to); z++) {
      const key = new Date(z * 86400000).toISOString().slice(0, 10);
      if (!S.isPaused(cur, key)) fresh++;
    }
    const today = todayKey(), range = {from, to};
    if (!fresh) return say((span === 1 ? "That day is" : "Those days are") + " already paused.", false);
    const total = S.ranges(cur).reduce((n, r) => n + r.days, 0) + fresh;
    if (total > S.LIMIT) return say("At most " + S.LIMIT + " days can be paused. Resume some first.", true);
    const next = S.set(cur, from, to, true, Date.now());
    if (!next) return say("Couldn’t pause those days. Check the dates and try again.", true);
    if (!store(next)) return false;
    paintRanges();
    say("Paused " + rangeLabel(range, today) + ".", false);
    return true;
  }
  function resume(range) {
    const S = rules();
    if (!S) return say("The streak pause isn’t available. Reload the app.", true);
    const next = S.set(current(), range.from, range.to, false, Date.now());
    if (!next) return say("Couldn’t resume those days. Try again.", true);
    if (!store(next)) return false;
    paintRanges();
    say("Resumed " + rangeLabel(range, todayKey()) + ".", false);
    parts.listTitle.focus();
    return true;
  }

  function paintRanges() {
    const S = rules(), today = todayKey();
    const ranges = S ? S.ranges(current()) : [];
    const items = ranges.map(range => {
      const li = el("li", "sk-range");
      const text = el("span", "sk-range-text");
      text.append(el("span", "sk-range-dates", rangeLabel(range, today)), el("span", "sk-range-days", daysText(range.days)));
      const b = button("Resume", "sk-resume", () => resume(range));
      b.dataset.streakWrite = "";
      b.setAttribute("aria-label", "Resume " + rangeLabel(range, today) + ", " + daysText(range.days));
      li.append(text, b);
      return li;
    });
    parts.list.replaceChildren(...items);
    parts.list.hidden = !items.length;
    parts.empty.hidden = !!items.length;
  }

  function build() {
    const d = el("dialog", "sk-dialog");
    d.setAttribute("aria-labelledby", "sk-title");
    const head = el("div", "sk-head");
    const title = el("h2", "", "Pause streak");
    title.id = "sk-title";
    head.append(title, button("Close", "sk-link sk-close", () => d.close()));
    const intro = el("p", "sk-intro", "A paused day doesn’t break your streak or add to it. A day you complete still counts.");
    const lease = el("div", "sk-lease", "This tab is read-only. ");
    lease.append(button("Use here", "sk-link", e => { try { cfg.useHere?.(e.currentTarget); } catch (err) {} }));
    const form = el("form", "sk-form");
    form.noValidate = true;
    function field(name, label) {
      const wrap = el("label", "sk-field", label);
      const input = el("input");
      input.type = "date";
      input.name = name;
      input.min = MIN;
      input.max = MAX;
      input.required = true;
      wrap.append(input);
      form.append(wrap);
      return input;
    }
    const from = field("from", "From"), to = field("to", "To");
    from.onchange = () => { if (realDay(from.value) && (!realDay(to.value) || to.value < from.value)) to.value = from.value; };
    const submit = el("button", "sk-primary", "Pause streak");
    submit.type = "submit";
    submit.dataset.streakWrite = "";
    form.append(submit);
    form.onsubmit = pause;
    const error = el("p", "sk-error");
    error.setAttribute("role", "alert");
    const status = el("p", "sk-status");
    status.setAttribute("role", "status");
    const section = el("section", "sk-paused");
    const listTitle = el("h3", "", "Paused days");
    listTitle.id = "sk-paused-title";
    listTitle.tabIndex = -1;
    section.setAttribute("aria-labelledby", "sk-paused-title");
    const list = el("ul", "sk-ranges");
    const empty = el("p", "sk-empty", "No days are paused.");
    section.append(listTitle, list, empty);
    d.append(head, intro, lease, form, error, status, section);
    d.addEventListener("close", () => {
      const back = trigger;
      trigger = null;
      try { back?.focus?.(); } catch (e) {}
    });
    parts = {from, to, submit, error, status, list, empty, listTitle};
    document.body.append(d);
    return d;
  }

  function init(options) {
    cfg = options && typeof options === "object" ? options : null;
    return !!cfg;
  }
  function open(from) {
    if (!cfg?.state || typeof document === "undefined") return false;
    if (!dialog || !dialog.isConnected) dialog = build();
    trigger = from || null;
    const today = todayKey();
    parts.from.value = today;
    parts.to.value = today;
    say("", false);
    paintRanges();
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    parts.from.focus();
    return true;
  }

  window.Streak = {init, open};
})();
