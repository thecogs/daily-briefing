import { timingSafeEqual } from 'node:crypto';
import { captureSchema, inputSchema, validate, validateCapture } from './schema.mjs';

const modern = '2026-07-28';
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26'];
const supported = [modern, ...legacy];
const serverInfo = {name: 'dispatch-inbox', version: '0.3.0'};
const capabilities = {tools: {}};
const prefix = 'io.modelcontextprotocol/';
// Each tool: its public definition, its validator, the database function it calls, the result words that
// function may return (word -> isError), and the reply when the outcome is unknown.
const tools = {
  save_dispatch: {
    tool: {
      name: 'save_dispatch',
      description: 'Save a complete private Dispatch for its Eastern publication date. Use plain text, HTTPS source links, unique lowercase kebab-case ids per section and per story (retain on correction) and an existing Grok Page URL ending in / or an empty string if unavailable. Optional drive_file_id links the private original. Attach up to eight labeled files. Use distinct, verified Drive IDs only, never URLs or access keys. Omit unverified files and preserve sharing. Reuse the original timestamp and payload on retry. Limit 160 KiB.',
      inputSchema
    },
    validate, invalid: 'Invalid edition', rpc: 'save_dispatch_edition',
    outcomes: {saved: false, duplicate: false, stale: true, conflict: true},
    unconfirmed: 'Save unconfirmed. Retry the same edition with the original timestamp.'
  },
  capture_item: {
    tool: {
      name: 'capture_item',
      description: 'Capture one task into the owner\'s planner, or one note into the knowledge vault. Plain text only. kind "task" takes title (required), day or someday, deadline, period, time, end_time, tags and note; kind "note" takes text (required), subject, labels, source, url and prompt. Use a new idempotency_key per item and reuse it, with identical arguments, only to retry. An item already captured is never changed: the result is "duplicate". "conflict" means the key was used for different arguments. Limit 16 KiB.',
      inputSchema: captureSchema
    },
    validate: validateCapture, invalid: 'Invalid capture', rpc: 'capture_item',
    outcomes: {saved: false, duplicate: false, conflict: true, full: true, invalid: true},
    unconfirmed: 'Capture unconfirmed. Retry with the same idempotency_key.'
  }
};
const toolList = Object.values(tools).map(t => t.tool);
const utf8 = new TextEncoder();
const maxRequest = 256 * 1024;
const cache = {'Cache-Control': 'no-store'};
const empty = (status, headers = {}) => new Response(null, {status, headers: {...cache, ...headers}});
const json = (body, status = 200) => Response.json(body, {status, headers: cache});
const failure = (id, code, message, status = 400, data) => json({jsonrpc: '2.0', id, error: {code, message, data}}, status);
const obj = x => !!x && typeof x === 'object' && !Array.isArray(x);

async function readBody(req) {
  if (Number(req.headers.get('Content-Length')) > maxRequest) return null;
  if (!req.body) throw new Error();
  const reader = req.body.getReader();
  const data = new Uint8Array(maxRequest);
  let len = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    if (len + value.length > maxRequest) {
      await reader.cancel();
      return null;
    }
    data.set(value, len);
    len += value.length;
  }
  return {rpc: JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data.subarray(0, len)))};
}

