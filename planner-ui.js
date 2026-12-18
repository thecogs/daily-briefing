// Shared planner DOM builders (window.PlannerUI) for Focus, Month, Weekly review and the desk.
// It never writes storage: a host passes `save`. Never parses HTML: createElement + textContent only.
// Load after state.js (it reads window.AppState.agenda lazily, so the order of deferred scripts is enough).
//
//   dayLabel(rowOrDay, today)          "Someday" | "Today" | "Tomorrow" | "Yesterday" | "Mar 4" (| "Mar 4, 2027"
//                                      when the year differs from today's) | "" for an invalid day.
//   repeatLabel(recOrSpec, today?)     "Every day", "Every 3 days", "Every Mon", "Every Tue, Thu", "Every weekday",
//                                      "Every 2 weeks", "Every month", "Every year", plus " after completion" and
//                                      " until Jun 1". A rec (with `s`) or an editor spec { unit, every?, days?,
//                                      after?, until? }; "" when invalid.
//   badges(parent, row, today)         appends span.pl-badges (or nothing) and returns it or null: deadline
//                                      (data-state late | today | soon | later, always in words), repeat, steps
//                                      "2/5 steps", "Note", "Skipped". Events show no deadline, repeat or steps.
//   note(parent, text)                 appends p.pl-note built from agenda.noteParts; returns it or null.
//
// Form readers follow Filters.tagEditor: each appends its controls to `form` and returns a read() function.
// read.wrap is the appended container (hide it for events); some carry extra helpers, listed below.
//   noteField(form, value)             read() -> string | null (error shown)
//   deadlineField(form, value, {day})  read() -> "" | "YYYY-MM-DD" | null (error shown). opts.day: a day or a
//                                      function returning one; a deadline before it is flagged, not refused.
//                                      read.update() re-checks that flag after the host changes the date.
//   somedayField(form, on, inputs)     read() -> boolean. Disables `inputs` (date and time controls) while on.
//                                      read.input is the checkbox; read.set(on) changes it.
//   repeatField(form, recOrSpec, {day})read() -> spec | null (no repeat) | undefined (error shown).
//   scopeField(form)                   read() -> "all" | "one". Only for a row with rec.
//   stepsField(form, row)              read() -> step patches ({} when unchanged) | null (error shown). Pending text
//                                      in the Add box is included as a new step.
//
//   tray(row, today, { save, write, actions }) -> div.pl-tray
//     One checkbox per live step and the asked-for actions among "today", "tomorrow", "nextWeek", "someday",
//     "skip" (each hidden where it does not apply). Every control that saves carries dataset[write] = "".
//     save(row, patch, label, undoPatch) is the host's: it edits with `row` as expected, shows `label` with an
//     Undo that applies undoPatch, and returns the saved row (or any truthy value) on success, falsy if refused.
(function () {
  "use strict";
  const MIN_DAY = "1900-01-01", MAX_DAY = "9999-12-30";
  const WD = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const UNIT = {day:["day","days"],week:["week","weeks"],month:["month","months"],year:["year","years"]};
  const ctrlRE = /[\u0000-\u001f\u007f-\u009f]/, noteBadRE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
  const dummyId = "p-" + "0".repeat(24);
  let uid = 0;

  const model = () => window.AppState?.agenda || null;
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, cls, action) {
    const b = el("button", cls, text);
    b.type = "button";
    b.onclick = action;
    return b;
  }
  const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
  function dateOK(d) {
    const m = model();
    if (m) return m.dateOK(d);
    if (typeof d !== "string" || !/^\d{4}-\d\d-\d\d$/.test(d)) return false;
    const n = Date.parse(d + "T12:00:00Z");
    return isFinite(n) && new Date(n).toISOString().slice(0,10) === d;
  }
  const someday = () => model()?.SOMEDAY || "9999-12-31";
  function shift(d, n) {
    return new Date(Date.parse(d + "T12:00:00Z") + n * 86400000).toISOString().slice(0,10);
  }
  // A real (non-Someday) day n days after d, or "".
  function after(d, n) {
    if (!dateOK(d) || d === someday()) return "";
    const out = shift(d, n);
    return dateOK(out) && out !== someday() ? out : "";
  }
  function fmt(day, year) {
    return new Date(day + "T12:00:00Z").toLocaleDateString("en-US",
      {timeZone:"UTC", month:"short", day:"numeric", year:year ? "numeric" : undefined});
  }
  function plainDate(day, today) {
    return fmt(day, dateOK(today) && day.slice(0,4) !== today.slice(0,4));
  }
  function nextMonday(today) {
    const wd = new Date(today + "T12:00:00Z").getUTCDay();
    return after(today, 8 - (wd || 7));
  }
  const resolve = v => typeof v === "function" ? v() : v;

  function dayLabel(row, today) {
    const day = typeof row === "string" ? row : row?.day;
    const m = model();
    if (isObj(row) ? (m ? m.isSomeday(row) : row.day === someday() && row.kind !== "event") : day === someday())
      return "Someday";
    if (!dateOK(day)) return "";
    if (dateOK(today)) {
      if (day === today) return "Today";
      if (day === after(today, 1)) return "Tomorrow";
      if (day === after(today, -1)) return "Yesterday";
    }
    return plainDate(day, today);
  }

  // An editor spec from a rec or a spec, or null.
  function specOf(v) {
    if (!isObj(v)) return null;
    const m = model();
    if ("s" in v) return m ? m.repeatSpec(v) : null;
    if (!UNIT[v.unit]) return null;
    const every = v.every === undefined ? 1 : v.every;
    if (!Number.isInteger(every) || every < 1 || every > 999) return null;
    const out = {unit:v.unit, every};
    if (Array.isArray(v.days) && v.days.length) {
      if (v.unit !== "week" || !v.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) return null;
      out.days = [...new Set(v.days)].sort((a,b) => a - b);
    }
    if (v.after === true) out.after = true;
    if (v.until) { if (!dateOK(v.until)) return null; out.until = v.until; }
    return out;
  }
  function repeatLabel(v, today) {
    const s = specOf(v);
    if (!s) return "";
    const n = s.every, [one, many] = UNIT[s.unit];
    let text;
    if (s.unit === "week" && s.days) {
      const days = s.days.slice().sort((a,b) => (a + 6) % 7 - (b + 6) % 7);
      const list = days.length === 7 ? "day" : days.join() === "1,2,3,4,5" ? "weekday" : days.map(d => WD[d]).join(", ");
      text = n === 1 ? "Every " + list : "Every " + n + " weeks on " + (list === "day" ? "every day" : list === "weekday" ? "weekdays" : list);
    } else if (s.unit === "week" && n === 1 && "s" in v && dateOK(v.at)) {
      text = "Every " + WD[new Date(v.at + "T12:00:00Z").getUTCDay()];
    } else text = n === 1 ? "Every " + one : "Every " + n + " " + many;
    if (s.after) text += " after completion";
    if (s.until) text += " until " + plainDate(s.until, today);
    return text;
  }

  function badges(parent, row, today) {
    const m = model();
    if (!m || !isObj(row) || (typeof m.isLive === "function" ? !m.isLive(row) : row.removed)) return null;
    const event = row.kind === "event", wrap = el("span","pl-badges");
    function add(kind, text, state) {
      const b = el("span","pl-badge",text);
      b.dataset.kind = kind;
      if (state) b.dataset.state = state;
      wrap.append(b);
      return b;
    }
    const state = m.deadlineState(row, today);
    if (state) {
      const when = plainDate(row.deadline, today);
      add("deadline", state === "late" ? "Past deadline · " + when : state === "today" ? "Deadline today"
        : "Deadline " + (state === "soon" && row.deadline === after(today, 1) ? "tomorrow" : when), state);
    }
    if (!event && row.rec) {
      const label = repeatLabel(row.rec, today);
      if (label) add("repeat", label);
    }
    if (!event) {
      const p = m.steps.progress(row);
      if (p.total) add("steps", p.done + "/" + p.total + " steps", p.done === p.total ? "done" : "");
    }
    if (typeof row.note === "string" && row.note.trim()) add("note", "Note");
    if (m.skipped(row)) add("skipped", "Skipped");
    if (!wrap.childNodes.length) return null;
    parent.append(wrap);
    return wrap;
  }

  function note(parent, text) {
    const m = model();
    const parts = m && typeof text === "string" && text.trim() ? m.noteParts(text) : [];
    if (!parts.length) return null;
    const p = el("p","pl-note");
    for (const part of parts) {
      if (part.href) {
        const a = el("a","",part.text);
        a.href = part.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        p.append(a);
      } else p.append(document.createTextNode(part.text));
    }
    parent.append(p);
    return p;
  }

  // ---- form readers
  function shell(form, cls, labelText) {
    const wrap = el("div","fc-wide pl-field" + (cls ? " " + cls : ""));
    const error = el("small","fc-error pl-error");
    error.setAttribute("role","alert");
    return {wrap, error, label:labelText ? el("label","",labelText) : null};
  }
  function fail(error, input, text) {
    error.textContent = text;
    if (input) { input.setAttribute("aria-invalid","true"); input.focus(); }
    return text;
  }
  function ok(error, ...inputs) {
    error.textContent = "";
    for (const input of inputs) input?.setAttribute("aria-invalid","false");
  }
  function dateInput(value) {
    const input = el("input");
    input.type = "date";
    input.min = MIN_DAY;
    input.max = MAX_DAY;
    input.value = dateOK(value) && value !== someday() ? value : "";
    return input;
  }

  function noteField(form, value) {
    const m = model(), max = m?.NOTE_MAX || 2000;
    const {wrap, error, label} = shell(form, "pl-note-field", "Notes");
    const input = el("textarea");
    input.rows = 4;
    input.maxLength = max;
    input.value = typeof value === "string" ? value : "";
    input.placeholder = "Details, links (https://…)";
    label.append(input);
    wrap.append(label, error);
    form.append(wrap);
    function read() {
      const v = String(input.value).replace(/\r\n?/g,"\n").replace(/\t/g," ").trim();
      if (v.length > max) { fail(error, input, "Shorten the note to " + max + " characters (now " + v.length + ")."); return null; }
      if (noteBadRE.test(v)) { fail(error, input, "Remove the hidden control characters from the note."); return null; }
      ok(error, input);
      return v;
    }
    read.wrap = wrap;
    read.input = input;
    return read;
  }

  function deadlineField(form, value, opts = {}) {
    const {wrap, error, label} = shell(form, "pl-deadline", "Deadline");
    const input = dateInput(value), line = el("div","pl-line"), hint = el("small","pl-hint");
    input.setAttribute("aria-describedby", hint.id = "pl-dl-" + (++uid));
    hint.setAttribute("role","status");
    const clear = button("Clear","fc-link",() => { input.value = ""; update(); input.focus(); });
    clear.setAttribute("aria-label","Clear deadline");
    label.append(input);
    line.append(label, clear);
    wrap.append(line, hint, error);
    form.append(wrap);
    function update() {
      const day = resolve(opts.day), v = input.value;
      clear.hidden = !v;
      hint.textContent = v && dateOK(v) && dateOK(day) && day !== someday() && v < day
        ? "This deadline is before the planned date." : "";
    }
    input.oninput = input.onchange = update;
    update();
    function read() {
      const v = input.value;
      if (!v) { ok(error, input); return ""; }
      if (!dateOK(v) || v === someday() || v < MIN_DAY) {
        fail(error, input, "Choose a deadline from Jan 1, 1900 to Dec 30, 9999.");
        return null;
      }
      ok(error, input);
      return v;
    }
    read.wrap = wrap;
    read.input = input;
    read.update = update;
    return read;
  }

  function somedayField(form, on, inputs = []) {
    const wrap = el("div","fc-wide pl-field pl-someday"), label = el("label","pl-check");
    const box = el("input");
    box.type = "checkbox";
    box.checked = !!on;
    label.append(box, el("span","","Someday"));
    wrap.append(label, el("small","pl-hint","No date. It waits under Someday until you plan it."));
    form.append(wrap);
    const list = (Array.isArray(inputs) ? inputs : [inputs]).filter(Boolean);
    function apply() { for (const input of list) input.disabled = box.checked; }
    box.onchange = apply;
    apply();
    const read = () => !!box.checked;
    read.wrap = wrap;
    read.input = box;
    read.set = v => { box.checked = !!v; apply(); };
    return read;
  }

  function repeatField(form, recOrSpec, opts = {}) {
    const spec = specOf(recOrSpec) || null;
    const {wrap, error} = shell(form, "pl-repeat");
    const top = el("label","","Repeat"), unit = el("select");
    for (const [v, text] of [["","Doesn’t repeat"],["day","Daily"],["week","Weekly"],["month","Monthly"],["year","Yearly"]]) {
      const o = el("option","",text);
      o.value = v;
      unit.append(o);
    }
    unit.value = spec?.unit || "";
    top.append(unit);
    const detail = el("div","pl-repeat-detail");
    const everyLabel = el("label","pl-every","Every"), every = el("input"), unitWord = el("span","pl-unit");
    every.type = "number";
    every.min = "1";
    every.max = "999";
    every.step = "1";
    every.inputMode = "numeric";
    every.value = String(spec?.every || 1);
    everyLabel.append(every, unitWord);
    const daysWrap = el("div","pl-days"), dayButtons = [];
    daysWrap.setAttribute("role","group");
    daysWrap.setAttribute("aria-label","On these weekdays");
    for (const d of [1,2,3,4,5,6,0]) {
      const b = button(WD[d],"pl-day",() => { b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); update(); });
      b.setAttribute("aria-pressed", String(!!spec?.days?.includes(d)));
      b.setAttribute("aria-label", ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][d]);
      b.dataset.day = String(d);
      dayButtons.push(b);
      daysWrap.append(b);
    }
    const daysHint = el("small","pl-hint","No weekday chosen: it repeats on the task’s weekday.");
    const afterLabel = el("label","pl-check"), afterBox = el("input");
    afterBox.type = "checkbox";
    afterBox.checked = !!spec?.after;
    afterLabel.append(afterBox, el("span","","Count from when I finish it"));
    const untilLabel = el("label","","Ends on (optional)"), until = dateInput(spec?.until);
    untilLabel.append(until);
    const summary = el("small","pl-hint pl-summary");
    summary.setAttribute("role","status");
    detail.append(everyLabel, daysWrap, daysHint, afterLabel, untilLabel, summary);
    wrap.append(top, detail, error);
    form.append(wrap);
    const pickedDays = () => dayButtons.filter(b => b.getAttribute("aria-pressed") === "true").map(b => +b.dataset.day).sort((a,b) => a - b);
    function update() {
      const u = unit.value, n = Number(every.value);
      detail.hidden = !u;
      every.disabled = afterBox.disabled = until.disabled = !u;
      for (const b of dayButtons) b.disabled = !u || u !== "week";
      daysWrap.hidden = daysHint.hidden = u !== "week";
      if (UNIT[u]) unitWord.textContent = n === 1 ? UNIT[u][0] : UNIT[u][1];
      const s = u && {unit:u, every:Number.isInteger(n) ? n : 1, days:u === "week" ? pickedDays() : undefined,
        after:afterBox.checked || undefined, until:until.value || undefined};
      summary.textContent = s ? repeatLabel(s) : "";
    }
    unit.onchange = every.oninput = afterBox.onchange = until.onchange = update;
    update();
    const anchor = isObj(recOrSpec) && dateOK(recOrSpec.at) ? recOrSpec.at : "";
    const initialDay = resolve(opts.day);
    const initialSpec = spec ? JSON.stringify(spec) : "";
    function read() {
      const u = unit.value;
      if (!u) { ok(error, every, until); return null; }
      const n = Number(every.value);
      if (!Number.isInteger(n) || n < 1 || n > 999) { fail(error, every, "Repeat every 1 to 999 " + UNIT[u][1] + "."); return undefined; }
      const out = {unit:u, every:n}, days = u === "week" ? pickedDays() : [];
      if (days.length) out.days = days;
      if (afterBox.checked) {
        if (days.length) { fail(error, afterBox, "Choose weekdays or counting from when you finish, not both."); return undefined; }
        out.after = true;
      }
      const day = resolve(opts.day);
      if (day === someday()) { fail(error, unit, "A Someday task can’t repeat. Give it a date first."); return undefined; }
      if (until.value) {
        if (!dateOK(until.value) || until.value === someday()) { fail(error, until, "Choose an end date up to Dec 30, 9999."); return undefined; }
        out.until = until.value;
      }
      const unchanged = !!anchor && !!initialSpec && day === initialDay && JSON.stringify(out) === initialSpec;
      const checkDay = unchanged ? anchor : day;
      if (out.until && dateOK(checkDay) && out.until < checkDay) {
        fail(error, until, "Choose an end date on or after the task’s date.");
        return undefined;
      }
      const m = model();
      if (m && !m.rule(out, dateOK(checkDay) ? checkDay : out.until || "2000-01-01", dummyId)) {
        fail(error, unit, "Check the repeat settings.");
        return undefined;
      }
      ok(error, every, until, afterBox, unit);
      return out;
    }
    read.wrap = wrap;
    read.update = update;
    return read;
  }

  function scopeField(form) {
    const wrap = el("fieldset","fc-wide pl-field pl-scope"), name = "pl-scope-" + (++uid);
    wrap.append(el("legend","","Apply changes to"));
    const radios = [["all","All upcoming"],["one","This one only"]].map(([v, text], i) => {
      const label = el("label","pl-check"), r = el("input");
      r.type = "radio";
      r.name = name;
      r.value = v;
      r.checked = i === 0;
      label.append(r, el("span","",text));
      wrap.append(label);
      return r;
    });
    form.append(wrap);
    const read = () => radios[1].checked ? "one" : "all";
    read.wrap = wrap;
    return read;
  }

  function stepsField(form, row) {
    const m = model();
    const limit = m?.steps?.LIMIT || 40, max = m?.steps?.TEXT_MAX || 140;
    const original = m && isObj(row) ? m.steps.list(row) : [];
    const stored = isObj(row) && isObj(row.steps) ? Object.keys(row.steps).length : 0;
    let items = original.map(s => ({id:s.id, text:s.text, orig:s}));
    const deleted = new Set();
    const {wrap, error} = shell(form, "pl-steps-edit");
    const heading = el("strong","pl-caption","Checklist"), list = el("ol","pl-step-list");
    list.setAttribute("aria-label","Checklist steps");
    const line = el("div","pl-line"), addLabel = el("label","","Add a step"), addInput = el("input");
    addInput.maxLength = max;
    addInput.placeholder = "Next step";
    addLabel.append(addInput);
    const addButton = button("Add","fc-link",() => add());
    addButton.setAttribute("aria-label","Add step");
    line.append(addLabel, addButton);
    wrap.append(heading, list, line, error);
    form.append(wrap);
    const newCount = () => items.filter(i => !i.orig).length;
    const full = () => stored + newCount() >= limit;
    function clean(text) {
      const s = String(text).trim();
      return s && s.length <= max && !ctrlRE.test(s) ? s : "";
    }
    function draw(focus) {
      list.replaceChildren(...items.map((item, i) => {
        const li = el("li","pl-step-row"), input = el("input");
        input.value = item.text;
        input.maxLength = max;
        input.setAttribute("aria-label","Step " + (i + 1));
        input.oninput = () => { item.text = input.value; };
        item.input = input;
        const up = button("↑","pl-move",() => move(i, -1)), down = button("↓","pl-move",() => move(i, 1));
        up.disabled = i === 0;
        down.disabled = i === items.length - 1;
        up.setAttribute("aria-label","Move step " + (i + 1) + " up");
        down.setAttribute("aria-label","Move step " + (i + 1) + " down");
        const del = button("×","pl-move pl-del",() => {
          if (item.orig) deleted.add(item.id);
          items.splice(i, 1);
          draw(items[Math.min(i, items.length - 1)]?.id || "add");
        });
        del.setAttribute("aria-label","Delete step " + (i + 1));
        li.append(input, up, down, del);
        if (focus === item.id) input.focus();
        return li;
      }));
      addButton.disabled = full();
      addInput.disabled = full();
      addInput.placeholder = full() ? "This checklist is full (" + limit + " steps, deleted ones included)" : "Next step";
      if (focus === "add" && !addInput.disabled) addInput.focus();
    }
    function move(i, dir) {
      const j = i + dir;
      if (j < 0 || j >= items.length) return;
      [items[i], items[j]] = [items[j], items[i]];
      draw();
      // Keep focus on the same arrow of the moved step, or its text when that arrow is now disabled.
      const b = list.childNodes[j]?.childNodes?.[dir < 0 ? 1 : 2];
      (b && !b.disabled ? b : items[j].input)?.focus();
    }
    function add() {
      const text = clean(addInput.value);
      if (!addInput.value.trim()) { ok(error, addInput); addInput.focus(); return true; }
      if (!text) { fail(error, addInput, "Use 1 to " + max + " characters for a step, without control characters."); return false; }
      if (full()) { fail(error, addInput, "A checklist holds up to " + limit + " steps, deleted ones included."); return false; }
      items.push({id:m ? m.steps.newId() : "s" + Math.random().toString(16).slice(2, 10).padEnd(8,"0"), text, orig:null});
      addInput.value = "";
      ok(error, addInput);
      draw("add");
      return true;
    }
    addInput.onkeydown = e => {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); add(); }
    };
    draw();
    function read() {
      if (addInput.value.trim() && !add()) return null;
      for (const item of items) {
        const text = clean(item.text);
        if (!text) {
          fail(error, item.input, "Enter 1 to " + max + " characters for every step, or delete it.");
          return null;
        }
        item.text = text;
      }
      if (newCount() > 0 && stored + newCount() > limit) { fail(error, addInput, "A checklist holds up to " + limit + " steps, deleted ones included."); return null; }
      const out = {};
      const put = (id, k, v) => { (out[id] ||= {})[k] = v; };
      for (const id of deleted) put(id, "del", true);
      // Keep stored orders when the kept steps are still in order and new ones are only at the end.
      const firstNew = items.findIndex(i => !i.orig);
      const kept = items.filter(i => i.orig).map(i => i.orig.order);
      const inOrder = kept.every((o, i) => i === 0 || o > kept[i - 1]) &&
        (firstNew === -1 || items.slice(firstNew).every(i => !i.orig));
      const hi = kept.length ? Math.max(...kept) : -1;
      const keep = inOrder && hi + newCount() <= 1e9;
      let k = 0;
      items.forEach((item, i) => {
        const order = keep ? (item.orig ? item.orig.order : hi + (++k)) : i;
        if (item.orig) {
          if (item.text !== item.orig.text) put(item.id, "text", item.text);
          if (order !== item.orig.order) put(item.id, "order", order);
        } else {
          put(item.id, "text", item.text);
          put(item.id, "order", order);
        }
      });
      ok(error, addInput);
      return out;
    }
    read.wrap = wrap;
    return read;
  }

  // ---- the row tray
  function tray(row, today, opts = {}) {
    const m = model(), box = el("div","pl-tray");
    if (!m || !isObj(row)) return box;
    const write = typeof opts.write === "string" && /^[a-z][A-Za-z]*$/.test(opts.write) ? opts.write : "focusWrite";
    const save = typeof opts.save === "function" ? opts.save : () => false;
    const asked = Array.isArray(opts.actions) ? opts.actions : [];
    let current = row;
    const event = row.kind === "event";
    const fence = node => { node.dataset[write] = ""; return node; };
    const wasStar = r => !!(r.star || (r.focusOverflow && r.kind !== "event" && (!r.starDay || r.day <= r.starDay)));
    function commit(patch, label, undo) {
      const res = save(current, patch, label, undo);
      if (res && typeof res === "object" && typeof res.id === "string") current = res;
      return res;
    }

    const steps = event ? [] : m.steps.list(row);
    if (steps.length) {
      const list = el("ul","pl-steps");
      list.setAttribute("aria-label","Checklist for " + row.title);
      for (const step of steps) {
        const li = el("li","pl-step"), label = el("label","pl-check"), input = fence(el("input"));
        input.type = "checkbox";
        input.checked = step.on;
        li.dataset.on = String(step.on);
        input.onchange = () => {
          const live = m.steps.list(current).find(s => s.id === step.id);
          const on = live ? live.on : step.on;
          const res = commit({steps:{[step.id]:{on:!on}}}, (on ? "Unticked " : "Ticked ") + "“" + step.text + "”.",
            {steps:{[step.id]:{on}}});
          if (!res) { input.checked = on; return; }
          input.checked = !on;
          li.dataset.on = String(!on);
        };
        label.append(input, el("span","",step.text));
        li.append(label);
        list.append(li);
      }
      box.append(list);
    }

    const open = !row.done, real = dateOK(today) && today !== m.SOMEDAY;
    const undoMove = {day:row.day, end:row.end || "", star:wasStar(row)};
    const moves = [];
    function move(name, text, target, extra = {}, undoExtra = {}) {
      if (!target || target === row.day) return;
      moves.push([name, text, {day:target, ...extra}, {...undoMove, ...undoExtra}, target]);
    }
    for (const name of asked) {
      if (!open || !real) break;
      if (name === "today") move(name, "Today", today);
      else if (name === "tomorrow") move(name, "Tomorrow", after(today, 1), {star:false});
      else if (name === "nextWeek") move(name, "Next week", nextMonday(today), {star:false});
      else if (name === "someday" && !event && !m.isSomeday(row)) {
        const undo = {time:row.time || "", endTime:row.endTime || ""};
        if (row.rec) undo.rec = row.rec;
        move(name, "Someday", m.SOMEDAY, row.rec ? {star:false, rec:null} : {star:false}, undo);
      } else if (name === "skip" && !event && row.rec && !m.isSomeday(row))
        moves.push([name, "Skip this one", {done:today, skip:true, star:false}, {done:"", skip:false, star:wasStar(row)}, ""]);
    }
    if (moves.length) {
      const actions = el("div","pl-actions");
      actions.setAttribute("role","group");
      actions.setAttribute("aria-label","Plan " + row.title);
      for (const [name, text, patch, undo, target] of moves) {
        const where = target === m.SOMEDAY ? "Someday" : target ? dayLabel(target, today) : "";
        const message = name === "skip" ? "Skipped this one."
          : name === "someday" ? (row.rec ? "Moved to Someday. It will not repeat." : "Moved to Someday.")
          : "Moved to " + (name === "nextWeek" ? "next week (" + fmt(target) + ")" : where.toLowerCase()) + ".";
        const b = fence(button(text, "pl-action", () => commit(patch, message, undo)));
        b.dataset.action = name;
        if (target && target !== m.SOMEDAY && name !== "today" && name !== "tomorrow") b.title = fmt(target, true);
        b.setAttribute("aria-label", name === "skip" ? "Skip this occurrence of " + row.title
          : "Move " + row.title + " to " + (name === "nextWeek" ? "next week, " + fmt(target)
          : name === "someday" ? "Someday" : where.toLowerCase()));
        actions.append(b);
      }
      box.append(actions);
    }
    return box;
  }

  window.PlannerUI = {dayLabel, repeatLabel, badges, note, noteField, deadlineField, somedayField, repeatField,
    scopeField, stepsField, tray, MIN_DAY, MAX_DAY};
})();
