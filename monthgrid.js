/*
 * monthgrid.js: the layout of a month for a vertically scrolling month view with real item names and times.
 * Model only: no DOM, no storage, no clock reads, no network. Plain script; load it after state.js (it reads
 * window.AppState.agenda when called). Tested by tests/monthgrid.test.mjs.
 *
 * window.MonthGrid.build(agendaSrc, year, month, opts) -> Month, or null for an invalid year (1..9999) or month
 *   (1..12, January = 1), or when the agenda model is missing. Never throws.
 *   opts.overlay   optional array of validated read-only events (never pass these to edit)
 *   opts.weekStart  0 (Sunday, default) .. 6
 *   opts.today      "YYYY-MM-DD" (pass AppState.agenda.eastern()) to mark today
 *   opts.maxPerDay  whole number 0..100: how many rows a day cell shows (bars and items); absent = no limit
 * window.MonthGrid.months(agendaSrc, fromYear, fromMonth, count, opts) -> [Month] for count consecutive months
 *   (1..MAX_MONTHS = 24; anything else gives []), crossing year ends.
 *
 * Month = { year, month, first, last, weekStart, hasToday (today falls inside the month), items (count of
 *   single-day items in the month), weeks: [Week] } with 4, 5 or 6 weeks.
 * Week  = { from, to, days: [Day x7], segments: [Segment], lanes, visibleLanes }
 * Day   = { date, dow, inMonth, today, items: [Item], deadlines: [Item], bars, shown, more }
 *   Days outside the month (leading and trailing cells) are marked inMonth: false and hold nothing: each month
 *   shows only its own days, so stacked months never repeat an item. Open Someday rows never appear as items or
 *   segments (agenda.between() leaves them out).
 *   items: single-day items (first day = last day) in order: all-day first, then by start time, then end time,
 *   events before tasks, then title, id. Item = copy of the agenda row ({ id, ...fields, last }, safe to hand
 *   back to agenda.edit() as `expected`) + { event, allDay, completed } (completed: a task with a done date).
 *   deadlines: open tasks whose deadline is this day (agenda.deadlinesBetween(), Someday tasks included), by
 *   title then id; each is an Item like the ones above. They take no lane and never count toward items, shown,
 *   more or the month's items: the view draws them as a flag on the day.
 *   bars: how many segments (hidden or not) cover this day.
 * Segment = one week's piece of a multi-day item, clipped to the month and the week:
 *   { id, title, event, completed, first, last (the item's whole span), from, to (this piece), startCol (0..6),
 *     span (1..7 columns), lane, startsBefore (the item starts before this piece), continuesAfter (it goes on
 *     after it), hidden, row (the agenda row copy) }
 *
 * Lanes (per week): segments are sorted by startCol, then longer span first, then earlier first day, events
 * before tasks, title, id, and each takes the lowest lane free at its start column. This greedy rule never
 * overlaps two segments, is independent of input order, and uses exactly as many lanes as the most segments
 * covering any one day (week.lanes). A piece keeps one lane across its week; the next week packs afresh.
 *
 * Overflow with maxPerDay (N): a week shows lanes 0..N-1 (visibleLanes = min(lanes, N)). A segment in a higher
 * lane is hidden for its whole piece, never part-way, and counts once in `more` on every day it covers. Every day
 * of the week then shows its first max(0, N - visibleLanes) items (shown) beneath the bar band, so rows line up
 * across the week; the rest add to `more`. Without maxPerDay nothing is hidden: shown = items.length, more = 0.
 */
