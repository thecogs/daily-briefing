// Read-only Google Calendar connection for the owner of the Daily Briefing.
// Runs its own Google OAuth web-server flow (separate client from sign-in),
// keeps the refresh token in Supabase Vault and returns events. No logging:
// tokens, codes and Google responses never leave this module.
import { ZONE, parseDay, addDays, daysBetween, startOfDay, mapEvent, compareEvents, clip } from './eastern.mjs';

export const SCOPE_READ = 'https://www.googleapis.com/auth/calendar.readonly';
export const SCOPES = ['openid', 'email', SCOPE_READ];
export const ORIGINS = ['https://thecogs.github.io', 'http://localhost:8080'];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const API = 'https://www.googleapis.com/calendar/v3';
const STATE_TTL = 10 * 60 * 1000;
const MAX_BODY = 16 * 1024;
const MAX_RANGE = 460;
const MAX_SELECTED = 20;
const EVENT_PAGES = 8;
const LIST_PAGES = 4;
const MAX_EVENTS = 5000;
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const FAIL_CODES = ['denied', 'state', 'scope', 'exchange', 'server'];

class Fail extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; }
}
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const scopesOf = s => typeof s === 'string' ? s.split(/\s+/).filter(Boolean) : [];

function checkConfig(c) {
  const str = x => typeof x === 'string' && x !== '' && !/\s/.test(x);
  const url = (x, local) => {
    try {
      const u = new URL(x);
      return !u.hash && !u.username && !u.password &&
        (u.protocol === 'https:' || (local && u.protocol === 'http:' && u.hostname === 'localhost'));
    } catch { return false; }
  };
  if (!['projectUrl', 'serviceKey', 'owner', 'clientId', 'clientSecret', 'redirectUri', 'appUrl'].every(k => str(c[k])) ||
      !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(c.projectUrl) || /^sb_publishable_/.test(c.serviceKey) ||
      !UUID.test(c.owner) || /^[0-]+$/.test(c.owner) || c.clientSecret === c.serviceKey ||
      !url(c.redirectUri, false) || !/\/google-calendar\/callback$/.test(new URL(c.redirectUri).pathname) ||
      !url(c.appUrl, true))
    throw new Error('Invalid server configuration');
}

