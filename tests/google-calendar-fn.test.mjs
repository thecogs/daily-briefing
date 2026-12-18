import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createHandler, SCOPE_READ } from '../supabase/functions/google-calendar/handler.mjs';
import { mapEvent, startOfDay } from '../supabase/functions/google-calendar/eastern.mjs';

const OWNER = randomUUID();
const PROJECT = 'https://sample.supabase.co';
const SERVICE = randomBytes(32).toString('base64url');
const SECRET = 'client-secret-' + randomBytes(8).toString('hex');
const cfg = {
  projectUrl: PROJECT, serviceKey: SERVICE, owner: OWNER,
  clientId: 'client-id.apps.googleusercontent.com', clientSecret: SECRET,
  redirectUri: PROJECT + '/functions/v1/google-calendar/callback',
  appUrl: 'https://thecogs.github.io/daily-briefing/'
};
const FN = PROJECT + '/functions/v1/google-calendar';
const JWT_OWNER = 'eyJowner.' + 'a'.repeat(40);
const JWT_OTHER = 'eyJother.' + 'b'.repeat(40);
const REFRESH = '1//refresh-' + randomBytes(12).toString('hex');
const FULL_SCOPE = 'openid https://www.googleapis.com/auth/userinfo.email ' + SCOPE_READ;
const sha = s => createHash('sha256').update(s).digest('hex');
const idToken = (email, sub = 'sub-me') => 'x.' + Buffer.from(JSON.stringify({email, ...(sub ? {sub} : {})})).toString('base64url') + '.y';

// A fake of every outside service: Supabase Auth, PostgREST, Vault RPCs and Google.
function world(over = {}) {
  const w = {
    now: Date.parse('2026-12-17T15:00:00Z'),
    calls: [], states: new Map(), link: null, vault: null, revoked: [], forgets: [], reconciles: [], epoch: 0, infoSub: '',
    calendars: [
      {id: 'me@example.com', summary: 'Me', primary: true, backgroundColor: '#9FC6E7'},
      {id: 'work@group.calendar.google.com', summary: 'Work', summaryOverride: 'Work stuff', backgroundColor: 'javascript:x'}
    ],
    events: {}, // calendarId -> array of pages (each an array of items) or a Response factory
    tokenGrant: () => Response.json({access_token: 'ya29.access', expires_in: 3599, scope: FULL_SCOPE, token_type: 'Bearer'}),
    tokenCode: () => Response.json({access_token: 'ya29.first', refresh_token: REFRESH, scope: FULL_SCOPE, id_token: idToken('me@example.com')}),
    revoke: () => new Response('', {status: 200}),
    dbFail: false,
    ...over
  };
  w.send = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method || 'GET';
    const headers = init.headers || {};
    const body = init.body;
    w.calls.push({url: url.href, method, headers, body});
    assert.equal(init.redirect, 'error');
    if (url.origin === PROJECT) {
      if (url.pathname === '/auth/v1/user') {
        assert.equal(headers.apikey, SERVICE);
        if (headers.Authorization === 'Bearer ' + JWT_OWNER) return Response.json({id: OWNER, email: 'me@example.com'});
        if (headers.Authorization === 'Bearer ' + JWT_OTHER) return Response.json({id: randomUUID()});
        return Response.json({msg: 'bad jwt'}, {status: 401});
      }
      assert.equal(headers.apikey, SERVICE);
      assert.equal(headers.Authorization, 'Bearer ' + SERVICE);
      if (w.dbFail) return new Response('boom', {status: 500});
      const path = url.pathname.replace('/rest/v1/', '');
      const data = body ? JSON.parse(body) : undefined;
      if (path === 'rpc/gcal_connect') {
        // One transaction: save the token, scope, account and time; a new account starts from primary.
        assert.equal(data.p_user, OWNER);
        assert.deepEqual(Object.keys(data).sort(), ['p_account', 'p_epoch', 'p_scope', 'p_sub', 'p_token', 'p_user']);
        if (w.connectFail) return new Response('boom', {status: 500});
        // A disconnect since the state was issued: nothing is written.
        if (data.p_epoch !== w.epoch) return Response.json({stale: true});
        const before = w.link;
        const previous = before?.secret_id ? w.vault : null;
        // Google's stable subject decides; the label only when no subject was ever stored.
        const bySub = data.p_sub !== null && (before?.account_sub ?? null) !== null;
        const changed = bySub ? before.account_sub !== data.p_sub : (before?.account ?? '') !== (data.p_account ?? '');
        w.vault = data.p_token;
        w.link = {calendars: ['primary'], ...before, secret_id: 'sid', scope: data.p_scope, account: data.p_account,
          account_sub: data.p_sub ?? (changed ? null : before?.account_sub ?? null),
          connected_at: new Date(w.now).toISOString(), ...(changed ? {calendars: ['primary']} : {})};
        return Response.json({previous: changed && data.p_sub !== null && previous && previous !== data.p_token ? previous : null});
      }
      if (path === 'rpc/gcal_select') {
        // Compare-and-set on the account the request read.
        assert.equal(data.p_user, OWNER);
        assert.deepEqual(Object.keys(data).sort(), ['p_account', 'p_sub', 'p_to', 'p_user']);
        if (!w.link || (w.link.account ?? null) !== data.p_account || (w.link.account_sub ?? null) !== data.p_sub) return Response.json(false);
        w.link = {...w.link, calendars: data.p_to};
        return Response.json(true);
      }
      if (path === 'rpc/gcal_disconnect') {
        // One transaction: move the epoch on and delete the link (its trigger drops the secret); hand back the token.
        assert.deepEqual(data, {p_user: OWNER});
        w.epoch++;
        const token = w.link?.secret_id ? w.vault : null;
        w.link = null;
        w.vault = null;
        return Response.json(token);
      }
      if (path === 'rpc/gcal_reconcile') {
        // Compare-and-set: only while the stored choice and account are still what the caller read.
        assert.equal(data.p_user, OWNER);
        w.reconciles.push(data);
        if (!w.link) return Response.json(null);
        if (JSON.stringify(w.link.calendars) === JSON.stringify(data.p_from) && (w.link.account ?? null) === (data.p_account ?? null))
          w.link = {...w.link, calendars: data.p_to};
        return Response.json(w.link.calendars);
      }
      if (path === 'rpc/gcal_read_token') { assert.equal(data.p_user, OWNER); return Response.json(w.link?.secret_id ? w.vault : null); }
      if (path === 'rpc/gcal_forget') {
        assert.equal(data.p_user, OWNER);
        w.forgets.push(data);
        // With p_token, forget only while that exact token is still the stored one.
        if (data.p_token !== undefined && data.p_token !== null && data.p_token !== w.vault) return Response.json(false);
        w.vault = null;
        if (w.link) w.link = {...w.link, secret_id: null};
        return Response.json(true);
      }
      if (path === 'gcal_links') {
        assert.equal(url.searchParams.get('user_id'), 'eq.' + OWNER);
        if (method === 'GET') {
          assert.equal(url.searchParams.get('select'), 'secret_id,scope,account,account_sub,calendars,connected_at');
          return Response.json(w.link ? [w.link] : []);
        }
        if (method === 'DELETE') { w.link = null; return new Response(null, {status: 204}); }
      }
      if (path === 'gcal_epochs') {
        assert.equal(method, 'GET');
        assert.equal(url.searchParams.get('user_id'), 'eq.' + OWNER);
        assert.equal(url.searchParams.get('select'), 'epoch');
        return Response.json(w.epoch ? [{epoch: w.epoch}] : []);
      }
      if (path === 'gcal_oauth_states') {
        if (method === 'POST') { w.states.set(data.state_hash, data); return new Response(null, {status: 201}); }
        if (method === 'DELETE') {
          const exp = url.searchParams.get('expires_at');
          const user = url.searchParams.get('user_id');
          if (user) {
            for (const [k, v] of w.states) if ('eq.' + v.user_id === user) w.states.delete(k);
            return new Response(null, {status: 204});
          }
          if (exp) {
            const cut = Date.parse(exp.slice(3));
            for (const [k, v] of w.states) if (Date.parse(v.expires_at) < cut) w.states.delete(k);
            return new Response(null, {status: 204});
          }
          const h = url.searchParams.get('state_hash').slice(3);
          const row = w.states.get(h);
          w.states.delete(h);
          assert.equal(headers.Prefer, 'return=representation');
          return Response.json(row ? [row] : []);
        }
      }
      throw new Error('unexpected db call ' + method + ' ' + url.href);
    }
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(body);
      assert.equal(p.get('client_secret'), SECRET);
      if (p.get('grant_type') === 'refresh_token') { assert.equal(p.get('refresh_token'), w.vault); return w.tokenGrant(p); }
      assert.equal(p.get('redirect_uri'), cfg.redirectUri);
      return w.tokenCode(p);
    }
    if (url.href === 'https://oauth2.googleapis.com/revoke') { w.revoked.push(new URLSearchParams(body).get('token')); return w.revoke(); }
    if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({email: 'info@example.com', ...(w.infoSub ? {sub: w.infoSub} : {})});
    if (url.origin === 'https://www.googleapis.com') {
      assert.equal(headers.Authorization, 'Bearer ya29.access');
      const p = url.pathname.replace('/calendar/v3', '');
      if (p === '/users/me/calendarList') return w.list ? w.list(url) : Response.json({items: w.calendars});
      if (p === '/calendars/primary') return Response.json({id: w.calendars.find(c => c.primary).id});
      const m = /^\/calendars\/([^/]+)\/events$/.exec(p);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const src = w.events[id];
        if (typeof src === 'function') return src(url);
        const pages = src || [[]];
        const i = Number(url.searchParams.get('pageToken') || 0);
        return Response.json({items: pages[i], ...(i + 1 < pages.length ? {nextPageToken: String(i + 1)} : {})});
      }
    }
    throw new Error('unexpected call ' + method + ' ' + url.href);
  };
  w.handle = createHandler(cfg, w.send, () => w.now);
  w.post = (body, {jwt = JWT_OWNER, origin = 'https://thecogs.github.io', headers = {}} = {}) => w.handle(new Request(FN, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...(jwt ? {Authorization: 'Bearer ' + jwt} : {}), ...(origin ? {Origin: origin} : {}), ...headers},
    body: typeof body === 'string' ? body : JSON.stringify(body)
  }));
  w.act = async (body, opts) => { const r = await w.post(body, opts); return {status: r.status, body: await r.json(), r}; };
  w.callback = qs => w.handle(new Request(FN + '/callback?' + new URLSearchParams(qs)));
  w.connected = (extra = {}) => {
    w.vault = REFRESH;
    w.link = {secret_id: 'sid', scope: FULL_SCOPE, account: 'me@example.com', calendars: ['primary'], connected_at: '2026-12-01T00:00:00Z', ...extra};
  };
  return w;
}
const noSecrets = (w, text) => {
  for (const s of [REFRESH, SECRET, SERVICE, 'ya29.access', 'ya29.first']) assert.ok(!text.includes(s), 'leaked ' + s);
};
async function startConnect(w) {
  const {status, body} = await w.act({action: 'connect'});
  assert.equal(status, 200);
  return new URL(body.url).searchParams.get('state');
}