export function createHandler({projectUrl, serviceKey, owner, token}, send = fetch) {
  if ([projectUrl, serviceKey, owner, token].some(x => typeof x !== 'string' || !x) ||
      !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(projectUrl) ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(owner) || /^[0-]+$/.test(owner) ||
      /\s|^sb_publishable_/.test(serviceKey) || /^(sb_publishable_|sb_secret_)/i.test(token) ||
      !/^[a-z\d_-]{43,128}$/i.test(token) || token === serviceKey)
    throw new Error('Invalid server configuration');
  const expected = utf8.encode(token);
  const endpoints = Object.fromEntries(Object.entries(tools).map(([name, t]) => [name, new URL('/rest/v1/rpc/' + t.rpc, projectUrl)]));
  const dbHeaders = {'Content-Type': 'application/json', Accept: 'application/json', apikey: serviceKey};
  if (!serviceKey.startsWith('sb_secret_')) dbHeaders.Authorization = 'Bearer ' + serviceKey;

  return async req => {
    // Private server-to-server endpoint. Refuse browser origins and never enable CORS.
    const h = req.headers;
    if (h.has('Origin')) return empty(403);
    const given = utf8.encode(/^Bearer ([a-z\d_-]{43,128})$/i.exec(h.get('Authorization') || '')?.[1] ?? '');
    if (expected.length !== given.length || !timingSafeEqual(expected, given))
      return empty(401, {'WWW-Authenticate': 'Bearer realm="dispatch-inbox"'});
    if (req.method !== 'POST') return empty(405, {Allow: 'POST'});
    if (new URL(req.url).search) return empty(400);
    if (!/^application\/json(?:\s*;|$)/i.test(h.get('Content-Type') || '')) return empty(415);
    let body;
    try { body = await readBody(req); }
    catch { return failure(null, -32700, 'Invalid JSON'); }
    if (!body) return empty(413);
    const r = body.rpc;
    if (!obj(r) || r.jsonrpc !== '2.0' || typeof r.method !== 'string' ||
        ('params' in r && !obj(r.params)) || ('id' in r && !Number.isSafeInteger(r.id) && typeof r.id !== 'string') ||
        Object.keys(r).some(k => !['jsonrpc', 'id', 'method', 'params'].includes(k)))
      return failure(null, -32600, 'Invalid request');
    const {id, method, params = {}} = r;
    const version = h.get('MCP-Protocol-Version');
    const meta = params._meta?.[prefix + 'protocolVersion'];
    if (version !== null && !supported.includes(version))
      return failure(id, -32022, 'Unsupported protocol version', 400, {supported, requested: version});
    const current = version === modern;
    if ((current || meta !== undefined) && (!current || meta !== version ||
        h.get('Mcp-Method') !== method || (method === 'tools/call' && h.get('Mcp-Name') !== params.name)))
      return failure(id, -32020, 'Header mismatch');
    if (id === undefined) return method.startsWith('notifications/') ? empty(202) : empty(400);

    const ok = result => json({jsonrpc: '2.0', id, result: current
      ? {resultType: 'complete', _meta: {[prefix + 'serverInfo']: serverInfo}, ...result} : result});
    const toolResult = (text, isError = false) => ok({content: [{type: 'text', text}], isError});
    if (method === 'initialize' && !current)
      return ok({protocolVersion: legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0],
        capabilities, serverInfo});
    if (method === 'server/discover' && current) return ok({supportedVersions: supported, capabilities});
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({tools: toolList});
    if (method !== 'tools/call') return failure(id, -32601, 'Method not found', current ? 404 : 200);
    if (typeof params.name !== 'string' || !Object.hasOwn(tools, params.name)) return failure(id, -32602, 'Unknown tool', 200);
    const t = tools[params.name];
    if (Object.keys(params).some(k => !['name', 'arguments', '_meta'].includes(k)) ||
        ('_meta' in params && !obj(params._meta))) return failure(id, -32602, 'Invalid tool parameters', 200);
    try { t.validate(params.arguments); }
    catch (e) { return toolResult(e instanceof Error && e.message.startsWith('Invalid ') ? e.message : t.invalid, true); }

    // No user-controlled destinations, credentials, owner IDs, or HTML extraction.
    try {
      const response = await send(endpoints[params.name], {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: dbHeaders,
        body: JSON.stringify({p_owner: owner, p_payload: params.arguments})
      });
      if (!response.ok) throw new Error();
      const outcome = await response.json();
      if (typeof outcome === 'string' && Object.hasOwn(t.outcomes, outcome)) return toolResult(outcome, t.outcomes[outcome]);
    } catch { /* A lost response is ambiguous. Do not disclose database errors or secrets. */ }
    return toolResult(t.unconfirmed, true);
  };
}