export function createHandler(env, send = fetch, clock = Date.now) {
  checkConfig(env);
  const {projectUrl, serviceKey, owner, clientId, clientSecret, redirectUri, appUrl} = env;
  const rest = path => new URL('/rest/v1/' + path, projectUrl);
  const db = {'Content-Type': 'application/json', Accept: 'application/json', apikey: serviceKey};
  if (!serviceKey.startsWith('sb_secret_')) db.Authorization = 'Bearer ' + serviceKey;

  const call = (url, init = {}) => send(url, {redirect: 'error', signal: AbortSignal.timeout(10000), ...init});

  // Database (service role, PostgREST). Any failure is reported as upstream.
  async function dbCall(path, method, body, prefer) {
    let r;
    try {
      r = await call(rest(path), {method, headers: prefer ? {...db, Prefer: prefer} : db,
        body: body === undefined ? undefined : JSON.stringify(body)});
    } catch { throw new Fail(502, 'upstream'); }
    if (!r.ok) throw new Fail(502, 'upstream');
    if (r.status === 204) return null;
    const text = await r.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new Fail(502, 'upstream'); }
  }
  const rpc = (name, args) => dbCall('rpc/' + name, 'POST', args);
  const userFilter = 'user_id=eq.' + owner;
  // The owner's link row, or null when never connected (or disconnected).
  async function readLink() {
    const rows = await dbCall('gcal_links?select=secret_id,scope,account,account_sub,calendars,connected_at&' + userFilter, 'GET');
    return Array.isArray(rows) && isObj(rows[0]) ? rows[0] : null;
  }
  // A row without a token means Google revoked it: the client keeps its copy and offers Connect.
  async function linked() {
    const link = await readLink();
    if (!link) throw new Fail(409, 'not_connected');
    if (!link.secret_id) throw new Fail(409, 'reconnect_required');
    return link;
  }

  // Google helpers.
  const form = params => ({method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'},
    body: new URLSearchParams(params).toString()});
  async function readJson(r) { try { return await r.json(); } catch { return null; } }
  function retryAfter(r) {
    const raw = (r.headers.get('Retry-After') || '').trim();
    let s = /^\d+$/.test(raw) ? Number(raw) : raw ? (Date.parse(raw) - clock()) / 1000 : NaN;
    return Math.min(3600, Math.max(1, Math.ceil(Number.isFinite(s) ? s : 30)));
  }
  function googleError(r, body) {
    const reason = body?.error?.errors?.[0]?.reason || body?.error?.status || '';
    if (r.status === 429 || /rateLimitExceeded|RESOURCE_EXHAUSTED/i.test(reason))
      return new Fail(429, 'rate_limited', {retry_after: retryAfter(r)});
    if (r.status === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|PERMISSION_DENIED/i.test(reason) &&
        /scope/i.test(JSON.stringify(body?.error ?? ''))) return new Fail(403, 'scope_missing');
    return new Fail(502, 'upstream');
  }
  async function google(url, token) {
    let r;
    try { r = await call(url, {headers: {Authorization: 'Bearer ' + token, Accept: 'application/json'}}); }
    catch { throw new Fail(502, 'upstream'); }
    const body = await readJson(r);
    if (!r.ok) throw googleError(r, body);
    if (!isObj(body)) throw new Fail(502, 'upstream');
    return body;
  }

  async function accessToken(link, retried = false) {
    const refresh = await rpc('gcal_read_token', {p_user: owner});
    if (typeof refresh !== 'string' || !refresh) throw new Fail(409, 'reconnect_required');
    let r;
    try { r = await call(TOKEN_URL, form({grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId, client_secret: clientSecret})); }
    catch { throw new Fail(502, 'upstream'); }
    const body = await readJson(r);
    if (!r.ok || !body || typeof body.access_token !== 'string') {
      if (body?.error === 'invalid_grant') {
        // Forget only the token Google refused. A callback may have stored a newer one meanwhile: use it.
        const forgot = await rpc('gcal_forget', {p_user: owner, p_token: refresh});
        if (forgot === false && !retried) return accessToken(link, true);
        throw new Fail(409, 'reconnect_required');
      }
      if (r.status === 429) throw new Fail(429, 'rate_limited', {retry_after: retryAfter(r)});
      throw new Fail(502, 'upstream');
    }
    const granted = body.scope !== undefined ? scopesOf(body.scope) : scopesOf(link.scope);
    if (!granted.includes(SCOPE_READ)) throw new Fail(403, 'scope_missing');
    return body.access_token;
  }

  // The next page's token, '' on the last page. A token that is present but unusable means the reply is
  // broken (upstream), never that the list is complete.
  function nextPage(body) {
    if (body.nextPageToken === undefined) return '';
    if (typeof body.nextPageToken !== 'string' || !body.nextPageToken) throw new Fail(502, 'upstream');
    return body.nextPageToken;
  }

  // The owner's calendars. Any unusable entry, or a complete list without one usable calendar, means
  // the reply is broken (upstream), never an empty choice. `complete` is false when paging was cut short.
  async function calendarList(token) {
    const out = [];
    let page = '';
    for (let i = 0; i < LIST_PAGES; i++) {
      const q = new URLSearchParams({maxResults: '250', showHidden: 'false'});
      if (page) q.set('pageToken', page);
      const body = await google(API + '/users/me/calendarList?' + q, token);
      if (!Array.isArray(body.items)) throw new Fail(502, 'upstream');
      for (const c of body.items) {
        if (!isObj(c) || typeof c.id !== 'string' || !c.id || c.id.length > 1024) throw new Fail(502, 'upstream');
        if (!c.deleted) out.push(c);
      }
      page = nextPage(body);
      if (!page) {
        if (!out.length) throw new Fail(502, 'upstream');
        return Object.assign(out, {complete: true});
      }
    }
    return Object.assign(out, {complete: false});
  }

  function statusShape(link, list) {
    const chosen = Array.isArray(link.calendars) ? link.calendars : ['primary'];
    return {
      connected: true,
      account: clip(link.account, 320),
      scope_ok: scopesOf(link.scope).includes(SCOPE_READ),
      connected_at: link.connected_at ?? null,
      calendars: list.map(c => ({
        id: c.id,
        summary: clip(c.summaryOverride, 200) || clip(c.summary, 200) || c.id,
        color: typeof c.backgroundColor === 'string' && /^#[0-9a-f]{6}$/i.test(c.backgroundColor) ? c.backgroundColor.toLowerCase() : '',
        primary: c.primary === true,
        selected: chosen.includes(c.id) || (c.primary === true && chosen.includes('primary'))
      }))
    };
  }

  // Drop chosen calendars that are no longer in a complete list (unsubscribed or deleted), falling back
  // to the primary calendar, so they never fail every refresh. The save is compare-and-set: only while
  // the stored choice and account are still the ones this request read, so a slow request never
  // overwrites a newer selection; then the stored value wins. Saving is best effort.
  async function reconcile(link, list) {
    if (!list.complete) return link;
    const known = new Set(list.map(c => c.id));
    const stored = Array.isArray(link.calendars) ? link.calendars : ['primary'];
    let kept = stored.filter(id => id === 'primary' || known.has(id));
    if (!kept.length) kept = ['primary'];
    if (kept.length !== stored.length || kept.some((id, i) => id !== stored[i])) {
      try {
        const now = await rpc('gcal_reconcile', {p_user: owner, p_account: link.account ?? null, p_from: stored, p_to: kept});
        if (Array.isArray(now) && now.length && now.every(x => typeof x === 'string')) kept = now;
      } catch { /* next time */ }
    }
    return {...link, calendars: kept};
  }

  async function status() {
    const link = await readLink();
    if (!link) return {connected: false};
    if (!link.secret_id) throw new Fail(409, 'reconnect_required');
    const token = await accessToken(link);
    const list = await calendarList(token);
    return statusShape(await reconcile(link, list), list);
  }

  async function select(input) {
    const ids = input.calendars;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_SELECTED ||
        ids.some(x => typeof x !== 'string' || !x || x.length > 1024)) throw new Fail(400, 'bad_request');
    const unique = [...new Set(ids)];
    const link = await linked();
    const token = await accessToken(link);
    const list = await calendarList(token);
    const known = new Set(list.map(c => c.id));
    if (unique.some(id => !known.has(id))) throw new Fail(400, 'bad_request');
    // Compare-and-set on the account this request read: a selection left hanging never lands on
    // another Google account connected since (or after a disconnect). The client then re-reads status.
    const saved = await rpc('gcal_select', {p_user: owner, p_account: link.account ?? null,
      p_sub: link.account_sub ?? null, p_to: unique});
    if (saved !== true) throw new Fail(409, 'conflict');
    return statusShape({...link, calendars: unique}, list);
  }

  async function calendarEvents(token, calendarId, timeMin, timeMax) {
    const events = [];
    let page = '';
    for (let i = 0; i < EVENT_PAGES; i++) {
      const q = new URLSearchParams({singleEvents: 'true', orderBy: 'startTime', timeMin, timeMax,
        timeZone: ZONE, maxResults: '2500', showDeleted: 'false'});
      if (page) q.set('pageToken', page);
      const body = await google(API + '/calendars/' + encodeURIComponent(calendarId) + '/events?' + q, token);
      if (!Array.isArray(body.items)) throw new Fail(502, 'upstream');
      events.push(...body.items);
      page = nextPage(body);
      if (!page) return {events, complete: true};
    }
    return {events, complete: false};
  }

  async function events(input) {
    const {from, to} = input;
    if (parseDay(from) === null || parseDay(to) === null || from > to || daysBetween(from, to) > MAX_RANGE)
      throw new Fail(400, 'bad_request');
    let link = await linked();
    const token = await accessToken(link);
    // The list cleans the stored choice and gives the primary calendar's real id, as status reports it.
    // If it fails for another reason, fetch the stored choice as it is (the client maps "primary").
    let real = 'primary';
    try {
      const list = await calendarList(token);
      link = await reconcile(link, list);
      real = list.find(c => c.primary === true)?.id || real;
    } catch (e) { if (e.code === 'rate_limited' || e.code === 'scope_missing') throw e; }
    const chosen = [...new Set((Array.isArray(link.calendars) && link.calendars.length ? link.calendars : ['primary'])
      .filter(x => typeof x === 'string' && x).slice(0, MAX_SELECTED).map(x => x === 'primary' ? real : x))];
    const timeMin = new Date(startOfDay(from)).toISOString();
    const timeMax = new Date(startOfDay(addDays(to, 1))).toISOString();
    const results = await Promise.all(chosen.map(id =>
      calendarEvents(token, id, timeMin, timeMax).then(r => ({id, ...r}), error => ({id, error}))));
    const limited = results.find(r => r.error?.code === 'rate_limited');
    if (limited) throw limited.error;
    if (results.every(r => r.error)) throw results.find(r => r.error.code === 'scope_missing')?.error || new Fail(502, 'upstream');
    const seen = new Map();
    const partial = [];
    for (const r of results) {
      if (r.error || !r.complete) partial.push(r.id);
      for (const ev of r.events || []) {
        const m = mapEvent(r.id, ev);
        // Only what overlaps the requested days, so the reply matches its from and to.
        if (m && !seen.has(m.id) && m.day <= to && (m.end || m.day) >= from) seen.set(m.id, m);
      }
    }
    const sorted = [...seen.values()].sort(compareEvents);
    // Bound the reply. Calendars that lost events to the cap are reported as partial.
    for (const m of sorted.slice(MAX_EVENTS)) if (!partial.includes(m.calendar)) partial.push(m.calendar);
    return {fetched_at: new Date(clock()).toISOString(), from, to, events: sorted.slice(0, MAX_EVENTS), partial};
  }

  async function connect() {
    const state = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const now = clock();
    // The disconnect generation this Connect starts under. A Disconnect moves it on, so a callback
    // already past its state check can no longer restore the connection.
    const rows = await dbCall('gcal_epochs?select=epoch&' + userFilter, 'GET');
    const epoch = Array.isArray(rows) && Number.isSafeInteger(rows[0]?.epoch) ? rows[0].epoch : 0;
    await dbCall('gcal_oauth_states?expires_at=lt.' + encodeURIComponent(new Date(now).toISOString()), 'DELETE', undefined, 'return=minimal');
    await dbCall('gcal_oauth_states', 'POST', {state_hash: await sha256(state), user_id: owner,
      expires_at: new Date(now + STATE_TTL).toISOString(), epoch}, 'return=minimal');
    const q = new URLSearchParams({client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
      scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state});
    return {url: AUTH_URL + '?' + q};
  }

  async function disconnect() {
    // Pending Connects first, so a consent screen still open cannot finish and restore the connection.
    await dbCall('gcal_oauth_states?user_id=eq.' + owner, 'DELETE', undefined, 'return=minimal');
    // One transaction moves the epoch on and deletes the link (its trigger drops the Vault secret),
    // handing back the token it held for revoking at Google afterwards.
    const refresh = await rpc('gcal_disconnect', {p_user: owner});
    if (typeof refresh === 'string' && refresh) {
      try { await call(REVOKE_URL, form({token: refresh})); } catch { /* removed locally regardless */ }
    }
    return {connected: false};
  }

  // OAuth callback: always a 303 back to the app, never with tokens or error= in the URL.
  const back = code => new Response(null, {status: 303, headers: {
    Location: appUrl + (code ? '#calendar/failed/' + code : '#calendar/connected'),
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'}});

  // Give back a token this callback could not keep, best effort. Not while a stored token may belong to
  // the same Google account (same subject, or either subject unknown, or the link can't be read): Google
  // may have returned the same grant, and revoking it would end the stored connection too.
  async function discard(token, sub) {
    let link;
    try { link = await readLink(); } catch { return; }
    if (link?.secret_id && (!sub || !link.account_sub || link.account_sub === sub)) return;
    try { await call(REVOKE_URL, form({token})); } catch { /* best effort */ }
  }

  async function callback(url) {
    const p = url.searchParams;
    const state = p.get('state') || '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return 'state';
    let row;
    try {
      const rows = await dbCall('gcal_oauth_states?state_hash=eq.' + await sha256(state), 'DELETE', undefined, 'return=representation');
      row = Array.isArray(rows) ? rows[0] : null;
    } catch { return 'server'; }
    if (!row || row.user_id !== owner || !(Date.parse(row.expires_at) > clock())) return 'state';
    const epoch = Number.isSafeInteger(row.epoch) ? row.epoch : 0;
    if (p.has('error')) return 'denied';
    const code = p.get('code') || '';
    if (!code || code.length > 2048) return 'exchange';
    let r, body;
    try {
      r = await call(TOKEN_URL, form({grant_type: 'authorization_code', code, client_id: clientId,
        client_secret: clientSecret, redirect_uri: redirectUri}));
      body = await readJson(r);
    } catch { return 'exchange'; }
    if (!r.ok || !isObj(body) || typeof body.access_token !== 'string') return 'exchange';
    const granted = scopesOf(body.scope);
    if (!granted.includes(SCOPE_READ)) {
      try { await call(REVOKE_URL, form({token: body.refresh_token || body.access_token})); } catch { /* best effort */ }
      return 'scope';
    }
    if (typeof body.refresh_token !== 'string' || !body.refresh_token) return 'exchange';
    // The account label (email) and Google's stable subject, which decides whether it is the same account.
    let account = '', sub = '';
    const subject = x => typeof x === 'string' && x.length <= 255 ? x : '';
    try {
      // The ID token came straight from Google's token endpoint over TLS.
      const claims = JSON.parse(atob(String(body.id_token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (typeof claims.email === 'string') account = claims.email;
      sub = subject(claims.sub);
    } catch { /* fall back to userinfo */ }
    if (!account || !sub) {
      try {
        const info = await google(USERINFO_URL, body.access_token);
        if (!account && typeof info.email === 'string') account = info.email;
        if (!sub) sub = subject(info.sub);
      } catch { /* the connection still works without them; without a subject nothing is revoked */ }
    }
    let result;
    try {
      // One transaction saves the token with its scope, account and subject, unless a Disconnect moved the
      // epoch on since this state was issued. Another Google account's calendar ids mean nothing here, so it
      // starts again from that account's primary calendar, and the database hands back the previous
      // account's token (only then, and only when the subject was read) for revoking.
      result = await rpc('gcal_connect', {p_user: owner, p_token: body.refresh_token,
        p_scope: granted.join(' '), p_account: clip(account, 320), p_sub: sub || null, p_epoch: epoch});
    } catch {
      await discard(body.refresh_token, sub);
      return 'server';
    }
    if (!isObj(result)) return 'server';
    if (result.stale === true) {
      await discard(body.refresh_token, sub);
      return 'state';
    }
    // Never on a same-account reconnect: Google may return the same grant, and revoking would end it.
    const previous = result.previous;
    if (typeof previous === 'string' && previous && previous !== body.refresh_token) {
      try { await call(REVOKE_URL, form({token: previous})); } catch { /* best effort */ }
    }
    return '';
  }

  async function authenticate(h) {
    const m = /^Bearer ([A-Za-z0-9._~+/=-]{20,4096})$/.exec(h.get('Authorization') || '');
    if (!m) throw new Fail(401, 'unauthenticated');
    let r;
    try {
      r = await call(new URL('/auth/v1/user', projectUrl), {headers: {apikey: serviceKey, Authorization: 'Bearer ' + m[1], Accept: 'application/json'}});
    } catch { throw new Fail(502, 'upstream'); }
    if (r.status === 401 || r.status === 403) throw new Fail(401, 'unauthenticated');
    const user = r.ok ? await readJson(r) : null;
    if (!r.ok || !isObj(user)) throw new Fail(r.status >= 500 ? 502 : 401, r.status >= 500 ? 'upstream' : 'unauthenticated');
    if (typeof user.id !== 'string' || user.id.toLowerCase() !== owner.toLowerCase()) throw new Fail(403, 'forbidden');
  }

  async function readBody(req) {
    if (Number(req.headers.get('Content-Length')) > MAX_BODY) throw new Fail(400, 'bad_request');
    let text;
    try {
      const buf = new Uint8Array(await req.arrayBuffer());
      if (buf.length > MAX_BODY) throw new Error();
      text = new TextDecoder('utf-8', {fatal: true}).decode(buf);
    } catch { throw new Fail(400, 'bad_request'); }
    let body;
    try { body = JSON.parse(text); } catch { throw new Fail(400, 'bad_request'); }
    if (!isObj(body) || typeof body.action !== 'string') throw new Fail(400, 'bad_request');
    return body;
  }

  const actions = {connect, status, select, events, disconnect};

  return async req => {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');
    const allowed = origin !== null && ORIGINS.includes(origin);
    const base = {'Cache-Control': 'no-store', Vary: 'Origin', 'X-Content-Type-Options': 'nosniff'};
    if (allowed) base['Access-Control-Allow-Origin'] = origin;
    const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {status,
      headers: {...base, 'Content-Type': 'application/json; charset=utf-8', ...extra}});

    if (/\/callback\/?$/.test(url.pathname)) {
      if (req.method !== 'GET') return json({error: 'method_not_allowed'}, 405, {Allow: 'GET'});
      let code;
      try { code = await callback(url); } catch { code = 'server'; }
      return back(FAIL_CODES.includes(code) ? code : code === '' ? '' : 'server');
    }
    if (origin !== null && !allowed) return json({error: 'forbidden'}, 403);
    if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: {...base,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Access-Control-Max-Age': '600'}});
    if (req.method !== 'POST') return json({error: 'method_not_allowed'}, 405, {Allow: 'POST, OPTIONS'});
    try {
      await authenticate(req.headers);
      const body = await readBody(req);
      const run = Object.hasOwn(actions, body.action) ? actions[body.action] : null;
      if (!run) throw new Fail(400, 'bad_request');
      return json(await run(body));
    } catch (e) {
      if (e instanceof Fail) return json({error: e.code, ...e.extra}, e.status,
        e.code === 'rate_limited' ? {'Retry-After': String(e.extra.retry_after)} : {});
      return json({error: 'upstream'}, 502);
    }
  };
}
