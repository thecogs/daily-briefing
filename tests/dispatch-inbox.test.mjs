import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createHandler } from '../supabase/functions/dispatch-inbox/handler.mjs';
import { validate, validateCapture } from '../supabase/functions/dispatch-inbox/schema.mjs';

const fresh = () => ({
  issue_date: '2024-12-11', edition: 47, published_at: '2024-12-11T12:55:00-05:00',
  page_url: 'https://example.pages.grok.bot/', headline: 'A sample edition', summary: 'For test use.',
  weather: '', run: '', sections: [{id: 'test-case', title: 'Test', items: [
    {id: 'test-story', title: 'A source', body: 'Plain text.', sources: [{label: 'Example', url: 'https://example.org/'}]}
  ]}], quiz: []
});
const cfg = {
  token: randomBytes(32).toString('hex'), owner: randomUUID(), projectUrl: 'https://sample.supabase.co',
  serviceKey: randomBytes(32).toString('base64url')
};
const rpc = (method, params = {}) => ({jsonrpc: '2.0', id: 1, method, params});
const save = data => rpc('tools/call', {name: 'save_dispatch', arguments: data});
const capture = data => rpc('tools/call', {name: 'capture_item', arguments: data});
const task = (extra = {}) => ({kind: 'task', idempotency_key: 'task-key-0001', title: 'Call the bank', ...extra});
const note = (extra = {}) => ({kind: 'note', idempotency_key: 'note-key-0001', text: 'A thought worth keeping.', ...extra});
// A fake PostgREST: save_dispatch_edition keeps one edition per date; capture_item keeps one ledger entry per key.
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
  : JSON.stringify(v);
function fixture(send, config = cfg) {
  const writes = [];
  const captures = [];
  const rows = new Map();
  const keys = new Map();
  const handle = createHandler(config, send ?? (async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + cfg.serviceKey);
    assert.equal(options.headers.apikey, cfg.serviceKey);
    const {p_owner, p_payload: data} = JSON.parse(options.body);
    assert.equal(p_owner, cfg.owner);
    if (String(url) === cfg.projectUrl + '/rest/v1/rpc/capture_item') {
      captures.push(data);
      const seen = keys.get(data.idempotency_key);
      if (seen !== undefined) return Response.json(seen === canon(data) ? 'duplicate' : 'conflict');
      keys.set(data.idempotency_key, canon(data));
      return Response.json('saved');
    }
    assert.equal(String(url), cfg.projectUrl + '/rest/v1/rpc/save_dispatch_edition');
    writes.push(data);
    const previous = rows.get(data.issue_date);
    if (!previous || Date.parse(previous.published_at) < Date.parse(data.published_at)) {
      rows.set(data.issue_date, data);
      return Response.json('saved');
    }
    return Response.json(Date.parse(previous.published_at) > Date.parse(data.published_at)
      ? 'stale' : JSON.stringify(previous) === JSON.stringify(data) ? 'duplicate' : 'conflict');
  }));
  const request = (msg, headers = {}, method = 'POST') => handle(new Request('https://example.org/', {
    method, headers: {Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', ...headers},
    body: method === 'GET' ? undefined : typeof msg === 'string' ? msg : JSON.stringify(msg)
  }));
  const call = async (...args) => (await request(...args)).json();
  return {request, call, writes, captures, rows};
}

