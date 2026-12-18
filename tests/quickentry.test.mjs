// QuickEntry: deterministic plain-English parser for the capture form.
// Loads quickentry.js the way the browser does (a plain script that sets
// window.QuickEntry) inside a node vm sandbox, then checks it table by table.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox = {window: {}};
vm.runInNewContext(readFileSync(new URL('../quickentry.js', import.meta.url), 'utf8'), sandbox);
const QE = sandbox.window.QuickEntry;
// Objects come from another realm; JSON round trip gives plain local objects.
const parse = (text, today = '2026-12-16') => JSON.parse(JSON.stringify(QE.parse(text, {today})));
const kinds = r => r.ambiguous.map(a => a.kind);
const T = '2026-12-16'; // a Wednesday

function check(input, expect, today = T) {
  const r = parse(input, today);
  for (const [k, v] of Object.entries(expect)) {
    if (k === 'flags') {
      for (const f of v) assert.ok(kinds(r).includes(f), `${JSON.stringify(input)}: expected flag ${f}, got ${JSON.stringify(r.ambiguous)}`);
    } else if (k === 'noFlags') {
      for (const f of v) assert.ok(!kinds(r).includes(f), `${JSON.stringify(input)}: unexpected flag ${f} in ${JSON.stringify(r.ambiguous)}`);
    } else {
      assert.deepEqual(r[k], v, `${JSON.stringify(input)} (today ${today}): field ${k}; got ${JSON.stringify(r)}`);
    }
  }
  return r;
}