// --- configuration, CORS, auth ------------------------------------------------

test('refuses a bad server configuration', () => {
  for (const change of [{owner: ''}, {owner: 'not-a-uuid'}, {projectUrl: 'http://sample.supabase.co'},
    {redirectUri: 'https://x.supabase.co/functions/v1/other'}, {appUrl: 'javascript:alert(1)'}, {appUrl: 'https://a/#x'},
    {serviceKey: 'sb_publishable_abc'}, {clientSecret: ''}, {clientId: undefined}])
    assert.throws(() => createHandler({...cfg, ...change}), /configuration/, JSON.stringify(change));
  assert.doesNotThrow(() => createHandler({...cfg, appUrl: 'http://localhost:8080/'}));
});

test('CORS: allowed origins get headers, others are refused before any work', async () => {
  const w = world();
  for (const origin of ['https://thecogs.github.io', 'http://localhost:8080']) {
    const pre = await w.handle(new Request(FN, {method: 'OPTIONS', headers: {Origin: origin, 'Access-Control-Request-Method': 'POST'}}));
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('Access-Control-Allow-Origin'), origin);
    assert.match(pre.headers.get('Access-Control-Allow-Headers'), /authorization/);
    assert.match(pre.headers.get('Access-Control-Allow-Headers'), /apikey/);
    assert.match(pre.headers.get('Vary'), /Origin/);
    assert.equal(pre.headers.get('Cache-Control'), 'no-store');
  }
  for (const origin of ['https://evil.example', 'https://thecogs.github.io.evil.example', 'null', 'http://localhost:8081']) {
    const pre = await w.handle(new Request(FN, {method: 'OPTIONS', headers: {Origin: origin}}));
    assert.equal(pre.status, 403);
    assert.equal(pre.headers.get('Access-Control-Allow-Origin'), null);
    const r = await w.act({action: 'status'}, {origin});
    assert.equal(r.status, 403);
    assert.equal(r.r.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.equal(w.calls.length, 0);
  const ok = await w.act({action: 'status'});
  assert.equal(ok.r.headers.get('Access-Control-Allow-Origin'), 'https://thecogs.github.io');
  assert.equal(ok.r.headers.get('Vary'), 'Origin');
  assert.equal(ok.r.headers.get('Cache-Control'), 'no-store');
});

test('every action needs the owner\'s Supabase session', async () => {
  const w = world();
  w.connected();
  for (const action of ['connect', 'status', 'select', 'events', 'disconnect']) {
    assert.deepEqual(await w.act({action}, {jwt: ''}).then(x => [x.status, x.body]), [401, {error: 'unauthenticated'}]);
    assert.deepEqual(await w.act({action}, {jwt: 'eyJbad.' + 'c'.repeat(40)}).then(x => [x.status, x.body]), [401, {error: 'unauthenticated'}]);
    assert.deepEqual(await w.act({action}, {jwt: JWT_OTHER}).then(x => [x.status, x.body]), [403, {error: 'forbidden'}]);
  }
  assert.ok(w.calls.every(c => c.url === PROJECT + '/auth/v1/user'), 'nothing but the auth check ran');
  assert.equal(w.link.secret_id, 'sid');
});

test('method, body and action validation', async () => {
  const w = world();
  const get = await w.handle(new Request(FN, {headers: {Origin: 'https://thecogs.github.io'}}));
  assert.equal(get.status, 405);
  assert.equal((await w.handle(new Request(FN + '/callback', {method: 'POST', body: '{}'}))).status, 405);
  for (const body of ['not json', '[]', '{"action":7}', '{"action":"drop"}', '{"action":"__proto__"}', '{"action":"toString"}', 'x'.repeat(17000)])
    assert.deepEqual(await w.act(body).then(x => [x.status, x.body]), [400, {error: 'bad_request'}], body.slice(0, 20));
});

test('server-side callers without an Origin still need the owner token', async () => {
  const w = world();
  assert.equal((await w.act({action: 'status'}, {origin: null, jwt: ''})).status, 401);
  const r = await w.act({action: 'status'}, {origin: null});
  assert.deepEqual(r.body, {connected: false});
  assert.equal(r.r.headers.get('Access-Control-Allow-Origin'), null);
});

// --- connect and callback ------------------------------------------------------

test('connect asks for exactly the three read-only scopes, without include_granted_scopes, and stores only a hash of the state', async () => {
  const w = world();
  w.states.set('0'.repeat(64), {state_hash: '0'.repeat(64), user_id: OWNER, expires_at: '2026-01-01T00:00:00Z'});
  const {body} = await w.act({action: 'connect'});
  const u = new URL(body.url);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = u.searchParams;
  assert.equal(p.get('client_id'), cfg.clientId);
  assert.equal(p.get('redirect_uri'), cfg.redirectUri);
  assert.equal(p.get('response_type'), 'code');
  // Exactly these three scopes, and never folded together with other grants to this Google project.
  assert.equal(p.get('scope'), 'openid email https://www.googleapis.com/auth/calendar.readonly');
  assert.equal(p.get('access_type'), 'offline');
  assert.equal(p.get('prompt'), 'consent');
  assert.equal(p.has('include_granted_scopes'), false);
  const state = p.get('state');
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(w.states.size, 1, 'expired states are cleaned up');
  const [row] = w.states.values();
  assert.equal(row.state_hash, sha(state));
  assert.equal(row.user_id, OWNER);
  assert.equal(Date.parse(row.expires_at) - w.now, 10 * 60 * 1000);
  assert.ok(!JSON.stringify([...w.states]).includes(state));
  noSecrets(w, body.url);
});

test('callback success stores the token, account and scope, then 303s home', async () => {
  const w = world();
  const state = await startConnect(w);
  const r = await w.callback({state, code: '4/code', scope: FULL_SCOPE});
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(w.vault, REFRESH);
  assert.equal(w.link.account, 'me@example.com');
  assert.equal(w.link.scope, FULL_SCOPE);
  assert.equal(w.link.connected_at, new Date(w.now).toISOString());
  assert.equal(w.states.size, 0);
  const st = await w.act({action: 'status'});
  assert.equal(st.body.connected, true);
  assert.equal(st.body.account, 'me@example.com');
});

test('callback falls back to userinfo for the account email', async () => {
  const w = world({tokenCode: () => Response.json({access_token: 'ya29.access', refresh_token: REFRESH, scope: FULL_SCOPE})});
  const state = await startConnect(w);
  assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.equal(w.link.account, 'info@example.com');
});

test('state is single use, expires after ten minutes and resists tampering', async () => {
  const w = world();
  const fail = async qs => (await w.callback(qs)).headers.get('Location');
  const s1 = await startConnect(w);
  assert.equal(await fail({state: s1, code: 'c'}), cfg.appUrl + '#calendar/connected');
  assert.equal(await fail({state: s1, code: 'c'}), cfg.appUrl + '#calendar/failed/state', 'replay refused');

  const exchanges = () => w.calls.filter(c => c.url === 'https://oauth2.googleapis.com/token').length;
  const before = exchanges();
  const s2 = await startConnect(w);
  w.now += 10 * 60 * 1000 + 1;
  assert.equal(await fail({state: s2, code: 'c'}), cfg.appUrl + '#calendar/failed/state', 'expired');
  assert.equal(w.states.size, 0, 'expired state still consumed');

  const s3 = await startConnect(w);
  const flipped = s3.slice(0, -1) + (s3.endsWith('A') ? 'B' : 'A');
  assert.equal(await fail({state: flipped, code: 'c'}), cfg.appUrl + '#calendar/failed/state');
  assert.equal(await fail({state: sha(s3), code: 'c'}), cfg.appUrl + '#calendar/failed/state', 'the hash itself is not a state');
  assert.equal(await fail({code: 'c'}), cfg.appUrl + '#calendar/failed/state');
  assert.equal(await fail({state: s3 + '"', code: 'c'}), cfg.appUrl + '#calendar/failed/state');
  // A state row for someone else (should never exist) is refused.
  const s4 = randomBytes(32).toString('base64url');
  w.states.set(sha(s4), {state_hash: sha(s4), user_id: randomUUID(), expires_at: new Date(w.now + 60000).toISOString()});
  assert.equal(await fail({state: s4, code: 'c'}), cfg.appUrl + '#calendar/failed/state');
  assert.equal(exchanges(), before, 'no exchange without a valid state');
});

test('callback failure codes: denied, scope, exchange, server', async () => {
  const loc = r => r.headers.get('Location');
  {
    const w = world();
    const state = await startConnect(w);
    const r = await w.callback({state, error: 'access_denied', error_description: 'nope'});
    assert.equal(loc(r), cfg.appUrl + '#calendar/failed/denied');
    assert.equal(w.vault, null);
  }
  {
    const w = world({tokenCode: () => Response.json({access_token: 'ya29.first', refresh_token: REFRESH, scope: 'openid email'})});
    const state = await startConnect(w);
    assert.equal(loc(await w.callback({state, code: 'c'})), cfg.appUrl + '#calendar/failed/scope');
    assert.equal(w.vault, null);
    assert.deepEqual(w.revoked, [REFRESH], 'a token without the calendar scope is given back');
  }
  for (const tokenCode of [
    () => Response.json({error: 'invalid_grant'}, {status: 400}),
    () => Response.json({access_token: 'ya29.first', scope: FULL_SCOPE}),
    () => new Response('<html>', {status: 200}),
    () => { throw new TypeError('network'); }
  ]) {
    const w = world({tokenCode});
    const state = await startConnect(w);
    assert.equal(loc(await w.callback({state, code: 'c'})), cfg.appUrl + '#calendar/failed/exchange');
    assert.equal(w.vault, null);
  }
  {
    const w = world();
    const state = await startConnect(w);
    assert.equal(loc(await w.callback({state})), cfg.appUrl + '#calendar/failed/exchange', 'no code');
  }
  {
    const w = world();
    const state = await startConnect(w);
    w.dbFail = true;
    assert.equal(loc(await w.callback({state, code: 'c'})), cfg.appUrl + '#calendar/failed/server');
  }
});

test('the redirect never carries error=, error_description= or any token', async () => {
  const cases = [
    [{}, q => ({...q, code: 'c'})],
    [{}, q => ({...q, error: 'access_denied', error_description: 'x'})],
    [{tokenCode: () => Response.json({error: 'invalid_grant', error_description: 'Bad'}, {status: 400})}, q => ({...q, code: 'c'})],
    [{}, () => ({state: 'x', error: 'server_error'})]
  ];
  for (const [over, qs] of cases) {
    const w = world(over);
    const state = await startConnect(w);
    const r = await w.callback(qs({state}));
    const where = r.headers.get('Location');
    assert.equal(r.status, 303);
    assert.ok(where.startsWith(cfg.appUrl + '#calendar/'));
    assert.ok(!/error=|error_description=|[?&]code=|state=/.test(where), where);
    noSecrets(w, where + JSON.stringify([...r.headers]));
    assert.equal(await r.text(), '');
  }
});

// --- status, refresh, select ----------------------------------------------------

test('status: not connected, then connected with calendars', async () => {
  const w = world();
  assert.deepEqual((await w.act({action: 'status'})).body, {connected: false});
  w.connected();
  const {status, body} = await w.act({action: 'status'});
  assert.equal(status, 200);
  assert.deepEqual(body, {
    connected: true, account: 'me@example.com', scope_ok: true, connected_at: '2026-12-01T00:00:00Z',
    calendars: [
      {id: 'me@example.com', summary: 'Me', color: '#9fc6e7', primary: true, selected: true},
      {id: 'work@group.calendar.google.com', summary: 'Work stuff', color: '', primary: false, selected: false}
    ]
  });
  const refresh = w.calls.find(c => c.url === 'https://oauth2.googleapis.com/token');
  assert.equal(new URLSearchParams(refresh.body).get('grant_type'), 'refresh_token');
  noSecrets(w, JSON.stringify(body));
});

test('a refresh without the calendar scope is scope_missing', async () => {
  const w = world({tokenGrant: () => Response.json({access_token: 'ya29.access', scope: 'openid email'})});
  w.connected();
  assert.deepEqual((await w.act({action: 'status'})).body, {error: 'scope_missing'});
  assert.equal((await w.act({action: 'events', from: '2026-12-01', to: '2026-12-02'})).status, 403);
  assert.equal(w.vault, REFRESH, 'token kept');
});

test('invalid_grant forgets the token and asks to reconnect', async () => {
  const w = world({tokenGrant: () => Response.json({error: 'invalid_grant', error_description: 'Token has been expired or revoked.'}, {status: 400})});
  w.connected();
  const r = await w.act({action: 'events', from: '2026-12-01', to: '2026-12-31'});
  assert.deepEqual([r.status, r.body], [409, {error: 'reconnect_required'}]);
  assert.equal(w.vault, null);
  assert.equal(w.link.secret_id, null);
  assert.deepEqual(w.forgets.at(-1), {p_user: OWNER, p_token: REFRESH}, 'forgets only the token it tried');
});

test('a revoked token is reconnect_required, not a disconnect, until the owner disconnects', async () => {
  const w = world();
  w.connected({calendars: ['work@group.calendar.google.com']});
  w.vault = null;
  w.link.secret_id = null;
  for (const body of [{action: 'status'}, {action: 'select', calendars: ['me@example.com']},
    {action: 'events', from: '2026-12-01', to: '2026-12-01'}])
    assert.deepEqual(await w.act(body).then(x => [x.status, x.body]), [409, {error: 'reconnect_required'}], body.action);
  assert.deepEqual(w.link.calendars, ['work@group.calendar.google.com'], 'the choice is kept for the reconnect');
  assert.deepEqual((await w.act({action: 'disconnect'})).body, {connected: false});
  assert.equal(w.link, null);
  assert.deepEqual((await w.act({action: 'status'})).body, {connected: false});
  assert.deepEqual(await w.act({action: 'events', from: '2026-12-01', to: '2026-12-01'}).then(x => [x.status, x.body]), [409, {error: 'not_connected'}]);
});

test('a late invalid_grant keeps a token stored by a callback in the meantime', async () => {
  const NEWER = '1//newer-' + randomBytes(12).toString('hex');
  let w;
  w = world({tokenGrant: p => {
    if (p.get('refresh_token') === REFRESH) {
      w.vault = NEWER; // the callback finished while Google was answering
      return Response.json({error: 'invalid_grant'}, {status: 400});
    }
    return Response.json({access_token: 'ya29.access', scope: FULL_SCOPE});
  }});
  w.connected();
  const r = await w.act({action: 'status'});
  assert.equal(r.status, 200);
  assert.equal(r.body.connected, true);
  assert.equal(w.vault, NEWER);
  assert.equal(w.link.secret_id, 'sid');
});

test('other token endpoint failures are upstream, and 429 is rate_limited', async () => {
  for (const [grant, status, error] of [
    [() => Response.json({error: 'invalid_client'}, {status: 401}), 502, 'upstream'],
    [() => { throw new TypeError('offline'); }, 502, 'upstream'],
    [() => new Response('slow down', {status: 429, headers: {'Retry-After': '17'}}), 429, 'rate_limited']
  ]) {
    const w = world({tokenGrant: grant});
    w.connected();
    const r = await w.act({action: 'status'});
    assert.equal(r.status, status);
    assert.equal(r.body.error, error);
    assert.equal(w.vault, REFRESH);
  }
});

test('not connected: select, events', async () => {
  const w = world();
  for (const body of [{action: 'select', calendars: ['me@example.com']}, {action: 'events', from: '2026-12-01', to: '2026-12-01'}])
    assert.deepEqual(await w.act(body).then(x => [x.status, x.body]), [409, {error: 'not_connected'}]);
});

test('select validates ids against calendarList and saves the choice', async () => {
  const w = world();
  w.connected();
  const bad = [undefined, [], 'me@example.com', [1], [''], ['nope@example.com'], ['me@example.com', 'nope'],
    Array.from({length: 21}, (_, i) => 'c' + i)];
  for (const calendars of bad) {
    const r = await w.act({action: 'select', calendars});
    assert.deepEqual([r.status, r.body], [400, {error: 'bad_request'}], JSON.stringify(calendars));
  }
  assert.deepEqual(w.link.calendars, ['primary']);
  const r = await w.act({action: 'select', calendars: ['work@group.calendar.google.com', 'me@example.com', 'me@example.com']});
  assert.equal(r.status, 200);
  assert.deepEqual(w.link.calendars, ['work@group.calendar.google.com', 'me@example.com']);
  assert.deepEqual(r.body.calendars.map(c => c.selected), [true, true]);
  const only = await w.act({action: 'select', calendars: ['work@group.calendar.google.com']});
  assert.deepEqual(only.body.calendars.map(c => c.selected), [false, true]);
  assert.equal(only.body.connected, true);
});

// --- events ----------------------------------------------------------------------

const ev = (id, start, end, extra = {}) => ({id, status: 'confirmed', summary: 'Event ' + id, start, end,
  htmlLink: 'https://www.google.com/calendar/event?eid=' + id, updated: '2026-12-01T10:00:00.000Z', ...extra});

test('events: range validation', async () => {
  const w = world();
  w.connected();
  for (const [from, to] of [[undefined, '2026-01-01'], ['2026-1-1', '2026-01-02'], ['2026-02-30', '2026-03-01'],
    ['2026-03-02', '2026-03-01'], ['2026-01-01', '2027-04-07'], [20260101, 20260102]]) {
    const r = await w.act({action: 'events', from, to});
    assert.deepEqual([r.status, r.body], [400, {error: 'bad_request'}], `${from} ${to}`);
  }
  assert.equal((await w.act({action: 'events', from: '2026-01-01', to: '2027-04-06'})).status, 200, '460 days apart is allowed');
  assert.equal((await w.act({action: 'events', from: '2026-01-01', to: '2026-01-01'})).status, 200);
});

test('events: query parameters use Eastern day bounds across DST', async () => {
  const w = world();
  w.connected();
  const seen = [];
  w.events['me@example.com'] = url => { seen.push(url.searchParams); return Response.json({items: []}); };
  for (const [from, to, min, max] of [
    ['2026-12-17', '2026-12-17', '2026-12-17T05:00:00.000Z', '2026-12-18T05:00:00.000Z'],
    ['2026-07-04', '2026-07-04', '2026-07-04T04:00:00.000Z', '2026-07-05T04:00:00.000Z'],
    ['2026-03-08', '2026-03-08', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'], // 23-hour day
    ['2026-11-01', '2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'], // 25-hour day
    ['2026-03-01', '2026-11-30', '2026-03-01T05:00:00.000Z', '2026-12-01T05:00:00.000Z']
  ]) {
    const r = await w.act({action: 'events', from, to});
    assert.equal(r.status, 200);
    const p = seen.at(-1);
    assert.equal(p.get('timeMin'), min);
    assert.equal(p.get('timeMax'), max);
    assert.equal(p.get('singleEvents'), 'true');
    assert.equal(p.get('orderBy'), 'startTime');
    assert.equal(p.get('timeZone'), 'America/New_York');
    assert.equal(p.get('maxResults'), '2500');
    assert.equal(p.get('syncToken'), null);
    assert.deepEqual([r.body.from, r.body.to], [from, to]);
  }
  assert.equal(startOfDay('2024-03-10'), Date.parse('2024-03-10T05:00:00Z'));
  assert.equal(startOfDay('2024-11-03'), Date.parse('2024-11-03T04:00:00Z'));
});

test('events: mapping, paging, cancelled, declined, Busy, links, midnight end, all-day end', async () => {
  const w = world();
  w.connected();
  w.events['me@example.com'] = [[
    ev('allday', {date: '2026-12-17'}, {date: '2026-12-18'}),
    ev('trip', {date: '2026-12-20'}, {date: '2026-12-23'}, {location: '  Lisbon  ', recurringEventId: 'r1'}),
    ev('gone', {dateTime: '2026-12-17T09:00:00-05:00'}, {dateTime: '2026-12-17T10:00:00-05:00'}, {status: 'cancelled'}),
    ev('late', {dateTime: '2026-12-17T22:00:00-05:00'}, {dateTime: '2026-12-18T00:00:00-05:00'})
  ], [
    ev('private', {dateTime: '2026-12-18T09:30:00-05:00'}, {dateTime: '2026-12-18T10:15:00-05:00'}, {summary: undefined, visibility: 'private'}),
    ev('declined', {dateTime: '2026-12-18T14:00:00Z'}, {dateTime: '2026-12-18T15:00:00Z'},
      {status: 'tentative', attendees: [{email: 'x@example.com', responseStatus: 'accepted'}, {email: 'me@example.com', self: true, responseStatus: 'declined'}]}),
    ev('overnight', {dateTime: '2026-12-18T23:00:00-05:00'}, {dateTime: '2026-12-19T01:30:00-05:00'}, {htmlLink: 'http://insecure.example/x', eventType: 'outOfOffice'}),
    ev('jslink', {dateTime: '2026-12-19T08:00:00-05:00'}, {dateTime: '2026-12-19T08:00:00-05:00'}, {htmlLink: 'javascript:alert(1)', summary: '   ', location: 'x'.repeat(500)}),
    ev('long', {dateTime: '2026-12-19T09:00:00-05:00'}, {dateTime: '2026-12-19T09:30:00-05:00'}, {summary: 'T'.repeat(400) + '\u0007'})
  ]];
  const {status, body} = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-23'});
  assert.equal(status, 200);
  assert.equal(body.fetched_at, new Date(w.now).toISOString());
  assert.deepEqual(body.partial, []);
  const pages = w.calls.filter(c => c.url.includes('/events?'));
  assert.equal(pages.length, 2);
  assert.equal(new URL(pages[1].url).searchParams.get('pageToken'), '1');
  const by = Object.fromEntries(body.events.map(e => [e.id.split('/')[1], e]));
  assert.ok(!by.gone, 'cancelled skipped');
  assert.deepEqual(by.allday, {id: 'me@example.com/allday', calendar: 'me@example.com', title: 'Event allday', day: '2026-12-17',
    end: '', time: '', endTime: '', all_day: true, status: 'confirmed', declined: false, type: 'default', location: '',
    link: 'https://www.google.com/calendar/event?eid=allday', recurring: false, updated: '2026-12-01T10:00:00.000Z'});
  assert.deepEqual(Object.keys(by.allday).sort(), ['all_day', 'calendar', 'day', 'declined', 'end', 'endTime', 'id', 'link',
    'location', 'recurring', 'status', 'time', 'title', 'type', 'updated']);
  assert.equal(by.trip.end, '2026-12-22', 'exclusive all-day end');
  assert.equal(by.trip.location, 'Lisbon');
  assert.equal(by.trip.recurring, true);
  assert.deepEqual([by.late.day, by.late.end, by.late.time, by.late.endTime], ['2026-12-17', '', '22:00', '23:59'], 'midnight end stays on the start day');
  assert.equal(by.private.title, 'Busy');
  assert.deepEqual([by.private.time, by.private.endTime], ['09:30', '10:15']);
  assert.equal(by.declined.declined, true);
  assert.equal(by.declined.status, 'tentative');
  assert.deepEqual([by.declined.time, by.declined.endTime], ['09:00', '10:00'], 'UTC converted to Eastern');
  assert.deepEqual([by.overnight.day, by.overnight.end, by.overnight.time, by.overnight.endTime], ['2026-12-18', '2026-12-19', '23:00', '01:30']);
  assert.equal(by.overnight.link, '');
  assert.equal(by.overnight.type, 'outOfOffice');
  assert.equal(by.jslink.link, '');
  assert.equal(by.jslink.title, 'Busy');
  assert.equal(by.jslink.location.length, 300);
  assert.equal(Array.from(by.long.title).length, 300);
  assert.ok(!/\u0007/.test(by.long.title));
  // Sorted: day, all-day first, then time.
  assert.deepEqual(body.events.map(e => e.id.split('/')[1]),
    ['allday', 'late', 'declined', 'private', 'overnight', 'jslink', 'long', 'trip']);
});

test('events: DST days map wall times correctly', () => {
  const m = (s, e) => mapEvent('c', {id: 'x', start: {dateTime: s}, end: {dateTime: e}});
  // March 8 2026: 01:30 EST then 03:30 EDT (the clock skips 02:00 to 03:00).
  assert.deepEqual((({day, time, endTime, end}) => ({day, time, endTime, end}))(m('2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z')),
    {day: '2026-03-08', time: '01:30', endTime: '03:30', end: ''});
  // November 1 2026: 01:30 EDT then 01:30 EST. An end that is not after the start on the same day is dropped.
  assert.deepEqual((({day, time, endTime}) => ({day, time, endTime}))(m('2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z')),
    {day: '2026-11-01', time: '01:30', endTime: ''});
  assert.deepEqual((({day, end, time, endTime}) => ({day, end, time, endTime}))(m('2026-11-01T05:45:00Z', '2026-11-01T06:15:00Z')),
    {day: '2026-11-01', end: '', time: '01:45', endTime: ''}, '01:45 EDT to 01:15 EST never ends before it starts');
  assert.equal(m('2026-11-01T05:15:00Z', '2026-11-01T06:45:00Z').endTime, '01:45', 'an end after the start is kept');
  // Midnight-to-midnight on the 25-hour day is one day.
  assert.deepEqual((({day, end, time, endTime}) => ({day, end, time, endTime}))(m('2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z')),
    {day: '2026-11-01', end: '', time: '00:00', endTime: '23:59'});
  // Midnight-to-midnight over two days on the 23-hour day.
  assert.deepEqual((({day, end, endTime}) => ({day, end, endTime}))(m('2026-03-07T05:00:00Z', '2026-03-09T04:00:00Z')),
    {day: '2026-03-07', end: '2026-03-08', endTime: '23:59'});
  // Ending at midnight after more than one day ends late on the previous day, not 24 hours early.
  assert.deepEqual((({day, end, time, endTime}) => ({day, end, time, endTime}))(m('2026-12-18T23:00:00-05:00', '2026-12-20T00:00:00-05:00')),
    {day: '2026-12-18', end: '2026-12-19', time: '23:00', endTime: '23:59'});
  // A zero-length event has a start time only.
  assert.deepEqual((({end, time, endTime}) => ({end, time, endTime}))(m('2026-12-18T00:00:00-05:00', '2026-12-18T00:00:00-05:00')),
    {end: '', time: '00:00', endTime: ''});
  // All-day across the change.
  assert.equal(mapEvent('c', {id: 'y', start: {date: '2026-03-07'}, end: {date: '2026-03-10'}}).end, '2026-03-09');
  assert.equal(mapEvent('c', {id: 'z', status: 'cancelled', start: {date: '2026-03-07'}, end: {date: '2026-03-08'}}), null);
  assert.equal(mapEvent('c', {id: 'bad', start: {date: '2026-02-30'}, end: {}}), null);
});

test('events: primary alias resolves to the real id, partial calendars, bounded paging', async () => {
  const w = world();
  w.connected({calendars: ['primary', 'work@group.calendar.google.com', 'gone@example.com']});
  w.events['me@example.com'] = [[ev('a', {date: '2026-12-17'}, {date: '2026-12-18'})]];
  w.events['work@group.calendar.google.com'] = () => Response.json({error: {code: 500, message: 'Backend Error'}}, {status: 500});
  w.events['gone@example.com'] = () => Response.json({error: {code: 404, errors: [{reason: 'notFound'}]}}, {status: 404});
  const r = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.events.map(e => e.id), ['me@example.com/a']);
  assert.deepEqual(r.body.partial, ['work@group.calendar.google.com'], 'a calendar no longer listed is dropped, not partial');
  assert.deepEqual(w.link.calendars, ['primary', 'work@group.calendar.google.com']);

  const big = world();
  big.connected();
  big.events['me@example.com'] = Array.from({length: 12}, (_, i) => [ev('p' + i, {date: '2026-12-17'}, {date: '2026-12-18'})]);
  const b = await big.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
  assert.equal(b.status, 200);
  assert.equal(big.calls.filter(c => c.url.includes('/events?')).length, 8, 'paging bounded');
  assert.equal(b.body.events.length, 8);
  assert.deepEqual(b.body.partial, ['me@example.com']);
});

test('events: all calendars failing is upstream; Google 429 or rate-limit 403 is rate_limited', async () => {
  const w = world();
  w.connected();
  w.events['me@example.com'] = () => new Response('', {status: 503});
  assert.deepEqual(await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'}).then(x => [x.status, x.body]), [502, {error: 'upstream'}]);
  for (const resp of [
    () => new Response('{}', {status: 429, headers: {'Retry-After': '42'}}),
    () => Response.json({error: {code: 403, errors: [{reason: 'rateLimitExceeded'}]}}, {status: 403})
  ]) {
    const v = world();
    v.connected({calendars: ['primary', 'work@group.calendar.google.com']});
    v.events['work@group.calendar.google.com'] = resp;
    const r = await v.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
    assert.equal(r.status, 429);
    assert.equal(r.body.error, 'rate_limited');
    assert.equal(typeof r.body.retry_after, 'number');
    assert.ok(r.body.retry_after >= 1 && r.body.retry_after <= 3600);
    assert.equal(r.r.headers.get('Retry-After'), String(r.body.retry_after));
  }
  const v = world();
  v.connected();
  v.events['me@example.com'] = () => new Response('{}', {status: 429, headers: {'Retry-After': '42'}});
  assert.equal((await v.act({action: 'events', from: '2026-12-17', to: '2026-12-17'})).body.retry_after, 42);
});

test('calendarList 429 and scope errors on status map to the contract', async () => {
  const w = world();
  w.connected();
  const orig = w.send;
  let reply;
  w.handle = createHandler(cfg, (u, i) => String(u).includes('/calendarList') ? reply() : orig(u, i), () => w.now);
  reply = () => new Response('', {status: 429});
  assert.deepEqual((await w.act({action: 'status'})).body, {error: 'rate_limited', retry_after: 30});
  reply = () => Response.json({error: {code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED',
    errors: [{reason: 'insufficientPermissions'}]}}, {status: 403});
  assert.deepEqual(await w.act({action: 'status'}).then(x => [x.status, x.body]), [403, {error: 'scope_missing'}]);
  reply = () => new Response('', {status: 500});
  assert.deepEqual(await w.act({action: 'status'}).then(x => [x.status, x.body]), [502, {error: 'upstream'}]);
});

test('a malformed calendarList reply is upstream, never an empty list', async () => {
  for (const items of [undefined, null, 'x', {}]) {
    const w = world();
    w.connected();
    w.list = () => Response.json({items});
    assert.deepEqual(await w.act({action: 'status'}).then(x => [x.status, x.body]), [502, {error: 'upstream'}], JSON.stringify(items));
    assert.equal((await w.act({action: 'select', calendars: ['me@example.com']})).status, 502);
  }
});

test('a malformed events page fails that calendar instead of reading as empty', async () => {
  const w = world();
  w.connected({calendars: ['primary', 'work@group.calendar.google.com']});
  w.events['me@example.com'] = [[ev('a', {date: '2026-12-17'}, {date: '2026-12-18'})]];
  w.events['work@group.calendar.google.com'] = () => Response.json({kind: 'calendar#events'});
  const r = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.partial, ['work@group.calendar.google.com']);
  assert.deepEqual(r.body.events.map(e => e.id), ['me@example.com/a']);
  w.events['me@example.com'] = () => Response.json({items: 'nope'});
  assert.deepEqual(await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'}).then(x => [x.status, x.body]), [502, {error: 'upstream'}]);
  // A later malformed page fails the calendar too, rather than keeping a silent half.
  w.events['me@example.com'] = url => url.searchParams.get('pageToken')
    ? Response.json({items: {}}) : Response.json({items: [ev('b', {date: '2026-12-17'}, {date: '2026-12-18'})], nextPageToken: '1'});
  w.events['work@group.calendar.google.com'] = [[]];
  const half = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
  assert.deepEqual([half.status, half.body.partial], [200, ['me@example.com']]);
});

test('events outside the requested range are dropped', async () => {
  const w = world();
  w.connected();
  w.events['me@example.com'] = [[
    ev('before', {dateTime: '2026-12-16T09:00:00-05:00'}, {dateTime: '2026-12-16T10:00:00-05:00'}),
    ev('endsAtStart', {dateTime: '2026-12-16T22:00:00-05:00'}, {dateTime: '2026-12-17T00:00:00-05:00'}),
    ev('in', {dateTime: '2026-12-17T09:00:00-05:00'}, {dateTime: '2026-12-17T10:00:00-05:00'}),
    ev('across', {date: '2026-12-15'}, {date: '2026-12-19'}),
    ev('after', {date: '2026-12-19'}, {date: '2026-12-20'})
  ]];
  const r = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-18'});
  assert.deepEqual(r.body.events.map(e => e.id.split('/')[1]).sort(), ['across', 'in']);
});

test('reconnecting as a different Google account resets the calendar choice', async () => {
  const w = world();
  w.connected({account: 'old@example.com', calendars: ['work@group.calendar.google.com']});
  let state = await startConnect(w);
  await w.callback({state, code: 'c'});
  assert.equal(w.link.account, 'me@example.com');
  assert.deepEqual(w.link.calendars, ['primary']);
  w.link.calendars = ['work@group.calendar.google.com'];
  state = await startConnect(w);
  await w.callback({state, code: 'c'});
  assert.deepEqual(w.link.calendars, ['work@group.calendar.google.com'], 'same account keeps its choice');
});

test('calendars no longer in the list are dropped from the stored choice', async () => {
  const w = world();
  w.connected({calendars: ['gone@example.com', 'work@group.calendar.google.com']});
  const st = await w.act({action: 'status'});
  assert.equal(st.status, 200);
  assert.deepEqual(st.body.calendars.map(c => c.selected), [false, true]);
  assert.deepEqual(w.link.calendars, ['work@group.calendar.google.com']);
  w.link.calendars = ['gone@example.com'];
  const r = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
  assert.deepEqual([r.status, r.body.partial], [200, []]);
  assert.deepEqual(w.link.calendars, ['primary']);
  assert.ok(!w.calls.some(c => c.url.includes(encodeURIComponent('gone@example.com'))), 'never fetched');
});

test('the response holds at most 5,000 events and names the calendars that were cut', async () => {
  const w = world();
  w.connected({calendars: ['primary', 'work@group.calendar.google.com']});
  const many = (prefix, day) => Array.from({length: 3000}, (_, i) => ev(prefix + i, {date: day}, {date: '2026-12-20'}));
  w.events['me@example.com'] = [many('m', '2026-12-17')];
  w.events['work@group.calendar.google.com'] = [many('w', '2026-12-18')];
  const r = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-18'});
  assert.equal(r.status, 200);
  assert.equal(r.body.events.length, 5000);
  assert.deepEqual(r.body.partial, ['work@group.calendar.google.com']);
  assert.equal(r.body.events.filter(e => e.calendar === 'me@example.com').length, 3000);
});

// --- disconnect -------------------------------------------------------------------

test('disconnect revokes, forgets and deletes the link', async () => {
  const w = world();
  w.connected();
  const r = await w.act({action: 'disconnect'});
  assert.deepEqual([r.status, r.body], [200, {connected: false}]);
  assert.deepEqual(w.revoked, [REFRESH]);
  assert.equal(w.vault, null);
  assert.equal(w.link, null);
  noSecrets(w, JSON.stringify(r.body));
});

test('disconnect still succeeds locally when revoke fails or nothing is stored', async () => {
  for (const revoke of [() => new Response('', {status: 400}), () => { throw new TypeError('offline'); }]) {
    const w = world({revoke});
    w.connected();
    const r = await w.act({action: 'disconnect'});
    assert.deepEqual([r.status, r.body], [200, {connected: false}]);
    assert.equal(w.vault, null);
    assert.equal(w.link, null);
  }
  const w = world();
  assert.deepEqual((await w.act({action: 'disconnect'})).body, {connected: false});
  assert.deepEqual(w.revoked, []);
});

test('database failures are reported without detail', async () => {
  const w = world();
  w.connected();
  w.dbFail = true;
  for (const action of ['connect', 'status', 'disconnect']) {
    const r = await w.act({action});
    assert.deepEqual([r.status, r.body], [502, {error: 'upstream'}]);
  }
});

test('no response body, header or redirect leaks a secret across a full session', async () => {
  const w = world();
  const texts = [];
  const keep = async r => { texts.push(JSON.stringify([...r.headers]) + await r.clone().text()); return r; };
  const {url} = await keep(await w.post({action: 'connect'})).then(r => r.json());
  const state = new URL(url).searchParams.get('state');
  await keep(await w.callback({state, code: 'c'}));
  w.events['me@example.com'] = [[ev('a', {date: '2026-12-17'}, {date: '2026-12-18'})]];
  for (const b of [{action: 'status'}, {action: 'select', calendars: ['me@example.com']},
    {action: 'events', from: '2026-12-01', to: '2026-12-31'}, {action: 'disconnect'}]) await keep(await w.post(b));
  noSecrets(w, texts.join('\n'));
});

// --- second review round -------------------------------------------------------------

const dbWrites = w => w.calls.filter(c => c.url.startsWith(PROJECT + '/rest/v1/') && c.method !== 'GET')
  .map(c => c.method + ' ' + new URL(c.url).pathname.replace('/rest/v1/', ''));

test('R2: the callback saves token, scope, account and time in one database call', async () => {
  const w = world();
  w.connected({account: 'old@example.com', calendars: ['work@group.calendar.google.com']});
  const state = await startConnect(w);
  const before = w.calls.length;
  const r = await w.callback({state, code: 'c'});
  assert.equal(r.headers.get('Location'), cfg.appUrl + '#calendar/connected');
  const writes = dbWrites({calls: w.calls.slice(before)});
  assert.deepEqual(writes, ['DELETE gcal_oauth_states', 'POST rpc/gcal_connect'], 'no separate PATCH after the token');
  const save = w.calls.find(c => c.url.endsWith('/rpc/gcal_connect'));
  assert.deepEqual(JSON.parse(save.body), {p_user: OWNER, p_token: REFRESH, p_scope: FULL_SCOPE, p_account: 'me@example.com',
    p_sub: 'sub-me', p_epoch: 0});
  assert.deepEqual([w.vault, w.link.account, w.link.calendars], [REFRESH, 'me@example.com', ['primary']]);
});

test('R2: a failed save leaves the previous token, label and calendars together', async () => {
  const w = world();
  w.connected({account: 'old@example.com', calendars: ['work@group.calendar.google.com']});
  const before = structuredClone(w.link);
  const state = await startConnect(w);
  w.connectFail = true;
  assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/failed/server');
  assert.deepEqual([w.vault, w.link], [REFRESH, before]);
  assert.deepEqual(w.revoked, [], 'nothing is revoked: it may be the stored grant, and revoking would end it too');
});

test('R3: switching Google accounts revokes the previous token after the new one is stored; same account never does', async () => {
  const OLD = '1//old-' + randomBytes(12).toString('hex');
  const w = world();
  w.connected({account: 'old@example.com'});
  w.vault = OLD;
  let state = await startConnect(w);
  assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.deepEqual(w.revoked, [OLD]);
  const urls = w.calls.map(c => c.url);
  assert.ok(urls.lastIndexOf('https://oauth2.googleapis.com/revoke') > urls.indexOf(PROJECT + '/rest/v1/rpc/gcal_connect'), 'revoked after saving');
  assert.equal(w.vault, REFRESH);
  // Same account again: Google may hand back the same grant, so revoking would kill the new token.
  state = await startConnect(w);
  await w.callback({state, code: 'c'});
  assert.deepEqual(w.revoked, [OLD]);
  // A revoke that fails never fails the connection.
  const v = world({revoke: () => { throw new TypeError('offline'); }});
  v.connected({account: 'old@example.com'});
  v.vault = OLD;
  state = await startConnect(v);
  assert.equal((await v.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.equal(v.vault, REFRESH);
});

test('R4: disconnect cancels pending Connects, so an earlier consent cannot restore the connection', async () => {
  const w = world();
  w.connected();
  const state = await startConnect(w);
  w.states.set('f'.repeat(64), {state_hash: 'f'.repeat(64), user_id: randomUUID(), expires_at: new Date(w.now + 60000).toISOString()});
  assert.deepEqual((await w.act({action: 'disconnect'})).body, {connected: false});
  assert.deepEqual([...w.states.keys()], ['f'.repeat(64)], 'only this user\'s pending states are removed');
  const del = w.calls.find(c => c.method === 'DELETE' && c.url.includes('gcal_oauth_states?user_id='));
  assert.equal(new URL(del.url).searchParams.get('user_id'), 'eq.' + OWNER);
  assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/failed/state');
  assert.equal(w.link, null);
  assert.equal(w.vault, null);
});

test('R5: a slow status never overwrites a calendar choice saved meanwhile', async () => {
  const w = world();
  w.connected({calendars: ['gone@example.com', 'work@group.calendar.google.com']});
  // While this status waits on Google, a select saves a new choice.
  w.list = () => { w.link = {...w.link, calendars: ['me@example.com']}; return Response.json({items: w.calendars}); };
  const st = await w.act({action: 'status'});
  assert.equal(st.status, 200);
  assert.deepEqual(w.link.calendars, ['me@example.com'], 'the newer choice survives');
  assert.deepEqual(st.body.calendars.map(c => c.selected), [true, false], 'and is what status reports');
  assert.deepEqual(w.reconciles.at(-1), {p_user: OWNER, p_account: 'me@example.com',
    p_from: ['gone@example.com', 'work@group.calendar.google.com'], p_to: ['work@group.calendar.google.com']});
  assert.ok(!w.calls.some(c => c.method === 'PATCH'), 'no unconditional PATCH');
  // Without a race the cleaned choice is saved as before.
  const v = world();
  v.connected({calendars: ['gone@example.com', 'work@group.calendar.google.com']});
  await v.act({action: 'status'});
  assert.deepEqual(v.link.calendars, ['work@group.calendar.google.com']);
  // Events after a racing select fetch the newer choice.
  const e = world();
  e.connected({calendars: ['gone@example.com']});
  e.list = () => { e.link = {...e.link, calendars: ['work@group.calendar.google.com']}; return Response.json({items: e.calendars}); };
  await e.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
  assert.deepEqual(e.link.calendars, ['work@group.calendar.google.com']);
  assert.ok(e.calls.some(c => c.url.includes('/calendars/' + encodeURIComponent('work@group.calendar.google.com') + '/events')));
  assert.ok(!e.calls.some(c => c.url.includes('/calendars/me%40example.com/events')));
});

test('R6: a calendar list with unusable entries or no usable calendars is upstream and never resets the choice', async () => {
  for (const pages of [[[null, {}]], [[]], [[{id: 'me@example.com', primary: true}, null]], [[{id: ''}]],
    [[{id: 'me@example.com', primary: true}], [{summary: 'no id'}]], [[{id: 'x'.repeat(1025)}]]]) {
    const w = world();
    w.connected({calendars: ['work@group.calendar.google.com']});
    w.list = url => {
      const i = Number(url.searchParams.get('pageToken') || 0);
      return Response.json({items: pages[i], ...(i + 1 < pages.length ? {nextPageToken: String(i + 1)} : {})});
    };
    assert.deepEqual(await w.act({action: 'status'}).then(x => [x.status, x.body]), [502, {error: 'upstream'}], JSON.stringify(pages));
    assert.equal((await w.act({action: 'select', calendars: ['work@group.calendar.google.com']})).status, 502);
    const r = await w.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
    assert.equal(r.status, 200, 'events still fetch the stored choice');
    assert.deepEqual(w.link.calendars, ['work@group.calendar.google.com'], 'never reconciled from a bad list');
    assert.equal(w.reconciles.length, 0);
  }
  // Deleted entries are skipped quietly, as before.
  const w = world();
  w.connected();
  w.list = () => Response.json({items: [{id: 'old@example.com', deleted: true}, ...w.calendars]});
  assert.equal((await w.act({action: 'status'})).body.calendars.length, 2);
});

test('R6: an incomplete calendar list (too many pages) never drops chosen calendars', async () => {
  const w = world();
  w.connected({calendars: ['late@example.com']});
  w.list = url => {
    const i = Number(url.searchParams.get('pageToken') || 0);
    return Response.json({items: [{id: 'c' + i + '@example.com', primary: i === 0}], nextPageToken: String(i + 1)});
  };
  assert.equal((await w.act({action: 'status'})).status, 200);
  assert.deepEqual(w.link.calendars, ['late@example.com']);
  assert.equal(w.reconciles.length, 0);
});

test('R8: working-location entries are not events; other types are kept', () => {
  const base = {start: {date: '2026-12-17'}, end: {date: '2026-12-18'}};
  assert.equal(mapEvent('c', {id: 'w', eventType: 'workingLocation', ...base}), null);
  for (const eventType of ['default', 'outOfOffice', 'focusTime', 'birthday', 'fromGmail', undefined])
    assert.ok(mapEvent('c', {id: 'k', eventType, ...base}), String(eventType));
});

test('R14: a malformed state is refused before any database call', async () => {
  const w = world();
  for (const state of ['', 'short', 'a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42) + '=', 'a'.repeat(42) + '/', sha('x')]) {
    const before = w.calls.length;
    assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/failed/state', state);
    assert.equal(w.calls.length, before, 'no lookup for ' + JSON.stringify(state));
  }
});

test('R14: a valid JSON body over 16 KB is refused, with or without Content-Length', async () => {
  const w = world();
  w.connected();
  const big = JSON.stringify({action: 'status', pad: 'x'.repeat(17000)});
  assert.deepEqual(await w.act(big).then(x => [x.status, x.body]), [400, {error: 'bad_request'}]);
  const declared = await w.act({action: 'status'}, {headers: {'Content-Length': '20000'}}).catch(() => null);
  if (declared) assert.deepEqual([declared.status, declared.body], [400, {error: 'bad_request'}]);
  assert.equal((await w.act({action: 'status', pad: 'x'.repeat(15000)})).status, 200, 'under the cap still works');
});

// --- third review round --------------------------------------------------------------

test('T2: a selection never lands on a Google account connected since the request read the link', async () => {
  const w = world();
  w.connected({account_sub: 'sub-me'});
  // While the select waits on Google, the callback stores another Google account.
  w.list = () => {
    w.link = {...w.link, account: 'other@example.com', account_sub: 'sub-other', calendars: ['primary']};
    return Response.json({items: w.calendars});
  };
  const r = await w.act({action: 'select', calendars: ['work@group.calendar.google.com']});
  assert.deepEqual([r.status, r.body], [409, {error: 'conflict'}]);
  assert.deepEqual(w.link.calendars, ['primary'], 'nothing written');
  const save = w.calls.find(c => c.url.endsWith('/rpc/gcal_select'));
  assert.deepEqual(JSON.parse(save.body), {p_user: OWNER, p_account: 'me@example.com', p_sub: 'sub-me',
    p_to: ['work@group.calendar.google.com']});
  assert.ok(!w.calls.some(c => c.method === 'PATCH'), 'no unconditional PATCH');
  // A disconnect in the meantime is a conflict too.
  const v = world();
  v.connected();
  v.list = () => { v.link = null; return Response.json({items: v.calendars}); };
  assert.deepEqual(await v.act({action: 'select', calendars: ['me@example.com']}).then(x => [x.status, x.body]), [409, {error: 'conflict'}]);
  assert.equal(v.link, null);
});

test('T3: a Disconnect while the callback is exchanging its code is never undone', async () => {
  const OLD = '1//old-' + randomBytes(12).toString('hex');
  const w = world();
  w.connected({account_sub: 'sub-me'});
  w.vault = OLD;
  const state = await startConnect(w);
  assert.equal([...w.states.values()][0].epoch, 0, 'the pending state carries the epoch it was issued under');
  // The state is consumed, then the owner disconnects while Google answers the code.
  const code = w.tokenCode;
  w.tokenCode = async p => { assert.deepEqual((await w.act({action: 'disconnect'})).body, {connected: false}); return code(p); };
  const r = await w.callback({state, code: 'c'});
  assert.equal(r.headers.get('Location'), cfg.appUrl + '#calendar/failed/state');
  assert.equal(w.link, null, 'still disconnected');
  assert.equal(w.vault, null);
  assert.deepEqual(w.revoked, [OLD, REFRESH], 'the old token on disconnect, then the just-issued one');
  // A Connect started after the Disconnect carries the new epoch and works.
  const next = await startConnect(w);
  assert.equal([...w.states.values()][0].epoch, 1);
  w.tokenCode = code;
  assert.equal((await w.callback({state: next, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.equal(w.vault, REFRESH);
});

test('T3: a stale callback never revokes a token that may be the stored grant', async () => {
  const w = world();
  const state = await startConnect(w);
  // While Google answers the code: a Disconnect, then a newer Connect of the same account finishes first.
  const code = w.tokenCode;
  w.tokenCode = async p => {
    await w.act({action: 'disconnect'});
    w.connected({account_sub: 'sub-me'});
    return code(p);
  };
  assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/failed/state');
  assert.ok(w.calls.some(c => c.url.endsWith('/rpc/gcal_connect')), 'refused by the epoch, not the state lookup');
  assert.deepEqual(w.revoked, []);
  assert.equal(w.vault, REFRESH);
  assert.equal(w.link.account_sub, 'sub-me');
});

test('T4: a page token that is present but unusable never makes a list look complete', async () => {
  for (const token of ['', 7, {}, null, false]) {
    const w = world();
    w.connected({calendars: ['gone@example.com', 'work@group.calendar.google.com']});
    w.list = () => Response.json({items: w.calendars, nextPageToken: token});
    assert.deepEqual(await w.act({action: 'status'}).then(x => [x.status, x.body]), [502, {error: 'upstream'}], JSON.stringify(token));
    assert.deepEqual(w.link.calendars, ['gone@example.com', 'work@group.calendar.google.com'], 'choice untouched');
    const v = world();
    v.connected({calendars: ['primary', 'work@group.calendar.google.com']});
    v.events['me@example.com'] = [[ev('a', {date: '2026-12-17'}, {date: '2026-12-18'})]];
    v.events['work@group.calendar.google.com'] = () => Response.json({items: [ev('b', {date: '2026-12-17'}, {date: '2026-12-18'})], nextPageToken: token});
    const r = await v.act({action: 'events', from: '2026-12-17', to: '2026-12-17'});
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.partial, ['work@group.calendar.google.com'], JSON.stringify(token));
    assert.deepEqual(r.body.events.map(e => e.id), ['me@example.com/a']);
  }
});

test('T5: the same Google account is decided by its stable subject, not the email label', async () => {
  const OLD = '1//old-' + randomBytes(12).toString('hex');
  // Same subject, new email: same account, the choice is kept and nothing is revoked.
  const w = world({tokenCode: () => Response.json({access_token: 'ya29.first', refresh_token: REFRESH, scope: FULL_SCOPE,
    id_token: idToken('renamed@example.com', 'sub-me')})});
  w.connected({account_sub: 'sub-me', calendars: ['work@group.calendar.google.com']});
  w.vault = OLD;
  assert.equal((await w.callback({state: await startConnect(w), code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.deepEqual([w.link.account, w.link.account_sub, w.link.calendars, w.revoked], ['renamed@example.com', 'sub-me', ['work@group.calendar.google.com'], []]);
  // Another subject with the same email: another account, the old token is revoked and the choice restarts.
  const v = world({tokenCode: () => Response.json({access_token: 'ya29.first', refresh_token: REFRESH, scope: FULL_SCOPE,
    id_token: idToken('me@example.com', 'sub-new')})});
  v.connected({account_sub: 'sub-me', calendars: ['work@group.calendar.google.com']});
  v.vault = OLD;
  await v.callback({state: await startConnect(v), code: 'c'});
  assert.deepEqual([v.link.account_sub, v.link.calendars, v.revoked], ['sub-new', ['primary'], [OLD]]);
  // The subject comes from userinfo when the ID token has none.
  const u = world({tokenCode: () => Response.json({access_token: 'ya29.access', refresh_token: REFRESH, scope: FULL_SCOPE,
    id_token: idToken('me@example.com', '')})});
  u.infoSub = 'sub-info';
  await u.callback({state: await startConnect(u), code: 'c'});
  assert.equal(JSON.parse(u.calls.find(c => c.url.endsWith('/rpc/gcal_connect')).body).p_sub, 'sub-info');
  assert.equal(u.link.account, 'me@example.com', 'the ID token\'s email is kept');
});

test('T5: without a readable subject the previous token is never revoked', async () => {
  const OLD = '1//old-' + randomBytes(12).toString('hex');
  const w = world({tokenCode: () => Response.json({access_token: 'ya29.access', refresh_token: REFRESH, scope: FULL_SCOPE,
    id_token: idToken('someone-else@example.com', '')})});
  w.connected({account_sub: 'sub-me'});
  w.vault = OLD;
  assert.equal((await w.callback({state: await startConnect(w), code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/connected');
  assert.equal(JSON.parse(w.calls.find(c => c.url.endsWith('/rpc/gcal_connect')).body).p_sub, null);
  assert.deepEqual(w.revoked, []);
  assert.equal(w.vault, REFRESH);
});

test('T6: a failed save gives back the just-issued token unless it may be the stored grant', async () => {
  // Nothing stored: the new token is revoked.
  const w = world();
  const state = await startConnect(w);
  w.connectFail = true;
  assert.equal((await w.callback({state, code: 'c'})).headers.get('Location'), cfg.appUrl + '#calendar/failed/server');
  assert.deepEqual(w.revoked, [REFRESH]);
  // Another account (by subject) stored: the new token is revoked, the stored one kept.
  const OLD = '1//old-' + randomBytes(12).toString('hex');
  const v = world();
  v.connected({account_sub: 'sub-other'});
  v.vault = OLD;
  const s2 = await startConnect(v);
  v.connectFail = true;
  await v.callback({state: s2, code: 'c'});
  assert.deepEqual([v.revoked, v.vault], [[REFRESH], OLD]);
  // The same account stored: nothing is revoked.
  const u = world();
  u.connected({account_sub: 'sub-me'});
  const s3 = await startConnect(u);
  u.connectFail = true;
  await u.callback({state: s3, code: 'c'});
  assert.deepEqual(u.revoked, []);
});