test('legacy handshake returns both closed tools and accepts notifications', async () => {
  const {request, call, writes, captures} = fixture();
  const hello = await call(rpc('initialize', {protocolVersion: '2025-06-18'}));
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.deepEqual(hello.result.serverInfo, {name: 'dispatch-inbox', version: '0.3.0'});
  assert.equal((await request({...rpc('notifications/initialized'), id: undefined})).status, 202);
  const {tools} = (await call(rpc('tools/list'))).result;
  assert.deepEqual(tools.map(t => t.name), ['save_dispatch', 'capture_item']);
  assert.deepEqual(tools[0].inputSchema.required.sort(), Object.keys(fresh()).sort());
  assert.equal((await call(rpc('ping'))).id, 1);
  for (const name of ['read_dispatch', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'save_dispatch_edition', 'capture', '', 7, null])
    assert.equal((await call(rpc('tools/call', {name, arguments: task()}))).error.code, -32602, String(name));
  assert.equal(writes.length + captures.length, 0);
});
test('modern discovery, metadata, successful write and mismatch handling', async () => {
  const {call, writes} = fixture();
  const v = '2026-07-28';
  const _meta = {'io.modelcontextprotocol/protocolVersion': v,
    'io.modelcontextprotocol/clientInfo': {name: 'test', version: '1'}, 'io.modelcontextprotocol/clientCapabilities': {}};
  const headers = {'Mcp-Method': 'server/discover', 'MCP-Protocol-Version': v};
  const info = await call(rpc('server/discover', {_meta}), headers);
  assert.ok(info.result.supportedVersions.includes(v));
  const msg = save(fresh());
  msg.params._meta = _meta;
  assert.equal((await call(msg, headers)).error.code, -32020);
  const result = await call(msg, {...headers, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'save_dispatch'});
  assert.equal(result.result.resultType, 'complete');
  assert.equal(result.result.content[0].text, 'saved');
  assert.equal(writes.length, 1);
});
test('no unauthorized, browser, malformed or oversized traffic reaches PostgREST', async () => {
  const {request, writes} = fixture();
  const msg = save(fresh());
  for (const [headers, status] of [
    [{Authorization: ''}, 401], [{Authorization: 'Bearer ' + randomBytes(32).toString('hex')}, 401],
    [{Origin: 'https://example.org'}, 403], [{'Content-Type': 'text/plain'}, 415],
    [{'MCP-Protocol-Version': 'unknown'}, 400]
  ]) assert.equal((await request(msg, headers)).status, status);
  assert.equal((await request(msg, {}, 'GET')).status, 405);
  assert.equal((await request(' bad json')).status, 400);
  assert.equal((await request(' '.repeat(256 * 1024 + 1))).status, 413);
  assert.equal((await request({...msg, id: undefined})).status, 400);
  assert.equal(writes.length, 0);
  assert.throws(() => createHandler({...cfg, token: 'short'}));
  assert.throws(() => createHandler({...cfg, owner: ''}));
});
test('fake database simulates retries, conflicts, updates and stale arrivals', async () => {
  const {call, rows} = fixture();
  const data = fresh(), newer = {...data, published_at: '2024-12-11T18:00:00Z', headline: 'Correction'};
  for (const [payload, state, error] of [[data, 'saved', false], [data, 'duplicate', false],
    [{...data, summary: 'Different'}, 'conflict', true], [newer, 'saved', false], [data, 'stale', true]]) {
    const {result} = await call(save(payload));
    assert.equal(result.content[0].text, state);
    assert.equal(result.isError, error);
  }
  assert.equal(rows.size, 1);
  assert.deepEqual(rows.get(data.issue_date), newer);
});
test('closed schema rejects unsafe URLs, dates, unknown fields, excess size and malformed data', async () => {
  const {call, writes} = fixture();
  for (const change of [
    d => { d.user_id = randomUUID(); }, d => { d.sections[0].items[0].unsafe = true; },
    d => { delete d.weather; }, d => { d.edition = 1.3; }, d => { d.headline = 'a'.repeat(181); },
    d => { d.page_url = 'https://example.pages.grok.bot.somewhere.com/'; }, d => { d.summary = '<script>bad</script>'; },
    d => { d.published_at = '2024-02-31T12:55:00-05:00'; }, d => { d.issue_date = '2024-12-12'; },
    d => { d.sections[0].id = 'not--kebab'; }, d => { d.sections.push(d.sections[0]); },
    d => { d.sections[0].items.push(d.sections[0].items[0]); },
    d => { d.sections[0].items = []; }, d => { d.sections[0].items[0].body = 'b'.repeat(6001); },
    d => { d.quiz = [{question: 'Q'}]; }, d => { d.sections[0].items = Array.from({length:12}, (_, i)=>({
      id: 'big-'+i, title: 'T', body: '字'.repeat(5000), sources: []})); },
    ...['http://example.org', 'javascript:alert(1)', 'https://user@example.org', 'https://localhost/',
      'https://127.0.0.1/', 'https://[::1]/', 'https://example.org:555/', 'https://bad\\domain.org/']
      .map(url => d => { d.sections[0].items[0].sources[0].url = url; })
  ]) {
    const data = fresh();
    change(data);
    assert.equal((await call(save(data))).result.isError, true, String(change));
  }
  assert.equal(writes.length, 0);
});
test('accepts empty source list and checks publication date across Eastern midnight and DST', () => {
  const data = fresh();
  data.sections[0].items[0].sources = [];
  data.quiz = [{question: 'Example?', answer: 'Yes.'}];
  data.issue_date = '2024-06-11';
  data.published_at = '2024-06-12T03:59:59Z';
  validate(data);
  data.published_at = '2024-06-12T04:00:00Z';
  assert.throws(() => validate(data));
});
test('backend error stays private and is reported as unconfirmed', async () => {
  const {call} = fixture(async () => new Response(cfg.serviceKey, {status: 500}));
  const msg = await call(save(fresh()));
  assert.equal(msg.result.isError, true);
  assert.match(msg.result.content[0].text, /unconfirmed/);
  assert.ok(!JSON.stringify(msg).includes(cfg.serviceKey));
});

