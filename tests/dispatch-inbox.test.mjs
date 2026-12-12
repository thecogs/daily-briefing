import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createHandler } from '../supabase/functions/dispatch-inbox/handler.mjs';
import { validate } from '../supabase/functions/dispatch-inbox/schema.mjs';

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
function fixture(send, config = cfg) {
  const writes = [];
  const rows = new Map();
  const handle = createHandler(config, send ?? (async (url, options) => {
    assert.equal(String(url), cfg.projectUrl + '/rest/v1/rpc/save_dispatch_edition');
    assert.equal(options.headers.Authorization, 'Bearer ' + cfg.serviceKey);
    assert.equal(options.headers.apikey, cfg.serviceKey);
    const {p_owner, p_payload: data} = JSON.parse(options.body);
    assert.equal(p_owner, cfg.owner);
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
  return {request, call, writes, rows};
}

test('legacy handshake returns a single closed tool and accepts notifications', async () => {
  const {request, call, writes} = fixture();
  const hello = await call(rpc('initialize', {protocolVersion: '2025-06-18'}));
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.equal((await request({...rpc('notifications/initialized'), id: undefined})).status, 202);
  const {tools} = (await call(rpc('tools/list'))).result;
  assert.deepEqual(tools.map(t => t.name), ['save_dispatch']);
  assert.deepEqual(tools[0].inputSchema.required.sort(), Object.keys(fresh()).sort());
  assert.equal((await call(rpc('ping'))).id, 1);
  assert.equal((await call(rpc('tools/call', {name: 'read_dispatch'}))).error.code, -32602);
  assert.equal(writes.length, 0);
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
