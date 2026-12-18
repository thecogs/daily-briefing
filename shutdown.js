// The evening shutdown, mounted by Focus (architecture spec sections 8 and 12.2).
//
//   Shutdown.mount({ host, state, journal, active, openSheet, sheet, warn, stored, notify, refresh, onEdit })
//     -> { paint(src, today, at), open() }
//
//   host       an element Focus creates (div.fc-shutdown) and places in its view; this module fills it
//   state      AppState (state.agenda, get, set)
//   journal    the shell hook (spec 8.3): day(), read(), canTick(), save(text, tick, expectedDay), onThisDay().
//              save returns "ok", "read-only", "unstored", "stale-day" or "invalid". Optional: without it the
//              sheet has no reflection part and the card only counts unfinished tasks.
//   active     () => true while the account the view was mounted for is still signed in
//   openSheet  Focus's openSheet(title, content, closeLabel); sheet is Focus's dialog
//   warn       Focus's warn(message): into the open sheet's alert line, else the status line. Returns false.
//   stored     Focus's stored(key, ok): ok is false when this tab may not write (points to "Use here")
//   notify     Focus's notify(message, undo?) (optional)
//   refresh    repaint Focus after a save; onEdit tells the shell (the desk) that the agenda changed
//
// paint(src, today, at): src is the agenda, today the Eastern day and at the Date.now() reading it came from.
// It draws a quiet "Evening shutdown" button and, from EVENING_START Eastern, a card when there are unfinished
// tasks to roll over or no reflection line yet. "Not today" hides the card for that Eastern day in this tab only
// (a variable here, never stored). open() opens the sheet; it works in a read-only tab, and only its two saving
// buttons carry data-focus-write (the reflection form is .fc-editor, which the shell fences too).
//
// Never innerHTML: every node is built with createElement and textContent.
(function () {
  "use strict";
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, cls, action, write = false) {
    const b = el("button", cls, text);
    b.type = "button";
    b.onclick = action;
    if (write) b.dataset.focusWrite = "";
    return b;
  }
  function dateLabel(day, opts = {}) {
    return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", Object.assign({
      timeZone:"UTC", day:"numeric", month:"short"
    }, opts));
  }
  function clock(time) {
    const h = Number(time.slice(0, 2));
    return (h % 12 || 12) + time.slice(2) + (h < 12 ? " AM" : " PM");
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  const easternClock = new Intl.DateTimeFormat("en-GB", {
    timeZone:"America/New_York", hourCycle:"h23", hour:"2-digit", minute:"2-digit"
  });
  // "HH:MM" on the Eastern clock for an instant; "" when it can't be read.
  function easternTime(at) {
    try {
      const t = easternClock.format(new Date(at));
      return /^\d\d:\d\d$/.test(t) ? t : "";
    } catch (e) { return ""; }
  }
  const BAD_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

  function mount({host, state, journal, active, openSheet, sheet, warn, stored, notify, refresh, onEdit}) {
    const model = state.agenda;
    const isActive = typeof active === "function" ? active : () => true;
    const tell = typeof notify === "function" ? notify : () => {};
    const repaint = () => { if (typeof refresh === "function") refresh(); };
    const edited = () => { if (typeof onEdit === "function") onEdit(); };
    const MAX = state.journal?.MAX || 280;
    let dismissed = "", last = null;

    const launch = button("Evening shutdown", "sd-open", () => openFrom(launch));
    launch.setAttribute("aria-haspopup", "dialog");
    const card = el("section", "fc-card sd-card");
    card.setAttribute("aria-labelledby", "sd-card-title");
    card.hidden = true;
    host.replaceChildren(card, launch);

    function journalLine() {
      try { return journal ? state.journal?.clean(journal.read()) || null : null; } catch (e) { return null; }
    }
    function evening(at) {
      const time = easternTime(at);
      const start = model.EVENING_START || "17:00";
      return !!time && (model.periodAt ? model.periodAt(time) === "evening" : time >= start);
    }

    function paint(src, today, at) {
      last = {src, today, at};
      if (!model.dateOK(today) || !evening(at) || dismissed === today) {
        card.hidden = true;
        card.replaceChildren();
        return;
      }
      const unfinished = model.rollover(src, today).length, line = journal ? !!journalLine() : true;
      if (!unfinished && line) {
        card.hidden = true;
        card.replaceChildren();
        return;
      }
      const title = el("h2", "", "Evening shutdown");
      title.id = "sd-card-title";
      const parts = [];
      if (unfinished) parts.push(plural(unfinished, "task", "tasks") + " still open today");
      if (!line) parts.push("no line for today yet");
      const summary = parts.join(" · ");
      const start = button("Start shutdown", "fc-primary", () => openFrom(start));
      const later = button("Not today", "fc-link", () => {
        dismissed = today;
        if (last) paint(last.src, last.today, last.at);
        launch.focus({preventScroll:true});
      });
      const actions = el("div", "sd-actions");
      actions.append(start, later);
      card.replaceChildren(title, el("p", "sd-summary", summary[0].toUpperCase() + summary.slice(1) + "."), actions);
      card.hidden = false;
    }
    function openFrom(trigger) {
      open();
      if (sheet && typeof sheet.addEventListener === "function") {
        sheet.addEventListener("close", () => {
          (trigger.isConnected === false ? launch : trigger).focus?.({preventScroll:true});
        }, {once:true});
      }
    }

    // ---- the sheet
    function open() {
      const at = Date.now(), today = model.eastern(at);
      const body = el("div", "sd-sheet");
      const tasks = el("section", "sd-part sd-tasks");
      tasks.setAttribute("aria-labelledby", "sd-tasks-title");
      body.append(tasks);
      renderTasks(tasks, today);
      if (journal) body.append(reflection(today));
      const past = onThisDay();
      if (past) body.append(past);
      openSheet("Evening shutdown", body, "Close");
      body.querySelector?.("input")?.focus?.();
    }

    function renderTasks(section, today, message, undo) {
      const heading = el("h3", "", "Unfinished today");
      heading.id = "sd-tasks-title";
      section.replaceChildren(heading);
      const edits = model.rollover(state.get("agenda"), today);
      if (message) {
        const done = el("p", "sd-done", message);
        done.setAttribute("role", "status");
        if (undo) done.append(button("Undo", "fc-link", undo, true));
        section.append(done);
      }
      if (!edits.length) {
        section.append(el("p", "fc-empty", "Nothing left to move. Today is clear."));
        return;
      }
      const list = el("ul", "sd-list");
      const picks = [];
      for (const edit of edits) {
        const row = edit.expected;
        const item = el("li", "sd-pick");
        const label = el("label");
        const box = el("input");
        box.type = "checkbox";
        box.checked = true;
        box.value = edit.id;
        box.onchange = count;
        const text = el("span", "sd-what");
        text.append(el("span", "sd-name", row.title));
        const detail = [];
        if (row.last < today) detail.push("Overdue since " + dateLabel(row.last, {year:row.last.slice(0,4) !== today.slice(0,4) ? "numeric" : undefined}));
        else detail.push("Today");
        if (row.time) detail.push(clock(row.time));
        if (row.star || (row.focusOverflow && row.kind !== "event" && (!row.starDay || row.day <= row.starDay))) detail.push("Starred");
        text.append(el("small", "", detail.join(" · ")));
        label.append(box, text);
        item.append(label);
        list.append(item);
        picks.push({box, edit});
      }
      const go = button("", "fc-primary sd-move", () => move(section, today, picks), true);
      function count() {
        const n = picks.filter(p => p.box.checked).length;
        go.textContent = "Move " + n + " to tomorrow";
        go.disabled = !n;
      }
      count();
      const hint = el("p", "sd-hint", "Moved tasks lose their star, so tomorrow starts fresh.");
      section.append(list, hint, go);
    }

    function applyChunks(src, edits, now) {
      const cap = model.BATCH_MAX || 200;
      let cur = src;
      for (let i = 0; i < edits.length; i += cap) {
        cur = model.batch(cur, edits.slice(i, i + cap), now);
        if (!cur) return null;
      }
      return cur;
    }

    function move(section, today, picks) {
      if (!isActive()) return warn("Reopen the app to continue.");
      const now = Date.now();
      if (model.eastern(now) !== today) {
        renderTasks(section, model.eastern(now));
        return warn("It’s a new day. Check the list and try again.");
      }
      const chosen = picks.filter(p => p.box.checked).map(p => p.edit);
      if (!chosen.length) return warn("Tick at least one task to move.");
      const next = applyChunks(state.get("agenda"), chosen, now);
      if (!next) {
        renderTasks(section, today);
        return warn("Some of these tasks changed. Check the list and try again.");
      }
      if (!stored("agenda", state.set("agenda", next) !== undefined)) return false;
      edited();
      repaint();
      const n = chosen.length, message = "Moved " + plural(n, "task", "tasks") + " to tomorrow.";
      let used = false;
      const undo = () => {
        if (used) return;
        if (!isActive()) return warn("Reopen the app to continue.");
        const back = applyChunks(state.get("agenda"), model.rolloverUndo(chosen, next), Date.now());
        if (!back) {
          used = true;
          renderTasks(section, model.eastern(Date.now()));
          return warn("These tasks changed after the move, so it can’t be undone.");
        }
        if (!stored("agenda", state.set("agenda", back) !== undefined)) return false;
        used = true;
        edited();
        repaint();
        renderTasks(section, model.eastern(Date.now()), "Move undone.");
        tell("Move undone.");
      };
      renderTasks(section, today, message, undo);
      tell(message, undo);
      section.querySelector?.("button")?.focus?.({preventScroll:true});
      return true;
    }

    function reflection(today) {
      const part = el("section", "sd-part sd-reflect");
      part.setAttribute("aria-labelledby", "sd-reflect-title");
      const heading = el("h3", "", "One line about today");
      heading.id = "sd-reflect-title";
      part.append(heading);
      const day = safe(() => journal.day(), "");
      const form = el("form", "fc-editor sd-form");
      const label = el("label", "fc-wide", "Reflection");
      const input = el("input");
      input.type = "text";
      input.name = "line";
      input.maxLength = MAX;
      input.autocomplete = "off";
      input.placeholder = "What stood out today?";
      const saved = journalLine();
      input.value = saved?.text || "";
      label.append(input);
      form.append(label);
      if (model.dateOK(day) && day !== today) {
        form.append(el("small", "fc-wide sd-under", "Saves under " + dateLabel(day, {month:"long", weekday:"long"}) + ", this device’s date."));
      }
      let tick = null;
      if (safe(() => journal.canTick(), false)) {
        const wrap = el("label", "fc-wide sd-tick");
        tick = el("input");
        tick.type = "checkbox";
        tick.name = "tick";
        tick.checked = false;
        wrap.append(tick, el("span", "", "Mark Journal done"));
        form.append(wrap);
      }
      const status = el("p", "fc-wide sd-saved");
      status.setAttribute("role", "status");
      const submit = button(saved ? "Save" : "Save line", "fc-wide fc-primary", null, true);
      submit.type = "submit";
      form.append(status, submit);
      form.onsubmit = e => {
        e.preventDefault();
        status.textContent = "";
        if (!isActive()) return warn("Reopen the app to continue.");
        const text = input.value.trim();
        const had = !!journalLine();
        if (!text && !had) return warn("Write a line first.");
        if (text.length > MAX) return warn("Shorten the line to " + MAX + " characters.");
        if (BAD_LINE.test(text)) return warn("Keep the line to plain text on one line.");
        const nowDay = safe(() => journal.day(), "");
        if (model.dateOK(day) && nowDay && nowDay !== day) {
          return warn("Midnight passed — this sheet opened for " + dateLabel(day) + ". Close and reopen Evening shutdown to save for today.");
        }
        const ticked = !!(tick && tick.checked && text);
        const result = safe(() => journal.save(text, ticked, day), "invalid");
        if (result === "stale-day") {
          return warn("Midnight passed — this sheet opened for " + dateLabel(day) + ". Close and reopen Evening shutdown to save for today.");
        }
        if (result === "read-only") return warn("This tab is read-only. Choose Use here, then save again.");
        if (result === "unstored") return warn("Couldn’t save the line in this tab. Choose Use here, then save again.");
        if (result !== "ok") return warn("That line can’t be saved. Use plain text, up to " + MAX + " characters.");
        input.value = text;
        if (tick && ticked) tick.parentNode?.remove?.();
        if (ticked) tick = null;
        submit.textContent = text ? "Save" : "Save line";
        status.textContent = text ? (ticked ? "Saved. Journal is done for today." : "Saved.") : "Line removed.";
        repaint();
        return true;
      };
      part.append(form);
      return part;
    }

    function onThisDay() {
      const lines = safe(() => journal ? journal.onThisDay() : [], []);
      if (!Array.isArray(lines)) return null;
      const valid = lines.filter(x => x && model.dateOK(x.day) && typeof x.text === "string" && x.text.trim());
      if (!valid.length) return null;
      const part = el("section", "sd-part sd-otd");
      part.setAttribute("aria-labelledby", "sd-otd-title");
      const heading = el("h3", "", "On this day");
      heading.id = "sd-otd-title";
      const list = el("ul", "sd-lines");
      for (const x of valid.slice(0, 5)) {
        const item = el("li");
        const when = el("time", "", x.day.slice(0, 4));
        when.setAttribute("datetime", x.day);
        item.append(when, el("span", "", x.text));
        list.append(item);
      }
      part.append(heading, list);
      return part;
    }
    function safe(fn, fallback) { try { return fn(); } catch (e) { return fallback; } }

    return {host, paint, open};
  }
  window.Shutdown = { mount, easternTime };
})();