test('new secret keys stay on the apikey header only', async () => {
  const key = 'sb_secret_' + randomBytes(32).toString('base64url');
  const {call} = fixture(async (_, options) => {
    assert.equal(options.headers.apikey, key);
    assert.equal(options.headers.Authorization, undefined);
    return Response.json('saved');
  }, {...cfg, serviceKey: key});
  assert.equal((await call(save(fresh()))).result.content[0].text, 'saved');
});
test('a private edition needs no public sharing link', async () => {
  const {call, rows} = fixture();
  const data = {...fresh(), page_url: ''};
  assert.equal((await call(save(data))).result.content[0].text,'saved');
  assert.equal(rows.get(data.issue_date).page_url,'');
});

const original = 'ArchiveID_-20241211';
const attachment = i => ({label: 'Reference ' + i, drive_file_id: 'SourceID_-20241211_' + i});
const withDrive = () => ({...fresh(), page_url: '', drive_file_id: original, attachments: [attachment(0)]});

test('discovery marks only the two optional Drive fields and closes attachment objects', async () => {
  const {call} = fixture();
  const schema = (await call(rpc('tools/list'))).result.tools[0].inputSchema;
  assert.equal(schema.additionalProperties, false);
  const optional = Object.keys(schema.properties).filter(k => !schema.required.includes(k));
  assert.deepEqual(optional.sort(), ['attachments', 'drive_file_id']);
  const files = schema.properties.attachments;
  assert.equal(files.maxItems, 8);
  assert.equal(files.minItems, 0);
  assert.equal(files.items.additionalProperties, false);
  assert.deepEqual(files.items.required.sort(), ['drive_file_id', 'label']);
  assert.equal(files.items.properties.label.maxLength, 80);
  assert.deepEqual(files.items.properties.drive_file_id, schema.properties.drive_file_id);
});

test('Drive fields independently optional, forwarded intact without changing sharing or fetching files', async () => {
  const eight = Array.from({length: 8}, (_, i) => attachment(i));
  for (const extra of [{}, {drive_file_id: original}, {attachments: []}, {attachments: eight},
    {drive_file_id: 'a'.repeat(10), attachments: [{label: 'Résumé', drive_file_id: '_'.repeat(128)}]},
    {drive_file_id: original, attachments: eight}]) {
    const {call, writes} = fixture();
    const payload = {...fresh(), page_url: '', ...extra};
    const response = await call(save(payload));
    assert.equal(response.result.content[0].text, 'saved');
    assert.deepEqual(writes, [payload]);
    assert.ok(!JSON.stringify(response).includes(original));
  }
});

