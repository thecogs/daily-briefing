/* QuickEntry: a deterministic plain-English parser for the capture form.
 *
 * QuickEntry.parse(text, { today: "YYYY-MM-DD", ignore?, dates? }) returns
 *   { title, day, end, time, endTime, kind, tags, period, deadline, repeat,
 *     someday, matches, ambiguous }
 *
 * Options (spans are { start, end } integer offsets into text, 0 <= start <
 * end <= text.length; malformed spans and any past the first 64 are skipped)
 *   ignore    spans the user kept as title words. Every token touching one
 *             stays an ordinary word: it is never read as part of a phrase,
 *             but still counts for the start/end and capital-letter rules.
 *   dates     spans of uncued slash pairs (the start/end of a "fraction"
 *             note) to read as dates. A chosen date wins over every other
 *             date phrase, which then stays in the title flagged "extra-date",
 *             and adds a "chosen-date" note (assumed = the date).
 *
 * It is pure: no AI, no network, no storage, no clock. The caller passes
 * today's Eastern date. All date arithmetic is on whole UTC days (day numbers
 * from 1970-01-01), so daylight saving can never move a day. It never throws:
 * bad input gives a best-effort result. Only the first MAX_SCAN characters are
 * scanned (flag "truncated"); the title always keeps the whole text.
 *
 * Fields
 *   title     the input minus every recognised phrase; casing kept, whitespace
 *             collapsed, stray separators (", - ( )") left by removals tidied.
 *             Never invented: "" when nothing remains.
 *   day       YYYY-MM-DD; today when no date phrase is found (a repeat's
 *             first date, or "9999-12-31" for someday, rules 14 and 18); "" when the
 *             caller's today is missing or invalid (flag "bad-today"; date
 *             phrases are then left in the title, times and tags still parse).
 *   end       "" or the inclusive last day (> day) of a date range, or the
 *             next day when a time range runs past midnight.
 *   time, endTime  "" or 24-hour "HH:MM". kind is "event" when time is set,
 *             unless there is a deadline or a repeat (rule 16).
 *   deadline  "" or YYYY-MM-DD, from a phrase in braces (rule 12).
 *   repeat    null or { unit, every, days?, after?, until? }: unit "day" |
 *             "week" | "month" | "year", every 1..999, days ascending weekday
 *             numbers 0 (Sunday) to 6, after true for "every!", until
 *             YYYY-MM-DD. It is a spec for AppState.agenda.rule(), not a row
 *             field: callers convert it before saving.
 *   someday   true when the item is filed under Someday (rule 18).
 *   tags      from "#study" or "@calls": lower-cased, sorted, unique, at most 8,
 *             each /^[a-z0-9][a-z0-9-]{0,23}$/.
 *   period    "morning" | "daytime" | "evening" | "" (only when no time).
 *   matches   [{ field: "day"|"time"|"period"|"tag"|"deadline"|"repeat"|
 *             "duration"|"someday", text, start, end }] spans into the original
 *             input, in input order. A repeat's "until DATE" is its own
 *             "repeat" match.
 *   ambiguous [{ kind, text, start?, end?, assumed?, alternative? }] for every
 *             guess; start/end span the phrase it is about, when there is one.
 *             Notes about the deadline or the repeat's until carry
 *             field: "deadline" | "repeat" and never an alternative.
 *
 * Grammar (case-insensitive; every phrase must stand as whole words)
 *   DATE   today | tomorrow | tmrw | tmr | [the] day after tomorrow | yesterday
 *        | in N day(s)|week(s)        N = digits or a|an|one..twelve
 *        | next week                  (Monday of next week)
 *        | [this [coming] | coming | next] WEEKDAY
 *        | MONTH DAY[st|nd|rd|th] [[,] YYYY]   | DAY[th] [of] MONTH [[,] YYYY]
 *        | the DAYth [of MONTH [YYYY]]       | M/D | M/D/YY | M/D/YYYY | YYYY-MM-DD
 *          optionally preceded by "on", "by" or "due" (absorbed); "until" is
 *          absorbed only before M/D (see rule 6).
 *   DATE RANGE  [from] DATE SEP DATE, SEP = - – — to through thru till until:
 *          WEEKDAY-WEEKDAY, MONTH-DAY to MONTH-DAY or to a bare DAY ("Dec 20 to 23",
 *          "Dec 30 to 2"), "20-23 Dec", "M/D-M/D", and today/tomorrow to a date.
 *   TIME   noon | midday | midnight | H[:MM] am|pm|a.m.|p.m. | HH:MM
 *        | H o'clock | half past H | quarter past|to H, optionally after "at"/"@".
 *          A bare "7" is a time only after "at"/"@".
 *   TIME RANGE  T SEP T ("2-3pm", "2pm to 3:30pm", "10:00-11:30"), or with a
 *          cue: from T to T | between T and T ("from 9 to 11").
 *   PERIOD morning | afternoon | evening | tonight | this morning/afternoon/evening
 *        | in the morning/afternoon/evening | at night | <day word> night.
 *   TAG    #word or @word at a word start ("bob@example.com", "issue#5" are text).
 *   DEADLINE  { [on|by|due] DATE }          one single date, no range, no time
 *   REPEAT    every[!] SPEC [until DATE]
 *     SPEC    day | week | month | year                    every 1
 *           | N day(s)|week(s)|month(s)|year(s)            N = 1..999 or a|an|one..twelve
 *           | weekday | weekdays                           week, Mon to Fri
 *           | WD { [,] [and|&] WD }                        weekday list, repeats collapse
 *           | morning | afternoon | evening | night        every day, with that period
 *   UNTIL     until DATE                 only once a repeat appears earlier
 *   DURATION  for H HU [M MU] | for M MU | for a|an hour
 *             HU h|hr|hrs|hour|hours, MU m|min|mins|minute|minutes
 *   SOMEDAY   someday
 *   At each token the order is: deadline (braces, read even when glued to the
 *   word before), repeat, until, duration, date, time, period, tag, someday.
 *
 * Ambiguity rules (each has a test in tests/quickentry.test.mjs)
 *   1. A bare weekday is its next occurrence, today included; if it is today,
 *      flag "weekday-is-today" with the date a week later as the alternative.
 *      "this X" is the same day, unflagged.
 *   2. "next X" is X in next week (weeks start Monday). When that skips the
 *      nearest X, flag "next-weekday" with the nearest as the alternative.
 *      "next week" is next Monday (flag "next-week").
 *   3. A month-day without a year is its next occurrence, today included;
 *      if that is in a later year, flag "next-year" (Feb 29 waits for a leap
 *      year). "the Nth" is this month, else the next month that has an Nth
 *      (flag "next-month"). Explicit past dates and "yesterday" are kept and
 *      flagged "past". A range under way keeps its start (flag "started").
 *   4. Hours with no am/pm: 1-7 are afternoon/evening (13:00-19:00), 8-11 are
 *      morning, 12 is noon; flag "bare-hour". A period word decides instead
 *      ("at 8 tomorrow morning", "at 7 tonight") without a flag. 13-23 and
 *      zero-padded "09:00" are 24-hour. "12am" is 00:00, "12pm" is 12:00.
 *      "midnight" is 23:59 of the day (flag "midnight", alternative 00:00).
 *   5. In a time range a bare end takes the first matching time after the
 *      start ("11am-1" is 11:00-13:00); a bare start takes the end's am/pm
 *      unless that puts it after the end ("11-1pm" is 11:00-13:00). An end
 *      before the start runs past midnight: end becomes the next day (flag
 *      "overnight"). An end equal to the start is dropped ("zero-length").
 *   6. Numbers are never dates or times on their own: "read 20 pages",
 *      "chapter 7", "call 555 1234", "5k run", "9-5 shift" stay in the title.
 *      An unmarked H:MM below 13 counts only on the quarter hour (verse guard:
 *      "John 3:16" stays, "call 9:00" is a time). M/D is month first; a first
 *      number over 12 is read day first (flag "day-month"). A slash pair with
 *      a year (M/D/YY, M/D/YYYY) is always a date. Without a year, M/D is a
 *      date only with a cue: "on", "by", "due" or "until" before it; a range
 *      whose other end is also a slash date ("12/20-12/23", "from 12/20 to
 *      12/23"); or, month first only, standing at the very start or very end
 *      of the text with nothing but times, tags, periods and punctuation
 *      between it and that edge ("dentist 12/20", "12/20 dentist 3pm").
 *      Otherwise it stays in the title ("add 1/2 cup flour", "24/7 support")
 *      with flag "fraction", whose alternative is the date reading.
 *   7. Month names need a day number ("may the force", "March on" stay text);
 *      lower-case "may 5"/"march 3" parse with flag "month-word". The
 *      abbreviations that are also words (sun, mon, wed, sat) need a cue
 *      (on, by, due, this, next, a range) or a capital letter away from the
 *      start of the text ("gym Sat" parses; "gym sat", "Sun salutations" don't).
 *      Words inside words never match ("Saturn", "Mondays", "today's").
 *   8. The first date and the first time win. A later phrase that resolves to
 *      the same thing is absorbed; a conflicting one stays in the title with
 *      flag "extra-date" or "extra-time".
 *   9. Impossible dates and times ("Feb 30", "13/45", "25:00", "13pm") stay in
 *      the title with flag "invalid-date" or "invalid-time". An explicit range
 *      whose end is before its start keeps the start ("end-before-start").
 *  10. Tags: duplicates collapse; past eight the rest stay in the title
 *      ("too-many-tags"); an over-long or malformed tag stays ("bad-tag").
 *  11. Words are matched only against the tables here: "constructor" and the
 *      other Object.prototype names are ordinary words. Zero width spaces and
 *      direction marks read as spaces; the zero width joiner is kept, so
 *      joined emoji stay whole.
 *  12. Braces mean a deadline and nothing else: "{next Friday}" sets deadline,
 *      never day. A slash date inside counts as cued. A "}" within 8 tokens
 *      around anything but one single valid date leaves the whole phrase in
 *      the title ("invalid-deadline"), with nothing inside read. An unclosed
 *      "{" is punctuation. A second deadline stays ("extra-deadline"). "by"
 *      and "due" outside braces still mean the planned day. A deadline before
 *      the planned day is kept and flagged "deadline-before-day".
 *  13. "!" must be glued to "every" and only takes the unit forms ("every!
 *      week", "every! 3 days"); "every! mon" stays in the title
 *      ("invalid-repeat"), as does an interval outside 1..999. After "every",
 *      sun/mon/wed/sat need no capital. "every other", "daily" and "weekly"
 *      are not read. A second repeat stays ("extra-repeat").
 *  14. With no date phrase, day is the first rule date on or after today: the
 *      first listed weekday (today included), else today. When that is not
 *      today, flag "repeat-first" (assumed = the date). An explicit date
 *      phrase always wins and is the first occurrence.
 *  15. "until DATE" right after the repeat, or anywhere later once a repeat
 *      was found, sets repeat.until; with no repeat before it, "until" reads
 *      as before. An until before the first day is dropped
 *      ("end-before-start").
 *  16. A deadline or a repeat makes the item a task: kind is "" even with a
 *      time (flag "task-only").
 *  17. A duration needs exactly one start time and no end time: endTime =
 *      start + length, past midnight sets end to the next day ("overnight").
 *      With an end time already it stays ("extra-time"); 24 hours or more
 *      stays ("invalid-time"); with no time it is ordinary title text.
 *  18. "someday" counts only as the very first or very last word, with only
 *      tags and punctuation between it and that edge: day "9999-12-31",
 *      someday true. A date phrase or a repeat wins, and someday stays
 *      ("someday-with-date"). A time next to an accepted someday stays
 *      ("extra-time"); a period is kept. Elsewhere it is an ordinary word.
 */
