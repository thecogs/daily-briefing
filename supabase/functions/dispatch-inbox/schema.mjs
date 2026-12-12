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
const href = {...str(2048), pattern: '^https://'};
const source = obj({label: str(80), url: href});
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

function check(s, v, path) {
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) invalid(path);
    for (const key of s.required) if (!Object.hasOwn(v, key)) invalid(path + '.' + key);
    for (const key of Object.keys(v)) {
      if (!Object.hasOwn(s.properties, key)) invalid(path);
      check(s.properties[key], v[key], path + '.' + key);
    }
  } else if (s.type === 'array') {
    if (!Array.isArray(v) || v.length < s.minItems || v.length > s.maxItems) invalid(path);
    v.forEach((item, i) => check(s.items, item, path + '[' + i + ']'));
  } else if (s.type === 'integer') {
    if (!Number.isSafeInteger(v) || v < s.minimum || v > s.maximum) invalid(path);
  } else {
    if (typeof v !== 'string' || (s.minLength && !v.trim()) || [...v].length > s.maxLength ||
        control.test(v) || /<\/?[a-z!][^>]*>/i.test(v) ||
        (s.pattern && !new RegExp(s.pattern).test(v)) || (s === href && !validSource(v))) invalid(path);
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