test('archived editions are idempotent and preserve corrected file references after stale writes', async () => {
  const {call, rows} = fixture();
  const first = withDrive();
  const correction = {...first, published_at: '2024-12-11T14:00:00-05:00', drive_file_id: 'Corrected_' + original};
  for (const [data, expected] of [[first, 'saved'], [first, 'duplicate'],
    [{...first, attachments: []}, 'conflict'], [correction, 'saved'], [first, 'stale']]) {
    assert.equal((await call(save(data))).result.content[0].text, expected);
  }
  assert.deepEqual(rows.get(first.issue_date), correction);
  assert.equal(rows.size, 1);
});

test('reject URLs, fragments, path segments, credentials and malformed Drive IDs at both levels', async () => {
  const {call, writes} = fixture();
  for (const id of ['', 'a'.repeat(9), 'b'.repeat(129), null, false, 1234567890123, [original], {id: original},
    'https://drive.google.com/file/d/' + original, original + '?resourcekey=test', '../' + original,
    original + '#data', original + '&authuser=0', original + '%2fpath', original + '\n',
    original + '\u2066', ' ' + original, 'file=example_id', original + '.pdf', 'é' + original]) {
    for (const extra of [{drive_file_id: id}, {attachments: [{label: 'File', drive_file_id: id}]}]) {
      const resp = await call(save({...fresh(), ...extra}));
      assert.equal(resp.result.isError, true, JSON.stringify(extra));
      assert.doesNotMatch(JSON.stringify(resp), /resourcekey|authuser|drive\.google/);
    }
  }
  assert.equal(writes.length, 0);
});

test('reject bad attachment counts, labels, unexpected keys and duplicate IDs before any write', async () => {
  const {call, writes} = fixture();
  for (const files of [null, {}, [null], ['unspecified'], [{label: 'Missing ID'}], [{drive_file_id: original}],
    [{...attachment(0), url: 'https://example.org/'}], [{...attachment(0), owner: randomUUID()}],
    [attachment(0), attachment(0)], [{label: 'Duplicate original', drive_file_id: original}],
    Array.from({length: 9}, (_, i) => attachment(i)),
    ...['', '   ', 'a'.repeat(81), '<img src=x>', 'x\u0000', 'x\u202E', 4, {}]
      .map(label => [{...attachment(0), label}])]) {
    const resp = await call(save({...withDrive(), attachments: files}));
    assert.equal(resp.result.isError, true, JSON.stringify(files));
  }
  assert.equal(writes.length, 0);
});

test('no request can choose the owner or change the backend destination', async () => {
  const {call, writes} = fixture();
  const other = randomUUID();
  const data = withDrive();
  for (const key of ['owner', 'user_id', 'p_owner', 'drive_url', 'serviceKey', '__proto__', 'constructor']) {
    const envelope = save(data);
    assert.equal((await call({...envelope, [key]: other})).error.code, -32600);
    assert.equal((await call({...envelope, params: {...envelope.params, [key]: other}})).error.code, -32602);
    assert.equal((await call(save({...data, [key]: other}))).result.isError, true);
  }
  assert.equal(writes.length, 0);
  // User-controlled metadata and HTTP headers never enter the database body or determine the owner.
  const msg = save(data);
  msg.params._meta = {user_id: other, 'test.example/actor': other};
  assert.equal((await call(msg, {'X-Owner': other, apikey: 'ignored'})).result.content[0].text, 'saved');
  assert.deepEqual(writes, [data]);
});

test('independent connectors, even with identical edition dates, cannot switch identities', async () => {
  const b = {...cfg, owner: randomUUID(), token: randomBytes(32).toString('base64url')};
  const owners = [];
  const database = async (url, init) => {
    owners.push(JSON.parse(init.body).p_owner);
    assert.equal(url.origin, cfg.projectUrl);
    assert.equal(init.redirect, 'error');
    assert.deepEqual(Object.keys(JSON.parse(init.body)).sort(), ['p_owner', 'p_payload']);
    assert.ok(!JSON.stringify(init).includes(cfg.token) && !JSON.stringify(init).includes(b.token));
    return Response.json('saved');
  };
  const aReq = fixture(database).request;
  const bReq = fixture(database, b).request;
  const valid = save(withDrive());
  assert.equal((await bReq(valid)).status, 401);
  assert.equal((await aReq(valid, {Authorization: 'Bearer ' + b.token})).status, 401);
  assert.deepEqual(owners, []);
  const a = await aReq(valid);
  const bResponse = await bReq(valid, {Authorization: 'Bearer ' + b.token});
  for (const response of [a, bResponse]) {
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
    assert.equal((await response.json()).result.content[0].text, 'saved');
  }
  assert.deepEqual(owners, [cfg.owner, b.owner]);
});