const iso = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
const wday = s => new Date(s + 'T12:00:00Z').getUTCDay();
const add = (s, n) => new Date(Date.parse(s + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const diff = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);

test('API shape and exported surface', () => {
  assert.equal(typeof QE.parse, 'function');
  const r = parse('buy milk');
  // deadline, repeat and someday were added with rules 12-18.
  assert.deepEqual(Object.keys(r).sort(), ['ambiguous', 'day', 'deadline', 'end', 'endTime', 'kind', 'matches', 'period', 'repeat', 'someday', 'tags', 'time', 'title'].sort());
  assert.deepEqual(r, {title: 'buy milk', day: T, end: '', time: '', endTime: '', kind: '', tags: [], period: '', deadline: '', repeat: null, someday: false, matches: [], ambiguous: []});
});

test('Required examples', () => {
  check('run Thursday noon', {title: 'run', day: '2026-12-17', time: '12:00', kind: 'event', end: '', endTime: ''});
  check('French lesson tomorrow 7pm', {title: 'French lesson', day: '2026-12-17', time: '19:00', kind: 'event'});
});

const DAY_CASES = [
  ['call mom today', 'call mom', '2026-12-16'],
  ['pay rent tomorrow', 'pay rent', '2026-12-17'],
  ['pay rent tmrw', 'pay rent', '2026-12-17'],
  ['TOMORROW buy eggs', 'buy eggs', '2026-12-17'],
  ['dentist day after tomorrow', 'dentist', '2026-12-18'],
  ['dentist the day after tomorrow', 'dentist', '2026-12-18'],
  ['gym Friday', 'gym', '2026-12-18'],
  ['gym fri', 'gym', '2026-12-18'],
  ['gym Fri.', 'gym', '2026-12-18'],
  ['gym Mon', 'gym', '2026-12-21'],
  ['gym monday', 'gym', '2026-12-21'],
  ['gym tues', 'gym', '2026-12-22'],
  ['gym tue', 'gym', '2026-12-22'],
  ['gym thurs', 'gym', '2026-12-17'],
  ['gym thur', 'gym', '2026-12-17'],
  ['gym thu', 'gym', '2026-12-17'],
  ['gym Saturday', 'gym', '2026-12-19'],
  ['gym Sunday', 'gym', '2026-12-20'],
  ['gym Sat', 'gym', '2026-12-19'],
  ['GYM SAT', 'GYM', '2026-12-19'],
  ['gym on sat', 'gym', '2026-12-19'],
  ['brunch this sun', 'brunch', '2026-12-20'],
  ['this Friday dinner', 'dinner', '2026-12-18'],
  ['dinner this coming Friday', 'dinner', '2026-12-18'],
  ['next Thursday review', 'review', '2026-12-24'],
  ['next Friday party', 'party', '2026-12-25'],
  ['next Monday standup', 'standup', '2026-12-21'],
  ['next week plan trip', 'plan trip', '2026-12-21'],
  ['call back in 3 days', 'call back', '2026-12-19'],
  ['call back in three days', 'call back', '2026-12-19'],
  ['call back in 1 day', 'call back', '2026-12-17'],
  ['renew in 2 weeks', 'renew', '2026-12-30'],
  ['renew in a week', 'renew', '2026-12-23'],
  ['party Dec 20', 'party', '2026-12-20'],
  ['party Dec. 20', 'party', '2026-12-20'],
  ['party December 20th', 'party', '2026-12-20'],
  ['party 20 Dec', 'party', '2026-12-20'],
  ['party 20th of December', 'party', '2026-12-20'],
  ['party 12/20', 'party', '2026-12-20'],
  ['party 12/20/2027', 'party', '2027-12-20'],
  ['party 12/20/27', 'party', '2027-12-20'],
  ['party 2026-12-20', 'party', '2026-12-20'],
  ['party Dec 20, 2027', 'party', '2027-12-20'],
  ['party Dec 20 2027', 'party', '2027-12-20'],
  ['party the 20th', 'party', '2026-12-20'],
  ['party on the 20th', 'party', '2026-12-20'],
  ['party on Dec 20', 'party', '2026-12-20'],
  ['pay rent by Friday', 'pay rent', '2026-12-18'],
  ['taxes due Friday', 'taxes', '2026-12-18'],
  ['Dec 16 recital', 'recital', '2026-12-16'],
];

test('Date phrases land on the right day and leave the right title', () => {
  for (const [input, title, day] of DAY_CASES) check(input, {title, day, kind: '', time: ''});
  assert.ok(DAY_CASES.length >= 50);
});

test('Year and month rollover is applied and flagged', () => {
  check('party Dec 10', {day: '2027-12-10', flags: ['next-year']});
  check('party Jan 5', {day: '2027-01-05', flags: ['next-year']});
  check('pay the 10th', {day: '2027-01-10', flags: ['next-month']});
  check('pay the 31st', {day: '2026-12-31', noFlags: ['next-month']});
  check('pay the 31st', {day: '2026-12-31', flags: ['next-month']}, '2026-11-05'); // November has no 31st
  check('leap Feb 29', {day: '2028-02-29', flags: ['next-year']});
  check('party Dec 20', {noFlags: ['next-year']});
  const r = parse('party Dec 10');
  const note = r.ambiguous.find(a => a.kind === 'next-year');
  assert.equal(note.assumed, '2027-12-10');
});

test('Explicit past dates and yesterday are allowed but flagged', () => {
  check('log run yesterday', {title: 'log run', day: '2026-12-15', flags: ['past']});
  check('log 2026-12-01', {day: '2026-12-01', flags: ['past']});
  check('log 12/1/2026', {day: '2026-12-01', flags: ['past']});
});

test('Weekday ambiguity rules', () => {
  // A bare weekday that is today means today; the UI is offered next week.
  const r = check('gym Wednesday', {title: 'gym', day: '2026-12-16', flags: ['weekday-is-today']});
  const n = r.ambiguous.find(a => a.kind === 'weekday-is-today');
  assert.equal(n.assumed, '2026-12-16');
  assert.equal(n.alternative, '2026-12-23');
  // "this" names the same day without a flag.
  check('gym this Wednesday', {day: '2026-12-16', noFlags: ['weekday-is-today']});
  // "next X" is X in next week (weeks start Monday); flagged when it skips the nearest X.
  const nf = check('next Friday', {day: '2026-12-25', flags: ['next-weekday']});
  assert.equal(nf.ambiguous.find(a => a.kind === 'next-weekday').alternative, '2026-12-18');
  check('next Monday', {day: '2026-12-21', noFlags: ['next-weekday']});
  check('next Wednesday', {day: '2026-12-23'});
  // On a Sunday "next Monday" is tomorrow (next week starts tomorrow).
  check('next Monday', {day: '2026-12-21'}, '2026-12-20');
  check('next Sunday', {day: '2026-12-27'}, '2026-12-20');
  check('next week', {day: '2026-12-21', flags: ['next-week']});
});

test('Times', () => {
  const cases = [
    ['call 7pm', '19:00'], ['call 7 pm', '19:00'], ['call 7:30 pm', '19:30'], ['call 7:30pm', '19:30'],
    ['call 7 p.m.', '19:00'], ['call 7 P.M.', '19:00'], ['call 6:45am', '06:45'], ['call 10am', '10:00'],
    ['call 19:00', '19:00'], ['call 09:00', '09:00'], ['call 00:30', '00:30'], ['call noon', '12:00'],
    ['call at noon', '12:00'], ['call midday', '12:00'], ['call 12am', '00:00'], ['call 12pm', '12:00'],
    ['call 12:30am', '00:30'], ['call @7pm', '19:00'], ['call @ 7pm', '19:00'], ['call at 7pm', '19:00'],
    ['call at 7 tonight', '19:00'], ['call at 8 tomorrow morning', '08:00'], ['call at 2 in the afternoon', '14:00'],
    ['call at 9 in the evening', '21:00'], ['call half past 7 pm', '19:30'],
  ];
  for (const [input, time] of cases) check(input, {title: 'call', time, kind: 'event', period: ''});
});

test('Bare hours use a predictable default and are flagged', () => {
  const r = check('call at 7', {title: 'call', time: '19:00', flags: ['bare-hour']});
  assert.deepEqual(r.ambiguous.find(a => a.kind === 'bare-hour'), {kind: 'bare-hour', text: 'at 7', assumed: '19:00', start: 5, end: 9});
  check('call at 1', {time: '13:00', flags: ['bare-hour']});
  check('call at 8', {time: '08:00', flags: ['bare-hour']});
  check('call at 11', {time: '11:00', flags: ['bare-hour']});
  check('call at 12', {time: '12:00', flags: ['bare-hour']}); // "12" means noon
  check('call at 10:30', {time: '10:30', flags: ['bare-hour']});
  check('call 9:00', {title: 'call', time: '09:00', flags: ['bare-hour']});
  check('call 7 o\'clock', {title: 'call', time: '19:00', flags: ['bare-hour']});
  check('call 7 o’clock', {title: 'call', time: '19:00', flags: ['bare-hour']});
  check('call half past 7', {title: 'call', time: '19:30', flags: ['bare-hour']});
  check('call quarter to 8', {title: 'call', time: '07:45', flags: ['bare-hour']});
  check('call at 7 tonight', {noFlags: ['bare-hour']});
  check('call at 7 in the morning', {time: '07:00', noFlags: ['bare-hour']});
  check('call at 13', {time: '13:00', noFlags: ['bare-hour']});
  check('call 09:00', {noFlags: ['bare-hour']});
  check('party midnight', {time: '23:59', flags: ['midnight']});
});

test('Time ranges', () => {
  check('meet 2-3pm', {title: 'meet', time: '14:00', endTime: '15:00', kind: 'event'});
  check('meet 2–3pm', {time: '14:00', endTime: '15:00'});
  check('meet 2pm to 3:30pm', {title: 'meet', time: '14:00', endTime: '15:30'});
  check('meet 2pm - 3:30pm', {time: '14:00', endTime: '15:30'});
  check('meet from 9 to 11', {title: 'meet', time: '09:00', endTime: '11:00', flags: ['bare-hour']});
  check('meet from 2 to 4', {time: '14:00', endTime: '16:00', flags: ['bare-hour']});
  check('meet 11-1pm', {time: '11:00', endTime: '13:00'});
  check('meet 11am-1', {time: '11:00', endTime: '13:00'});
  check('meet between 2 and 4pm', {title: 'meet', time: '14:00', endTime: '16:00'});
  check('meet 10:00-11:30', {time: '10:00', endTime: '11:30'});
  check('meet 9am-5pm Friday', {title: 'meet', day: '2026-12-18', time: '09:00', endTime: '17:00'});
  // A bare "9-5" with no cue stays in the title.
  check('9-5 shift', {title: '9-5 shift', time: '', kind: ''});
});

test('End time before start time runs past midnight; equal times drop the end', () => {
  check('party 10pm-1am', {time: '22:00', endTime: '01:00', day: T, end: '2026-12-17', flags: ['overnight']});
  check('shift 3pm-2pm Friday', {time: '15:00', endTime: '14:00', day: '2026-12-18', end: '2026-12-19', flags: ['overnight']});
  check('call 2pm-2pm', {time: '14:00', endTime: '', flags: ['zero-length']});
});

test('Date ranges', () => {
  check('trip Fri-Sun', {title: 'trip', day: '2026-12-18', end: '2026-12-20'});
  check('trip Friday to Sunday', {title: 'trip', day: '2026-12-18', end: '2026-12-20'});
  check('trip Fri through Sun', {day: '2026-12-18', end: '2026-12-20'});
  check('trip sat-sun', {title: 'trip', day: '2026-12-19', end: '2026-12-20'});
  check('work Mon-Fri', {day: '2026-12-21', end: '2026-12-25'});
  check('work Mon–Mon', {day: '2026-12-21', end: '2026-12-28'});
  check('trip Dec 20 to 23', {title: 'trip', day: '2026-12-20', end: '2026-12-23'});
  check('trip Dec 20-23', {day: '2026-12-20', end: '2026-12-23'});
  check('trip Dec 20 - Dec 23', {day: '2026-12-20', end: '2026-12-23'});
  check('trip from Dec 20 to Dec 23', {title: 'trip', day: '2026-12-20', end: '2026-12-23'});
  check('trip 20-23 Dec', {title: 'trip', day: '2026-12-20', end: '2026-12-23'});
  check('trip Dec 30 - Jan 2', {title: 'trip', day: '2026-12-30', end: '2027-01-02', noFlags: ['next-year']});
  check('trip Dec 30 to 2', {day: '2026-12-30', end: '2027-01-02'});
  check('trip 12/20-12/23', {day: '2026-12-20', end: '2026-12-23'});
  check('trip today to Friday', {day: T, end: '2026-12-18'});
  // A range already under way keeps its start, flagged.
  check('trip Dec 30 - Jan 2', {day: '2026-12-30', end: '2027-01-02', flags: ['started']}, '2027-01-01');
  // A range wholly in the past rolls to next year.
  check('trip Dec 1-3', {day: '2027-12-01', end: '2027-12-03', flags: ['next-year']});
  // End before start with explicit dates keeps the start and drops the end.
  check('trip Dec 20 to Dec 18 2026', {day: '2026-12-20', end: '', flags: ['end-before-start']});
});

test('Tags', () => {
  check('@calls ring Bob #Study', {title: 'ring Bob', tags: ['calls', 'study']});
  check('ring Bob #b #a #B', {title: 'ring Bob', tags: ['a', 'b']});
  check('plan #study-group', {title: 'plan', tags: ['study-group']});
  check('mail bob@example.com', {title: 'mail bob@example.com', tags: []});
  check('issue#5 fix', {title: 'issue#5 fix', tags: []});
  check('x #_bad', {title: 'x #_bad', tags: []});
  const long = '#' + 'a'.repeat(30);
  check('x ' + long, {title: 'x ' + long, tags: [], flags: ['bad-tag']});
  const nine = 'x #i #h #g #f #e #d #c #b #a';
  const r = check(nine, {flags: ['too-many-tags']});
  assert.equal(r.tags.length, 8);
  assert.deepEqual(r.tags, ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']); // first eight written
  assert.equal(r.title, 'x #a');
  for (const t of r.tags) assert.match(t, /^[a-z0-9][a-z0-9-]{0,23}$/);
  check('#7pm practice', {tags: ['7pm'], time: ''});
});

test('Numbers that belong to the title stay there', () => {
  for (const s of ['read 20 pages', 'chapter 7', 'call 555 1234', '5k run', 'run 5 miles', 'read John 3:16',
    'Psalm 23', 'buy 2 dozen eggs', 'room 101', 'top 10 list', 'read 20 pages carefully', 'lift 3x10', '1st draft', 'v2.0 release']) {
    check(s, {title: s, day: T, time: '', kind: '', end: '', matches: []});
  }
  check('read 20 pages tomorrow', {title: 'read 20 pages', day: '2026-12-17'});
  check('chapter 7 at 9pm', {title: 'chapter 7', time: '21:00'});
});

test('Words that only look like dates stay in the title', () => {
  for (const s of ['may the force be with you', 'March on', 'Saturn notes', 'Sun salutations', 'sit in the sun',
    'gym sat', 'get wed', 'Mondays are rough', "finish today's report", 'Fridays off', 'sundae', 'monday-ish',
    'movie night', 'decide', 'secondary', 'tomorrows', 'mon ami']) {
    check(s, {title: s, day: T, end: '', time: '', matches: []});
  }
});

test('A slash date without a year needs a cue; otherwise it is a fraction', () => {
  // Cued: a word cue, a range of two full dates, or standing at the start or end.
  check('dentist 12/20', {title: 'dentist', day: '2026-12-20', noFlags: ['fraction']});
  check('12/20 dentist 3pm', {title: 'dentist', day: '2026-12-20', time: '15:00', noFlags: ['fraction']});
  check('pay rent on 1/2', {title: 'pay rent', day: '2027-01-02', noFlags: ['fraction']});
  check('report by 1/2', {title: 'report', day: '2027-01-02'});
  check('taxes due 1/2', {title: 'taxes', day: '2027-01-02'});
  check('stay home until 1/2', {title: 'stay home', day: '2027-01-02'});
  check('trip from 12/20 to 12/23', {title: 'trip', day: '2026-12-20', end: '2026-12-23'});
  check('trip 12/20 through 12/23 with kids', {title: 'trip with kids', day: '2026-12-20', end: '2026-12-23'});
  check('dentist 12/20 3pm #health', {title: 'dentist', day: '2026-12-20', time: '15:00', tags: ['health']});
  check('dentist 12/20 in the morning', {title: 'dentist', day: '2026-12-20', period: 'morning'});
  check('#health 12/20 dentist', {title: 'dentist', day: '2026-12-20', tags: ['health']});
  // Uncued: stays in the title, with the date reading offered.
  const flour = check('add 1/2 cup flour', {title: 'add 1/2 cup flour', day: T, matches: [], flags: ['fraction']});
  assert.deepEqual(flour.ambiguous, [{kind: 'fraction', text: '1/2', start: 4, end: 7, alternative: '2027-01-02'}]);
  const score = check('score was 3/4 today', {title: 'score was 3/4', day: T, flags: ['fraction'], noFlags: ['extra-date']});
  assert.equal(score.ambiguous.find(a => a.kind === 'fraction').alternative, '2027-03-04');
  check('mix 2/3 water', {title: 'mix 2/3 water', day: T, flags: ['fraction']});
  check('24/7 support', {title: '24/7 support', day: T, flags: ['fraction'], noFlags: ['day-month']});
  check('mix 2/3 water tomorrow', {title: 'mix 2/3 water', day: '2026-12-17', flags: ['fraction']});
  check('add 1/2-3 cups', {title: 'add 1/2-3 cups', day: T, end: ''});
  check('bake 1/2 batch at 3pm', {title: 'bake 1/2 batch', time: '15:00', day: T, flags: ['fraction']});
  // A day-first pair needs a word cue; position alone is not enough.
  check('dentist 20/12', {title: 'dentist 20/12', day: T, flags: ['fraction']});
  check('dentist on 20/12', {title: 'dentist', day: '2026-12-20', flags: ['day-month']});
  // With a year it always parses, anywhere.
  check('add 12/20/2027 cup flour', {title: 'add cup flour', day: '2027-12-20', noFlags: ['fraction']});
  check('mix 2/3/27 water', {title: 'mix water', day: '2027-02-03'});
  // No valid date reading: left alone with no fraction note.
  check('score 99/100 nice', {title: 'score 99/100 nice', day: T, noFlags: ['fraction', 'invalid-date']});
});

test('Month names that are words need a day number, and lowercase ones are flagged', () => {
  check('trip may 5', {title: 'trip', day: '2027-05-05', flags: ['month-word']});
  check('trip May 5', {day: '2027-05-05', noFlags: ['month-word']});
  check('trip March 3rd', {day: '2027-03-03'});
});

test('Invalid dates and times stay in the title and are flagged', () => {
  check('party Feb 30', {title: 'party Feb 30', day: T, flags: ['invalid-date']});
  check('code 13/45', {title: 'code 13/45', day: T, flags: ['invalid-date']});
  check('party Dec 45', {title: 'party Dec 45', flags: ['invalid-date']});
  check('leap 2027-02-29', {title: 'leap 2027-02-29', day: T, flags: ['invalid-date']});
  check('launch 25:00', {title: 'launch 25:00', time: '', kind: '', flags: ['invalid-time']});
  check('launch 13pm', {title: 'launch 13pm', time: '', flags: ['invalid-time']});
  check('launch 7:75pm', {time: '', flags: ['invalid-time']});
});

test('Title rules: only a date phrase, punctuation, prepositions, casing', () => {
  check('tomorrow', {title: '', day: '2026-12-17'});
  check('Friday 7pm', {title: '', day: '2026-12-18', time: '19:00', kind: 'event'});
  check('  tomorrow   at 7pm  ', {title: ''});
  check('lunch with Sam, tomorrow', {title: 'lunch with Sam'});
  check('dinner (Friday)', {title: 'dinner'});
  check('Call Dr. Smith tomorrow at 3pm.', {title: 'Call Dr. Smith.', time: '15:00'});
  check('meet on Dec 20 at 7pm', {title: 'meet', day: '2026-12-20', time: '19:00'});
  check('Lunch   with    Sam', {title: 'Lunch with Sam'});
  check('tomorrow - dentist', {title: 'dentist'});
});

test('Periods', () => {
  check('morning run', {title: 'run', period: 'morning', time: '', kind: ''});
  check('call afternoon', {title: 'call', period: 'daytime'});
  check('call in the afternoon', {title: 'call', period: 'daytime'});
  check('yoga this evening', {title: 'yoga', period: 'evening', day: T});
  check('yoga tonight', {title: 'yoga', period: 'evening', day: T});
  check('read at night', {title: 'read', period: 'evening'});
  check('read tomorrow night', {title: 'read', period: 'evening', day: '2026-12-17'});
  check('stretch in the morning tomorrow', {title: 'stretch', period: 'morning', day: '2026-12-17'});
  check('yoga Friday evening', {title: 'yoga', period: 'evening', day: '2026-12-18'});
  check('tomorrow morning at 8', {title: '', time: '08:00', period: '', kind: 'event'});
});

test('Several date or time phrases: the first wins, agreeing ones are absorbed, others are flagged', () => {
  check('move Friday tomorrow', {title: 'move tomorrow', day: '2026-12-18', flags: ['extra-date']});
  check('Thursday Dec 17 recital', {title: 'recital', day: '2026-12-17', noFlags: ['extra-date']});
  check('call 7pm 8pm', {title: 'call 8pm', time: '19:00', flags: ['extra-time']});
  check('Friday tonight', {day: '2026-12-18', period: 'evening', title: ''});
});

test('Matches report spans into the original text', () => {
  const input = 'French lesson tomorrow 7pm #fr';
  const r = parse(input);
  assert.deepEqual(r.matches, [
    {field: 'day', text: 'tomorrow', start: 14, end: 22},
    {field: 'time', text: '7pm', start: 23, end: 26},
    {field: 'tag', text: '#fr', start: 27, end: 30},
  ]);
  for (const m of r.matches) assert.equal(input.slice(m.start, m.end), m.text);
  const r2 = parse('trip Fri-Sun morning at 9');
  for (const m of r2.matches) assert.equal('trip Fri-Sun morning at 9'.slice(m.start, m.end), m.text);
  assert.deepEqual(r2.matches.map(m => m.field), ['day', 'period', 'time']);
});

test('Control characters, odd whitespace, long and non-string input never throw', () => {
  const input = 'buy\u0000 milk\ttomorrow\n';
  const r = check(input, {title: 'buy milk', day: '2026-12-17'});
  for (const m of r.matches) assert.equal(input.slice(m.start, m.end), m.text);
  check('buy\u200bmilk\u2028tomorrow', {day: '2026-12-17'});
  check('\u0007\u001b', {title: '', day: T});
  for (const bad of [null, undefined, 42, {}, [], true, Symbol.iterator]) {
    const out = QE.parse(bad, {today: T});
    assert.equal(out.title, '');
    assert.equal(out.day, T);
  }
  const big = 'x '.repeat(50000) + 'tomorrow';
  const t0 = Date.now();
  const rb = parse(big);
  assert.ok(Date.now() - t0 < 2000, 'long input parses quickly');
  assert.equal(rb.day, T); // past the parse window: left alone
  assert.ok(kinds(rb).includes('truncated'));
  assert.ok(rb.title.endsWith('tomorrow'));
  const pathological = '1'.repeat(5000) + ' ' + '-'.repeat(5000) + ' ' + '@'.repeat(3000) + ' at '.repeat(500);
  assert.doesNotThrow(() => parse(pathological));
});

test('Missing or invalid today never reads the clock', () => {
  for (const opts of [undefined, null, {}, {today: ''}, {today: '2026-02-30'}, {today: '12/16/2026'}, {today: 20261216}]) {
    const r = JSON.parse(JSON.stringify(QE.parse('dentist tomorrow 7pm #health', opts)));
    assert.equal(r.day, '');
    assert.equal(r.time, '19:00');
    assert.deepEqual(r.tags, ['health']);
    assert.equal(r.title, 'dentist tomorrow');
    assert.ok(kinds(r).includes('bad-today'));
  }
  // Explicit dates with a year still need no "today" to be meaningful, but are left alone for predictability.
  const r = QE.parse('x', {today: '2026-12-16'});
  assert.equal(r.day, '2026-12-16');
});

test('The parser is pure: same input, same output; options are not touched', () => {
  const opts = Object.freeze({today: T});
  const a = JSON.stringify(QE.parse('next Friday 2-3pm #a', opts));
  const b = JSON.stringify(QE.parse('next Friday 2-3pm #a', opts));
  assert.equal(a, b);
});

// Property-style sweep over many "today" values: every weekday, every month end,
// leap days, the year end, and the DST change days.
const TODAYS = (() => {
  const out = new Set();
  let d = '2023-12-25';
  while (d <= '2029-01-10') { out.add(d); d = add(d, 1); }
  return [...out];
})();
const WD = [['sunday', 'sun'], ['monday', 'mon'], ['tuesday', 'tue'], ['wednesday', 'wed'], ['thursday', 'thurs'], ['friday', 'fri'], ['saturday', 'sat']];

test('Property: across ~1,840 todays, weekday phrases land on the right weekday', () => {
  assert.ok(TODAYS.includes('2024-02-29') && TODAYS.includes('2028-02-29') && TODAYS.includes('2026-03-08') && TODAYS.includes('2026-11-01'));
  for (const today of TODAYS) {
    const twd = wday(today);
    for (let w = 0; w < 7; w++) {
      const [full, abbr] = WD[w];
      const bare = parse('task ' + full, today);
      assert.ok(iso(bare.day), today + ' ' + full);
      assert.equal(wday(bare.day), w);
      const dl = diff(today, bare.day);
      assert.ok(dl >= 0 && dl <= 6, `${today} ${full} -> ${bare.day}`);
      const ab = parse('task on ' + abbr, today);
      assert.equal(ab.day, bare.day, `${today} on ${abbr}`);
      const thisW = parse('task this ' + full, today);
      assert.equal(thisW.day, bare.day);
      const nx = parse('task next ' + full, today);
      assert.ok(iso(nx.day));
      assert.equal(wday(nx.day), w);
      const dn = diff(today, nx.day);
      assert.ok(dn >= 1 && dn <= 13, `${today} next ${full} -> ${nx.day}`);
      // It lies in the Monday-start week after today's week.
      const mondayNext = add(today, 7 - ((twd + 6) % 7));
      const k = diff(mondayNext, nx.day);
      assert.ok(k >= 0 && k <= 6, `${today} next ${full} -> ${nx.day} not in week of ${mondayNext}`);
      assert.equal(bare.title, 'task');
    }
  }
});

test('Property: relative and absolute dates are always valid and never before today unless flagged', () => {
  for (const today of TODAYS) {
    const tom = parse('x tomorrow', today);
    assert.equal(tom.day, add(today, 1));
    assert.equal(parse('x day after tomorrow', today).day, add(today, 2));
    assert.equal(parse('x yesterday', today).day, add(today, -1));
    assert.equal(parse('x in 10 days', today).day, add(today, 10));
    assert.equal(parse('x in 3 weeks', today).day, add(today, 21));
    const nw = parse('x next week', today);
    assert.equal(wday(nw.day), 1);
    assert.ok(diff(today, nw.day) >= 1 && diff(today, nw.day) <= 7);
    for (const phrase of ['Dec 31', 'Jan 1', 'Feb 28', 'Feb 29', 'the 31st', 'the 1st', 'the 29th', '6/30', 'Fri-Sun', 'Dec 30 - Jan 2']) {
      const r = parse('x ' + phrase, today);
      assert.ok(iso(r.day), `${today} ${phrase}: ${JSON.stringify(r)}`);
      if (!kinds(r).includes('started')) assert.ok(r.day >= today, `${today} ${phrase} -> ${r.day}`);
      else assert.ok(r.end >= today, `${today} ${phrase} started but already over`);
      if (r.end) { assert.ok(iso(r.end)); assert.ok(r.end > r.day); }
      assert.equal(r.title, 'x', `${today} ${phrase}`);
    }
    const leap = parse('x Feb 29', today);
    assert.equal(leap.day.slice(5), '02-29');
    const th = parse('x the 31st', today);
    assert.equal(th.day.slice(8), '31');
  }
});

// ---------- review fixes ----------
const parseWith = (text, opts) => JSON.parse(JSON.stringify(QE.parse(text, {today: T, ...opts})));
const PROTO = Object.getOwnPropertyNames(Object.prototype).concat(['__proto__']);

test('Object.prototype names are ordinary words everywhere', () => {
  assert.ok(PROTO.includes('constructor') && PROTO.includes('hasOwnProperty') && PROTO.includes('toString'));
  for (const w of PROTO) {
    const W = w.charAt(0).toUpperCase() + w.slice(1);
    const lc = w.toLowerCase();
    check(`fix ${w} bug tomorrow 3pm`, {title: `fix ${w} bug`, day: '2026-12-17', time: '15:00', noFlags: ['error', 'invalid-date']});
    check(`fix ${W} bug tomorrow 3pm`, {title: `fix ${W} bug`, day: '2026-12-17', time: '15:00', noFlags: ['error']});
    check(`meet Monday ${w} Friday`, {title: `meet ${w} Friday`, day: '2026-12-21', end: '', flags: ['extra-date']});
    check(`from Monday to ${w}`, {day: '2026-12-21', end: '', noFlags: ['error']});
    for (const cue of ['this', 'next', 'on', 'in', 'in the', 'at']) {
      check(`call ${cue} ${w} tomorrow at 3pm`, {title: `call ${cue} ${w}`, day: '2026-12-17', time: '15:00', noFlags: ['error']});
    }
    check(`${w} 5`, {title: `${w} 5`, day: T, noFlags: ['invalid-date', 'error']});
    check(`5 ${w}`, {title: `5 ${w}`, day: T, noFlags: ['invalid-date', 'error']});
    check(`in 3 ${w}`, {title: `in 3 ${w}`, day: T, noFlags: ['error']});
    check(`2pm ${w} 3pm`, {time: '14:00', endTime: '', flags: ['extra-time'], noFlags: ['error']});
    check(`at 2 ${w} 3`, {time: '14:00', endTime: '', noFlags: ['error']});
    check(`${w} night`, {title: `${w} night`, period: '', noFlags: ['error']});
    if (/^[a-z0-9]/i.test(w)) {
      const r = check(`read #${w}`, {title: 'read', noFlags: ['error']});
      assert.deepEqual(r.tags, [lc], `#${w}`);
      check(`read #${w} #${w}`, {tags: [lc]});
    }
  }
});

test('Zero width joiners stay inside emoji and offsets stay exact', () => {
  const runner = '\u{1F3C3}\u200D\u2642\uFE0F';
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const r = check(runner + ' run Thursday noon', {title: runner + ' run', day: '2026-12-17', time: '12:00'});
  for (const m of r.matches) assert.equal((runner + ' run Thursday noon').slice(m.start, m.end), m.text);
  const f = check('dinner ' + family + ' tomorrow 6pm', {title: 'dinner ' + family, day: '2026-12-17', time: '18:00'});
  for (const m of f.matches) assert.equal(('dinner ' + family + ' tomorrow 6pm').slice(m.start, m.end), m.text);
  // The other invisible marks are still spaces.
  check('run\u200Btomorrow', {title: 'run', day: '2026-12-17'});
  check('a\u200Cb\u200Ec\u200Fd', {title: 'a b c d'});
});

test('A same-day range has no end', () => {
  check('trip Dec 20 to 20', {day: '2026-12-20', end: ''});
  check('trip 12/20-12/20', {day: '2026-12-20', end: ''});
  check('trip 20-20 Dec', {day: '2026-12-20', end: ''});
  check('trip Dec 20 to Dec 20, 2026', {day: '2026-12-20', end: ''});
});

test('Fraction notes carry their span; a chosen span is a date', () => {
  const flour = parse('add 1/2 cup and 1/2 tsp');
  assert.deepEqual(flour.ambiguous, [
    {kind: 'fraction', text: '1/2', start: 4, end: 7, alternative: '2027-01-02'},
    {kind: 'fraction', text: '1/2', start: 16, end: 19, alternative: '2027-01-02'}
  ]);
  const second = parseWith('add 1/2 cup and 1/2 tsp', {dates: [{start: 16, end: 19}]});
  assert.equal(second.title, 'add 1/2 cup and tsp');
  assert.equal(second.day, '2027-01-02');
  assert.deepEqual(second.ambiguous.map(a => [a.kind, a.start]), [['fraction', 4], ['next-year', 16], ['chosen-date', 16]]);
  check('page 11/2 add 1/2 cup', {title: 'page 11/2 add 1/2 cup'});
  assert.equal(parseWith('page 11/2 add 1/2 cup', {dates: [{start: 14, end: 17}]}).title, 'page 11/2 add cup');
  assert.equal(parseWith('add (1/2) cup', {dates: [{start: 5, end: 8}]}).title, 'add cup');
  // The explicit choice wins; the other date phrase returns to the title, flagged.
  const trip = parseWith('trip 1/2 Fri-Sun', {dates: [{start: 5, end: 8}]});
  assert.deepEqual([trip.title, trip.day, trip.end], ['trip Fri-Sun', '2027-01-02', '']);
  assert.ok(kinds(trip).includes('extra-date'));
  const before = parseWith('Fri-Sun trip 1/2', {dates: [{start: 13, end: 16}]});
  assert.deepEqual([before.title, before.day, before.end], ['Fri-Sun trip', '2027-01-02', '']);
  // A day-first pair can be chosen too.
  assert.equal(parseWith('24/7 support', {dates: [{start: 0, end: 4}]}).day, '2027-07-24');
  // Without the option nothing changes.
  check('trip 1/2 Fri-Sun', {title: 'trip 1/2', day: '2026-12-18', end: '2026-12-20'});
});

test('Ignored spans are title words that keep their place', () => {
  // "tomorrow" kept: 1/2 is no longer at the start, so it stays a fraction.
  const r = parseWith('tomorrow 1/2 cup', {ignore: [{start: 0, end: 8}]});
  assert.deepEqual([r.title, r.day], ['tomorrow 1/2 cup', T]);
  assert.ok(kinds(r).includes('fraction'));
  // "Tomorrow" kept: Sat is a capitalised abbreviation away from the start.
  const s = parseWith('Tomorrow Sat', {ignore: [{start: 0, end: 8}]});
  assert.deepEqual([s.title, s.day], ['Tomorrow', '2026-12-19']);
  const w = parseWith('Plan Wed sat', {ignore: [{start: 5, end: 8}]});
  assert.deepEqual([w.title, w.day], ['Plan Wed sat', T]);
  // Ignoring part of a range leaves the whole range as text: "Fri-" alone is no date.
  assert.deepEqual(pick(parseWith('trip Fri-Sun', {ignore: [{start: 9, end: 12}]})), ['trip Fri-Sun', T, '']);
  assert.deepEqual(pick(parseWith('trip Fri-Sun Thursday', {ignore: [{start: 5, end: 12}]})), ['trip Fri-Sun', '2026-12-17', '']);
  assert.deepEqual(pick(parseWith('read #work', {ignore: [{start: 5, end: 10}]})), ['read #work', T, '']);
  assert.deepEqual(parseWith('call at 3pm', {ignore: [{start: 8, end: 11}]}).time, '');
  // Bad options are ignored, never thrown on.
  for (const bad of [null, 5, 'x', {}, [null], [{start: 3}], [{start: 5, end: 2}], [{start: -1, end: 4}], [{start: 0, end: 999}], [{start: 1.5, end: 3}]]) {
    const b = parseWith('run tomorrow', {ignore: bad, dates: bad});
    assert.deepEqual([b.title, b.day], ['run', '2026-12-17'], JSON.stringify(bad));
  }
  // Pure: same input and options, same output; options untouched.
  const opts = {today: T, ignore: [{start: 0, end: 8}], dates: [{start: 9, end: 12}]};
  const frozen = JSON.stringify(opts);
  assert.deepEqual(QE.parse('tomorrow 1/2 cup', opts), QE.parse('tomorrow 1/2 cup', opts));
  assert.equal(JSON.stringify(opts), frozen);
});
function pick(r) { return [r.title, r.day, r.end]; }

// ---------- rules 12-18: deadline, repeat, until, duration, someday ----------
const note = (r, kind) => r.ambiguous.find(a => a.kind === kind);
const fields = r => r.matches.map(m => m.field + ':' + m.text);
function spansExact(input, r) {
  for (const m of r.matches) assert.equal(input.slice(m.start, m.end), m.text, `${input}: match ${m.field}`);
  for (const a of r.ambiguous) if (a.start != null) assert.equal(input.slice(a.start, a.end), a.text, `${input}: note ${a.kind}`);
}

test('Rule 12: braces set the deadline, never the planned day', () => {
  // {next Friday} used to set day; it now sets deadline only.
  const r = check('taxes {next Friday}', {title: 'taxes', day: T, deadline: '2026-12-25', kind: '', repeat: null});
  assert.deepEqual(r.matches, [{field: 'deadline', text: '{next Friday}', start: 6, end: 19}]);
  // Its notes name the field and carry no alternative (a switch would move the day).
  const nw = note(r, 'next-weekday');
  assert.deepEqual(nw, {kind: 'next-weekday', text: '{next Friday}', field: 'deadline', assumed: '2026-12-25', start: 6, end: 19});
  check('pay rent {Friday}', {title: 'pay rent', day: T, deadline: '2026-12-18'});
  check('pay {by Dec 20, 2027} rent', {title: 'pay rent', day: T, deadline: '2027-12-20'});
  check('report {on the 20th}', {deadline: '2026-12-20', day: T});
  check('report {due tomorrow}', {deadline: '2026-12-17', day: T});
  check('report {2027-01-05}', {deadline: '2027-01-05'});
  check('report {next week}', {deadline: '2026-12-21'});
  check('x x{Fri}', {title: 'x x', deadline: '2026-12-18'});
  // A slash date inside braces counts as cued, even mid-text.
  check('add {1/2} cup', {title: 'add cup', deadline: '2027-01-02', day: T, noFlags: ['fraction']});
  // Short weekday words are cued inside braces.
  check('gym {sat} later', {title: 'gym later', deadline: '2026-12-19'});
  // A deadline with a planned day: both kept.
  check('essay {Dec 20} tomorrow', {title: 'essay', day: '2026-12-17', deadline: '2026-12-20', noFlags: ['deadline-before-day']});
  // by and due outside braces still mean the planned day.
  check('pay rent by Friday', {day: '2026-12-18', deadline: ''});
  check('taxes due Friday', {day: '2026-12-18', deadline: ''});
});

test('Rule 12: invalid, unclosed and extra deadlines', () => {
  // Not one single valid date: the whole phrase stays and nothing inside is read.
  for (const s of ['x {foo bar}', 'x {Fri-Sun}', 'x {Friday 3pm}', 'x {Feb 30}', 'x {tomorrow #a}', 'x {9999-12-31}', 'x {Friday and Saturday}']) {
    const r = check(s, {title: s, day: T, deadline: '', time: '', tags: [], end: '', matches: [], flags: ['invalid-deadline']});
    spansExact(s, r);
    assert.deepEqual(note(r, 'invalid-deadline'), {kind: 'invalid-deadline', text: s.slice(2), start: 2, end: s.length});
  }
  // A brace that closes more than 8 tokens later is not a deadline phrase.
  check('x {a b c d e f g h i} tomorrow', {deadline: '', day: '2026-12-17', noFlags: ['invalid-deadline']});
  // An unclosed brace is ordinary punctuation: what follows reads as before.
  check('x {next Friday', {day: '2026-12-25', deadline: '', noFlags: ['invalid-deadline']});
  check('x {tomorrow', {day: '2026-12-17', deadline: ''});
  // The first deadline wins; a second stays in the title, even when it agrees.
  const two = check('a {Fri} b {Sat}', {title: 'a b {Sat}', deadline: '2026-12-18', flags: ['extra-deadline']});
  assert.deepEqual(note(two, 'extra-deadline'), {kind: 'extra-deadline', text: '{Sat}', start: 10, end: 15});
  check('a {Fri} b {Fri}', {title: 'a b {Fri}', deadline: '2026-12-18', flags: ['extra-deadline']});
  // A missing today leaves the deadline in the title, like any date.
  const bad = JSON.parse(JSON.stringify(QE.parse('x {Friday}', {today: ''})));
  assert.deepEqual([bad.title, bad.deadline], ['x {Friday}', '']);
});

test('Rule 12: a deadline before the planned day is kept and flagged', () => {
  const r = check('pay {Dec 18} Dec 20', {title: 'pay', day: '2026-12-20', deadline: '2026-12-18', flags: ['deadline-before-day']});
  assert.deepEqual(note(r, 'deadline-before-day'), {kind: 'deadline-before-day', text: '{Dec 18}', field: 'deadline', assumed: '2026-12-18', start: 4, end: 12});
  check('pay {Dec 20} Dec 20', {deadline: '2026-12-20', noFlags: ['deadline-before-day']});
  // A past deadline is kept and flagged past.
  check('log {yesterday}', {deadline: '2026-12-15', day: T, flags: ['past', 'deadline-before-day']});
});

test('Rule 13: repeat forms', () => {
  const R = (unit, every, extra = {}) => ({unit, every, ...extra});
  const cases = [
    ['water plants every day', R('day', 1)],
    ['review every week', R('week', 1)],
    ['pay rent every month', R('month', 1)],
    ['renew every year', R('year', 1)],
    ['water every 3 days', R('day', 3)],
    ['call every 2 weeks', R('week', 2)],
    ['call every two weeks', R('week', 2)],
    ['haircut every 6 weeks', R('week', 6)],
    ['dentist every 6 months', R('month', 6)],
    ['backup every a week', R('week', 1)],
    ['check every 1 day', R('day', 1)],
    ['check every 999 days', R('day', 999)],
    ['standup every weekday', R('week', 1, {days: [1, 2, 3, 4, 5]})],
    ['standup every weekdays', R('week', 1, {days: [1, 2, 3, 4, 5]})],
    ['water every! 3 days', R('day', 3, {after: true})],
    ['haircut every! 6 weeks', R('week', 6, {after: true})],
    ['clean every! week', R('week', 1, {after: true})],
    ['clean every! two months', R('month', 2, {after: true})],
  ];
  for (const [input, repeat] of cases) {
    const r = check(input, {repeat, kind: ''});
    assert.equal(r.matches.length, 1, input);
    assert.equal(r.matches[0].field, 'repeat');
    assert.ok(!r.title.toLowerCase().includes('every'), input + ' -> ' + r.title);
  }
  assert.deepEqual(parse('water every! 3 days').matches, [{field: 'repeat', text: 'every! 3 days', start: 6, end: 19}]);
  // Key order is fixed: unit, every, days, after, until.
  assert.deepEqual(Object.keys(parse('x every! 2 weeks until Jan 5').repeat), ['unit', 'every', 'after', 'until']);
});

test('Rule 13: weekday lists need no capitals and collapse repeats', () => {
  const W = days => ({unit: 'week', every: 1, days});
  check('gym every mon, wed and fri', {title: 'gym', repeat: W([1, 3, 5])});
  check('gym every mon wed fri', {title: 'gym', repeat: W([1, 3, 5])});
  check('gym every Mon & Thu', {title: 'gym', repeat: W([1, 4])});
  check('gym every sat and sun', {title: 'gym', repeat: W([0, 6])});
  check('gym every sun', {title: 'gym', repeat: W([0])});
  check('gym every wed', {title: 'gym', repeat: W([3])});
  check('gym every fri, mon, fri', {title: 'gym', repeat: W([1, 5])});
  check('gym every Tues. and Thurs.', {repeat: W([2, 4])});
  check('gym every monday tuesday wednesday thursday friday saturday sunday', {title: 'gym', repeat: W([0, 1, 2, 3, 4, 5, 6])});
  // The list stops at the first word that is not a weekday; a dangling "and" stays.
  check('call every mon and buy milk', {title: 'call and buy milk', repeat: W([1])});
  check('call every mon, then sat', {title: 'call, then sat', repeat: W([1]), day: '2026-12-21'});
});

test('Rule 13: "every morning" is daily with a period', () => {
  check('stretch every morning', {title: 'stretch', repeat: {unit: 'day', every: 1}, period: 'morning'});
  check('walk every afternoon', {repeat: {unit: 'day', every: 1}, period: 'daytime'});
  check('journal every evening', {repeat: {unit: 'day', every: 1}, period: 'evening'});
  check('read every night', {repeat: {unit: 'day', every: 1}, period: 'evening'});
  // A period decides a bare hour, as before; the time wins over the period.
  check('stretch every morning at 7', {time: '07:00', period: '', kind: '', noFlags: ['bare-hour'], flags: ['task-only']});
  // An earlier period phrase still wins.
  check('tonight every morning read', {period: 'evening', repeat: {unit: 'day', every: 1}});
});

test('Rule 13: "every!" only with unit forms; invalid, unread and extra repeats', () => {
  for (const s of ['x every! mon', 'x every! weekday', 'x every! morning', 'x every! mon, wed', 'x every 0 days', 'x every 1000 weeks']) {
    const r = check(s, {title: s, repeat: null, day: T, matches: [], flags: ['invalid-repeat']});
    assert.deepEqual(note(r, 'invalid-repeat'), {kind: 'invalid-repeat', text: s.slice(2), start: 2, end: s.length});
  }
  // Nothing inside an invalid repeat is read: "Mon" is not a date here.
  check('x every! Mon', {title: 'x every! Mon', day: T});
  // Spaced "!" or a missing spec: ordinary words, no note.
  for (const s of ['x every ! week', 'every other day', 'daily standup', 'weekly review', 'every time', 'everyday', 'every', 'every 3days', 'every mondays', 'every!']) {
    check(s, {title: s, repeat: null, day: T, matches: [], noFlags: ['invalid-repeat']});
  }
  // The first repeat wins; a second stays in the title.
  const two = check('x every day every week', {title: 'x every week', repeat: {unit: 'day', every: 1}, flags: ['extra-repeat']});
  assert.deepEqual(note(two, 'extra-repeat'), {kind: 'extra-repeat', text: 'every week', start: 12, end: 22});
  // The period of a repeat left in the title is not used.
  check('x every day every evening', {period: '', flags: ['extra-repeat']});
});

test('Rule 14: the first date of a repeat', () => {
  // Today (Wednesday) is on the list: today, no note.
  check('gym every wed', {day: T, noFlags: ['repeat-first']});
  check('gym every mon, wed', {day: T, noFlags: ['repeat-first']});
  check('x every day', {day: T, noFlags: ['repeat-first']});
  check('x every 2 weeks', {day: T, noFlags: ['repeat-first']});
  check('standup every weekday', {day: T, noFlags: ['repeat-first']});
  // Otherwise the first listed weekday after today, flagged.
  const r = check('gym every sat', {day: '2026-12-19', flags: ['repeat-first']});
  assert.deepEqual(note(r, 'repeat-first'), {kind: 'repeat-first', text: 'every sat', assumed: '2026-12-19', start: 4, end: 13});
  check('gym every mon and thu', {day: '2026-12-17', flags: ['repeat-first']});
  check('gym every mon, tue', {day: '2026-12-21', flags: ['repeat-first']});
  check('standup every weekday', {day: '2026-12-21', flags: ['repeat-first']}, '2026-12-19'); // Saturday
  // An explicit date phrase always wins and is the first occurrence.
  check('gym every sat starting Dec 26', {day: '2026-12-26', noFlags: ['repeat-first']});
  check('gym every mon tomorrow', {title: 'gym', day: '2026-12-17', noFlags: ['repeat-first']});
  check('x every 2 weeks on Friday', {title: 'x', day: '2026-12-18', repeat: {unit: 'week', every: 2}});
  // A missing today: the repeat still parses, with no day.
  const bad = JSON.parse(JSON.stringify(QE.parse('gym every sat', {today: 'nope'})));
  assert.deepEqual([bad.title, bad.day, bad.repeat], ['gym', '', {unit: 'week', every: 1, days: [6]}]);
  // Property: the first date is a listed weekday, within the next six days.
  for (const today of TODAYS.slice(0, 60)) {
    for (const [list, days] of [['mon', [1]], ['tue, sat', [2, 6]], ['sun and wed', [0, 3]], ['weekday', [1, 2, 3, 4, 5]]]) {
      const p = parse('x every ' + list, today);
      assert.ok(days.includes(wday(p.day)), `${today} every ${list} -> ${p.day}`);
      const dd = diff(today, p.day);
      assert.ok(dd >= 0 && dd <= 6);
      assert.equal(kinds(p).includes('repeat-first'), dd > 0);
    }
  }
});

test('Rule 15: until after a repeat, and without one', () => {
  const a = check('x every mon until Dec 28', {title: 'x', repeat: {unit: 'week', every: 1, days: [1], until: '2026-12-28'}});
  assert.deepEqual(fields(a), ['repeat:every mon', 'repeat:until Dec 28']);
  spansExact('x every mon until Dec 28', a);
  // Later in the text once a repeat was found.
  const b = check('every day 8pm read until Dec 31', {title: 'read', repeat: {unit: 'day', every: 1, until: '2026-12-31'}, time: '20:00'});
  assert.deepEqual(fields(b), ['repeat:every day', 'time:8pm', 'repeat:until Dec 31']);
  check('x every week until 1/2', {repeat: {unit: 'week', every: 1, until: '2027-01-02'}, day: T});
  check('x every week until 2027-03-01', {repeat: {unit: 'week', every: 1, until: '2027-03-01'}});
  check('x every day until sat', {repeat: {unit: 'day', every: 1, until: '2026-12-19'}});
  check('x every day until today', {repeat: {unit: 'day', every: 1, until: T}, noFlags: ['end-before-start']});
  // Notes on until name the repeat and carry no alternative.
  const ny = check('x every week until Feb 1', {repeat: {unit: 'week', every: 1, until: '2027-02-01'}});
  assert.deepEqual(note(ny, 'next-year'), {kind: 'next-year', text: 'until Feb 1', field: 'repeat', assumed: '2027-02-01', start: 13, end: 24});
  // Without a repeat before it, until reads as it always has.
  check('stay home until 1/2', {title: 'stay home', day: '2027-01-02', repeat: null});
  // "until" before the repeat: Friday is the planned day, as before, and the repeat has no until.
  check('work until Friday every day', {title: 'work until', day: '2026-12-18', repeat: {unit: 'day', every: 1}});
  check('work until 5pm every day', {title: 'work until', time: '17:00', repeat: {unit: 'day', every: 1}});
  // Not a date after until: ordinary words and existing rules.
  check('x every day until 5pm', {title: 'x until', time: '17:00', repeat: {unit: 'day', every: 1}});
  // An until before the first day is dropped.
  const e = check('x every mon until Dec 1, 2026', {title: 'x', day: '2026-12-21', repeat: {unit: 'week', every: 1, days: [1]}, flags: ['end-before-start']});
  assert.deepEqual(note(e, 'end-before-start'), {kind: 'end-before-start', text: 'until Dec 1, 2026', field: 'repeat', assumed: '2026-12-21', start: 12, end: 29});
  check('x every day Dec 20 until Dec 18 2026', {day: '2026-12-20', repeat: {unit: 'day', every: 1}, flags: ['end-before-start']});
  // A second until: the same day is absorbed, another stays.
  check('x every day until Dec 31 until Dec 31', {title: 'x', repeat: {unit: 'day', every: 1, until: '2026-12-31'}});
  check('x every day until Dec 31 until Jan 9', {title: 'x until Jan 9', repeat: {unit: 'day', every: 1, until: '2026-12-31'}, flags: ['extra-date']});
  // An until after a repeat left in the title stays with it.
  check('x every day every week until Dec 31', {title: 'x every week until Dec 31', repeat: {unit: 'day', every: 1}});
  check('x every day until Feb 30', {title: 'x until Feb 30', repeat: {unit: 'day', every: 1}, flags: ['invalid-date']});
});

test('Rule 16: a deadline or a repeat makes the item a task', () => {
  const r = check('standup every weekday 9am', {time: '09:00', kind: '', flags: ['task-only']});
  assert.deepEqual(note(r, 'task-only'), {kind: 'task-only', text: '9am', start: 22, end: 25});
  check('essay {Friday} at 3pm', {time: '15:00', kind: '', deadline: '2026-12-18', flags: ['task-only']});
  check('call every day 2-3pm', {time: '14:00', endTime: '15:00', kind: '', flags: ['task-only']});
  // No time: a task already, no note.
  check('essay {Friday}', {kind: '', noFlags: ['task-only']});
  check('x every day', {kind: '', noFlags: ['task-only']});
  // Without a deadline or a repeat a time is still an event.
  check('call 3pm', {kind: 'event', noFlags: ['task-only']});
  // A repeat or deadline left in the title does not count.
  check('call x every! mon 3pm', {kind: 'event', noFlags: ['task-only']});
  check('call {nope} 3pm', {kind: 'event', noFlags: ['task-only']});
});

test('Rule 17: durations', () => {
  const D = (input, time, endTime, extra = {}) => check(input, {title: 'meet', time, endTime, kind: 'event', ...extra});
  D('meet 3pm for 45 min', '15:00', '15:45');
  D('meet 3pm for 45min', '15:00', '15:45');
  D('meet 3pm for 45 minutes', '15:00', '15:45');
  D('meet 3pm for 90 mins', '15:00', '16:30');
  D('meet 3pm for 1h 30m', '15:00', '16:30');
  D('meet 3pm for 1h30m', '15:00', '16:30');
  D('meet 3pm for 1 hour 30 minutes', '15:00', '16:30');
  D('meet 3pm for 2 hours', '15:00', '17:00');
  D('meet 3pm for 2 hrs', '15:00', '17:00');
  D('meet 3pm for 1hr', '15:00', '16:00');
  D('meet 3pm for an hour', '15:00', '16:00');
  D('meet 3pm for a hour', '15:00', '16:00');
  D('meet for 45 min at 3pm', '15:00', '15:45');
  D('meet at 9 for 1h', '09:00', '10:00');
  const r = parse('meet 3pm for 1h 30m');
  assert.deepEqual(r.matches, [{field: 'time', text: '3pm', start: 5, end: 8}, {field: 'duration', text: 'for 1h 30m', start: 9, end: 19}]);
  // Past midnight: end is the next day, flagged overnight.
  D('meet 11pm for 2 hours', '23:00', '01:00', {end: '2026-12-17', flags: ['overnight']});
  D('meet 23:59 for 1 min', '23:59', '00:00', {end: '2026-12-17', flags: ['overnight']});
  D('meet Friday 11:30pm for 1h', '23:30', '00:30', {day: '2026-12-18', end: '2026-12-19'});
  // With an end time already: the phrase stays.
  check('meet 2-3pm for 1h', {title: 'meet for 1h', time: '14:00', endTime: '15:00', flags: ['extra-time']});
  check('meet 3pm for 1h for 2h', {title: 'meet for 2h', endTime: '16:00', flags: ['extra-time']});
  // 24 hours or more, or a malformed length, stays.
  for (const s of ['meet 3pm for 24h', 'meet 3pm for 24 hours', 'meet 3pm for 1440 min', 'meet 3pm for 0 min', 'meet 3pm for 1h 75m']) {
    const x = check(s, {time: '15:00', endTime: '', flags: ['invalid-time']});
    assert.ok(x.title.startsWith('meet for'), s + ' -> ' + x.title);
  }
  D('meet 3pm for 23h 59m', '15:00', '14:59', {end: '2026-12-17'});
  // No time at all: ordinary title text, no note.
  for (const s of ['study for 2 hours', 'run for 30 min', 'nap for an hour', 'read for 1h 30m tomorrow']) {
    const x = check(s, {time: '', endTime: '', kind: '', noFlags: ['extra-time', 'invalid-time']});
    assert.ok(x.title.includes('for '), s);
    assert.ok(!fields(x).some(f => f.startsWith('duration')));
  }
  // Not a duration: other phrases still read.
  check('wait for 7pm', {title: 'wait for', time: '19:00', endTime: ''});
  check('study for 2 days', {title: 'study for 2 days', time: ''});
});

test('Rule 18: someday at an edge only', () => {
  const S = (input, title, extra = {}) => check(input, {title, day: '9999-12-31', someday: true, end: '', time: '', kind: '', ...extra});
  S('someday learn piano', 'learn piano');
  S('Someday learn piano', 'learn piano');
  S('learn piano someday', 'learn piano');
  S('learn piano someday.', 'learn piano.');
  S('learn piano someday #music', 'learn piano', {tags: ['music']});
  S('#music someday learn piano', 'learn piano', {tags: ['music']});
  S('(someday) learn piano', 'learn piano');
  S('learn piano, someday', 'learn piano');
  const r = parse('learn piano someday #music');
  assert.deepEqual(r.matches, [{field: 'someday', text: 'someday', start: 12, end: 19}, {field: 'tag', text: '#music', start: 20, end: 26}]);
  // Anywhere else it is an ordinary word, with no note.
  for (const s of ['I will someday learn', 'learn someday piano', 'someday-ish plan', 'somedays']) {
    check(s, {title: s, day: T, someday: false, matches: [], ambiguous: []});
  }
  // A period is kept.
  S('someday read tonight', 'read', {period: 'evening'});
  S('someday morning run', 'run', {period: 'morning'});
  // A deadline is allowed, and never flagged as before the Someday day.
  S('someday essay {Dec 20}', 'essay', {deadline: '2026-12-20', noFlags: ['deadline-before-day']});
  // A missing today still files it under Someday.
  const bad = JSON.parse(JSON.stringify(QE.parse('someday trip', {})));
  assert.deepEqual([bad.title, bad.day, bad.someday], ['trip', '9999-12-31', true]);
});

test('Rule 18: someday with a date, a repeat or a time', () => {
  const d = check('someday trip tomorrow', {title: 'someday trip', day: '2026-12-17', someday: false, flags: ['someday-with-date']});
  assert.deepEqual(note(d, 'someday-with-date'), {kind: 'someday-with-date', text: 'someday', start: 0, end: 7});
  check('trip Dec 20 someday', {title: 'trip someday', day: '2026-12-20', someday: false, flags: ['someday-with-date']});
  check('someday stretch every day', {title: 'someday stretch', day: T, someday: false, repeat: {unit: 'day', every: 1}, flags: ['someday-with-date']});
  // A time next to an accepted someday stays in the title, with no other note about it.
  const t = check('someday call at 7', {title: 'call at 7', day: '9999-12-31', someday: true, time: '', kind: '', flags: ['extra-time'], noFlags: ['bare-hour']});
  assert.deepEqual(t.ambiguous, [{kind: 'extra-time', text: 'at 7', start: 13, end: 17}]);
  check('someday call 2-3pm', {title: 'call 2-3pm', someday: true, time: '', endTime: '', flags: ['extra-time']});
  // A duration whose time was left in the title is ordinary text.
  check('someday call 3pm for 1h', {title: 'call 3pm for 1h', someday: true, endTime: ''});
  // An invalid date phrase does not block it.
  check('someday party Feb 30', {title: 'party Feb 30', someday: true, flags: ['invalid-date']});
});

test('Ignored spans keep every new phrase in the title', () => {
  const cases = [
    ['taxes {next Friday}', 6, 19, {title: 'taxes {next Friday}', deadline: '', day: T}],
    ['taxes {next Friday}', 13, 18, {title: 'taxes {next Friday}', deadline: '', day: T}], // part of the braces
    ['gym every mon', 4, 13, {title: 'gym every mon', repeat: null, day: T}],
    ['gym every Friday', 4, 9, {title: 'gym every', repeat: null, day: '2026-12-18'}],  // "every" kept, Friday still a date
    ['x every day until Dec 31', 12, 24, {title: 'x until Dec 31', repeat: {unit: 'day', every: 1}}],
    ['meet 3pm for 1h', 9, 15, {title: 'meet for 1h', time: '15:00', endTime: ''}],
    ['someday learn piano', 0, 7, {title: 'someday learn piano', someday: false, day: T}],
    ['learn piano someday #music', 20, 26, {title: 'learn piano someday #music', someday: false, tags: []}], // the tag kept: no longer at the edge
    ['x every! mon', 2, 12, {title: 'x every! mon', repeat: null, ambiguous: []}],
    ['x {foo}', 2, 7, {title: 'x {foo}', ambiguous: []}],
  ];
  for (const [input, start, end, expect] of cases) {
    const r = parseWith(input, {ignore: [{start, end}]});
    for (const [k, v] of Object.entries(expect)) assert.deepEqual(r[k], v, `${input} ignoring ${input.slice(start, end)}: ${k} = ${JSON.stringify(r[k])}`);
    spansExact(input, r);
  }
  // Pure with the new phrases too.
  const opts = {today: T, ignore: [{start: 0, end: 3}]};
  const s = 'gym every mon, wed until Jan 9 {Dec 20} 7am for 1h someday';
  assert.deepEqual(QE.parse(s, opts), QE.parse(s, opts));
});

test('Spans stay exact and lookups ignore Object.prototype names in the new phrases', () => {
  for (const s of ['taxes {next Friday} #a', 'gym every mon, wed and fri 7am for 45 min until Jan 9', 'x every! 3 days {Dec 20}',
    'someday learn piano #music', 'a {Fri} b {Sat} c every day every week', 'meet 2-3pm for 1h']) spansExact(s, parse(s));
  for (const w of PROTO) {
    check(`x every ${w}`, {title: `x every ${w}`, repeat: null, noFlags: ['error', 'invalid-repeat']});
    check(`x every 2 ${w}`, {title: `x every 2 ${w}`, repeat: null, noFlags: ['error']});
    check(`x every mon and ${w}`, {repeat: {unit: 'week', every: 1, days: [1]}, noFlags: ['error']});
    check(`x {${w}}`, {deadline: '', flags: ['invalid-deadline'], noFlags: ['error']});
    check(`x {${w} Friday}`, {deadline: '', flags: ['invalid-deadline'], noFlags: ['error']});
    check(`meet 3pm for 2 ${w}`, {endTime: '', noFlags: ['error']});
    check(`${w} someday`, {someday: true, title: w, noFlags: ['error']});
    check(`x every day until ${w}`, {repeat: {unit: 'day', every: 1}, noFlags: ['error']});
  }
});

test('Regression: date followed by until after a repeat sets repeat.until rather than a multi-day range', () => {
  check('Water plants every day tomorrow until Dec 31', {
    title: 'Water plants',
    day: '2026-12-17',
    end: '',
    repeat: {unit: 'day', every: 1, until: '2026-12-31'}
  });
  // Without a repeat, "tomorrow until Dec 31" remains a multi-day span.
  check('Conference tomorrow until Dec 31', {
    title: 'Conference',
    day: '2026-12-17',
    end: '2026-12-31',
    repeat: null
  });
  // Explicit multi-day span ("from tomorrow to Dec 20") plus repeat until still both work.
  check('Water plants every day from tomorrow to Dec 20 until Dec 31', {
    title: 'Water plants',
    day: '2026-12-17',
    end: '2026-12-20',
    repeat: {unit: 'day', every: 1, until: '2026-12-31'}
  });
  // Literal sentinel date 9999-12-31 is rejected as an invalid date rather than silently filing under Someday.
  check('Pay rent 9999-12-31', {
    title: 'Pay rent 9999-12-31',
    day: T,
    someday: false,
    flags: ['invalid-date']
  });
});