(function (root) {
  'use strict';

  var MAX_SCAN = 1000;
  var DAY_MS = 864e5;
  var OPEN = '([{"\'“‘';
  var CLOSE = ',.;:!?)]}"\'”’';
  var TAG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

  // Every lookup table has a null prototype, so words such as "constructor" or
  // "__proto__" are never found in Object.prototype.
  function table(o) { var t = Object.create(null); for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) t[k] = o[k]; return t; }
  var WEEKDAYS = table({
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
    wednesday: 3, wed: 3, weds: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
    friday: 5, fri: 5, saturday: 6, sat: 6
  });
  var FULL_WEEKDAYS = table({ sunday: 1, monday: 1, tuesday: 1, wednesday: 1, thursday: 1, friday: 1, saturday: 1 });
  var WORDLIKE_WEEKDAYS = table({ sun: 1, mon: 1, wed: 1, sat: 1 });
  var MONTHS = table({
    january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
    may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
    september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11,
    december: 12, dec: 12
  });
  var FULL_MONTHS = table({ january: 1, february: 1, march: 1, april: 1, may: 1, june: 1, july: 1, august: 1, september: 1, october: 1, november: 1, december: 1 });
  var WORDLIKE_MONTHS = table({ may: 1, march: 1 });
  var NUMBER_WORDS = table({ a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 });
  var RANGE_WORDS = table({ to: 1, through: 1, thru: 1, till: 1, til: 1, until: 1 });
  var AND_WORD = table({ and: 1 });
  var DASHES = '-–—';
  var PERIOD_WORDS = table({ morning: 'morning', afternoon: 'daytime', evening: 'evening' });
  var NIGHT_AFTER = table({ today: 1, tomorrow: 1, tmrw: 1, tmr: 1, tonight: 1 });
  var SOMEDAY = '9999-12-31';
  var DEADLINE_CUES = table({ on: 1, by: 1, due: 1 });
  var REPEAT_UNITS = table({ day: 'day', days: 'day', week: 'week', weeks: 'week', month: 'month', months: 'month', year: 'year', years: 'year' });
  var REPEAT_BARE = table({ day: 'day', week: 'week', month: 'month', year: 'year' });
  var REPEAT_WEEKDAYS = table({ weekday: 1, weekdays: 1 });
  var REPEAT_PERIODS = table({ morning: 'morning', afternoon: 'daytime', evening: 'evening', night: 'evening' });
  var HOUR_UNITS = table({ h: 1, hr: 1, hrs: 1, hour: 1, hours: 1 });
  var MIN_UNITS = table({ m: 1, min: 1, mins: 1, minute: 1, minutes: 1 });

  // ---------- whole-day arithmetic (day numbers since 1970-01-01, UTC) ----------
  function dayNum(y, m, d) { return Math.round(Date.UTC(y, m - 1, d) / DAY_MS); }
  function validYMD(y, m, d) {
    if (!(y >= 1 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
    var dt = new Date(Date.UTC(y, m - 1, d, 12));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  function isoOf(n) { return new Date(n * DAY_MS + DAY_MS / 2).toISOString().slice(0, 10); }
  function partsOf(n) { var dt = new Date(n * DAY_MS + DAY_MS / 2); return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() }; }
  function weekdayOf(n) { return (((n + 4) % 7) + 7) % 7; } // 1970-01-01 was a Thursday
  function parseToday(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    var y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
    return validYMD(y, m, d) ? dayNum(y, m, d) : null;
  }
  function hhmm(min) { var h = Math.floor(min / 60), m = min % 60; return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m; }

  // ---------- tokens ----------
  function tokenize(s) {
    var re = /(\d+)|([\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*)|(\S)/gu, out = [], m, prevEnd = 0;
    while ((m = re.exec(s))) {
      var k = m[1] ? 'n' : m[2] ? 'w' : 'p';
      out.push({ k: k, raw: m[0], v: m[0].toLowerCase(), s: m.index, e: m.index + m[0].length, sp: m.index > prevEnd });
      prevEnd = m.index + m[0].length;
    }
    return out;
  }

  // blk[i] marks a token inside an ignored span: it stays a real token (for the
  // start, end and adjacency rules) but never reads as part of a phrase.
  function Parser(tokens, blk) { this.t = tokens; this.n = tokens.length; this.blk = blk || []; }
  var P = Parser.prototype;
  P.w = function (i) { return i < this.n && this.t[i].k === 'w' && !this.blk[i] ? this.t[i].v : ''; };
  P.p = function (i) { return i < this.n && this.t[i].k === 'p' && !this.blk[i] ? this.t[i].raw : ''; };
  P.num = function (i) { return i < this.n && this.t[i].k === 'n' && !this.blk[i] ? this.t[i].raw : ''; };
  P.glued = function (i) { return i < this.n && i > 0 && !this.t[i].sp; };
  P.spaced = function (i) { return i < this.n && (i === 0 || this.t[i].sp); };
  P.freeL = function (i) {
    if (i <= 0 || this.t[i].sp) return true;
    var q = this.t[i - 1];
    return q.k === 'p' && OPEN.indexOf(q.raw) >= 0;
  };
  P.freeR = function (j) {
    if (j >= this.n || this.t[j].sp) return true;
    var q = this.t[j];
    if (q.k !== 'p' || CLOSE.indexOf(q.raw) < 0) return false;
    return !(j + 1 < this.n && !this.t[j + 1].sp && this.t[j + 1].k !== 'p');
  };
  P.atStart = function (i) { for (var k = 0; k < i; k++) if (this.t[k].k !== 'p') return false; return true; };
  // A separator for ranges: a dash (glued or spaced) or a range word.
  P.sep = function (i, words) {
    if (DASHES.indexOf(this.p(i)) >= 0 && this.p(i) !== '') return i + 1;
    var w = this.w(i);
    if (w && (words || RANGE_WORDS)[w] && this.spaced(i)) return i + 1;
    return -1;
  };

  // A 1-2 digit day number, optionally with an ordinal suffix, standing alone.
  P.dayNumber = function (i, needOrdinal) {
    var raw = this.num(i);
    if (!raw || raw.length > 2) return null;
    var j = i + 1, ord = false;
    if (this.glued(j) && this.t[j].k === 'w') {
      if (this.blk[j] || !/^(st|nd|rd|th)$/.test(this.t[j].v)) return null;
      ord = true; j++;
    }
    if (needOrdinal && !ord) return null;
    if (this.glued(j) && this.t[j].k !== 'p') return null;
    return { d: +raw, j: j, ord: ord };
  };
  P.year4 = function (i) {
    var raw = this.num(i);
    if (raw.length !== 4 || +raw < 1900 || +raw > 2199) return null;
    if (this.glued(i + 1) && this.t[i + 1].k !== 'p') return null;
    return { y: +raw, j: i + 1 };
  };
  P.monthWord = function (i) {
    var v = this.w(i);
    if (!v || !MONTHS[v]) return null;
    var j = i + 1;
    if (!FULL_MONTHS[v] && this.p(j) === '.' && this.glued(j)) j++;
    return { m: MONTHS[v], j: j, wordlike: WORDLIKE_MONTHS[v] && this.t[i].raw === v };
  };
  // Optional ", YYYY" or " YYYY" after a day.
  P.optYear = function (j) {
    var k = j;
    if (this.p(k) === ',' ) k++;
    if (k < this.n && this.t[k].sp) { var y = this.year4(k); if (y && this.freeR(y.j)) return y; }
    return null;
  };

  // MONTH DAY [year] | DAY [of] MONTH [year] | the DAYth [of MONTH [year]]
  P.monthDay = function (i, dayMonthOnly) {
    var mw, dn, y;
    if (!dayMonthOnly && (mw = this.monthWord(i)) && this.spaced(mw.j) && (dn = this.dayNumber(mw.j))) {
      y = this.optYear(dn.j);
      return { type: 'md', m: mw.m, d: dn.d, y: y ? y.y : null, j: y ? y.j : dn.j, wordlike: mw.wordlike };
    }
    var k = i, the = false;
    if (!dayMonthOnly && this.w(k) === 'the' && this.spaced(k + 1)) { the = true; k++; }
    dn = this.dayNumber(k, the);
    if (!dn) return null;
    var after = dn.j;
    if (this.w(after) === 'of' && this.spaced(after)) after++;
    if (this.spaced(after) && (mw = this.monthWord(after))) {
      y = this.optYear(mw.j);
      return { type: 'md', m: mw.m, d: dn.d, y: y ? y.y : null, j: y ? y.j : mw.j, wordlike: mw.wordlike };
    }
    if (the) return { type: 'nth', d: dn.d, j: dn.j };
    return null;
  };

  // YYYY-MM-DD or M/D[/YY[YY]]
  P.numericDate = function (i) {
    var a = this.num(i);
    if (!a) return null;
    if (a.length === 4 && this.p(i + 1) === '-' && this.glued(i + 1) && this.glued(i + 2) && /^\d{1,2}$/.test(this.num(i + 2)) &&
        this.p(i + 3) === '-' && this.glued(i + 3) && this.glued(i + 4) && /^\d{1,2}$/.test(this.num(i + 4))) {
      return { type: 'md', y: +a, m: +this.num(i + 2), d: +this.num(i + 4), j: i + 5, explicit: true };
    }
    if (a.length > 2 || this.p(i + 1) !== '/' || !this.glued(i + 1) || !this.glued(i + 2)) return null;
    var b = this.num(i + 2);
    if (!b || b.length > 2) return null;
    var j = i + 3, y = null;
    if (this.p(j) === '/' && this.glued(j) && this.glued(j + 1)) {
      var c = this.num(j + 1);
      if (c.length === 2) y = 2000 + +c; else if (c.length === 4) y = +c; else return null;
      j += 2;
    }
    var m = +a, d = +b, swapped = false;
    if (m > 12 && d <= 12) { swapped = true; var x = m; m = d; d = x; }
    return { type: 'md', m: m, d: d, y: y, j: j, swapped: swapped, explicit: true, slash: true };
  };

  P.relative = function (i) {
    var v = this.w(i);
    if (v === 'today') return { type: 'rel', off: 0, j: i + 1 };
    if (v === 'tomorrow' || v === 'tmrw' || v === 'tmr') return { type: 'rel', off: 1, j: i + 1 };
    if (v === 'yesterday') return { type: 'rel', off: -1, j: i + 1 };
    var k = i;
    if (v === 'the' && this.w(i + 1) === 'day') k = i + 1;
    if (this.w(k) === 'day' && this.w(k + 1) === 'after' && this.w(k + 2) === 'tomorrow') return { type: 'rel', off: 2, j: k + 3 };
    if (v === 'next' && this.w(i + 1) === 'week' && this.spaced(i + 1)) return { type: 'nextweek', j: i + 2 };
    if (v === 'in' && this.spaced(i + 1)) {
      var raw = this.num(i + 1), count = raw ? (raw.length <= 4 ? +raw : -1) : (NUMBER_WORDS[this.w(i + 1)] || -1);
      var unit = this.w(i + 2);
      if (count >= 0 && count <= 3650 && this.spaced(i + 2)) {
        if (unit === 'day' || unit === 'days') return { type: 'rel', off: count, j: i + 3 };
        if (unit === 'week' || unit === 'weeks') return { type: 'rel', off: count * 7, j: i + 3 };
      }
    }
    return null;
  };

  // [this [coming] | coming | next] WEEKDAY
  P.weekday = function (i, ctx) {
    var k = i, mode = 'bare', v = this.w(i);
    if (v === 'this' && this.w(i + 1) === 'coming') { mode = 'this'; k = i + 2; }
    else if (v === 'this' || v === 'coming') { mode = 'this'; k = i + 1; }
    else if (v === 'next') { mode = 'next'; k = i + 1; }
    if (k > i && !this.spaced(k)) return null;
    var wv = this.w(k);
    if (!wv || !(wv in WEEKDAYS)) return null;
    var raw = this.t[k].raw;
    if (WORDLIKE_WEEKDAYS[wv] && mode === 'bare' && !ctx.cue && !ctx.range) {
      var capital = raw.charAt(0) !== raw.charAt(0).toLowerCase();
      if (!capital || this.atStart(k)) return null;
    }
    var j = k + 1;
    if (!FULL_WEEKDAYS[wv] && this.p(j) === '.' && this.glued(j)) j++;
    return { type: 'wd', w: WEEKDAYS[wv], mode: mode, j: j };
  };

  P.dateAtom = function (i, ctx) {
    return this.numericDate(i) || this.relative(i) || this.monthDay(i) || this.weekday(i, ctx);
  };

  // [on|by|due|from] DATE [SEP DATE] | until M/D
  P.datePhrase = function (i, noUntil) {
    var k = i, cue = false, from = false, until = false, v = this.w(i);
    if ((v === 'on' || v === 'by' || v === 'due') && this.spaced(i + 1)) { k = i + 1; cue = true; }
    else if (v === 'from' && this.spaced(i + 1)) { k = i + 1; from = true; }
    else if (v === 'until' && this.spaced(i + 1)) { k = i + 1; cue = until = true; }
    var range = until ? null : this.dateRange(k, noUntil);
    if (range && this.freeR(range.j)) return range;
    if (from) return null;
    var a = this.dateAtom(k, { cue: cue });
    if (!a || !this.freeR(a.j)) return null;
    var yearless = a.slash && a.y == null;
    if (until && !yearless) return null;            // "until" is a cue for slash dates only
    if (yearless && !cue) a.needsPlace = true;      // rule 6: start or end of the text
    a.start = i;
    return a;
  };

  P.dateRange = function (k, noUntil) {
    var rangeSep = function (self, pos) { return noUntil && self.w(pos) === 'until' ? -1 : self.sep(pos); };
    // "20-23 Dec"
    var d1 = this.dayNumber(k), s;
    if (d1 && (s = rangeSep(this, d1.j)) > 0) {
      var md = this.monthDay(s, true);
      if (md && md.type === 'md') return { type: 'range', a: { type: 'md', m: md.m, d: d1.d, y: md.y }, b: md, start: k, j: md.j };
    }
    var a = this.dateAtom(k, { range: true });
    if (!a || (s = rangeSep(this, a.j)) < 0 || !this.spaced(s) && DASHES.indexOf(this.p(a.j)) < 0) return null;
    var b = null;
    if (a.type === 'md' && a.slash && a.y == null) {
      b = this.numericDate(s);                       // "1/2-3 cups" is not a range
    } else if (a.type === 'md') {
      b = this.numericDate(s) || this.monthDay(s);
      if (!b) { var dn = this.dayNumber(s); if (dn) b = { type: 'daynum', d: dn.d, j: dn.j }; }
      if (b && b.type !== 'md' && b.type !== 'daynum') b = null;
    } else if (a.type === 'wd') {
      b = this.weekday(s, { range: true });
    } else if (a.type === 'rel') {
      b = this.dateAtom(s, { range: true });
      if (b && b.type === 'nth') b = null;
    }
    if (!b) return null;
    return { type: 'range', a: a, b: b, start: k, j: b.j };
  };

  // ---------- times ----------
  P.meridiem = function (i) {
    var v = this.w(i);
    if (v === 'am' || v === 'pm') return { mer: v.charAt(0), j: i + 1 };
    if ((v === 'a' || v === 'p') && this.p(i + 1) === '.' && this.glued(i + 1) && this.w(i + 2) === 'm' && this.glued(i + 2)) {
      var j = i + 3;
      if (this.p(j) === '.' && this.glued(j)) j++;
      return { mer: v, j: j };
    }
    return null;
  };
  // Bare time: noon | H[:MM] [am|pm] | H o'clock | half/quarter past/to H
  P.timeCore = function (i) {
    var v = this.w(i);
    if (v === 'noon' || v === 'midday') return { special: 'noon', j: i + 1 };
    if (v === 'midnight') return { special: 'midnight', j: i + 1 };
    var offset = null, k = i;
    if ((v === 'half' || v === 'quarter') && (this.w(i + 1) === 'past' || this.w(i + 1) === 'after' || (v === 'quarter' && this.w(i + 1) === 'to'))) {
      offset = v === 'half' ? 30 : this.w(i + 1) === 'to' ? -15 : 15;
      k = i + 2;
      if (!this.spaced(k)) return null;
    }
    var raw = this.num(k);
    if (!raw || raw.length > 2) return null;
    var h = +raw, m = 0, j = k + 1, form = 'hour';
    if (offset === null && this.p(j) === ':' && this.glued(j) && this.glued(j + 1) && this.num(j + 1).length === 2) {
      m = +this.num(j + 1); j += 2; form = 'colon';
    }
    var mer = this.meridiem(j);
    if (mer && (this.glued(j) || this.t[j].sp)) { j = mer.j; mer = mer.mer; }
    else {
      mer = null;
      if (offset === null && form === 'hour' && (this.w(j) === "o'clock" || this.w(j) === 'o’clock') && this.spaced(j)) { j++; form = 'oclock'; }
    }
    if (this.glued(j) && this.t[j].k !== 'p') return null;
    if (offset !== null) form = 'half';
    return { h: h, m: m, mer: mer, form: form, offset: offset, padded: raw.length === 2 && raw.charAt(0) === '0', j: j };
  };
  // Can a time stand without a cue? cue = "at"/"@"/"from"/"between".
  function standsAlone(c) {
    if (c.special || c.mer || c.form === 'oclock' || c.form === 'half') return true;
    if (c.form === 'colon') return c.padded || c.h >= 13 || c.h === 0 || c.m % 15 === 0;
    return false;
  }
  P.timePhrase = function (i) {
    var k = i, cue = false, v = this.w(i), p = this.p(i);
    if ((v === 'at' || p === '@') && k + 1 < this.n) { k = i + 1; cue = true; }
    var range = this.timeRange(k, cue);
    if (range) { range.start = i; return range; }
    if (cue && this.w(k) === 'between') return null;
    var c = this.timeCore(k);
    if (!c || !this.freeR(c.j)) return null;
    if (!cue && !standsAlone(c)) return null;
    c.type = 'time'; c.start = i;
    return c;
  };
  P.timeRange = function (k, cue) {
    var v = this.w(k), between = false;
    if ((v === 'from' || v === 'between') && this.spaced(k + 1)) { cue = true; between = v === 'between'; k++; }
    var a = this.timeCore(k);
    if (!a) return null;
    var s = this.sep(a.j, between ? AND_WORD : RANGE_WORDS);
    if (s < 0) return null;
    var b = this.timeCore(s);
    if (!b || !this.freeR(b.j)) return null;
    var ok = cue || a.mer || b.mer || a.special || b.special || (a.form === 'colon' && b.form === 'colon');
    if (!ok) return null;
    return { type: 'trange', a: a, b: b, j: b.j };
  };

  // ---------- periods and tags ----------
  P.period = function (i) {
    var v = this.w(i);
    if (v === 'tonight') return { value: 'evening', j: i + 1 };
    if ((v === 'this') && PERIOD_WORDS[this.w(i + 1)]) return { value: PERIOD_WORDS[this.w(i + 1)], j: i + 2 };
    if (v === 'in' && this.w(i + 1) === 'the' && PERIOD_WORDS[this.w(i + 2)]) return { value: PERIOD_WORDS[this.w(i + 2)], j: i + 3 };
    if (v === 'at' && this.w(i + 1) === 'night') return { value: 'evening', j: i + 2 };
    if (PERIOD_WORDS[v]) return { value: PERIOD_WORDS[v], j: i + 1 };
    if (v === 'night' && i > 0) {
      var prev = this.w(i - 1);
      if (NIGHT_AFTER[prev] || (prev in WEEKDAYS && FULL_WEEKDAYS[prev])) return { value: 'evening', j: i + 1 };
    }
    return null;
  };
  P.tag = function (i) {
    var p = this.p(i);
    if (p !== '#' && p !== '@') return null;
    var j = i + 1, body = '';
    while (j < this.n && this.glued(j) && (this.t[j].k !== 'p' || this.t[j].raw === '-' || this.t[j].raw === '_')) {
      if (this.blk[j]) return null;
      body += this.t[j].raw; j++;
    }
    if (!body || !this.freeR(j)) return null;
    return { body: body.toLowerCase(), j: j };
  };

  // ---------- deadlines, repeats, durations, someday ----------
  // { [on|by|due] DATE }: a "}" among the next 9 tokens (at most 8 inside).
  // ok: one single date fills the braces; otherwise the whole phrase is text.
  // quiet: a token inside is an ignored span, so the phrase is plain text.
  P.brace = function (i) {
    if (this.p(i) !== '{') return null;
    var close = -1, k;
    for (k = i + 1; k < this.n && k <= i + 9; k++) {
      var t = this.t[k];
      if (t.k === 'p' && t.raw === '{') return null;
      if (t.k === 'p' && t.raw === '}') { close = k; break; }
    }
    if (close < 0) return null;                     // unclosed: ordinary punctuation
    for (k = i + 1; k <= close; k++) if (this.blk[k]) return { quiet: true, j: close + 1 };
    var c = i + 1;
    if (DEADLINE_CUES[this.w(c)] && c + 1 < close && this.spaced(c + 1)) c++;
    var a = c < close ? this.dateAtom(c, { cue: true }) : null;
    return { ok: !!(a && a.j === close), atom: a, j: close + 1 };
  };

  // A weekday name after "every": short names need no capital.
  P.repeatDay = function (k) {
    var v = this.w(k);
    if (!v || WEEKDAYS[v] === undefined) return null;
    var j = k + 1;
    if (!FULL_WEEKDAYS[v] && this.p(j) === '.' && this.glued(j)) j++;
    if (this.glued(j) && this.t[j].k !== 'p') return null;
    return { w: WEEKDAYS[v], j: j };
  };
  // SPEC after "every". unit: true for the N-unit forms (the only ones "!" takes).
  P.repeatSpec = function (k) {
    var v = this.w(k), raw = this.num(k);
    if (REPEAT_BARE[v]) return { unit: REPEAT_BARE[v], every: 1, unitForm: true, j: k + 1 };
    if (raw || NUMBER_WORDS[v]) {
      var u = this.w(k + 1);
      if (!REPEAT_UNITS[u] || !this.spaced(k + 1)) return null;
      var n = raw ? (raw.length <= 4 ? +raw : 0) : NUMBER_WORDS[v];
      return { unit: REPEAT_UNITS[u], every: n, unitForm: true, bad: !(n >= 1 && n <= 999), j: k + 2 };
    }
    if (REPEAT_WEEKDAYS[v]) return { unit: 'week', every: 1, days: [1, 2, 3, 4, 5], j: k + 1 };
    if (REPEAT_PERIODS[v]) return { unit: 'day', every: 1, period: REPEAT_PERIODS[v], j: k + 1 };
    var d = this.repeatDay(k);
    if (!d) return null;
    var seen = Object.create(null), days = [], j = d.j;
    seen[d.w] = true; days.push(d.w);
    for (var guard = 0; guard < 32; guard++) {
      var m = j, sepd = false;
      if (this.p(m) === ',') { m++; sepd = true; }
      if (this.w(m) === 'and' && this.spaced(m)) { m++; sepd = false; }
      else if (this.p(m) === '&') { m++; sepd = true; }
      if (!(this.spaced(m) || sepd)) break;
      var nx = this.repeatDay(m);
      if (!nx) break;
      if (!seen[nx.w]) { seen[nx.w] = true; days.push(nx.w); }
      j = nx.j;
    }
    days.sort(function (x, y) { return x - y; });
    return { unit: 'week', every: 1, days: days, j: j };
  };
  // until DATE (one single date; a slash date counts as cued).
  P.untilPhrase = function (k) {
    if (this.w(k) !== 'until' || !this.spaced(k + 1)) return null;
    var a = this.dateAtom(k + 1, { cue: true });
    if (!a || !this.freeR(a.j)) return null;
    return { atom: a, i: k, j: a.j };
  };
  // every[!] SPEC [until DATE]. ok false: "!" with a form it does not take, or
  // an interval outside 1..999; the phrase then stays in the title.
  P.repeat = function (i) {
    if (this.w(i) !== 'every') return null;
    var k = i + 1, after = false;
    if (this.p(k) === '!' && this.glued(k)) { after = true; k++; }
    if (k >= this.n || !this.t[k].sp) return null;
    var s = this.repeatSpec(k);
    if (!s || !this.freeR(s.j)) return null;
    var out = { ok: !s.bad && (!after || s.unitForm), unit: s.unit, every: s.every, days: s.days, after: after, period: s.period, j: s.j };
    if (out.ok && s.j < this.n && this.t[s.j].sp) out.until = this.untilPhrase(s.j);
    return out;
  };
  // for H HU [M MU] | for M MU | for a|an hour. len in minutes, -1 when malformed.
  P.duration = function (i) {
    if (this.w(i) !== 'for' || !this.spaced(i + 1)) return null;
    var k = i + 1, v = this.w(k), len, j;
    if ((v === 'a' || v === 'an') && this.w(k + 1) === 'hour' && this.spaced(k + 1)) { len = 60; j = k + 2; }
    else {
      var raw = this.num(k), u = this.w(k + 1);
      if (!raw || raw.length > 4 || !u) return null;
      if (HOUR_UNITS[u]) {
        len = +raw * 60; j = k + 2;
        var mr = this.num(j);
        if (mr && mr.length <= 2 && MIN_UNITS[this.w(j + 1)]) { len = +mr > 59 ? -1 : len + +mr; j += 2; }
      } else if (MIN_UNITS[u]) { len = +raw; j = k + 2; }
      else return null;
    }
    if (this.glued(j) && this.t[j].k !== 'p') return null;
    if (!this.freeR(j)) return null;
    return { len: len, j: j };
  };
  P.someday = function (i) {
    return this.w(i) === 'someday' && this.freeR(i + 1) ? { j: i + 1 } : null;
  };

  // ---------- resolution ----------
  function resolveSingle(a, today, flags, text) {
    var tp = partsOf(today), n, y;
    if (a.type === 'rel') {
      n = today + a.off;
      if (a.off < 0) flags.push({ kind: 'past', text: text, assumed: isoOf(n) });
      return n;
    }
    if (a.type === 'nextweek') {
      n = today + 7 - (weekdayOf(today) + 6) % 7;
      flags.push({ kind: 'next-week', text: text, assumed: isoOf(n) });
      return n;
    }
    if (a.type === 'wd') {
      var dw = weekdayOf(today), ahead = (a.w - dw + 7) % 7;
      if (a.mode === 'next') {
        n = today + 7 - (dw + 6) % 7 + (a.w + 6) % 7;
        var nearest = today + (ahead || 7);
        if (n !== nearest) flags.push({ kind: 'next-weekday', text: text, assumed: isoOf(n), alternative: isoOf(nearest) });
        return n;
      }
      n = today + ahead;
      if (ahead === 0 && a.mode === 'bare') flags.push({ kind: 'weekday-is-today', text: text, assumed: isoOf(n), alternative: isoOf(n + 7) });
      return n;
    }
    if (a.type === 'nth') {
      if (a.d < 1 || a.d > 31) return null;
      for (var k = 0; k <= 12; k++) {
        var mm = tp.m + k, yy = tp.y + Math.floor((mm - 1) / 12);
        mm = (mm - 1) % 12 + 1;
        if (validYMD(yy, mm, a.d) && (n = dayNum(yy, mm, a.d)) >= today) {
          if (k > 0) flags.push({ kind: 'next-month', text: text, assumed: isoOf(n) });
          return n;
        }
      }
      return null;
    }
    if (a.type === 'md') {
      if (a.y != null) {
        if (!validYMD(a.y, a.m, a.d)) return null;
        n = dayNum(a.y, a.m, a.d);
        if (n < today) flags.push({ kind: 'past', text: text, assumed: isoOf(n) });
        return n;
      }
      for (y = tp.y; y <= tp.y + 8; y++) {
        if (validYMD(y, a.m, a.d) && (n = dayNum(y, a.m, a.d)) >= today) {
          if (y > tp.y) flags.push({ kind: 'next-year', text: text, assumed: isoOf(n) });
          return n;
        }
      }
      return null;
    }
    return null;
  }

  // Month-day ranges: b is a month-day or a bare day number.
  function resolveMDRange(a, b, today, flags, text) {
    var tp = partsOf(today), sm = a.m, sd = a.d, em, ed = b.d, crossMonth = false, crossYear = false;
    if (b.type === 'daynum') { em = sm; if (ed < sd) crossMonth = true; }
    else { em = b.m; if (em < sm) crossYear = true; else if (em === sm && ed < sd && b.y == null && a.y == null) return 'backwards'; }
    function build(ys) {
      var ey = b.y != null ? b.y : ys + (crossYear ? 1 : 0), emm = em;
      if (crossMonth) { emm = sm + 1; if (emm > 12) { emm = 1; ey++; } }
      if (!validYMD(ys, sm, sd) || !validYMD(ey, emm, ed)) return null;
      return [dayNum(ys, sm, sd), dayNum(ey, emm, ed)];
    }
    var r, ys = a.y != null ? a.y : b.y != null ? b.y - (sm > em ? 1 : 0) : null;
    if (ys != null) {
      r = build(ys);
      if (!r) return null;
      if (r[1] < r[0]) return 'backwards';
      if (r[1] < today) flags.push({ kind: 'past', text: text, assumed: isoOf(r[0]) });
      return r;
    }
    for (var y = tp.y - 1; y <= tp.y + 8; y++) {
      r = build(y);
      if (!r) continue;
      if (r[1] < r[0]) return 'backwards';
      if (r[1] >= today) {
        if (y > tp.y) flags.push({ kind: 'next-year', text: text, assumed: isoOf(r[0]) });
        if (r[0] < today) flags.push({ kind: 'started', text: text, assumed: isoOf(r[0]) });
        return r;
      }
    }
    return null;
  }

  function resolveDate(spec, today, flags, text) {
    if (spec.type !== 'range') {
      var n = resolveSingle(spec, today, flags, text);
      return n == null ? null : { day: n, end: null };
    }
    var a = spec.a, b = spec.b, r;
    if (a.type === 'md' && (b.type === 'md' || b.type === 'daynum')) {
      r = resolveMDRange(a, b, today, flags, text);
      if (r === 'backwards') {
        var s0 = resolveSingle(a, today, flags, text);
        if (s0 == null) return null;
        flags.push({ kind: 'end-before-start', text: text, assumed: isoOf(s0) });
        return { day: s0, end: null };
      }
      return r ? { day: r[0], end: r[1] > r[0] ? r[1] : null } : null;
    }
    var s = resolveSingle(a, today, flags, text);
    if (s == null) return null;
    var e;
    if (a.type === 'wd' && b.type === 'wd') e = s + ((b.w - a.w + 7) % 7 || 7);
    else e = resolveSingle(b, today, [], text);
    if (e == null) return null;
    if (e < s) { flags.push({ kind: 'end-before-start', text: text, assumed: isoOf(s) }); return { day: s, end: null }; }
    return { day: s, end: e > s ? e : null };
  }

  function wordlikeMonth(spec) {
    if (spec.type === 'md') return spec.wordlike;
    if (spec.type === 'range') return wordlikeMonth(spec.a) || wordlikeMonth(spec.b);
    return false;
  }

  // Minutes since midnight for one time, or null when impossible.
  function clockOf(c, period, bare) {
    if (c.special === 'noon') return 720;
    if (c.special === 'midnight') return 1439;
    var h = c.h, m = c.m, out;
    if (m > 59) return null;
    if (c.mer) {
      if (h < 1 || h > 12) return null;
      out = (h % 12 + (c.mer === 'p' ? 12 : 0)) * 60 + m;
    } else if (c.padded || h === 0 || h >= 13) {
      if (h > 23) return null;
      out = h * 60 + m;
    } else if (period) {
      out = (h % 12 + (period === 'morning' ? 0 : 12)) * 60 + m;
    } else {
      out = (h <= 7 ? h + 12 : h) * 60 + m;
      if (bare) bare.used = true;
    }
    if (c.offset) out = (out + c.offset + 1440) % 1440;
    return out;
  }
  function twelveHourCandidates(c) {
    if (c.special || c.mer || c.padded || c.h === 0 || c.h >= 13) return null;
    var base = (c.h % 12) * 60 + c.m + (c.offset || 0);
    return [(base + 1440) % 1440, (base + 720 + 1440) % 1440].sort(function (x, y) { return x - y; });
  }

  function resolveTime(spec, period, flags, text) {
    var bare = { used: false };
    if (spec.type === 'time') {
      var v = clockOf(spec, period, bare);
      if (v == null) return null;
      if (bare.used) flags.push({ kind: 'bare-hour', text: text, assumed: hhmm(v) });
      if (spec.special === 'midnight') flags.push({ kind: 'midnight', text: text, assumed: '23:59', alternative: '00:00' });
      return { time: v, end: null };
    }
    var a = spec.a, b = spec.b, s, e;
    if (!a.mer && b.mer && twelveHourCandidates(a)) {
      e = clockOf(b, null, null);
      if (e == null) return null;
      s = clockOf({ h: a.h, m: a.m, mer: b.mer, offset: a.offset }, null, null);
      if (s == null) return null;
      if (s > e) s = clockOf({ h: a.h, m: a.m, mer: b.mer === 'p' ? 'a' : 'p', offset: a.offset }, null, null);
    } else {
      s = clockOf(a, period, bare);
      if (s == null) return null;
      var cands = twelveHourCandidates(b);
      if (cands) {
        if (b.m > 59) return null;
        e = cands[0] > s ? cands[0] : cands[1] > s ? cands[1] : cands[0];
      } else e = clockOf(b, null, null);
      if (e == null) return null;
    }
    if (bare.used) flags.push({ kind: 'bare-hour', text: text, assumed: hhmm(s) });
    return { time: s, end: e };
  }

  // Caller spans: [{ start, end }] integer offsets into the input, 0 <= start <
  // end <= length. Anything else (and anything past the first 64) is ignored.
  function spansOf(v, len) {
    var out = [];
    if (!Array.isArray(v)) return out;
    for (var k = 0; k < v.length && out.length < 64; k++) {
      var x = v[k];
      if (!x || typeof x !== 'object') continue;
      var a = x.start, b = x.end;
      if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a < b && b <= len) out.push({ start: a, end: b });
    }
    return out;
  }

  function emptyResult(day) {
    return { title: '', day: day, end: '', time: '', endTime: '', kind: '', tags: [], period: '', deadline: '', repeat: null, someday: false, matches: [], ambiguous: [] };
  }

  function run(text, opts) {
    var raw = typeof text === 'string' ? text : '';
    var norm = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u2028\u2029\u2060\ufeff]/g, ' ');
    var todayStr = opts && typeof opts === 'object' ? opts.today : undefined;
    var today = parseToday(todayStr);
    var res = emptyResult(today == null ? '' : isoOf(today));
    var flags = res.ambiguous;
    if (today == null) flags.push({ kind: 'bad-today', text: String(typeof todayStr === 'string' ? todayStr : '') });

    var scan = norm;
    if (norm.length > MAX_SCAN) {
      var cut = norm.lastIndexOf(' ', MAX_SCAN);
      scan = norm.slice(0, cut > 0 ? cut : MAX_SCAN);
      flags.push({ kind: 'truncated', text: '', assumed: String(scan.length) });
    }

    var o = opts && typeof opts === 'object' ? opts : {};
    var ignore = spansOf(o.ignore, raw.length), forced = spansOf(o.dates, raw.length);

    // 1. find candidate phrases, left to right
    var tokens = tokenize(scan), blk = tokens.map(function (t) {
      return ignore.some(function (g) { return t.s < g.end && t.e > g.start; });
    });
    var ps = new Parser(tokens, blk), items = [], i = 0, r, seenRepeat = false;
    while (i < ps.n) {
      if (blk[i]) { i++; continue; }
      // Braces are read before the left-edge check, so "x{Fri}" is still a deadline phrase.
      if ((r = ps.brace(i))) {
        if (!r.quiet) items.push({ field: r.ok ? 'deadline' : 'baddeadline', spec: r, i: i, j: r.j });
        i = r.j; continue;
      }
      if (!ps.freeL(i)) { i++; continue; }
      if ((r = ps.repeat(i))) {
        var rep = { field: 'repeat', spec: r, i: i, j: r.j };
        items.push(rep);
        if (r.ok) seenRepeat = true;
        if (r.until) { items.push({ field: 'until', spec: r.until, i: r.until.i, j: r.until.j, owner: rep }); r = r.until; }
      }
      else if (seenRepeat && (r = ps.untilPhrase(i))) items.push({ field: 'until', spec: r, i: i, j: r.j });
      else if ((r = ps.duration(i))) items.push({ field: 'duration', spec: r, i: i, j: r.j });
      else if ((r = ps.datePhrase(i, seenRepeat))) items.push({ field: 'day', spec: r, i: i, j: r.j });
      else if ((r = ps.timePhrase(i))) items.push({ field: 'time', spec: r, i: i, j: r.j });
      else if ((r = ps.period(i)) && ps.freeR(r.j)) items.push({ field: 'period', spec: r, i: i, j: r.j });
      else if ((r = ps.tag(i))) items.push({ field: 'tag', spec: r, i: i, j: r.j });
      else if ((r = ps.someday(i))) items.push({ field: 'someday', spec: r, i: i, j: r.j });
      else { flagLooseInvalid(ps, i, raw, flags); i++; continue; }
      i = r.j;
    }
    items.forEach(function (it) {
      it.start = ps.t[it.i].s; it.end = ps.t[it.j - 1].e; it.text = raw.slice(it.start, it.end);
    });
    items = placeSlashDates(ps, items, today, flags, forced);
    items = placeSomeday(ps, items);
    // An explicitly chosen date wins over every other date phrase.
    items = items.filter(function (it) { return it.forced; }).concat(items.filter(function (it) { return !it.forced; }));

    // 2. resolve
    var absorbed = [], periodValue = '', dayWin = null, timeWin = null, tagSet = Object.create(null), tagCount = 0, tagOverflow = false;
    var timeItem = null, repeatWin = null, deadlineWin = null, deadlineItem = null, deferred = [];
    items.forEach(function (it) {
      if (it.field === 'period') { if (!periodValue) periodValue = it.spec.value; absorbed.push(it); }
      else if (it.field === 'repeat' && it.spec.ok && !repeatWin) {
        repeatWin = it;                                     // rule 13: the first repeat wins
        if (it.spec.period && !periodValue) periodValue = it.spec.period;
      }
    });
    items.forEach(function (it) {
      var before = flags.length;
      it.notes = [];
      resolveItem(it);
      // Every note about a phrase carries that phrase's span.
      for (var k = before; k < flags.length; k++) {
        if (flags[k].start == null) { flags[k].start = it.start; flags[k].end = it.end; }
        it.notes.push(flags[k]);
      }
    });
    function resolveItem(it) {
      if (it.field === 'deadline') {
        if (today == null) return;                           // like dates: left in the title
        var dl = [], dn = resolveSingle(it.spec.atom, today, dl, it.text);
        if (dn == null || dn >= dayNum(9999, 12, 31)) { flags.push({ kind: 'invalid-deadline', text: it.text }); return; }
        if (deadlineWin != null) { flags.push({ kind: 'extra-deadline', text: it.text }); return; }
        deadlineWin = dn; deadlineItem = it; absorbed.push(it);
        if (wordlikeMonth(it.spec.atom)) dl.unshift({ kind: 'month-word', text: it.text });
        if (it.spec.atom.swapped) dl.unshift({ kind: 'day-month', text: it.text, assumed: isoOf(dn) });
        Array.prototype.push.apply(flags, dl.map(about('deadline')));
      } else if (it.field === 'baddeadline') {
        flags.push({ kind: 'invalid-deadline', text: it.text });
      } else if (it.field === 'repeat') {
        if (!it.spec.ok) flags.push({ kind: 'invalid-repeat', text: it.text });
        else if (it === repeatWin) absorbed.push(it);
        else flags.push({ kind: 'extra-repeat', text: it.text });
      } else if (it.field === 'until' || it.field === 'duration' || it.field === 'someday') {
        deferred.push(it);
      } else if (it.field === 'day') {
        if (today == null) return;
        var local = [], d = resolveDate(it.spec, today, local, it.text);
        if (!d || d.day >= dayNum(9999, 12, 31) || (d.end != null && d.end >= dayNum(9999, 12, 31))) { flags.push({ kind: 'invalid-date', text: it.text }); return; }
        if (!dayWin) {
          dayWin = d; absorbed.push(it);
          if (wordlikeMonth(it.spec)) flags.push({ kind: 'month-word', text: it.text });
          if (it.spec.swapped) flags.push({ kind: 'day-month', text: it.text, assumed: isoOf(d.day) });
          Array.prototype.push.apply(flags, local);
          if (it.forced) flags.push({ kind: 'chosen-date', text: it.text, assumed: isoOf(d.day) });
        } else if (d.day === dayWin.day && d.end === dayWin.end) absorbed.push(it);
        else flags.push({ kind: 'extra-date', text: it.text });
      } else if (it.field === 'time') {
        var lf = [], t = resolveTime(it.spec, periodValue, lf, it.text);
        if (!t) { flags.push({ kind: 'invalid-time', text: it.text }); return; }
        if (!timeWin) { timeWin = t; timeItem = it; absorbed.push(it); Array.prototype.push.apply(flags, lf); }
        else flags.push({ kind: 'extra-time', text: it.text });
      } else if (it.field === 'tag') {
        var body = it.spec.body;
        if (!TAG_RE.test(body)) { flags.push({ kind: 'bad-tag', text: it.text }); return; }
        if (tagSet[body]) { absorbed.push(it); return; }
        if (tagCount >= 8) { if (!tagOverflow) flags.push({ kind: 'too-many-tags', text: it.text }); tagOverflow = true; return; }
        tagSet[body] = true; tagCount++; absorbed.push(it);
      }
    }

    if (dayWin) { res.day = isoOf(dayWin.day); if (dayWin.end != null) res.end = isoOf(dayWin.end); }
    function note(it, n) { n.start = it.start; n.end = it.end; flags.push(n); return n; }

    // Rule 18: someday, only when no date phrase and no repeat was accepted.
    var somedays = deferred.filter(function (it) { return it.field === 'someday'; });
    if (somedays.length) {
      if (dayWin || repeatWin) somedays.forEach(function (it) { note(it, { kind: 'someday-with-date', text: it.text }); });
      else {
        res.someday = true; res.day = SOMEDAY; res.end = '';
        somedays.forEach(function (it) { absorbed.push(it); });
        if (timeItem) {                                      // a time stays in the title
          absorbed.splice(absorbed.indexOf(timeItem), 1);
          for (var q = flags.length - 1; q >= 0; q--) if (timeItem.notes.indexOf(flags[q]) >= 0) flags.splice(q, 1);
          note(timeItem, { kind: 'extra-time', text: timeItem.text });
          timeWin = null; timeItem = null;
        }
      }
    }

    // Rule 14: with no date phrase the first occurrence is the first rule date
    // on or after today.
    if (repeatWin && !dayWin && today != null) {
      var first = today, rs = repeatWin.spec;
      if (rs.days && rs.days.length) {
        var dw = weekdayOf(today), best = 7;
        rs.days.forEach(function (d) { best = Math.min(best, (d - dw + 7) % 7); });
        first = today + best;
      }
      res.day = isoOf(first);
      if (first !== today) note(repeatWin, { kind: 'repeat-first', text: repeatWin.text, assumed: res.day });
    }

    // Rule 15: until, only for the winning repeat.
    var untilWin = null;
    deferred.forEach(function (it) {
      if (it.field !== 'until' || !repeatWin || today == null) return;
      if (it.owner && it.owner !== repeatWin) return;      // belongs to a repeat left in the title
      var ul = [], un = resolveSingle(it.spec.atom, today, ul, it.text);
      if (un == null) { note(it, { kind: 'invalid-date', text: it.text, field: 'repeat' }); return; }
      if (untilWin != null) {
        if (un === untilWin) absorbed.push(it); else note(it, { kind: 'extra-date', text: it.text, field: 'repeat' });
        return;
      }
      absorbed.push(it);
      if (res.day && un < parseToday(res.day)) { note(it, { kind: 'end-before-start', text: it.text, field: 'repeat', assumed: res.day }); return; }
      untilWin = un;
      if (wordlikeMonth(it.spec.atom)) ul.unshift({ kind: 'month-word', text: it.text });
      if (it.spec.atom.swapped) ul.unshift({ kind: 'day-month', text: it.text, assumed: isoOf(un) });
      ul.map(about('repeat')).forEach(function (n) { note(it, n); });
    });

    // Rule 17: a duration needs exactly one start time and no end time.
    var durationDone = false;
    deferred.forEach(function (it) {
      if (it.field !== 'duration' || !timeWin) return;      // no time: ordinary title text
      if (durationDone || timeWin.end != null) { note(it, { kind: 'extra-time', text: it.text }); return; }
      var len = it.spec.len;
      if (!(len >= 1 && len < 1440)) { note(it, { kind: 'invalid-time', text: it.text }); return; }
      timeWin.end = (timeWin.time + len) % 1440;
      durationDone = true; absorbed.push(it);
    });

    if (repeatWin) {
      var sp = repeatWin.spec, rep = { unit: sp.unit, every: sp.every };
      if (sp.days) rep.days = sp.days.slice();
      if (sp.after) rep.after = true;
      if (untilWin != null) rep.until = isoOf(untilWin);
      res.repeat = rep;
    }
    if (deadlineWin != null) {
      res.deadline = isoOf(deadlineWin);
      if (res.day && !res.someday && res.deadline < res.day) note(deadlineItem, { kind: 'deadline-before-day', text: deadlineItem.text, field: 'deadline', assumed: res.deadline });
    }

    if (timeWin) {
      res.time = hhmm(timeWin.time); res.kind = 'event';
      if (timeWin.end != null) {
        if (timeWin.end === timeWin.time) flags.push({ kind: 'zero-length', text: res.time });
        else {
          res.endTime = hhmm(timeWin.end);
          if (timeWin.end < timeWin.time && res.day) {
            if (!res.end) res.end = isoOf(parseToday(res.day) + 1);
            flags.push({ kind: 'overnight', text: res.time + '-' + res.endTime, assumed: res.end });
          }
        }
      }
    } else res.period = periodValue;
    // Rule 16: a deadline or a repeat makes it a task, even with a time.
    if (timeWin && (repeatWin || deadlineWin != null)) {
      res.kind = '';
      note(timeItem, { kind: 'task-only', text: timeItem.text });
    }
    res.tags = Object.keys(tagSet).sort();

    absorbed.sort(function (x, y) { return x.start - y.start; });
    res.matches = absorbed.map(function (it) { return { field: it.field === 'until' ? 'repeat' : it.field, text: it.text, start: it.start, end: it.end }; });
    res.title = buildTitle(norm, absorbed);
    return res;
  }

  // Rule 6: a yearless M/D with no word cue is a date only when it stands at the
  // start or end of the text, with nothing but times, tags, periods and
  // punctuation between it and that edge, and is month first. Otherwise it
  // stays in the title, flagged "fraction" with the date reading as alternative.
  function placeSlashDates(ps, items, today, flags, forced) {
    var side = [];
    items.forEach(function (it) {
      if (it.field === 'time' || it.field === 'tag' || it.field === 'period' || it.field === 'deadline') for (var k = it.i; k < it.j; k++) side[k] = true;
    });
    function clear(from, to) {
      for (var k = from; k < to; k++) if (!side[k] && ps.t[k].k !== 'p') return false;
      return true;
    }
    return items.filter(function (it) {
      var sp = it.spec;
      if (it.field !== 'day' || !sp.needsPlace) return true;
      if (forced.some(function (f) { return f.start === it.start && f.end === it.end; })) { it.forced = true; return true; }
      if (!sp.swapped && (clear(0, it.i) || clear(it.j, ps.n))) return true;
      if (today != null) {
        var n = resolveSingle(sp, today, [], it.text);
        if (n != null) flags.push({ kind: 'fraction', text: it.text, start: it.start, end: it.end, alternative: isoOf(n) });
      }
      return false;
    });
  }

  // Rule 18: "someday" counts only as the very first or very last word, with
  // nothing but tags and punctuation between it and that edge. Elsewhere it is
  // an ordinary word, with no note.
  function placeSomeday(ps, items) {
    var side = [];
    items.forEach(function (it) {
      if (it.field === 'tag') for (var k = it.i; k < it.j; k++) side[k] = true;
    });
    function clear(from, to) {
      for (var k = from; k < to; k++) if (!side[k] && ps.t[k].k !== 'p') return false;
      return true;
    }
    return items.filter(function (it) {
      return it.field !== 'someday' || clear(0, it.i) || clear(it.j, ps.n);
    });
  }

  // Notes about the deadline or the repeat's end say which field they are
  // about and carry no alternative: a switch offered there would move the day.
  function about(field) {
    return function (n) { var o = { kind: n.kind, text: n.text, field: field }; if (n.assumed) o.assumed = n.assumed; return o; };
  }

  // Report obviously impossible dates and times that no rule accepted.
  function flagLooseInvalid(ps, i, raw, flags) {
    var a = ps.num(i);
    if (!a || !ps.freeL(i)) return;
    if (ps.p(i + 1) === ':' && ps.glued(i + 1) && ps.num(i + 2).length === 2 && a.length <= 2 && (+a > 23 || +ps.num(i + 2) > 59)) {
      flags.push({ kind: 'invalid-time', text: raw.slice(ps.t[i].s, ps.t[i + 2].e), start: ps.t[i].s, end: ps.t[i + 2].e });
    } else if (a.length <= 2 && ps.glued(i + 1) && /^(am|pm)$/.test(ps.w(i + 1)) && (+a > 12 || +a === 0)) {
      flags.push({ kind: 'invalid-time', text: raw.slice(ps.t[i].s, ps.t[i + 1].e), start: ps.t[i].s, end: ps.t[i + 1].e });
    }
  }

  function buildTitle(norm, absorbed) {
    if (!absorbed.length) return norm.replace(/\s+/g, ' ').trim();
    var out = '', pos = 0;
    absorbed.forEach(function (it) { out += norm.slice(pos, it.start) + ' '; pos = it.end; });
    out += norm.slice(pos);
    out = out.replace(/\s+/g, ' ')
      .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/ ([,.;:!?])/g, '$1')
      .replace(/,(\s*,)+/g, ',')
      .replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, '');
    return out.replace(/\s+/g, ' ').trim();
  }

  function parse(text, opts) {
    try { return run(text, opts); }
    catch (e) {
      var r = emptyResult(opts && typeof opts === 'object' && parseToday(opts.today) != null ? opts.today : '');
      r.title = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
      r.ambiguous.push({ kind: 'error', text: '' });
      return r;
    }
  }

  var api = { parse: parse };
  root.QuickEntry = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