test('bad credentials, null owner and unexpected project URL fail closed before serving', () => {
  for (const patch of [{owner: null}, {owner: [cfg.owner]}, {owner: '00000000-0000-0000-0000-000000000000'},
    {serviceKey: ' '}, {serviceKey: undefined}, {serviceKey: 'sb_publishable_' + cfg.token},
    {token: cfg.serviceKey}, {token: 'sb_secret_' + cfg.token}, {token: 'sb_publishable_' + cfg.token},
    {token: [cfg.token]}, {token: 'z'.repeat(129)}, {projectUrl: 'http://sample.supabase.co'},
    {projectUrl: 'https://sample.supabase.co.attacker.org'}, {projectUrl: cfg.projectUrl + '/rest/v1/other'},
    {projectUrl: 'https://user@sample.supabase.co'}]) {
    assert.throws(() => createHandler({...cfg, ...patch}), /Invalid server configuration/);
  }
});

test('reject malformed framing, body size bypasses and query parameters without contacting the database', async () => {
  let count = 0;
  const handle = createHandler(cfg, async () => { count++; return Response.json('saved'); });
  const msg = JSON.stringify(save(withDrive()));
  const invoke = (body, extra = {}, search = '') => handle(new Request('https://example.org/' + search, {
    method: 'POST', headers: {Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json', ...extra}, body
  }));
  assert.equal((await invoke(msg, {}, '?owner=other')).status, 400);
  assert.equal((await invoke(msg, {'Content-Length': '267000'})).status, 413);
  assert.equal((await invoke(' '.repeat(257 * 1024) + msg, {'Content-Length': '2'})).status, 413);
  assert.equal((await invoke(new Uint8Array([0xc0, 0xaf]))).status, 400);
  assert.equal((await invoke('[' + msg + ']')).status, 400);
  assert.equal((await invoke(msg, {Origin: 'null'})).status, 403);
  assert.equal((await invoke(msg, {Authorization: 'Bearer ' + cfg.token + ', Bearer ' + cfg.token})).status, 401);
  assert.equal(count, 0);
});

test('timeouts, ambiguous responses and database errors do not leak or pretend to save', async () => {
  for (const send of [
    async () => { throw new Error(cfg.serviceKey); },
    async () => Response.json({saved: true, secret: cfg.serviceKey}),
    async () => new Response('saved'),
    async () => new Response(null, {status: 204}),
    async () => Response.json('saved', {status: 403}),
    async () => Response.json(null)
  ]) {
    const {call} = fixture(send);
    const out = await call(save(withDrive()));
    assert.equal(out.result.isError, true);
    assert.match(out.result.content[0].text, /unconfirmed/);
    for (const value of [cfg.serviceKey, cfg.token, cfg.owner, original]) assert.ok(!JSON.stringify(out).includes(value));
  }
});

test('a lost acknowledgement can be retried with the original edition and timestamp', async () => {
  let stored;
  const {call} = fixture(async (_, options) => {
    if (!stored) { stored = options.body; throw new Error('lost response'); }
    assert.equal(options.body, stored);
    return Response.json('duplicate');
  });
  const msg = save(withDrive());
  assert.equal((await call(msg)).result.isError, true);
  assert.equal((await call(msg)).result.content[0].text, 'duplicate');
});

// ------------------------------------------------------------------------------------------------ capture_item
test('capture_item is listed with a closed schema covering both kinds', async () => {
  const {call} = fixture();
  const tools = (await call(rpc('tools/list'))).result.tools;
  const schema = tools.find(t => t.name === 'capture_item').inputSchema;
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['kind', 'idempotency_key']);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['day', 'deadline', 'end_time', 'idempotency_key', 'kind', 'labels',
    'note', 'period', 'prompt', 'someday', 'source', 'subject', 'tags', 'text', 'time', 'title', 'url'].sort());
  assert.deepEqual(schema.properties.kind.enum, ['task', 'note']);
  assert.deepEqual(schema.properties.period.enum, ['morning', 'daytime', 'evening']);
  assert.equal(schema.properties.someday.type, 'boolean');
  assert.equal(schema.properties.tags.maxItems, 8);
  assert.equal(schema.properties.labels.maxItems, 12);
  assert.equal(schema.properties.idempotency_key.pattern, '^[A-Za-z0-9_-]{8,64}$');
  for (const [k, max] of Object.entries({title: 180, note: 2000, text: 4000, subject: 80, source: 240, url: 1024, prompt: 300}))
    assert.equal(schema.properties[k].maxLength, max, k);
  // The Dispatch schema is unchanged.
  assert.equal(tools[0].inputSchema.properties.headline.maxLength, 180);
});

