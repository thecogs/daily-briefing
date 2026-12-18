/*
 * weekreview.js: the data for a one-page weekly review. Model only: no DOM, no storage, no clock reads, no
 * network. Plain script; load it after state.js (it reads window.AppState.agenda when build() runs).
 * Tested by tests/weekreview.test.mjs.
 *
 * window.WeekReview.build(agendaSrc, today, opts) -> review object, or null when today is not a valid
 *   "YYYY-MM-DD" day (pass AppState.agenda.eastern()) or the agenda model is missing. Never throws.
 *   agendaSrc   the stored AppState "agenda" value (validated here through agenda.merge, so anything goes).
 *   opts.weekStart  0 (Sunday) .. 6 (Saturday); default 1 (Monday).
 *   opts.days       optional { "YYYY-MM-DD": { done, planned } } habit counts the caller reads from the day store.
 *
 * Weeks (whole UTC days, so DST never moves a day):
 *   current  the 7-day week containing today.
 *   next     the week after current.
 *   last     the reviewed week: the most recently completed full week, except on the last day of the current
 *            week (Sunday with a Monday start), when it is the current week itself (wrapUp: true). So a Sunday
 *            evening review and a Monday morning review both look back at the same Monday..Sunday.
 *   ahead    the range looked forward over: today through the end of next week; on the wrap-up day, tomorrow
 *            through the end of next week (that is, all of next week).
 *
 * Result:
 *   { today, weekStart, wrapUp, current: {from,to}, next: {from,to}, last: {from,to},
 *     completed: { from, to, tasks, events, skipped, days: [Day x7] },
 *     ahead:     { from, to, tasks, events, deadlines, days: [Day ...] },
 *     openLoops: [Loop], loopCounts: { overdue, deadline, missed, starred, untagged },
 *     someday:   { total, rows: [Row] },
 *     stats, habits }
 *   Day = { date, dow (0 Sunday..6), week: "last"|"current"|"next", today: bool, tasks: [Row], events: [Row], count,
 *           skipped: [Row], deadlines: [Row] }
 *     count is tasks + events only; skipped is filled only in completed, deadlines only in ahead.
 *   Row = a copy of the agenda row ({ id, ...fields, last } as from agenda.between), plus startsBefore / endsAfter
 *     when its span runs past the section's range. Each item appears once per section: on its first day inside the
 *     range. Rows can be handed back to agenda.edit() as `expected` (extra keys are ignored).
 *   completed.days: tasks whose done date falls in the reviewed week (on that done day, oldest completion first),
 *     and events that overlap it (all-day first, then by start time). tasks/events are the totals.
 *     A skipped occurrence (agenda.skipped(row): closed with skip: true) is not a completion: it is left out of
 *     tasks, the totals and every stat, and listed apart in its done day's `skipped` (same order) so the page can
 *     show it labelled "Skipped". completed.skipped is their count.
 *   ahead.days: open tasks and events overlapping the ahead range. Tasks: starred first, then period, then timed
 *     by start time, then day, id; events: all-day first, then start time. Done tasks and overdue tasks
 *     (last day before today) are not ahead: overdue ones are open loops. Open Someday tasks (day "9999-12-31")
 *     are never ahead tasks.
 *     Day.deadlines: open tasks whose deadline is that day (agenda.deadlinesBetween over the ahead range, so a
 *     Someday task with a deadline is included: the deadline is real even when the plan is not), by title, id.
 *     They are markers beside the plan: they are not in tasks or count. ahead.deadlines is their total.
 *   Loop = Row + { reason, reasons, daysOverdue }. Open tasks only (never events or done tasks), each once, under
 *     its most important reason; reasons lists every reason that applies, in REASONS order:
 *       overdue   its last day is before today (daysOverdue = whole days since its last day; else 0)
 *       deadline  its deadline is before today (agenda.deadlineState(row, today) === "late")
 *       missed    its span overlaps the reviewed week and it is not done
 *       starred   it holds a star: only open tasks planned on or before today do, after agenda.focus()'s
 *                 three-star cap. Any other star (a future or completed task, an event) reads as false, with
 *                 focusOverflow set so edit() still accepts the row as `expected`. This holds for every Row.
 *       untagged  it has no tags, some live item has tags, and its first day is no later than ahead.to
 *     Open Someday tasks are never open loops, whatever their deadline: they are triaged in `someday`.
 *     Sorted by reason, then (deadline group only) deadline, then last day (oldest first), first day, title, id.
 *   someday: open Someday tasks for triage. total counts all of them; rows holds the first 50 by title, then id
 *     (plain code-unit order, as agenda.groups().someday). Each Row carries no star (Someday rows never hold one).
 *   stats (reviewed week; skipped occurrences never count):
 *     due        tasks whose span overlaps the week and that were not completed before it began (the denominator)
 *     doneOfDue  of those, completed on or before the week's last day
 *     rate       doneOfDue / due, or null when due is 0
 *     completed  tasks completed during the week (by done date, whatever their plan)
 *     events     events overlapping the week
 *     untagged   due tasks with no tags
 *     byTag      { tag: { due, done, completed } } in tag order; done counts doneOfDue tasks
 *   habits: null without opts.days; otherwise { days: [{ date, done, planned } x7], total: { done, planned, days,
 *     rate } } for the reviewed week. A day without a valid entry (two non-negative whole numbers) has null counts
 *     and is left out of the total; done is capped at planned. rate is null when planned is 0.
 */