(function () {
  "use strict";
  var DAY = 86400000, MAX_MONTHS = 24;

  function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function ymd(y, m, d) { return ("000" + y).slice(-4) + "-" + pad(m) + "-" + pad(d); }
  function dow(d) { return new Date(Date.parse(d + "T12:00:00Z")).getUTCDay(); }
  function diff(a, b) { return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY); }
  function model() { var a = typeof window !== "undefined" && window.AppState; return a && a.agenda; }
  function ev(r) { return r.kind === "event"; }
  function itemOf(r) { return Object.assign({}, r, { event: ev(r), allDay: !r.time, completed: !ev(r) && !!r.done }); }
  function byTitle(a, b) { return cmp(a.title, b.title) || cmp(a.id, b.id); }

  function itemOrder(a, b) {
    var ta = a.time || "", tb = b.time || "";
    if (!ta !== !tb) return ta ? 1 : -1;
    return cmp(ta, tb) || cmp(a.endTime || "", b.endTime || "") || Number(ev(b)) - Number(ev(a)) ||
      cmp(a.title, b.title) || cmp(a.id, b.id);
  }
  function segOrder(a, b) {
    return a.startCol - b.startCol || b.span - a.span || cmp(a.first, b.first) ||
      Number(b.event) - Number(a.event) || cmp(a.title, b.title) || cmp(a.id, b.id);
  }

  function options(opts) {
    opts = isObj(opts) ? opts : {};
    var ag = model();
    return {
      overlay: opts.overlay,
      weekStart: Number.isInteger(opts.weekStart) && opts.weekStart >= 0 && opts.weekStart <= 6 ? opts.weekStart : 0,
      today: ag && ag.dateOK(opts.today) ? opts.today : "",
      max: Number.isInteger(opts.maxPerDay) && opts.maxPerDay >= 0 && opts.maxPerDay <= 100 ? opts.maxPerDay : -1
    };
  }
  function validMonth(year, month) {
    return Number.isInteger(year) && year >= 1 && year <= 9999 && Number.isInteger(month) && month >= 1 && month <= 12;
  }

  function layout(ag, src, year, month, o) {
    var first = ymd(year, month, 1);
    var last = ymd(year, month, [31, leap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]);
    var start = ag.shift(first, -((dow(first) - o.weekStart + 7) % 7));
    var rows = Math.ceil((diff(start, last) + 1) / 7);
    var end = ag.shift(start, rows * 7 - 1);
    if (!ag.dateOK(start) || !ag.dateOK(end)) return null;

    var weeks = [], count = 0;
    for (var w = 0; w < rows; w++) {
      var from = ag.shift(start, w * 7), days = [];
      for (var c = 0; c < 7; c++) {
        var d = ag.shift(from, c);
        days.push({ date: d, dow: (o.weekStart + c) % 7, inMonth: d >= first && d <= last, today: d === o.today,
          items: [], deadlines: [], bars: 0, shown: 0, more: 0 });
      }
      weeks.push({ from: from, to: ag.shift(from, 6), days: days, segments: [], lanes: 0, visibleLanes: 0 });
    }

    ag.between(src, first, last, o.overlay).forEach(function (r) {
      if (r.last === r.day) {
        var cell = weeks[Math.floor(diff(start, r.day) / 7)].days[diff(start, r.day) % 7];
        cell.items.push(itemOf(r));
        count++;
        return;
      }
      var a = r.day < first ? first : r.day, b = r.last > last ? last : r.last;
      weeks.forEach(function (wk) {
        var f = a > wk.from ? a : wk.from, t = b < wk.to ? b : wk.to;
        if (f > t) return;
        wk.segments.push({ id: r.id, title: r.title, event: ev(r), completed: !ev(r) && !!r.done,
          first: r.day, last: r.last, from: f, to: t, startCol: diff(wk.from, f), span: diff(f, t) + 1, lane: 0,
          startsBefore: r.day < f, continuesAfter: r.last > t, hidden: false, row: Object.assign({}, r) });
      });
    });

    // Deadlines sit on their day only; they take no lane and leave shown and more alone.
    (ag.deadlinesBetween ? ag.deadlinesBetween(src, first, last) : []).forEach(function (r) {
      var k = diff(start, r.deadline);
      weeks[Math.floor(k / 7)].days[k % 7].deadlines.push(itemOf(r));
    });

    weeks.forEach(function (wk) {
      var ends = [];   // ends[lane] = last column taken in that lane
      wk.segments.sort(segOrder).forEach(function (s) {
        var lane = 0;
        while (lane < ends.length && ends[lane] >= s.startCol) lane++;
        ends[lane] = s.startCol + s.span - 1;
        s.lane = lane;
        s.hidden = o.max >= 0 && lane >= o.max;
        for (var c = s.startCol; c < s.startCol + s.span; c++) {
          wk.days[c].bars++;
          if (s.hidden) wk.days[c].more++;
        }
      });
      wk.lanes = ends.length;
      wk.visibleLanes = o.max >= 0 ? Math.min(wk.lanes, o.max) : wk.lanes;
      var room = o.max >= 0 ? Math.max(0, o.max - wk.visibleLanes) : Infinity;
      wk.days.forEach(function (d) {
        d.items.sort(itemOrder);
        d.deadlines.sort(byTitle);
        d.shown = Math.min(d.items.length, room);
        d.more += d.items.length - d.shown;
      });
    });

    return { year: year, month: month, first: first, last: last, weekStart: o.weekStart,
      hasToday: !!o.today && o.today >= first && o.today <= last, items: count, weeks: weeks };
  }
  function leap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }

  function build(src, year, month, opts) {
    try {
      var ag = model();
      if (!ag || !validMonth(year, month)) return null;
      return layout(ag, src, year, month, options(opts));
    } catch (e) { return null; }
  }
  function months(src, fromYear, fromMonth, count, opts) {
    var out = [];
    if (!validMonth(fromYear, fromMonth) || !Number.isInteger(count) || count < 1) return out;
    count = Math.min(count, MAX_MONTHS);
    for (var i = 0; i < count; i++) {
      var k = (fromMonth - 1) + i, g = build(src, fromYear + Math.floor(k / 12), (k % 12) + 1, opts);
      if (!g) break;
      out.push(g);
    }
    return out;
  }
  window.MonthGrid = { build: build, months: months, MAX_MONTHS: MAX_MONTHS };
})();
