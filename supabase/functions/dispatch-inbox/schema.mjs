// The MCP tool and the validator share one closed schema.
const str = (maxLength, minLength = 1) => ({type: 'string', minLength, maxLength});
const list = (items, minItems, maxItems) => ({type: 'array', items, minItems, maxItems});
const obj = (required, optional = {}) => ({
  type: 'object', properties: {...required, ...optional},
  required: Object.keys(required), additionalProperties: false
});
// Treat a Drive reference as opaque. Never accept an arbitrary destination,
// fetch the file or make any assertion about the viewer's Drive permissions.
const driveId = {...str(128, 10), pattern: '^[A-Za-z0-9_-]{10,128}$'};
const attachment = obj({label: str(80), drive_file_id: driveId});
// Marks a link field for validSource(). A symbol survives spreads and never appears in the published schema.
const link = Symbol('https link');
const href = {...str(2048), pattern: '^https://', [link]: true};
const source = obj({label: str(80), url: href});
// The app keeps a note link only up to 1024 characters.
const noteHref = {...href, maxLength: 1024};
const item = obj({id: {...str(40), pattern: '^[a-z0-9]+(-[a-z0-9]+)*$'}, title: str(180), body: str(6000), sources: list(source, 0, 8)});
const section = obj({
  id: {...str(40), pattern: '^[a-z0-9]+(-[a-z0-9]+)*$'},
  title: str(80), items: list(item, 1, 12)
});
const quiz = obj({question: str(300), answer: str(800)});
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/;
const pagePattern = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.grok\.bot\/$/;
export const inputSchema = obj({
  issue_date: {...str(10), pattern: datePattern.source},
  edition: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
  published_at: {...str(32), pattern: instantPattern.source},
  page_url: {...str(2048, 0), pattern: '^$|' + pagePattern.source},
  headline: str(180), summary: str(600), weather: str(180, 0), run: str(120, 0),
  sections: list(section, 1, 20), quiz: list(quiz, 0, 12)
}, {
  drive_file_id: driveId, attachments: list(attachment, 0, 8)
});