(function () {
  "use strict";
  var DAY = 86400000;
  var REASONS = ["overdue", "deadline", "missed", "starred", "untagged"];
  var SOMEDAY_ROWS = 50;
  var PERIODS = ["morning", "daytime", "evening", ""];

  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function ms(d) { return Date.parse(d + "T12:00:00Z"); }
  function dow(d) { return new Date(ms(d)).getUTCDay(); }
  function diff(a, b) { return Math.round((ms(b) - ms(a)) / DAY); }   // whole days from a to b
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }
  // Plain code-unit order by title, then id (as agenda.groups().someday), so every device sorts alike.
  function byTitle(a, b) { return cmp(a.title, b.title) || cmp(a.id, b.id); }
  function count(n) { return Number.isSafeInteger(n) && n >= 0; }

  function clockOn(r, day) { return r.time && r.day === day ? r.time : ""; }
  function eventOrder(day) {
    return function (a, b) {
      var ta = clockOn(a, day), tb = clockOn(b, day);
      if (!ta !== !tb) return ta ? 1 : -1;
      return cmp(ta, tb) || cmp(a.endTime || "", b.endTime || "") || cmp(a.title, b.title) || cmp(a.id, b.id);
    };
  }
  function taskOrder(a, b) {
    var ta = a.time || "", tb = b.time || "";
    return Number(b.star) - Number(a.star) ||
      PERIODS.indexOf(a.period || "") - PERIODS.indexOf(b.period || "") ||
      (!ta !== !tb ? (ta ? -1 : 1) : cmp(ta, tb)) ||
      cmp(a.day, b.day) || num(a.t) - num(b.t) || cmp(a.id, b.id);
  }

  function days(model, from, to, today, weekOf) {
    var out = [];
    for (var d = from; d <= to; d = model.shift(d, 1)) {
      out.push({ date: d, dow: dow(d), week: weekOf(d), today: d === today, tasks: [], events: [], count: 0,
        skipped: [], deadlines: [] });
    }
    return out;
  }
  function place(list, r, from, to) {
    var at = r.day < from ? from : r.day;
    var row = Object.assign({}, r);
    if (r.day < from) row.startsBefore = true;
    if (r.last > to) row.endsAfter = true;
    var i = diff(from, at);
    return { day: list[i], row: row };
  }
  function finish(list, taskSort) {
    list.forEach(function (d) {
      d.tasks.sort(taskSort(d.date));
      d.events.sort(eventOrder(d.date));
      d.skipped.sort(taskSort(d.date));
      d.count = d.tasks.length + d.events.length;
    });
  }
  function habits(map, from, model) {
    if (!isObj(map)) return null;
    var list = [], total = { done: 0, planned: 0, days: 0, rate: null };
    for (var i = 0; i < 7; i++) {
      var d = model.shift(from, i), e = has(map, d) ? map[d] : null;
      if (isObj(e) && count(e.done) && count(e.planned)) {
        var done = Math.min(e.done, e.planned);
        list.push({ date: d, done: done, planned: e.planned });
        total.done += done; total.planned += e.planned; total.days++;
      } else list.push({ date: d, done: null, planned: null });
    }
    if (total.planned > 0) total.rate = total.done / total.planned;
    return { days: list, total: total };
  }

  // Every live item, as agenda.between() shapes it but unbounded in time (overdue loops can be old).
  function live(model, src) {
    var m = model.merge(src);
    var ok = typeof model.isLive === "function" ? model.isLive : function (r) { return !r.removed; };
    return Object.keys(m).filter(function (id) { return ok(m[id]); }).map(function (id) {
      var r = Object.assign({ id: id }, m[id]); r.last = model.span(r).last; return r;
    });
  }

  function build(src, today, opts) {
    try { return run(src, today, opts); } catch (e) { return null; }
  }
  function run(src, today, opts) {
    var app = typeof window !== "undefined" && window.AppState, model = app && app.agenda;
    if (!model || !model.dateOK(today)) return null;
    var skipped = model.skipped, isSomeday = model.isSomeday;
    opts = isObj(opts) ? opts : {};
    var ws = Number.isInteger(opts.weekStart) && opts.weekStart >= 0 && opts.weekStart <= 6 ? opts.weekStart : 1;

    var cur = { from: model.shift(today, -((dow(today) - ws + 7) % 7)) };
    cur.to = model.shift(cur.from, 6);
    var next = { from: model.shift(cur.from, 7), to: model.shift(cur.from, 13) };
    var wrapUp = today === cur.to;
    var last = wrapUp ? { from: cur.from, to: cur.to } : { from: model.shift(cur.from, -7), to: model.shift(cur.from, -1) };
    var ahead = { from: wrapUp ? next.from : today, to: next.to };
    var bounds = [cur.from, cur.to, next.from, next.to, last.from, last.to];
    if (!bounds.every(model.dateOK)) return null;

    var weekOf = function (d) { return d < cur.from ? "last" : d > cur.to ? "next" : "current"; };
    // Only open tasks planned on or before today hold a star, after the three-star cap that Focus shows. A star a
    // merge left anywhere else (a future or completed task, an event) reads as none, with focusOverflow so the
    // row still matches the stored one when it is handed back to edit() as `expected`.
    var capped = {}, f = model.focus(src, today);
    f.due.concat(f.overdue).forEach(function (r) { capped[r.id] = r; });
    function stars(r) {
      if (capped[r.id]) return Object.assign({}, capped[r.id], { last: r.last });
      return r.star ? Object.assign({}, r, { star: false, focusOverflow: true }) : r;
    }
    var rows = model.between(src, last.from < ahead.from ? last.from : ahead.from, ahead.to);
    var all = live(model, src);
    var tagged = all.some(function (r) { return r.tags && r.tags.length; });
    all = all.map(stars);
    rows = rows.map(stars);

    // ---- completed
    var cDays = days(model, last.from, last.to, today, weekOf), cTasks = 0, cEvents = 0, cSkipped = 0;
    all.forEach(function (r) {
      if (r.kind === "event") {
        if (r.day <= last.to && r.last >= last.from) { var p = place(cDays, r, last.from, last.to); p.day.events.push(p.row); cEvents++; }
      } else if (r.done && r.done >= last.from && r.done <= last.to) {
        var row = Object.assign({}, r), day = cDays[diff(last.from, r.done)];
        if (skipped(r)) { day.skipped.push(row); cSkipped++; } else { day.tasks.push(row); cTasks++; }
      }
    });
    finish(cDays, function () {
      return function (a, b) { return num(a.doneAt) - num(b.doneAt) || cmp(a.id, b.id); };
    });

    // ---- ahead
    var aDays = days(model, ahead.from, ahead.to, today, weekOf), aTasks = 0, aEvents = 0;
    rows.forEach(function (r) {
      if (r.day > ahead.to || r.last < ahead.from) return;
      var isEv = r.kind === "event";
      if (!isEv && (r.done || r.last < today)) return;
      var p = place(aDays, r, ahead.from, ahead.to);
      if (isEv) { p.day.events.push(p.row); aEvents++; } else { p.day.tasks.push(p.row); aTasks++; }
    });
    finish(aDays, function () { return taskOrder; });
    var aDeadlines = 0;
    model.deadlinesBetween(src, ahead.from, ahead.to).forEach(function (r) {
      aDays[diff(ahead.from, r.deadline)].deadlines.push(stars(r)); aDeadlines++;
    });
    aDays.forEach(function (d) { d.deadlines.sort(byTitle); });

    // ---- open loops
    var loops = [], loopCounts = { overdue: 0, deadline: 0, missed: 0, starred: 0, untagged: 0 }, someday = [];
    all.forEach(function (r) {
      if (r.kind === "event" || r.done) return;
      if (isSomeday(r)) { someday.push(r); return; }
      var reasons = [];
      if (r.last < today) reasons.push("overdue");
      if (model.deadlineState(r, today) === "late") reasons.push("deadline");
      if (r.day <= last.to && r.last >= last.from) reasons.push("missed");
      if (r.star) reasons.push("starred");
      if (tagged && !(r.tags && r.tags.length) && r.day <= ahead.to) reasons.push("untagged");
      if (!reasons.length) return;
      var row = Object.assign({}, r, { reason: reasons[0], reasons: reasons, daysOverdue: r.last < today ? diff(r.last, today) : 0 });
      loopCounts[reasons[0]]++;
      loops.push(row);
    });
    loops.sort(function (a, b) {
      return REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) ||
        (a.reason === "deadline" ? cmp(a.deadline, b.deadline) : 0) || cmp(a.last, b.last) || cmp(a.day, b.day) ||
        cmp(a.title, b.title) || cmp(a.id, b.id);
    });

    someday.sort(byTitle);

    // ---- stats
    var stats = { due: 0, doneOfDue: 0, rate: null, completed: cTasks, events: cEvents, untagged: 0, byTag: {} };
    var tags = Object.create(null);
    function tag(t) { return tags[t] || (tags[t] = { due: 0, done: 0, completed: 0 }); }
    all.forEach(function (r) {
      if (r.kind === "event" || skipped(r)) return;
      var list = r.tags || [];
      var due = r.day <= last.to && r.last >= last.from && !(r.done && r.done < last.from);
      var doneIn = !!r.done && r.done >= last.from && r.done <= last.to;
      if (due) {
        stats.due++;
        var ok = !!r.done && r.done <= last.to;
        if (ok) stats.doneOfDue++;
        if (!list.length) stats.untagged++;
        list.forEach(function (t) { tag(t).due++; if (ok) tag(t).done++; });
      }
      if (doneIn) list.forEach(function (t) { tag(t).completed++; });
    });
    if (stats.due) stats.rate = stats.doneOfDue / stats.due;
    Object.keys(tags).sort().forEach(function (t) { stats.byTag[t] = tags[t]; });

    return {
      today: today, weekStart: ws, wrapUp: wrapUp,
      current: cur, next: next, last: { from: last.from, to: last.to },
      completed: { from: last.from, to: last.to, tasks: cTasks, events: cEvents, skipped: cSkipped, days: cDays },
      ahead: { from: ahead.from, to: ahead.to, tasks: aTasks, events: aEvents, deadlines: aDeadlines, days: aDays },
      openLoops: loops, loopCounts: loopCounts,
      someday: { total: someday.length, rows: someday.slice(0, SOMEDAY_ROWS) },
      stats: stats,
      habits: habits(opts.days, last.from, model)
    };
  }
  window.WeekReview = { build: build, REASONS: REASONS.slice() };
})();