test('valid tasks and notes reach capture_item unchanged, for the configured owner only', async () => {
  const full = task({idempotency_key: 'Task_full-0002', title: 'Fix <div> layout', day: '2026-12-20', deadline: '2026-12-24',
    period: 'evening', time: '18:30', end_time: '19:15', tags: ['calls', 'a-b', 'calls'], note: 'Line one\nLine two <b>'});
  const cases = [task(), full, task({idempotency_key: 'someday-0001', someday: true, deadline: '2027-01-02'}),
    task({idempotency_key: 'not-someday1', someday: false, day: '1900-01-01', tags: [], note: ''}),
    task({idempotency_key: 'edge-dates01', day: '2200-12-31', deadline: '1900-01-01', time: '00:00', end_time: '23:59'}),
    task({idempotency_key: 'astral-0001', title: '\u{1F600}'.repeat(90)}),
    note(), note({idempotency_key: 'note-full-0002', text: '<div>quoted</div>\nsecond line', subject: 'Reading',
      labels: ['Ideas', 'to read <later>'], source: 'A book, p. 12', url: 'https://example.org/a?b=1#c', prompt: 'What did it say?'}),
    note({idempotency_key: 'note-empty-01', source: '', prompt: '', labels: []})];
  for (const args of cases) {
    const {call, captures, writes} = fixture();
    const out = await call(capture(args));
    assert.equal(out.result.content[0].text, 'saved', JSON.stringify(args));
    assert.equal(out.result.isError, false);
    assert.deepEqual(captures, [args]);
    assert.equal(writes.length, 0);
    validateCapture(args);
  }
});

test('capture outcomes map to results; only saved and duplicate are successes', async () => {
  for (const [word, isError] of [['saved', false], ['duplicate', false], ['conflict', true], ['full', true], ['invalid', true]]) {
    const {call} = fixture(async () => Response.json(word));
    const out = await call(capture(task()));
    assert.equal(out.result.content[0].text, word);
    assert.equal(out.result.isError, isError, word);
  }
  // Words that belong to the other tool are not capture outcomes.
  const {call} = fixture(async () => Response.json('stale'));
  assert.match((await call(capture(task()))).result.content[0].text, /^Capture unconfirmed/);
  // A dispatch never reports a capture-only word as an outcome.
  for (const word of ['full', 'invalid']) {
    const {call: send} = fixture(async () => Response.json(word));
    assert.match((await send(save(fresh()))).result.content[0].text, /^Save unconfirmed/);
  }
});

test('the fake ledger gives duplicate on a retry and conflict on a reused key', async () => {
  const {call, captures} = fixture();
  const args = task({tags: ['b', 'a']});
  const reordered = {tags: ['b', 'a'], title: args.title, idempotency_key: args.idempotency_key, kind: 'task'};
  for (const [payload, expected, isError] of [[args, 'saved', false], [reordered, 'duplicate', false],
    [{...args, title: 'Something else'}, 'conflict', true], [note({idempotency_key: args.idempotency_key}), 'conflict', true]]) {
    const out = await call(capture(payload));
    assert.equal(out.result.content[0].text, expected);
    assert.equal(out.result.isError, isError);
  }
  assert.equal(captures.length, 4);
});

