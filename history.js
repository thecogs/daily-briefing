/*
 * History is read-only. countDay owns schedule rules, including old plans.
 *
 * window.BriefHistory = { render, chart, onThisDay } (render's data: store, todayKey, countDay, habitMeta,
 * recordedDay, and two optional callbacks):
 *   journal(key)  that day's reflection line, { text, t } | null: AppState.journal.clean(store[key]?._journal).
 *                 A plain string is accepted too. Each #entry-<key> shows it in one p.bh-journal.
 *   paused(key)   true when the streak is paused that day. The Month calendar marks the day and says
 *                 "streak paused" in its label.
 * onThisDay(store, today, clean) -> [{ day, text }]: lines saved on today's month and day in earlier years, most
 * recent first, at most 5 (Feb 29 matches only Feb 29). Pure; never throws. Week and Month show them above the
 * list in section.bh-onthisday.
 */
(() => {
  "use strict";

  // Treat dates as civil days throughout. UTC arithmetic avoids changing a day
  // across a daylight-saving transition. The shell provides the local today.
  const date = key => new Date(key + "T00:00:00Z");
  const keyOf = d => d.toISOString().slice(0, 10);
  const label = (key, options) => date(key).toLocaleDateString(undefined, {timeZone:"UTC", ...options});
  const longDay = key => label(key, {weekday:"long", month:"long", day:"numeric"});
  const shortDay = key => label(key, {month:"short", day:"numeric"});
  const monthStart = key => key.slice(0, 8) + "01";
  function shift(key, amount) {
    const d = date(key);
    d.setUTCDate(d.getUTCDate() + amount);
    return keyOf(d);
  }
  function nextMonth(key, step) {
    const d = date(monthStart(key));
    d.setUTCMonth(d.getUTCMonth() + step);
    const last = new Date(d);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    d.setUTCDate(Math.min(date(key).getUTCDate(), last.getUTCDate()));
    return keyOf(d);
  }

  function period({store, recordedDay, countDay}, today, start, end, byHabit = true) {
    const days = [], habits = new Map();
    let done = 0, total = 0, recorded = 0;
    for (let key = start; key <= end; key = shift(key, 1)) {
      const state = key <= today && recordedDay(key) && store[key];
      const counts = state ? countDay(key, state) : null;
      if (counts) {
        recorded++;
        done += counts.done;
        total += counts.total;
        if (byHabit) counts.plan.forEach(id => {
          if (!habits.has(id)) habits.set(id, {id, done:0, total:0, days:new Map()});
          const habit = habits.get(id);
          habit.total++;
          if (state[id]) habit.done++;
          habit.days.set(key, !!state[id]);
        });
      }
      days.push({key, counts});
    }
    return {days, habits, done, total, recorded};
  }
  // A line as text: the journal callback's { text } (or a plain string), trimmed; "" when there is none.
  function lineText(v) {
    try {
      const text = typeof v === "string" ? v : v && typeof v === "object" && typeof v.text === "string" ? v.text : "";
      return text.trim();
    } catch (e) { return ""; }
  }
  const realDay = key => typeof key === "string" && /^\d{4}-\d{2}-\d{2}$/.test(key) &&
    !isNaN(date(key)) && keyOf(date(key)) === key;
  const ON_THIS_DAY = 5;
  // The same month and day in earlier years, most recent first, at most ON_THIS_DAY, each with lineOf(key).
  function sameDay(store, today, lineOf) {
    try {
      if (!realDay(today) || !store || typeof store !== "object") return [];
      const md = today.slice(4), out = [];
      for (const key of Object.keys(store)) {
        if (key.slice(4) !== md || key >= today || key === "1970-01-01" || !realDay(key)) continue;
        let text = "";
        try { text = lineText(lineOf(key)); } catch (e) { text = ""; }
        if (text) out.push({day:key, text});
      }
      return out.sort((a, b) => a.day < b.day ? 1 : -1).slice(0, ON_THIS_DAY);
    } catch (e) { return []; }
  }
  function onThisDay(store, today, clean) {
    if (typeof clean !== "function") return [];
    return sameDay(store, today, key => {
      const day = store[key];
      return day && typeof day === "object" ? clean(day._journal) : null;
    });
  }
  // Optional callbacks from the shell; a failing one reads as nothing.
  function ask(fn, key) {
    try { return typeof fn === "function" ? fn(key) : undefined; } catch (e) { return undefined; }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {shift, nextMonth, period, onThisDay};
    return;
  }

  function add(parent, tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  }
  function button(parent, title, text, onClick) {
    const el = add(parent, "button", "", text);
    el.type = "button";
    el.setAttribute("aria-label", title);
    el.title = title;
    el.onclick = onClick;
    return el;
  }
  function ring(el, counts, number) {
    const ring = add(el, "span", "week-ring", number);
    if (!counts) ring.classList.add("bh-gap");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 44 44");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<circle cx="22" cy="22" r="19"/><circle cx="22" cy="22" r="19" pathLength="100"/>';
    if (counts && counts.done && counts.total) {
      svg.lastElementChild.setAttribute("stroke-dasharray", (100 * counts.done / counts.total) + " 100");
      if (counts.done === counts.total) ring.classList.add("bh-full");
    } else svg.lastElementChild.style.display = "none";
    ring.append(svg);
  }

  function calendar(panel, data, today, selected, select) {
    const start = monthStart(selected);
    const end = shift(nextMonth(start, 1), -1);
    const month = period(data, today, start, end, false);
    const nav = add(panel, "div", "bh-nav");
    const title = label(start, {month:"long", year:"numeric"});
    add(nav, "h3", "", title).setAttribute("aria-live", "polite");
    const controls = add(nav, "div", "bh-controls");
    button(controls, "Previous month", "‹", () => select(nextMonth(selected, -1), 0)).disabled = start === "0001-01-01";
    button(controls, "Today", "Today", () => select(today));
    button(controls, "Next month", "›", () => select(nextMonth(selected, 1), 2)).disabled = start === monthStart(today);
    const grid = add(panel, "div", "bh-grid");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", title + ". Use arrow keys to change dates.");
    const sunday = shift(start, -date(start).getUTCDay());
    for (let i = 0; i < 7; i++) {
      add(grid, "span", "", label(shift(sunday, i), {weekday:"short"})).setAttribute("aria-hidden", "true");
    }
    let pausedDays = 0;
    month.days.forEach(({key, counts}, i) => {
      const future = key > today;
      const status = future ? "Upcoming" : !counts ? "No record" :
        !counts.total ? "Nothing scheduled" : counts.done + " of " + counts.total + " completed";
      const paused = ask(data.paused, key) === true;
      const b = button(grid, longDay(key) + ", " + status + (paused ? ", streak paused" : ""), "", () => select(key));
      if (!i) b.style.gridColumnStart = String(date(key).getUTCDay() + 1);
      if (key === today) b.setAttribute("aria-current", "date");
      b.setAttribute("aria-controls", "historyList");
      b.setAttribute("aria-pressed", String(selected === key));
      b.disabled = future;
      b.tabIndex = selected === key ? 0 : -1;
      ring(b, counts, i + 1);
      if (paused) {
        pausedDays++;
        b.classList.add("bh-paused");
        add(b, "span", "bh-pause-mark").setAttribute("aria-hidden", "true");
      }
    });
    grid.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const step = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7}[event.key];
      let target;
      if (step) target = shift(selected, step);
      else if (event.key === "Home") target = start;
      else if (event.key === "End") target = end;
      else if (event.key === "PageDown" || event.key === "PageUp") target = nextMonth(selected, event.key === "PageDown" ? 1 : -1);
      else return;
      event.preventDefault();
      if (target >= "0001-01-01") select(target);
    };
    const summary = add(panel, "div", "bh-summary");
    if (!month.recorded) add(summary, "span", "", "No records this month.");
    else {
      add(summary, "span", "", month.total ? month.done + " of " + month.total + " scheduled habits completed" : "No scheduled habits");
      add(summary, "span", "", month.recorded + (month.recorded === 1 ? " day recorded" : " days recorded"));
    }
    if (pausedDays) add(summary, "span", "bh-paused-count", pausedDays + (pausedDays === 1 ? " day" : " days") + " with the streak paused");
  }

  function dayDetail(list, data, selected) {
    const entry = document.getElementById("entry-" + selected);
    if (!entry || !data.recordedDay(selected)) {
      const empty = add(list, "div", "bh-empty");
      add(empty, "h3", "", longDay(selected));
      add(empty, "p", "bh-note", "Nothing recorded on this day.");
      return;
    }
    const state = data.store[selected];
    const open = data.countDay(selected, state).plan.filter(id => !state[id]);
    if (!open.length) return;
    const more = add(entry, "details", "bh-open-list");
    add(more, "summary", "", open.length + (open.length === 1 ? " open habit" : " open habits"));
    const names = add(more, "ul");
    open.forEach(id => add(names, "li", "", data.habitMeta(id).label));
  }

  function trends(panel, data, today) {
    const start = shift(today, -27);
    const month = period(data, today, start, today);
    const head = add(panel, "div", "week-title");
    add(head, "strong", "", "Last 28 days");
    add(head, "span", "", shortDay(start) + " – " + shortDay(today));
    if (!month.total) {
      add(panel, "p", "bh-note", "No scheduled habits recorded in this period.");
      return;
    }
    const weekly = add(panel, "div", "bh-weeks");
    for (let i = 0; i < 28; i += 7) {
      const days = month.days.slice(i, i + 7);
      const sum = field => days.reduce((total, d) => total + (d.counts?.[field] || 0), 0);
      const done = sum("done"), total = sum("total");
      const block = add(weekly, "div");
      add(block, "span", "", shortDay(days[0].key));
      const rounded = total && Math.round(done / total * 100);
      const percent = !rounded && done ? "<1%" : rounded === 100 && done < total ? ">99%" : rounded + "%";
      ring(block, total ? {done, total} : null, total ? percent : "–");
      const gap = days.some(d => d.counts) ? "No plan" : "No record";
      add(block, "span", "", total ? done + " of " + total : gap);
      block.setAttribute("role", "img");
      block.setAttribute("aria-label", "Week of " + shortDay(days[0].key) + ", " +
        (total ? done + " of " + total + " scheduled habits completed" : gap));
    }
    add(panel, "p", "bh-note", "Weeks start " + label(start, {weekday:"long"}) + ". Only scheduled habits on recorded days count.");
    const key = add(panel, "div", "bh-key");
    add(key, "span", "bh-done", "Done");
    add(key, "span", "bh-open", "Open");
    add(key, "span", "bh-skip", "No plan or record");
    const labels = month.days.map(day => shortDay(day.key));
    for (const h of month.habits.values()) {
      const row = add(panel, "div", "bh-row");
      const name = data.habitMeta(h.id).label;
      add(row, "span", "bh-name", name);
      const strip = add(row, "div", "bh-strip");
      const description = [];
      month.days.forEach(({key}, index) => {
        const done = h.days.get(key);
        const title = labels[index] + ", " + (done == null ? "no plan or record" : done ? "done" : "open");
        if (done != null) description.push(title);
        add(strip, "span", done == null ? "bh-skip" : done ? "bh-done" : "bh-open").title = title;
      });
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", description.join(". "));
      add(row, "span", "bh-total", h.done + " of " + h.total);
    }
  }

  // One p.bh-journal per #entry-<key>, right after the day's heading, from data.journal(key).
  function journalLines(list, data) {
    for (const entry of list.children) {
      entry.querySelector(":scope > .bh-journal")?.remove();
      const key = typeof entry.id === "string" && entry.id.startsWith("entry-") ? entry.id.slice(6) : "";
      if (!realDay(key)) continue;
      const text = lineText(ask(data.journal, key));
      if (!text) continue;
      const line = document.createElement("p");
      line.className = "bh-journal";
      line.textContent = text;
      const head = entry.querySelector(":scope > .hist-day-head");
      if (head) head.after(line); else entry.prepend(line);
    }
  }
  // section.bh-onthisday, just above the list, read through the shell's journal callback. Hidden unless the
  // mode is Week or Month and there is a line to show.
  function onThisDaySection(list, data, today) {
    document.getElementById("historyOnThisDay")?.remove();
    if (typeof data.journal !== "function") return null;
    const lines = sameDay(data.store, today, key => ask(data.journal, key));
    if (!lines.length) return null;
    const section = document.createElement("section");
    section.id = "historyOnThisDay";
    section.className = "bh-onthisday";
    section.setAttribute("aria-labelledby", "historyOnThisDayTitle");
    const title = add(section, "h3", "", "On this day");
    title.id = "historyOnThisDayTitle";
    const items = add(section, "ul");
    for (const {day, text} of lines) {
      const li = add(items, "li");
      add(li, "span", "bh-otd-year", label(day, {year:"numeric"}));
      add(li, "span", "bh-otd-text", text);
    }
    list.before(section);
    return section;
  }
  let mode = "Week", selected, lastToday, jumpToDay = false;

  function chart(el, days, focused, navigate) {
    const bars = Array.from(el.children);
    const strip = add(el, "div", "bh-bars");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "Last 14 days. Use arrow keys to choose a date, then open History.");
    const preview = add(el, "div", "bh-preview");
    preview.setAttribute("aria-hidden", "true");
    const caption = add(preview, "span");
    const value = add(preview, "span");
    const today = days[days.length - 1].key;
    const focusKey = days.some(day => day.key === focused) ? focused : today;
    function inspect(b) {
      caption.textContent = b ? b.dataset.label : shortDay(days[0].key) + " – " + shortDay(today);
      value.textContent = b ? b.dataset.count : "Choose a day";
    }
    days.forEach(({key, counts}, i) => {
      const count = !counts ? "No record" : !counts.total ? "No plan" : counts.done + " of " + counts.total + " done";
      const b = button(strip, longDay(key) + ", " + count + ". Open in History", "", () => {
        selected = key;
        mode = "Month";
        jumpToDay = true;
        navigate();
      });
      b.removeAttribute("title");
      b.dataset.date = key;
      b.dataset.label = label(key, {weekday:"short", month:"short", day:"numeric"});
      b.dataset.count = count;
      if (key === today) b.setAttribute("aria-current", "date");
      b.tabIndex = key === focusKey ? 0 : -1;
      b.onmouseenter = () => inspect(b);
      b.onmouseleave = () => inspect(strip.contains(document.activeElement) ? document.activeElement : null);
      b.onfocus = () => {
        for (const other of strip.children) other.tabIndex = other === b ? 0 : -1;
        inspect(b);
      };
      b.onblur = () => inspect(null);
      const bar = bars[i];
      bar.removeAttribute("title");
      bar.style.setProperty("--bh-rate", (counts?.total ? 100 * counts.done / counts.total : 0) + "%");
      if (!counts) bar.classList.add("bh-unrecorded");
      b.append(bar);
      add(b, "span", "", String(date(key).getUTCDate()));
    });
    strip.onkeydown = event => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const index = Array.from(strip.children).indexOf(event.target);
      const step = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7, Home:-index, End:days.length - 1 - index}[event.key];
      if (typeof step !== "number") return;
      event.preventDefault();
      strip.children[index + step]?.focus();
    };
    el.classList.add("bh-ready");
    inspect(null);
    if (focused) strip.querySelector('[tabindex="0"]')?.focus({preventScroll:true});
  }
  function render(data) {
    const week = document.getElementById("historyWeek");
    const list = document.getElementById("historyList");
    const header = document.querySelector("#view-history > header");
    if (!week || !list || !header) return;
    const today = data.todayKey();
    if (!selected || selected === lastToday || selected > today) selected = today;
    lastToday = today;
    let picker = header.querySelector(".bh-picker");
    let panel = document.getElementById("historyPeriod");
    if (!picker) {
      picker = add(header, "div", "bh-picker");
      picker.setAttribute("role", "group");
      picker.setAttribute("aria-label", "History view");
      panel = document.createElement("section");
      panel.id = "historyPeriod";
      week.after(panel);
    }
    const active = document.activeElement;
    const focusDay = panel.contains(active) && active.closest(".bh-grid");
    const control = [...panel.querySelectorAll(".bh-controls button")].indexOf(active);
    if (!picker.childElementCount) {
      for (const name of ["Week", "Month", "Trends"]) button(picker, name, name);
      if (window.BriefRun?.history) button(picker,"Running history","Runs");
    }
    journalLines(list, data);
    const memories = onThisDaySection(list, data, today);
    const draw = () => {
      for (const b of picker.children) {
        b.setAttribute("aria-pressed", String(b.textContent === mode));
        b.onclick = () => { mode = b.textContent; draw(); };
      }
      header.parentElement.dataset.period=mode;
      week.hidden = mode !== "Week";
      panel.hidden = mode === "Week";
      panel.replaceChildren();
      list.hidden = mode === "Trends" || mode === "Runs";
      if (memories) memories.hidden = list.hidden;
      list.querySelector(".bh-empty")?.remove();
      list.querySelector(".bh-open-list")?.remove();
      for (const entry of list.children) entry.hidden = mode === "Month" && entry.id !== "entry-" + selected;
      if (mode === "Trends") trends(panel, data, today);
      if (mode === "Runs") window.BriefRun.history(panel,data.store,today,shift);
      if (mode !== "Month") return;
      calendar(panel, data, today, selected, (target, navIndex) => {
        selected = target > today ? today : target;
        draw();
        restoreFocus(navIndex);
      });
      dayDetail(list, data, selected);
    };
    function restoreFocus(navIndex) {
      const b = panel.querySelectorAll(".bh-controls button")[navIndex];
      const target = b && !b.disabled ? b : panel.querySelector('[aria-pressed="true"]');
      target?.focus({preventScroll:true});
      if (target?.matches(":focus-visible")) target.scrollIntoView({block:"nearest"});
    }
    draw();
    if (focusDay || control >= 0) restoreFocus(control);
    if (jumpToDay) {
      jumpToDay = false;
      requestAnimationFrame(() => {
        if (mode !== "Month" || !list.getClientRects().length) return;
        const detail = list.querySelector(":scope > :not([hidden])");
        if (!detail) return;
        detail.tabIndex = -1;
        detail.focus({preventScroll:true});
        detail.scrollIntoView({block:"nearest"});
      });
    }
  }
  window.BriefHistory = {render, chart, onThisDay};
})();