const utf8 = new TextEncoder();
const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
});
const invalid = path => { throw new Error('Invalid ' + path); };
const control = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;
const asciiPublicHttps = /^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*(?:[/?#][^\s\\<>"`]*)?$/;
function validSource(value) {
  if (/[\s\\<>"`]|^https:\/\/[^/]*@|^https:\/\/\//.test(value)) return false;
  try {
    const u = new URL(value);
    // Source links are displayed, never fetched. Accept standard HTTPS public DNS names only.
    return u.protocol === 'https:' && !u.username && !u.password && !u.port
      && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(u.hostname)
      && !/\.(?:localhost|local|internal|lan|home|test|invalid)$/.test(u.hostname);
  } catch { return false; }
}

// opts.capture: count UTF-16 code units (as the app's validators do) and allow text that looks like a tag,
// because a captured item is only ever shown with textContent.
function check(s, v, path, opts = {}) {
  if (s.enum) {
    if (!s.enum.includes(v)) invalid(path);
  } else if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) invalid(path);
    for (const key of s.required) if (!Object.hasOwn(v, key)) invalid(path + '.' + key);
    for (const key of Object.keys(v)) {
      if (!Object.hasOwn(s.properties, key)) invalid(path);
      check(s.properties[key], v[key], path + '.' + key, opts);
    }
  } else if (s.type === 'array') {
    if (!Array.isArray(v) || v.length < s.minItems || v.length > s.maxItems) invalid(path);
    for (let i = 0; i < v.length; i++) {
      if (!(i in v)) invalid(path + '[' + i + ']');
      check(s.items, v[i], path + '[' + i + ']', opts);
    }
  } else if (s.type === 'integer') {
    if (!Number.isSafeInteger(v) || v < s.minimum || v > s.maximum) invalid(path);
  } else if (s.type === 'boolean') {
    if (typeof v !== 'boolean') invalid(path);
  } else {
    if (typeof v !== 'string' || (s.minLength && !v.trim()) || [...v].length > s.maxLength ||
        (opts.capture && v.length > s.maxLength) || control.test(v) ||
        (!opts.capture && /<\/?[a-z!][^>]*>/i.test(v)) ||
        (s.pattern && !new RegExp(s.pattern).test(v)) || (s[link] && (!validSource(v) || (opts.capture && !asciiPublicHttps.test(v))))) invalid(path);
  }
}
function realDate(x) {
  const d = new Date(x + 'T00:00:00Z');
  return Number.isFinite(+d) && x.slice(0, 4) !== '0000' && d.toISOString().slice(0, 10) === x;
}
export function validate(payload, now = Date.now()) {
  check(inputSchema, payload, 'edition');
  if (utf8.encode(JSON.stringify(payload)).length > 160 * 1024) invalid('edition size (160 KiB maximum)');
  if (!realDate(payload.issue_date)) invalid('issue_date');
  const stamp = Date.parse(payload.published_at);
  if (!realDate(payload.published_at.slice(0, 10)) || !Number.isFinite(stamp) || stamp > now + 300000)
    invalid('published_at');
  const parts = Object.fromEntries(eastern.formatToParts(stamp).map(({type, value}) => [type, value]));
  if ([parts.year, parts.month, parts.day].join('-') !== payload.issue_date) invalid('issue_date (use the Eastern publication date)');
  if (payload.page_url && !pagePattern.test(payload.page_url)) invalid('page_url');
  const files = (payload.attachments ?? []).map(a => a.drive_file_id);
  if (payload.drive_file_id) files.push(payload.drive_file_id);
  if (new Set(files).size !== files.length) invalid('Drive file id (duplicate)');
  const ids = payload.sections.flatMap(s => s.items.map(i => i.id));
  if (new Set(ids).size !== ids.length) invalid('story id (duplicate)');
  if (new Set(payload.sections.map(s => s.id)).size !== payload.sections.length) invalid('section id (duplicate)');
}

// ---------------------------------------------------------------------------------------------- capture_item
// One closed schema for both kinds. validateCapture() refuses a field that belongs to the other kind.
const describe = (schema, description) => ({...schema, description});
const oneLine = (max, min = 1) => ({...str(max, min), pattern: '^[^\\r\\n]*$'});
const multiLine = (max, min = 1) => ({...str(max, min), pattern: '^[^\\r]*$'});
const day = {...str(10), pattern: datePattern.source};
const clock = {...str(5), pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'};
const tag = {...str(24), pattern: '^[a-z0-9][a-z0-9-]{0,23}$'};
const taskFields = ['title', 'day', 'someday', 'deadline', 'period', 'time', 'end_time', 'tags', 'note'];
const noteFields = ['text', 'subject', 'labels', 'source', 'url', 'prompt'];
export const captureSchema = obj({
  kind: describe({type: 'string', enum: ['task', 'note']}, 'task: a planner task. note: a note in the knowledge vault.'),
  idempotency_key: describe({...str(64, 8), pattern: '^[A-Za-z0-9_-]{8,64}$'},
    'One new key per captured item. Reuse it, with exactly the same arguments, only to retry.')
}, {
  title: describe(oneLine(180), 'Task only, required. Plain text.'),
  day: describe(day, 'Task only. Planned day, YYYY-MM-DD, 1900-01-01 to 2200-12-31. Default: today in Eastern time.'),
  someday: describe({type: 'boolean'}, 'Task only. true files it under Someday, with no day, time or end_time.'),
  deadline: describe(day, 'Task only. Deadline, YYYY-MM-DD.'),
  period: describe({type: 'string', enum: ['morning', 'daytime', 'evening']}, 'Task only. Part of the day.'),
  time: describe(clock, 'Task only. Start, HH:MM, 24-hour Eastern.'),
  end_time: describe(clock, 'Task only. End, HH:MM; needs time and must be later.'),
  tags: describe(list(tag, 0, 8), 'Task only. Contexts such as calls or errands: lowercase letters, digits and hyphens.'),
  note: describe(multiLine(2000, 0), 'Task only. Plain-text note; newlines allowed.'),
  text: describe(multiLine(4000), 'Note only, required. Plain text; newlines allowed.'),
  subject: describe(oneLine(80), 'Note only. Default: Inbox.'),
  labels: describe(list(oneLine(48), 0, 12), 'Note only. Labels for the note.'),
  source: describe(oneLine(240, 0), 'Note only. Where the text came from, in words.'),
  url: describe(noteHref, 'Note only. HTTPS link to the source.'),
  prompt: describe(oneLine(300, 0), 'Note only. A question to recall the note by.')
});

const capture = path => { throw new Error('Invalid capture.' + path); };
export function validateCapture(args) {
  check(captureSchema, args, 'capture', {capture: true});
  if (utf8.encode(JSON.stringify(args)).length > 16 * 1024) invalid('capture size (16 KiB maximum)');
  const own = args.kind === 'task' ? taskFields : noteFields;
  for (const key of [...taskFields, ...noteFields]) if (Object.hasOwn(args, key) && !own.includes(key)) capture(key + ' (not for a ' + args.kind + ')');
  if (args.kind === 'note') {
    if (!Object.hasOwn(args, 'text')) capture('text');
    return;
  }
  if (!Object.hasOwn(args, 'title')) capture('title');
  const inRange = d => realDate(d) && d >= '1900-01-01' && d <= '2200-12-31';
  if (Object.hasOwn(args, 'day') && !inRange(args.day)) capture('day');
  if (Object.hasOwn(args, 'deadline') && !inRange(args.deadline)) capture('deadline');
  if (args.someday === true) for (const key of ['day', 'time', 'end_time'])
    if (Object.hasOwn(args, key)) capture(key + ' (not with someday)');
  if (Object.hasOwn(args, 'end_time') && (!Object.hasOwn(args, 'time') || args.end_time <= args.time)) capture('end_time');
}