test('capture schema refusals never reach the database', async () => {
  const {call, captures} = fixture();
  const big = '\u5b57'.repeat(4000);
  for (const args of [
    null, [], 'task', {}, {kind: 'task', title: 'x'}, {idempotency_key: 'task-key-0001', title: 'x'},
    task({kind: 'event'}), task({kind: ''}), task({idempotency_key: 'short'}), task({idempotency_key: 'has space01'}),
    task({idempotency_key: 'k'.repeat(65)}), task({idempotency_key: 12345678}),
    task({title: undefined}), task({title: ''}), task({title: '   '}), task({title: 'a'.repeat(181)}),
    task({title: '\u{1F600}'.repeat(91)}), task({title: 'a\nb'}), task({title: 'a\rb'}), task({title: 'a\u0007'}),
    task({title: 'x\u202e'}), task({title: '\ud800'}), task({title: 5}),
    task({text: 'note field'}), task({subject: 'x'}), task({labels: []}), task({url: 'https://example.org/'}), task({prompt: ''}), task({source: ''}),
    note({title: 'x'}), note({day: '2026-12-20'}), note({tags: ['a']}), note({someday: false}), note({note: 'x'}), note({period: 'morning'}),
    note({text: undefined}), note({text: ''}), note({text: ' \n '}), note({text: 'a'.repeat(4001)}), note({text: 'a\rb'}),
    note({text: 'a\u0000b'}), note({subject: ''}), note({subject: 'a\nb'}), note({subject: 'a'.repeat(81)}),
    note({labels: 'ideas'}), note({labels: ['']}), note({labels: [' ']}), note({labels: ['a\nb']}), note({labels: ['a'.repeat(49)]}),
    note({labels: Array.from({length: 13}, (_, i) => 'l' + i)}), note({labels: [1]}),
    note({source: 'a\nb'}), note({source: 'a'.repeat(241)}), note({prompt: 'a'.repeat(301)}), note({prompt: 'a\nb'}),
    ...['http://example.org/', 'javascript:alert(1)', 'https://user@example.org/', 'https://localhost/', 'https://127.0.0.1/',
      'https://example.org:8443/', 'https://example.org:443/a', 'https://bücher.de/a', 'https://exa mple.org/', 'https://example.org/' + 'a'.repeat(1005), 'ftp://example.org/', '']
      .map(url => note({url})),
    task({day: '2026-02-30'}), task({day: '1899-12-31'}), task({day: '2201-01-01'}), task({day: '26-12-01'}), task({day: '2026-12-1'}),
    task({deadline: '2026-13-01'}), task({deadline: '9999-12-31'}), task({day: 20261220}),
    task({someday: true, day: '2026-12-20'}), task({someday: true, time: '09:00'}), task({someday: true, end_time: '10:00'}),
    task({someday: 'yes'}), task({someday: 1}),
    task({end_time: '09:00'}), task({time: '09:00', end_time: '09:00'}), task({time: '10:00', end_time: '09:59'}),
    task({time: '24:00'}), task({time: '9:00'}), task({time: '09:60'}),
    task({period: 'anytime'}), task({period: ''}), task({period: 'Morning'}),
    task({tags: 'calls'}), task({tags: ['Calls']}), task({tags: ['-x']}), task({tags: ['x'.repeat(25)]}), task({tags: [1]}),
    task({tags: Array.from({length: 9}, (_, i) => 't' + i)}), task({tags: [, 'a']}),
    task({note: 'a'.repeat(2001)}), task({note: 'a\rb'}), task({note: 'a\u0085'}),
    task({owner: randomUUID()}), task({user_id: randomUUID()}), task({p_owner: randomUUID()}), task({__proto__: {x: 1}, id: 'p-0'}),
    note({text: big, labels: Array.from({length: 12}, () => '\u5b57'.repeat(48)), source: '\u5b57'.repeat(240),
      prompt: '\u5b57'.repeat(300), subject: '\u5b57'.repeat(80), url: 'https://example.org/' + 'a'.repeat(1000)})
  ]) {
    const out = await call(capture(args));
    assert.equal(out.result.isError, true, JSON.stringify(args));
    assert.match(out.result.content[0].text, /^Invalid capture/, JSON.stringify(args));
  }
  assert.equal(captures.length, 0);
  // The oversize case is refused for its size, not for a field.
  assert.throws(() => validateCapture(note({text: big, labels: Array.from({length: 12}, () => '\u5b57'.repeat(48)),
    source: '\u5b57'.repeat(240), prompt: '\u5b57'.repeat(300), subject: '\u5b57'.repeat(80),
    url: 'https://example.org/' + 'a'.repeat(1000)})), /16 KiB/);
  // Field-level messages name the field.
  assert.throws(() => validateCapture(note({title: 'x'})), /Invalid capture\.title \(not for a note\)/);
  assert.throws(() => validateCapture(task({someday: true, day: '2026-12-20'})), /Invalid capture\.day \(not with someday\)/);
});

