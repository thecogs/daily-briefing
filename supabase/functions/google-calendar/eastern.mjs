// Eastern-time helpers and the Google event mapper. Pure: no clock, no network.
export const ZONE = 'America/New_York';
const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// Wall-clock parts of an instant in Eastern time.
export function eastern(ms) {
  const p = {};
  for (const {type, value} of fmt.formatToParts(ms)) p[type] = value;
  return {day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, second: p.second};
}

// A real calendar day as YYYY-MM-DD, or null.
export function parseDay(s) {
  const m = typeof s === 'string' && DAY.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return new Date(t).toISOString().slice(0, 10) === s ? t : null;
}

export const addDays = (day, n) => new Date(parseDay(day) + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);

// The instant that Eastern midnight starts `day`. Midnight is never inside a
// New York DST gap (changes happen at 02:00), so two refinements settle it.
export function startOfDay(day) {
  const wall = parseDay(day);
  let t = wall;
  for (let i = 0; i < 3; i++) {
    const e = eastern(t);
    const [h, mi] = e.time.split(':').map(Number);
    const seen = parseDay(e.day) + (h * 60 + mi) * 60000 + Number(e.second) * 1000;
    const next = wall - (seen - t);
    if (next === t) break;
    t = next;
  }
  return t;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
export function clip(value, max) {
  if (typeof value !== 'string') return '';
  const s = value.replace(CONTROL, ' ').trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trim() : s;
}

function httpsLink(value) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch { return ''; }
}

const instant = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(s)) return NaN;
  return Date.parse(s);
};

// Map one Google event to the app's shape, or null to skip it.
export function mapEvent(calendar, ev, self) {
  // Working-location entries ("Home", "Office") are a status, not an event.
  if (!ev || typeof ev !== 'object' || ev.status === 'cancelled' || ev.eventType === 'workingLocation') return null;
  if (typeof ev.id !== 'string' || !ev.id || ev.id.length > 1024) return null;
  const start = ev.start || {}, finish = ev.end || {};
  let day, end = '', time = '', endTime = '', allDay;
  if (typeof start.date === 'string') {
    if (parseDay(start.date) === null) return null;
    allDay = true;
    day = start.date;
    // Google's all-day end date is exclusive.
    const last = parseDay(finish.date) !== null ? addDays(finish.date, -1) : day;
    if (last > day) end = last;
  } else {
    const a = instant(start.dateTime);
    if (!Number.isFinite(a)) return null;
    let b = instant(finish.dateTime);
    if (!Number.isFinite(b) || b < a) b = a;
    allDay = false;
    const s = eastern(a), e = eastern(b);
    day = s.day;
    time = s.time;
    endTime = e.time;
    let last = e.day;
    // A timed event ending exactly at midnight ends at 23:59 on the previous day: agenda times run
    // 00:00 to 23:59 and have no 24:00, and 00:00 there would read as the start of that day.
    if (b > a && e.time === '00:00' && e.second === '00') {
      last = addDays(e.day, -1);
      endTime = '23:59';
    }
    if (last > day) end = last;
    // A one-day event must end after it starts. Across the autumn change (01:45 EDT to 01:15 EST) or
    // with zero length it would not, so it keeps its start time only.
    else if (endTime <= time) endTime = '';
  }
  const me = Array.isArray(ev.attendees) ? ev.attendees.find(x => x && x.self === true) : null;
  return {
    id: calendar + '/' + ev.id,
    calendar,
    title: clip(ev.summary, 300) || 'Busy',
    day, end, time, endTime,
    all_day: allDay,
    status: ev.status === 'tentative' ? 'tentative' : 'confirmed',
    declined: !!me && me.responseStatus === 'declined',
    type: clip(ev.eventType, 40) || 'default',
    location: clip(ev.location, 300),
    link: httpsLink(ev.htmlLink),
    recurring: typeof ev.recurringEventId === 'string' && ev.recurringEventId !== '',
    updated: typeof ev.updated === 'string' && Number.isFinite(instant(ev.updated)) ? ev.updated.slice(0, 40) : ''
  };
}

export const compareEvents = (x, y) =>
  x.day < y.day ? -1 : x.day > y.day ? 1 :
  x.all_day !== y.all_day ? (x.all_day ? -1 : 1) :
  x.time < y.time ? -1 : x.time > y.time ? 1 :
  x.title < y.title ? -1 : x.title > y.title ? 1 :
  x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