test('modern clients call capture_item with matching headers', async () => {
  const {call, captures} = fixture();
  const v = '2026-07-28';
  const msg = capture(note());
  msg.params._meta = {'io.modelcontextprotocol/protocolVersion': v};
  const headers = {'MCP-Protocol-Version': v, 'Mcp-Method': 'tools/call'};
  assert.equal((await call(msg, {...headers, 'Mcp-Name': 'save_dispatch'})).error.code, -32020);
  const out = await call(msg, {...headers, 'Mcp-Name': 'capture_item'});
  assert.equal(out.result.resultType, 'complete');
  assert.equal(out.result._meta['io.modelcontextprotocol/serverInfo'].version, '0.3.0');
  assert.equal(out.result.content[0].text, 'saved');
  assert.equal(captures.length, 1);
});

test('capture failures are unconfirmed, private, and safe to retry with the same key', async () => {
  for (const send of [
    async () => { throw new Error(cfg.serviceKey); },
    async () => { throw new DOMException('timed out', 'TimeoutError'); },
    async () => Response.json({saved: true, secret: cfg.serviceKey}),
    async () => new Response('saved'),
    async () => new Response(null, {status: 204}),
    async () => Response.json('saved', {status: 500}),
    async () => Response.json('__proto__'),
    async () => Response.json(['saved']),
    async () => Response.json(null)
  ]) {
    const {call} = fixture(send);
    const out = await call(capture(task()));
    assert.equal(out.result.isError, true);
    assert.equal(out.result.content[0].text, 'Capture unconfirmed. Retry with the same idempotency_key.');
    for (const value of [cfg.serviceKey, cfg.token, cfg.owner]) assert.ok(!JSON.stringify(out).includes(value));
  }
  let stored;
  const {call} = fixture(async (url, options) => {
    assert.equal(String(url), cfg.projectUrl + '/rest/v1/rpc/capture_item');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    if (!stored) { stored = options.body; throw new Error('lost response'); }
    assert.equal(options.body, stored);
    return Response.json('duplicate');
  });
  assert.equal((await call(capture(task()))).result.isError, true);
  const retry = await call(capture(task()));
  assert.equal(retry.result.content[0].text, 'duplicate');
  assert.equal(retry.result.isError, false);
});

test('capture traffic passes the same gate as Dispatch traffic', async () => {
  const {request, captures} = fixture();
  const msg = capture(task());
  for (const [headers, status] of [
    [{Authorization: ''}, 401], [{Authorization: 'Bearer ' + randomBytes(32).toString('hex')}, 401],
    [{Origin: 'https://example.org'}, 403], [{'Content-Type': 'text/plain'}, 415], [{'MCP-Protocol-Version': 'unknown'}, 400]
  ]) {
    const response = await request(msg, headers);
    assert.equal(response.status, status);
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
  }
  assert.equal((await request(msg, {}, 'GET')).status, 405);
  assert.equal((await request({...msg, params: {...msg.params, owner: randomUUID()}})).status, 200);
  assert.equal(captures.length, 0);
});
