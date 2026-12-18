// Tests for state.js (DaySync, AppState and the bible/srs merges) against a stubbed Supabase client.
// No dependencies. Run: node tools/test-state.mjs
//
// The stub implements only what state.js calls: from("daily_logs")
//   .select(cols) with .eq / .neq / .gt / .in / .order / .range / .limit, awaited
//   .insert(rows)[.select()]   (duplicate key -> { error: { code: "23505" } })
//   .update(values).eq(...)...[.select()]   (returns the rows it changed; eq on tasks/cardio compares the
//                                            JSON like Postgres jsonb equality)
//   .upsert(rows)
// Every call resolves { data, error } like supabase-js; `offline` makes it resolve { error }, `reject` makes it
// reject, `delay` slows it, `cap` limits rows per response (Supabase's max-rows), `hold` lets a test pause a
// call and release it later, `refuse` makes writes fail with a database error, and `onWrite` lets another
// writer act just before a write lands. Rows carry updated_at like the real table. Real Supabase was not used.
//
// "Tabs" are separate vm windows sharing one storage (and one Web Locks manager); a write in one fires a
// storage event in the others, as browsers do. "Devices" have separate storages and share the stub server.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, "..", "state.js"), "utf8");
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const eq = (a, b, msg) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)), msg);
const LEGACY = { storeKey: "morning-ledger-v7", cardioKey: "morning-ledger-cardio-log-v1" };
const D1 = "2026-12-01", D2 = "2026-12-02", D3 = "2026-12-03";

// ------------------------------------------------------------------ storage shared by "tabs"
function sharedStorage() {
  const m = new Map(), wins = [], channels = [];
  const s = {
    wins,
    // Web Locks for every tab on this storage: one holder per name, waiters in order, callbacks run
    // asynchronously; { ifAvailable } and { steal } supported; a killed (closed or crashed) tab's locks are
    // released. A frozen tab is told nothing until it is thawed.
    queues: new Map(),
    requestFor(win, name, a, b) {
      const opts = typeof a === "function" ? {} : (a || {});
      const cb = typeof a === "function" ? a : b;
      const q = s.queues.get(name) || { holder: null, waiting: [] };
      s.queues.set(name, q);
      if (opts.steal && q.holder) {
        const old = q.holder;
        q.holder = null;
        const err = new Error("The lock request is aborted"); err.name = "AbortError";
        s.deliver(old.win, () => old.reject(err));
      }
      if (opts.ifAvailable && (q.holder || q.waiting.length)) return Promise.resolve().then(() => cb(null));
      return new Promise((resolve, reject) => {
        const job = { win, cb, resolve, reject };
        if (opts.steal) q.waiting.unshift(job); else q.waiting.push(job);
        // A waiting request can be withdrawn with { signal } (not combinable with ifAvailable or steal).
        if (opts.signal) opts.signal.addEventListener("abort", () => {
          const i = q.waiting.indexOf(job);
          if (i !== -1) { q.waiting.splice(i, 1); const e = new Error("The request was aborted"); e.name = "AbortError"; reject(e); }
        }, { once: true });
        s.pump(name);
      });
    },
    pump(name) {
      const q = s.queues.get(name);
      if (!q || q.holder) return;
      const job = q.waiting.shift();
      if (!job) return;
      if (job.win && job.win.__dead) { s.pump(name); return; }
      q.holder = job;
      Promise.resolve().then(() => job.cb({ name })).then((v) => { s.done(name, job); job.resolve(v); }, (e) => { s.done(name, job); job.reject(e); });
    },
    done(name, job) { const q = s.queues.get(name); if (q && q.holder === job) { q.holder = null; s.pump(name); } },
    kill(win) {
      win.__dead = true;
      s.queues.forEach((q, name) => {
        q.waiting = q.waiting.filter((j) => j.win !== win);
        if (q.holder && q.holder.win === win) { q.holder = null; s.pump(name); }
      });
    },
    // A frozen tab runs nothing; what happens meanwhile reaches it only when it is thawed (if ever).
    deliver(win, fn) { if (win && win.__frozen) win.__queued.push(fn); else setTimeout(fn, 0); },
    freeze(win) { win.__frozen = true; win.__queued = []; },
    thaw(win, deliverQueued = true) { win.__frozen = false; const q = win.__queued || []; win.__queued = []; if (deliverQueued) q.forEach((fn) => setTimeout(fn, 0)); return q; },
    channels,
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem(k, v) {
      if ((s.full && !m.has(k)) || s.fullAll) { const e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; }
      const old = m.has(k) ? m.get(k) : null; m.set(k, String(v)); s.fire(k, old, String(v));
    },
    removeItem(k) { if (!m.has(k)) return; const old = m.get(k); m.delete(k); s.fire(k, old, null); },
    fire(key, oldValue, newValue) {
      wins.filter((w) => w !== s.writer && !w.__dead).forEach((w) => s.deliver(w, () => w.__fire("storage", { key, oldValue, newValue, storageArea: s })));
    },
    keys: () => [...m.keys()],
    dump: () => Object.fromEntries(m)
  };
  return s;
}
function loadWindow(storage, hostname = "thecogs.github.io", o = {}) {
  const listeners = {}, docListeners = {};
  // A closed (killed) tab runs no more timers; a frozen one runs them only once thawed.
  const timer = (fn, ms, ...args) => {
    const h = { off: false };
    const run = () => { if (h.off || win.__dead) return; if (win.__frozen) { setTimeout(run, 5); return; } fn(...args); };
    setTimeout(run, ms);
    return h;
  };
  const untimer = (h) => { if (h && typeof h === "object" && "off" in h) h.off = true; };
  const win = {
    location: { hostname }, console, setTimeout: timer, clearTimeout: untimer, JSON, Math: o.Math || Math, Date: o.Date || Date, Promise, Object, Array,
    AbortController, navigator: {},
    document: { readyState: "complete", visibilityState: "visible", addEventListener: (t, f) => { (docListeners[t] = docListeners[t] || []).push(f); } },
    addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); },
    removeEventListener: (t, f) => { listeners[t] = (listeners[t] || []).filter((g) => g !== f); },
    __fire: (t, e) => { if (!win.__dead) (listeners[t] || []).forEach((f) => f(e)); },
    __fireDoc: (t, e) => { if (!win.__dead) (docListeners[t] || []).forEach((f) => f(e)); }
  };
  if (o.timeout) win.__DB_REQ_TIMEOUT__ = o.timeout;
  // BroadcastChannel between the tabs on this storage (not delivered to closed tabs; held for frozen ones).
  win.BroadcastChannel = class {
    constructor(name) { this.name = name; this.onmessage = null; this.win = win; storage.channels.push(this); }
    postMessage(data) {
      const copy = JSON.parse(JSON.stringify(data));
      storage.channels.filter((c) => c !== this && c.name === this.name && !c.win.__dead)
        .forEach((c) => storage.deliver(c.win, () => c.onmessage && c.onmessage({ data: copy })));
    }
    close() { const i = storage.channels.indexOf(this); if (i !== -1) storage.channels.splice(i, 1); }
  };
  if (o.noBroadcast) delete win.BroadcastChannel;
  // Writes made by this window must not echo back to it as storage events.
  const wrapped = Object.create(storage);
  // NO_LOCKS=1 runs everything as a browser without the Web Locks API would.
  if (!o.noLocks && !process.env.NO_LOCKS) win.navigator = { locks: { request: (n, a, b) => storage.requestFor(win, n, a, b) } };
  wrapped.setItem = (k, v) => { if (win.__beforeWrite) win.__beforeWrite(k); storage.writer = win; try { storage.setItem(k, v); } finally { storage.writer = null; } };
  wrapped.removeItem = (k) => { storage.writer = win; try { storage.removeItem(k); } finally { storage.writer = null; } };
  Object.defineProperty(wrapped, "length", { get: () => storage.length });
  win.localStorage = wrapped;
  win.window = win;
  storage.wins.push(win);
  vm.createContext(win);
  vm.runInContext(SRC, win);
  return win;
}

// ------------------------------------------------------------------ stub server
function fakeServer() {
  const rows = new Map();   // "uid|date" -> row
  const srv = { rows, offline: false, reject: false, delay: 0, cap: 1000, calls: [], held: [], hold: null, stamp: 0, refuse: null, onWrite: null, maxUrl: 16000, holdExec: null, execHeld: [] };
  srv.put = (uid, date, tasks, cardio = {}) => rows.set(uid + "|" + date, { user_id: uid, log_date: date, tasks, cardio, updated_at: srv.nextStamp() });
  srv.get = (uid, date) => rows.get(uid + "|" + date);
  srv.nextStamp = () => "2026-12-03T00:00:00." + String(++srv.stamp).padStart(6, "0") + "+00:00";
  // The server does its work when the request arrives; delay and hold only slow the answer down, so a
  // held read returns what the row was when it was asked for, like a slow response on a real network.
  // holdExec holds a request up on the way, before the server runs it; releaseExec lets it arrive (and run) later.
  function respond(kind, fn) {
    const compute = () => {
      if (srv.reject) return { reject: true };
      if (srv.offline) return { value: { data: null, error: { message: "TypeError: Failed to fetch" } } };
      try { return { value: fn() }; } catch (e) { return { value: { data: null, error: { message: String(e) } } }; }
    };
    return new Promise((resolve, reject) => {
      const answer = (out) => {
        const go = () => setTimeout(() => (out.reject ? reject(new TypeError("Failed to fetch")) : resolve(out.value)), srv.delay);
        if (srv.hold && srv.hold(kind)) srv.held.push(go); else go();
      };
      if (srv.holdExec && srv.holdExec(kind)) srv.execHeld.push(() => answer(compute())); else answer(compute());
    });
  }
  srv.release = () => { const h = srv.held.splice(0); h.forEach((go) => go()); };
  srv.releaseExec = () => { const h = srv.execHeld.splice(0); h.forEach((run) => run()); };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const canon = (v) => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}" : JSON.stringify(v);
  const eqv = (r, c, v) => (c === "tasks" || c === "cardio") ? canon(r[c]) === canon(JSON.parse(v)) : r[c] === v;
  function matches(r, f) {
    return f.every(([op, c, v]) => op === "eq" ? eqv(r, c, v) : op === "neq" ? r[c] !== v : op === "gt" ? r[c] > v : op === "in" ? v.includes(r[c]) : op === "is" ? (r[c] == null) === (v == null) : true);
  }
  // Another writer, or a database refusal, at the moment a write arrives.
  function before(kind, f, values) {
    if (srv.onWrite) srv.onWrite(kind, f, values);
    if (srv.refuse && srv.refuse.includes(kind)) return { data: null, error: { code: "42501", message: "refused" }, status: 403 };
    // The request line as PostgREST would receive it: filters in the URL. Too long is HTTP 414.
    const url = f.map(([op, c, v]) => encodeURIComponent(c) + "=" + encodeURIComponent(op + "." + v)).join("&");
    if (url.length > srv.maxUrl) return { data: null, error: { message: "URI Too Long" }, status: 414 };
    return null;
  }
  srv.client = {
    from(table) {
      assert.equal(table, "daily_logs");
      return {
        select(cols) {
          const f = []; let order = null, range = null;
          const q = {
            eq(c, v) { f.push(["eq", c, v]); return q; },
            neq(c, v) { f.push(["neq", c, v]); return q; },
            gt(c, v) { f.push(["gt", c, v]); return q; },
            limit(n) { range = [0, n - 1]; return q; },
            abortSignal() { return q; },
            in(c, v) { f.push(["in", c, v]); return q; },
            order(c, o) { order = [c, !o || o.ascending !== false]; return q; },
            range(a, b) { range = [a, b]; return q; },
            then(ok, bad) {
              srv.calls.push(["select", f.map((x) => x.join(":")).join(","), range ? range.join("-") : ""]);
              return respond("select", () => {
                let out = [...rows.values()].filter((r) => matches(r, f));
                if (order) out.sort((a, b) => (a[order[0]] < b[order[0]] ? -1 : 1) * (order[1] ? 1 : -1));
                if (range) out = out.slice(range[0], range[1] + 1);
                out = out.slice(0, srv.cap);
                return { data: out.map(clone), error: null };
              }).then(ok, bad);
            }
          };
          return q;
        },
        insert(input) {
          const list = (Array.isArray(input) ? input : [input]).map(clone);
          const run = () => {
            srv.calls.push(["insert", list.map((r) => r.log_date).join(",")]);
            return respond("insert", () => {
              const no = before("insert", [], list); if (no) return no;
              if (list.some((r) => rows.has(r.user_id + "|" + r.log_date))) return { data: null, error: { code: "23505", message: "duplicate key" } };
              list.forEach((r) => rows.set(r.user_id + "|" + r.log_date, Object.assign({ updated_at: srv.nextStamp() }, r)));
              return { data: list.map(clone), error: null };
            });
          };
          const ins = { select() { return ins; }, abortSignal() { return ins; }, then: (ok, bad) => run().then(ok, bad) };
          return ins;
        },
        update(values) {
          const f = [];
          const run = () => {
            srv.calls.push(["update", f.map((x) => x.join(":")).join(",")]);
            return respond("update", () => {
              const no = before("update", f, values); if (no) return no;
              const hit = [...rows.values()].filter((r) => matches(r, f));
              hit.forEach((r) => Object.assign(r, clone(values)));
              return { data: hit.map(clone), error: null };
            });
          };
          const q = {
            eq(c, v) { f.push(["eq", c, v]); return q; },
            is(c, v) { f.push(["is", c, v]); return q; },
            select() { return q; },
            abortSignal() { return q; },
            then: (ok, bad) => run().then(ok, bad)
          };
          return q;
        },
        upsert(input) {
          const list = (Array.isArray(input) ? input : [input]).map(clone);
          return { then(ok, bad) {
            srv.calls.push(["upsert", list.map((r) => r.log_date).join(",")]);
            return respond("upsert", () => {
              const no = before("upsert", [], list); if (no) return no;
              list.forEach((r) => rows.set(r.user_id + "|" + r.log_date, Object.assign({}, rows.get(r.user_id + "|" + r.log_date) || {}, r)));
              return { data: null, error: null };
            }).then(ok, bad);
          } };
        }
      };
    }
  };
  return srv;
}

// ------------------------------------------------------------------ the app's use of DaySync, as index.html does it
// Old state.js (before this rewrite) had no account namespacing: index.html loaded the shared cache itself.
// The shim reproduces that so the blocker tests show the old behaviour, not just a missing method.
function openApp(storage, srv, uid, extra = {}) {
  const w = extra.win || loadWindow(storage, extra.hostname, extra.winOpts);
  // index.html notes the old cache's owner from this project's own session key before anything else.
  if (w.DaySync.noteLegacyOwner) w.DaySync.noteLegacyOwner(w.localStorage, "sb-hppgdbhadeqzmocqlybw-auth-token", (extra.hostname || "") === "localhost");
  const store = {}, cardio = {}, merged = [];
  const sync = w.DaySync.create(Object.assign({
    client: srv ? srv.client : null, userId: uid, store, cardio, storage: w.localStorage,
    legacy: LEGACY, storeKey: LEGACY.storeKey, cardioKey: LEGACY.cardioKey, dirtyKey: "morning-ledger-dirty-v1",
    onMerged: (d) => merged.push(...d)
  }, extra.opts || {}));
  if (typeof sync.account !== "function") {   // old API
    Object.assign(store, JSON.parse(storage.getItem(LEGACY.storeKey) || "{}"));
    Object.assign(cardio, JSON.parse(storage.getItem(LEGACY.cardioKey) || "{}"));
  }
  // An edit as the app makes one: change the day in memory, persist at once, then let the save (which runs
  // under a Web Lock, so a moment later) land.
  return { w, store, cardio, sync, merged, async edit(date, fn) {
    await tick(0);                                  // the writer lease is granted asynchronously at start-up
    store[date] = store[date] || {}; cardio[date] = cardio[date] || {}; fn(store[date], cardio[date]);
    const r = sync.persist(date); await tick(0); return r;
  } };
}
// A reload: the old tab goes away (releasing its lease) and the page opens again.
function reopen(app, storage, srv, uid, extra) { storage.kill(app.w); return openApp(storage, srv, uid, extra); }

let passed = 0, failed = 0, skipped = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.error("FAIL " + name + "\n     " + String(e && e.message || e).split("\n").slice(0, 6).join("\n     ")); }
}
// Tests of the Web Locks lease itself (which tab gets it first, stealing it from a frozen tab). Under NO_LOCKS=1
// the last tab to claim writes instead; W8 tests that mode.
async function testLocks(name, fn) {
  if (process.env.NO_LOCKS) { skipped++; console.log("skip " + name + " (needs Web Locks)"); return; }
  return test(name, fn);
}

// ================================================================== BLOCKER 1: accounts never share a day cache
await test("B1 a new account starts empty and never uploads the previous account's history", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("alice", D1, { pray: true });
  let a = openApp(storage, srv, "alice");
  await a.sync.pull();
  srv.offline = true;
  await a.edit(D2, (t) => { t.shower = true; });
  srv.offline = false;
  // Alice signs out (the page reloads) and Bob, whose account is empty, signs in on the same device.
  const b = reopen(a, storage, srv, "bob");
  await b.sync.pull();
  await b.sync.flush();
  eq([...srv.rows.keys()].filter((k) => k.startsWith("bob|")), [], "nothing was written under bob");
  eq(Object.keys(b.store).filter((k) => /^\d{4}/.test(k) && Object.keys(b.store[k]).length), [], "bob sees none of alice's days");
  // Alice comes back: her unsent edit is still queued and goes up under her own id.
  a = reopen(b, storage, srv, "alice");
  await a.sync.pull();
  eq(srv.get("alice", D2) && srv.get("alice", D2).tasks, { shower: true });
  eq(a.store[D1], { pray: true });
});

// The old client left its Supabase session in localStorage; whose it was decides who owns the old cache.
function oldClient(storage, uid, days, cardio = {}) {
  storage.setItem(LEGACY.storeKey, JSON.stringify(days));
  storage.setItem(LEGACY.cardioKey, JSON.stringify(cardio));
  if (uid) storage.setItem("sb-hppgdbhadeqzmocqlybw-auth-token", JSON.stringify({ access_token: "x", user: { id: uid } }));
}
await test("B1/N the old shared cache goes only to the account whose session the old client left", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  oldClient(storage, "alice", { [D1]: { pray: true }, [D2]: { lift: true } }, { [D2]: { run: true } });
  const b = openApp(storage, srv, "bob");            // someone else signs in first
  await b.sync.pull();
  eq(Object.keys(b.store).filter((k) => Object.keys(b.store[k] || {}).length), [], "bob gets nothing");
  eq([...srv.rows.keys()].filter((k) => k.startsWith("bob|")), []);
  assert.ok(storage.getItem(LEGACY.storeKey), "the old cache is left untouched for its owner");
  const a = openApp(storage, srv, "alice");
  await tick(10);                                    // merged under the day's lock, a moment later
  eq(a.store[D2], { lift: true }, "its owner gets the old days");
  await a.sync.pull();
  eq(srv.get("alice", D2).cardio, { run: true });
  eq(srv.get("alice", D1).tasks, { pray: true });
});
await test("N an old cache with no recorded owner is never adopted", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  oldClient(storage, null, { [D1]: { pray: true } });
  const a = openApp(storage, srv, "alice");
  await a.sync.pull();
  eq(Object.keys(a.store).filter((k) => Object.keys(a.store[k] || {}).length), []);
  assert.ok(storage.getItem(LEGACY.storeKey), "left untouched");
});

// ================================================================== BLOCKER 2: in-flight responses stay with their account
await test("B2 a slow AppState sync for one account never lands in the next", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("alice", "1970-01-01", { _state: { bible: { v: { last: { book: "john", chapter: 3, verse: 1 } }, t: 5 } } });
  const w = loadWindow(storage);
  const S = w.AppState;
  srv.delay = 40;
  const first = S.connect(srv.client, "alice");     // alice's read is in flight...
  await tick(5);
  srv.delay = 0;
  await S.connect(srv.client, "bob");              // ...when bob takes over the device
  await first; await tick(80);
  eq(S.get("bible"), undefined, "alice's Bible place did not reach bob's state");
  const bobRow = srv.get("bob", "1970-01-01");
  assert.ok(!bobRow || !JSON.stringify(bobRow).includes("john"), "alice's state was not written to bob's row");
});

await test("B2 another tab's state for a different account is ignored", async () => {
  const storage = sharedStorage();
  const tabA = loadWindow(storage), tabB = loadWindow(storage);
  await tabA.AppState.connect(null, "alice");
  await tabB.AppState.connect(null, "bob");
  tabA.AppState.set("srs", { v: 1, c: { aliceword: [1, 1] } });
  await tick(20);
  eq(tabB.AppState.get("srs"), undefined);
});

await test("B2 a slow day pull for one account never lands in the next", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("alice", D1, { pray: true, lift: true });
  const w = loadWindow(storage);
  const store = {}, cardio = {};
  const sync = w.DaySync.create({ client: srv.client, userId: "alice", store, cardio, storage: w.localStorage, legacy: LEGACY });
  srv.delay = 40;
  const p = sync.pull();
  await tick(5);
  srv.delay = 0;
  if (sync.attach) sync.attach(srv.client, "bob");
  await p; await tick(60);
  eq(Object.keys(store).filter((k) => Object.keys(store[k] || {}).length), [], "bob's store has none of alice's rows");
});

await test("Market answers from two devices on the same day survive alongside an untimed run", async () => {
  const srv = fakeServer();
  const a = openApp(sharedStorage(), srv, "u1"), b = openApp(sharedStorage(), srv, "u1");
  await a.sync.pull(); await b.sync.pull();
  srv.offline = true;
  await a.edit(D3, t => { t._markets = { bonds: true }; t._run = { meters: 5000, seconds: 0 }; });
  await b.edit(D3, t => { t._markets = { curve: true }; });
  srv.offline = false;
  await a.sync.flush(); await b.sync.pull(); await a.sync.pull();
  eq(a.store[D3]._markets, { bonds: true, curve: true });
  eq(b.store[D3]._run, { meters: 5000, seconds: 0 });
  eq(a.store[D3], b.store[D3]);
});

// ================================================================== BLOCKER 3: two devices, one day, field by field
await test("B3 two devices editing the same day keep each other's changes (habits, unchecks, lessons, review, cardio)", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true, _learn: { "fr/l0": { s: 1, t: 1, m: [], at: 1 } } }, { hike: true });
  const laptop = openApp(sharedStorage(), srv, "u1");
  const phone = openApp(sharedStorage(), srv, "u1");
  await laptop.sync.pull(); await phone.sync.pull();
  srv.offline = true;
  await phone.edit(D3, (t, c) => {            // phone, offline
    t.shower = true;
    t.pray = false;                            // an explicit uncheck must win over the server's true
    t._learn["fr/l2"] = { s: 2, t: 4, m: [1, 3], at: 2 };
    t._review = { cleared: ["fr/l0#0"] };
    c.run = true;
  });
  srv.offline = false;
  await laptop.edit(D3, (t, c) => {           // laptop, online, meanwhile
    t.lift = true;
    t._learn["fr/l1"] = { s: 3, t: 3, m: [], at: 3 };
    t._review = { cleared: ["fr/l9#1"] };
    c.steps = true;
  });
  await laptop.sync.flush();
  await phone.sync.pull();                    // back online: pushes its fields onto the laptop's row
  await laptop.sync.pull();
  const row = srv.get("u1", D3);
  eq(Object.keys(row.tasks).sort(), ["_learn", "_review", "lift", "pray", "shower"]);
  eq(row.tasks.pray, false, "the phone's uncheck survived");
  eq(row.tasks.lift, true, "the laptop's tick survived");
  eq(Object.keys(row.tasks._learn).sort(), ["fr/l0", "fr/l1", "fr/l2"], "lesson results merged per entry");
  eq(row.tasks._review.cleared.slice().sort(), ["fr/l0#0", "fr/l9#1"], "review clears merged per entry");
  eq(row.cardio, { hike: true, run: true, steps: true });
  eq(phone.store[D3], row.tasks, "the phone adopted the merged day");
  eq(laptop.store[D3], row.tasks, "the laptop sees the phone's edits");
  eq(phone.sync.dirtyDates(), []);
});

await test("B3 a write that loses a race to another device is retried, not overwritten", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  const a = openApp(sharedStorage(), srv, "u1"), b = openApp(sharedStorage(), srv, "u1");
  await a.sync.pull(); await b.sync.pull();
  await a.edit(D3, (t) => { t.lift = true; });
  await b.edit(D3, (t) => { t.shower = true; });
  // Both read the row before either writes.
  let reads = 0;
  srv.hold = (kind) => kind === "select" && ++reads <= 2;
  const pa = a.sync.flush(), pb = b.sync.flush();
  await tick(10);
  srv.hold = null; srv.release();
  await pa; await pb; await a.sync.flush(); await b.sync.flush();
  eq(srv.get("u1", D3).tasks, { pray: true, lift: true, shower: true });
});

// ================================================================== BLOCKER 4: AppState merges at the level the user edits
await test("B4 two devices writing different AppState keys at once both survive", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState;
  await a.connect(srv.client, "u1"); await b.connect(srv.client, "u1");
  a.set("bible", { prefs: { size: 3, numbers: true, t: 10 } });
  b.set("srs", { v: 1, c: { w1: [5, 2, 0, 0, 100] } });
  let reads = 0;
  srv.hold = (kind) => kind === "select" && ++reads <= 2;
  const pa = a.flush(), pb = b.flush();
  await tick(10);
  srv.hold = null; srv.release();
  await pa; await pb;
  eq(Object.keys(srv.get("u1", "1970-01-01").tasks._state).sort(), ["bible", "srs"], "both keys are on the server as soon as both writes return");
  await a.sync(); await b.sync();
  eq(a.get("srs").c.w1[1], 2); eq(b.get("bible").prefs.size, 3);
});

await test("B4 Bible: an offline reading-position update keeps a bookmark added on another device", async () => {
  const srv = fakeServer();
  const base = { last: { book: "john", chapter: 1, verse: 1, t: 100 }, read: { john: [1] }, marks: [], prefs: { size: 2, numbers: true, t: 0 } };
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState;
  await a.connect(srv.client, "u1");
  a.set("bible", base); await a.flush();
  await b.connect(srv.client, "u1");
  // Phone, offline: reads on to John 2 and un-marks John 1.
  srv.offline = true;
  b.set("bible", Object.assign({}, b.get("bible"), { last: { book: "john", chapter: 2, verse: 5, t: 300 }, read: {}, rx: { "john|1": [0, 300] } }));
  srv.offline = false;
  // Laptop: bookmarks Romans 8:28 and marks John 3 read.
  a.set("bible", Object.assign({}, a.get("bible"), { marks: [{ book: "romans", chapter: 8, verse: 28, t: 200 }], read: { john: [1, 3] } }));
  await a.flush();
  await b.sync(); await a.sync();
  for (const S of [a, b]) {
    const v = S.get("bible");
    eq(v.last.chapter, 2, "newest reading position");
    eq(v.marks.map((m) => m.book + m.chapter + ":" + m.verse), ["romans8:28"], "the bookmark survived");
    eq(v.read.john, [3], "John 3 marked on the laptop, John 1 un-marked on the phone");
  }
});

await test("B4 Bible: a deleted bookmark stays deleted, a re-added one comes back", () => {
  const S = loadWindow(sharedStorage()).AppState;
  const m = S._merges.bible;
  const local = { marks: [], mx: { "romans|8|28": 500 } };
  const remote = { marks: [{ book: "romans", chapter: 8, verse: 28, t: 200 }] };
  eq(m(local, remote).marks, []);
  const readded = { marks: [{ book: "romans", chapter: 8, verse: 28, t: 900 }] };
  eq(m(local, readded).marks.length, 1);
  eq(m(readded, local).marks.length, 1, "order of arguments does not matter");
});

await test("B4 Bible: plan and prefs take the newest; ticks on the same plan add up; old saved state migrates", () => {
  const m = loadWindow(sharedStorage()).AppState._merges.bible;
  const plan = (t, done) => ({ id: "gospels", start: "2026-11-01", done, t });
  eq(m({ plan: plan(5, [0, 1]), tp: 5 }, { plan: plan(9, [0, 2]), tp: 9 }).plan.done, [0, 1, 2]);
  eq(m({ plan: null, tp: 20 }, { plan: plan(9, [0]), tp: 9 }).plan, null, "stopping a plan later wins");
  eq(m({ prefs: { size: 1, numbers: true, t: 3 } }, { prefs: { size: 4, numbers: false, t: 8 } }).prefs.size, 4);
  const old = { last: { book: "john", chapter: 3, verse: 1 }, read: { john: [1, 2] }, marks: [{ book: "john", chapter: 3, verse: 16 }], plan: null, prefs: { size: 2, numbers: true }, ps: 4 };
  const r = m(old, {});
  eq(r.read.john, [1, 2]); eq(r.marks.length, 1); eq(r.last.chapter, 3); eq(r.ps, 4);
});

await test("B4 Flashcards: per card the latest review wins; deletions, hand cards and settings merge", () => {
  const m = loadWindow(sharedStorage()).AppState._merges.srs;
  const a = { v: 1, c: { w1: [10, 3, 0, 0, 500], w2: [4, 1, 0, 0, 100] }, m: { h1: ["chat", "cat", 50] }, x: ["w9"], s: { n: 5, r: 20, t: 10 }, a: { s1: 3 }, d: [7, 2, 5] };
  const b = { v: 1, c: { w1: [6, 2, 0, 0, 400], w2: [9, 3, 0, 0, 700], w3: [2, 1] }, m: { h2: ["chien", "dog", 60] }, x: ["w8"], s: { n: 10, r: 30, t: 99 }, a: { s2: 4 }, d: [7, 3, 1] };
  const r = m(a, b);
  eq(r.c.w1, [10, 3, 0, 0, 500]); eq(r.c.w2, [9, 3, 0, 0, 700]); eq(r.c.w3, [2, 1]);
  eq(Object.keys(r.m).sort(), ["h1", "h2"]);
  eq(r.x.slice().sort(), ["w8", "w9"]);
  eq(r.s, { n: 10, r: 30, t: 99 });
  eq(r.a, { s1: 3, s2: 4 });
  eq(r.d, [7, 3, 5]);
  eq(m(b, a), r, "commutative");
});

// ================================================================== BLOCKER 5: two tabs on one device
await test("B6 a pull that started before an edit (and was uploaded) does not roll it back", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D3, { pray: true });
  const app = openApp(storage, srv, "u1");
  await app.sync.pull();
  let held = false;
  srv.hold = (kind) => kind === "select" && !held && (held = true);   // the next full read stalls
  const p = app.sync.pull();
  await tick(10);
  srv.hold = null;
  await app.edit(D3, (t) => { t.shower = true; });
  await app.sync.flush();                                            // acknowledged by the server
  srv.release();                                                     // the old read arrives late
  await p;
  eq(app.store[D3], { pray: true, shower: true });
  eq(srv.get("u1", D3).tasks, { pray: true, shower: true });
});

// ================================================================== should-fix 7: paging and safe deletion
await test("F7 pull pages past the server's row cap and deletes nothing when a page fails", async () => {
  const srv = fakeServer();
  srv.cap = 100;
  const days = [];
  for (let i = 0; i < 250; i++) { const d = new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10); days.push(d); srv.put("u1", d, { pray: true }); }
  srv.put("u1", "1970-01-01", { _state: {} });
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  eq(Object.keys(app.store).filter((k) => /^\d{4}-/.test(k)).length, 250, "every page arrived; the AppState row did not");
  assert.ok(!("1970-01-01" in app.store));
  let n = 0;
  srv.hold = null;
  const realThen = srv.client.from;
  srv.client.from = (t) => { const q = realThen(t); const sel = q.select; q.select = (c) => { const r = sel(c); const th = r.then; r.then = (ok, bad) => (++n === 2 ? Promise.resolve({ data: null, error: { message: "boom" } }).then(ok, bad) : th(ok, bad)); return r; }; return q; };
  srv.rows.delete("u1|" + days[0]);
  const r = await app.sync.pull();
  srv.client.from = realThen;
  eq(Object.keys(app.store).filter((k) => /^\d{4}-/.test(k)).length, 250, "a failed page means no deletions");
  assert.equal(r.ok, false, "and the pull is not reported as complete");
  await app.sync.pull();
  eq(Object.keys(app.store).filter((k) => /^\d{4}-/.test(k)).length, 250, "a day missing from the server is never deleted here");
});

// ================================================================== the rest of the queue's behaviour
await test("offline edits survive a reload and are pushed first when back online", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D1, { pray: true });
  let app = openApp(storage, srv, "u1");
  await app.sync.pull();
  srv.offline = true;
  await app.edit(D3, (t) => { t.shower = true; });
  eq(app.sync.dirtyDates(), [D3]);
  app = reopen(app, storage, srv, "u1");                 // reload, still offline
  eq(app.sync.dirtyDates(), [D3]); eq(app.store[D3], { shower: true });
  srv.offline = false; srv.calls.length = 0;
  await app.sync.pull();
  assert.ok(["select", "insert", "update"].includes(srv.calls[0][0]) && srv.calls[0][1].includes(D3), "first call is the dirty date's push: " + JSON.stringify(srv.calls[0]));
  eq(srv.get("u1", D3).tasks, { shower: true }); eq(app.sync.dirtyDates(), []);
});

await test("a date changed while its upload is in flight stays dirty and goes up next", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const app = openApp(storage, srv, "u1");
  await app.edit(D3, (t) => { t.pray = true; });
  srv.delay = 30;
  const p = app.sync.flush();
  await tick(5);
  await app.edit(D3, (t) => { t.shower = true; });
  await p; srv.delay = 0;
  await app.sync.flush();
  eq(srv.get("u1", D3).tasks, { pray: true, shower: true }); eq(app.sync.dirtyDates(), []);
});

await test("network errors keep the date queued", async () => {
  const srv = fakeServer(), app = openApp(sharedStorage(), srv, "u1");
  srv.reject = true;
  await app.edit(D3, (t) => { t.pray = true; });
  await app.sync.flush();
  eq(app.sync.dirtyDates(), [D3]);
  srv.reject = false;
  await app.sync.flush();
  eq(app.sync.dirtyDates(), []);
});

await test("the 1970-01-01 AppState row never enters the day store and is never written as a day", async () => {
  const srv = fakeServer();
  srv.put("u1", "1970-01-01", { _state: { bible: { v: { ps: 3 }, t: 1 } }, pray: true });
  srv.put("u1", D2, { lift: true });
  const app = openApp(sharedStorage(), srv, "u1");
  app.store["1970-01-01"] = { leaked: true };
  assert.equal(app.sync.persist("1970-01-01"), false);
  await app.sync.pull();
  assert.ok(!("1970-01-01" in app.store) || !app.store["1970-01-01"].pray);
  eq(srv.get("u1", "1970-01-01").tasks._state.bible.v.ps, 3);
  assert.equal(app.w.DaySync.isDayKey("1970-01-01"), false);
});

await test("merges keep the app's day objects (in place)", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true, lift: true });
  const app = openApp(sharedStorage(), srv, "u1");
  const today = app.store[D3] = {};
  await app.sync.pull();
  assert.equal(app.store[D3], today); eq(today, { pray: true, lift: true });
});

await test("a failed local save is reported, not silently confirmed", async () => {
  const storage = sharedStorage(), errors = [];
  const app = openApp(storage, null, "u1", { opts: { onSaveError: (e) => errors.push(e) } });
  await tick(0);                                   // the lease first (a claim storage refuses is R5-2)
  storage.full = true;
  await app.edit(D3, (t) => { t.pray = true; });
  assert.ok(errors.length >= 1, "reported");
  eq(app.store[D3], { pray: true }, "the change stays on screen (and is retried with the next save)");
  storage.full = false;
  await app.edit(D3, (t) => { t.lift = true; });
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { pray: true, lift: true }, "the earlier change was kept and saved with the next one");
});

await test("AppState: get/set synchronous, values are copies, survives a reload, ready resolves", async () => {
  const storage = sharedStorage();
  let S = loadWindow(storage, "localhost").AppState;
  await S.connect(null, "local"); await S.ready;
  const v = { book: "psalms", chapter: 23 };
  S.set("bible", v); v.chapter = 99;
  eq(S.get("bible"), { book: "psalms", chapter: 23 });
  await tick(0);
  storage.kill(storage.wins[storage.wins.length - 1]);
  S = loadWindow(storage, "localhost").AppState;
  await S.connect(null, "local");
  eq(S.get("bible"), { book: "psalms", chapter: 23 });
  const w = loadWindow(sharedStorage());
  let done = false; w.AppState.ready.then(() => { done = true; });
  await tick(10); assert.equal(done, false);
  w.AppState.connect(null, null); await tick(0); assert.equal(done, true);
});

await test("AppState: offline sets stay dirty across a reload and go up on the next sync", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  let S = loadWindow(storage).AppState;
  srv.offline = true;
  await S.connect(srv.client, "u1");
  S.set("srs", { v: 1, c: { w: [1, 1, 0, 0, 5] } });
  assert.equal(await S.flush(), false); assert.equal(S.isDirty(), true);
  storage.kill(storage.wins[storage.wins.length - 1]);
  S = loadWindow(storage).AppState;
  srv.offline = false;
  await S.connect(srv.client, "u1");
  assert.equal(S.isDirty(), false);
  eq(srv.get("u1", "1970-01-01").tasks._state.srs.v.c.w, [1, 1, 0, 0, 5]);
});

await test("AppState: subscribers hear remote changes", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState;
  await a.connect(srv.client, "u1"); await b.connect(srv.client, "u1");
  const heard = []; b.subscribe((k) => heard.push(k));
  a.set("srs", { v: 1, c: {} }); await a.flush();
  await b.sync();
  eq(heard, ["srs"]);
});

// ================================================================== round 2 (second review)
const micros = (s) => { const m = String(s).match(/^(.{19})(?:\.(\d+))?/); return Date.parse(m[1] + "Z") * 1000 + Number(((m[2] || "") + "000000").slice(0, 6)); };

await test("A never writes unconditionally: another writer racing every attempt keeps its fields; ours stays queued", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.shower = true; });
  let n = 0;
  srv.onWrite = (kind) => {                       // the other device writes just before each of ours lands
    if (kind === "insert") return;
    const row = srv.get("u1", D3);
    row.tasks = Object.assign({}, row.tasks, { ["x" + (++n)]: true });
    row.updated_at = srv.nextStamp();
  };
  const ok = await app.sync.flush();
  srv.onWrite = null;
  assert.equal(ok, false, "the flush reports it did not get through");
  const row = srv.get("u1", D3).tasks;
  for (let i = 1; i <= n; i++) assert.equal(row["x" + i], true, "the other writer's x" + i + " survived");
  assert.ok(!srv.calls.some((c) => c[0] === "upsert"), "no unconditional write was tried");
  eq(app.sync.dirtyDates(), [D3], "our edit is still queued");
  await app.sync.flush();
  eq(srv.get("u1", D3).tasks.shower, true); assert.equal(srv.get("u1", D3).tasks["x" + n], true);
});

await test("A a database refusal leaves the edit queued (no forced write), and it goes up later", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.lift = true; });
  srv.refuse = ["update", "insert", "upsert"];
  assert.equal(await app.sync.flush(), false);
  assert.ok(!srv.calls.some((c) => c[0] === "upsert"));
  eq(app.sync.dirtyDates(), [D3]);
  srv.refuse = null;
  await app.sync.flush();
  eq(srv.get("u1", D3).tasks, { pray: true, lift: true });
});

await test("A AppState: racing writers on the 1970-01-01 row never lose a key to a forced write", async () => {
  const srv = fakeServer();
  srv.put("u1", "1970-01-01", { _state: {} });
  const S = loadWindow(sharedStorage()).AppState;
  await S.connect(srv.client, "u1");
  S.set("srs", { v: 1, c: {} });
  let n = 0;
  srv.onWrite = (kind) => {
    const row = srv.get("u1", "1970-01-01");
    row.tasks = { _state: Object.assign({}, row.tasks._state, { ["k" + (++n)]: { v: n, t: 1 } }) };
    row.updated_at = srv.nextStamp();
  };
  await S.flush();
  srv.onWrite = null;
  const st = srv.get("u1", "1970-01-01").tasks._state;
  for (let i = 1; i <= n; i++) assert.ok(st["k" + i], "the other writer's k" + i + " survived");
  assert.ok(!srv.calls.some((c) => c[0] === "upsert"));
  await S.sync();
  assert.ok(srv.get("u1", "1970-01-01").tasks._state.srs, "ours went up once the race stopped");
});

await test("B each write's version is past both the version it read and the local clock, even with a stopped clock", async () => {
  const srv = fakeServer();
  const FIXED = Date.parse("2026-12-03T10:00:00Z");
  class Frozen extends Date { constructor(...a) { if (a.length) super(...a); else super(FIXED); } static now() { return FIXED; } }
  const fixedMath = Object.create(Math, { random: { value: () => 0.5 } });
  srv.put("u1", D3, { pray: true });
  srv.get("u1", D3).updated_at = "2030-01-01T00:00:00.000000+00:00";      // another device's clock is far ahead
  const app = openApp(sharedStorage(), srv, "u1", { winOpts: { Date: Frozen, Math: fixedMath } });
  await app.sync.pull();
  const seen = [srv.get("u1", D3).updated_at];
  for (const k of ["a", "b", "c"]) {
    await app.edit(D3, (t) => { t[k] = true; });
    await app.sync.flush();
    seen.push(srv.get("u1", D3).updated_at);
  }
  for (let i = 1; i < seen.length; i++) assert.ok(micros(seen[i]) > micros(seen[i - 1]), "version " + i + " moved forward: " + seen.join(" | "));
  eq(srv.get("u1", D3).tasks, { pray: true, a: true, b: true, c: true });
});

await test("C an undo made while the upload is in flight survives the tab closing before the answer", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D3, { pray: false });
  const app = openApp(storage, srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.pray = true; });
  srv.hold = (kind) => kind === "update";        // the write reaches the server; its answer never comes back
  app.sync.flush();
  await tick(10);
  await app.edit(D3, (t) => { t.pray = false; }); // undo, back to what the server had before
  srv.hold = null;                                // the tab closes: its pending answer is never delivered
  const again = reopen(app, storage, srv, "u1");  // the tab closes and is reopened
  await again.sync.pull();
  eq(again.store[D3].pray, false, "the undo is still on screen");
  eq(srv.get("u1", D3).tasks.pray, false, "and on the server");
});

await test("D the owner's old cache is reconciled field by field with a partly filled account, then retired", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  oldClient(storage, "alice", { [D1]: { pray: true }, [D2]: { lift: true, pray: true } }, { [D2]: { run: true } });
  srv.put("alice", D2, { shower: true, pray: false }, { hike: true });
  srv.offline = true;
  let a = openApp(storage, srv, "alice");
  await a.sync.pull();                            // fails offline: nothing may be lost or retired yet
  assert.ok(storage.getItem(LEGACY.storeKey), "old cache kept while the server hasn't confirmed");
  srv.offline = false;
  a = reopen(a, storage, srv, "alice");           // a reload, then the retry (idempotent)
  await a.sync.pull();
  eq(srv.get("alice", D1).tasks, { pray: true }, "a local-only day goes up");
  eq(srv.get("alice", D2).tasks, { shower: true, pray: true, lift: true }, "both sides kept, completed wins");
  eq(srv.get("alice", D2).cardio, { hike: true, run: true });
  eq(a.store[D1], { pray: true }); eq(a.store[D2], { shower: true, pray: true, lift: true });
  assert.equal(storage.getItem(LEGACY.storeKey), null, "retired once everything was confirmed");
  a = reopen(a, storage, srv, "alice");
  await a.sync.pull();
  eq(a.store[D1], { pray: true }, "nothing deleted afterwards");
});

await test("E an empty or late download never re-queues confirmed days", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const app = openApp(storage, srv, "u1");
  let held = false;
  srv.hold = (kind) => kind === "select" && !held && (held = true);   // the download reads an empty account...
  const p = app.sync.pull();
  await tick(10);
  srv.hold = null;
  await app.edit(D1, (t) => { t.pray = true; });
  await app.sync.flush();                                            // ...meanwhile a tick is confirmed
  srv.put("u1", D1, { pray: false });                                // and another device unticks it
  srv.calls.length = 0;
  srv.release();
  await p; await app.sync.flush();
  eq(srv.get("u1", D1).tasks, { pray: false }, "the other device's untick stands");
  assert.ok(!srv.calls.some((c) => c[0] !== "select"), "nothing was uploaded again: " + JSON.stringify(srv.calls));
});

await test("L switching account mid-download still loads the new account's state", async () => {
  const srv = fakeServer();
  srv.put("bob", "1970-01-01", { _state: { srs: { v: { v: 1, c: { bobword: [1, 1] } }, t: 5 } } });
  const S = loadWindow(sharedStorage()).AppState;
  srv.delay = 40;
  S.connect(srv.client, "alice");
  await tick(5);
  srv.delay = 0;
  await S.connect(srv.client, "bob");
  eq(S.get("srs") && S.get("srs").c, { bobword: [1, 1] });
});

await test("O inherited or reserved keys from the server are refused, nothing is polluted", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, JSON.parse('{"pray":true,"__proto__":{"evil":1},"constructor":{"x":1},"_learn":{"__proto__":{"evil":2},"fr/l1":{"s":1,"t":1}}}'), JSON.parse('{"__proto__":{"evil":3},"run":true}'));
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  const d = app.store[D3];
  assert.equal(d.evil, undefined); assert.equal(d._learn.evil, undefined); assert.equal(app.cardio[D3].evil, undefined);
  assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(d)), null, "a plain object, prototype untouched");
  assert.equal(Object.getPrototypeOf(d).evil, undefined, "no prototype pollution");
  assert.ok(!Object.prototype.hasOwnProperty.call(d, "constructor"), "reserved key dropped");
  eq(d.pray, true); eq(Object.keys(d._learn), ["fr/l1"]);
  await app.edit(D3, (t) => { t.lift = true; });
  await app.sync.flush();
  assert.equal(srv.get("u1", D3).tasks.lift, true);
});

await test("P a downloaded day that can't be stored on the device fails the pull", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D1, { pray: true });
  const app = openApp(storage, srv, "u1");
  await tick(0);
  storage.full = true;
  const r = await app.sync.pull();
  assert.equal(r.ok, false);
});

await test("Q an old client's write that leaves updated_at alone is still detected", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.shower = true; });
  let once = true;
  srv.onWrite = (kind) => {                       // an old tab writes the whole day without touching updated_at
    if (kind === "update" && once) { once = false; srv.get("u1", D3).tasks = { pray: true, journal: true }; }
  };
  await app.sync.flush();
  srv.onWrite = null;
  eq(srv.get("u1", D3).tasks, { pray: true, journal: true, shower: true });
});

// ---- module stamps (bible.js, deck.js) and the merges, loaded the way the browser loads them
function loadModule(file, o = {}) {
  const store = new Map(Object.entries(o.local || {}));
  const off = o.offset || 0;
  class Shifted extends Date { constructor(...a) { if (a.length) super(...a); else super(Date.now() + off); } static now() { return Date.now() + off; } }
  const win = { console, setTimeout, clearTimeout, JSON, Math, Date: Shifted, location: { href: "http://x/", hostname: "x" },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    __DECK_TEST__: true, __BIBLE_TEST__: true };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(readFileSync(join(here, "..", file), "utf8"), win);
  return win;
}
const MERGE = loadWindow(sharedStorage()).AppState._merges;

await test("J Bible: a device whose clock is a day slow still re-adds a bookmark deleted elsewhere", () => {
  const core = loadModule("bible.js", { offset: -864e5 }).__bibleCore;
  const now = Date.now();
  const prev = core.clean({ marks: [], mx: { "romans|8|28": now } });           // deleted on the laptop, just now
  const next = core.clean(prev);
  next.marks.unshift({ book: "romans", chapter: 8, verse: 28 });                  // the slow phone re-adds it
  core.stampChanges(prev, next);
  assert.ok(next.marks[0].t > now, "stamp is past the deletion");
  eq(MERGE.bible(next, { marks: [], mx: { "romans|8|28": now } }).marks.length, 1);
});

await test("J Flashcards: a slow device's review still counts as the latest for that card", () => {
  const core = loadModule("deck.js", { offset: -864e5 }).__deckCore;
  const later = Date.now();
  const st = core.normalize({ c: { w1: [10, 3, 0, 0, later] } });
  core.applyGrade(st, "w1", 3, 20, "review");
  assert.ok(st.c.w1[4] > later);
});

await test("K Bible plans: unticking a day survives the merge; a restarted plan wins either way round", () => {
  const core = loadModule("bible.js").__bibleCore;
  const plan = { id: "gospels", start: "2026-11-01", done: [0, 1], i: "p1" };
  const prev = core.clean({ plan: plan, tp: 5 });
  const next = core.clean(prev); next.plan.done = [0];                            // untick day 1
  core.stampChanges(prev, next);
  eq(MERGE.bible(next, prev).plan.done, [0]); eq(MERGE.bible(prev, next).plan.done, [0]);
  // Stop, then start the same plan again the same day: a new instance.
  const restarted = core.clean(prev); restarted.plan = null;
  core.stampChanges(prev, restarted);
  const again = core.clean(restarted); again.plan = { id: "gospels", start: "2026-11-01", done: [], i: "p2" };
  core.stampChanges(restarted, again);
  eq(MERGE.bible(prev, again).plan, MERGE.bible(again, prev).plan, "same answer either way round");
  eq(MERGE.bible(prev, again).plan.done, [], "the old instance's ticks don't leak into the new one");
});

await test("R Flashcards: deleting then re-adding a hand card gives a fresh card whatever the merge order", () => {
  const core = loadModule("deck.js").__deckCore;
  const other = core.normalize({ m: { h1: ["chat", "cat", 100] }, c: { h1: [30, 5, 0, 0, 150] } });
  const here = core.normalize(JSON.parse(JSON.stringify(other)));
  core.removeCard(here, "h1", true);
  core.addHandCard(here, "h1", "chat", "cat");
  const ab = MERGE.srs(here, other), ba = MERGE.srs(other, here);
  eq(ab, ba);
  assert.ok(!ab.c.h1 || ab.c.h1[1] === 0, "fresh schedule, not the old box 5: " + JSON.stringify(ab.c.h1));
  assert.ok(ab.m.h1 && ab.x.indexOf("h1") === -1);
});

await test("S Flashcards: new words introduced on two devices today add up", () => {
  const phone = loadModule("deck.js", { local: { "daily-briefing-device-v1": "phone" } }).__deckCore;
  const laptop = loadModule("deck.js", { local: { "daily-briefing-device-v1": "laptop" } }).__deckCore;
  const a = phone.normalize({}), b = laptop.normalize({});
  for (let i = 0; i < 3; i++) phone.applyGrade(a, "p" + i, 3, 50, "new");
  for (let i = 0; i < 4; i++) laptop.applyGrade(b, "l" + i, 3, 50, "new");
  const m = MERGE.srs(a, b);
  assert.equal(phone.usedToday(phone.normalize(m), 50), 7);
  assert.equal(laptop.usedToday(laptop.normalize(m), 50), 7);
});

await test("T the merges give one answer whatever order three copies meet in", () => {
  const b1 = { last: { book: "john", chapter: 1, verse: 1, t: 10 }, read: { john: [1] }, marks: [{ book: "john", chapter: 3, verse: 16, t: 5 }] };
  const b2 = { last: { book: "john", chapter: 2, verse: 1, t: 20 }, read: { john: [2] }, rx: { "john|1": [0, 30] }, mx: { "john|3|16": 25 } };
  const b3 = { read: { john: [1, 3] }, rx: { "john|1": [1, 40] }, marks: [{ book: "romans", chapter: 8, verse: 28, t: 35 }] };
  const m = MERGE.bible;
  eq(m(m(b1, b2), b3), m(b1, m(b2, b3))); eq(m(m(b1, b2), b3), m(m(b3, b1), b2));
  const s1 = { c: { w: [1, 1, 0, 0, 10] }, x: [], m: {} }, s2 = { c: { w: [5, 2, 0, 0, 20] }, x: ["v"], xt: { v: 15 } }, s3 = { c: { v: [3, 3, 0, 0, 12] }, m: { v: ["a", "b", 18] } };
  eq(MERGE.srs(MERGE.srs(s1, s2), s3), MERGE.srs(s1, MERGE.srs(s2, s3)));
});

// ================================================================== round 3 (third review)
const Q = (k) => "t\u001f" + k;
await test("R3-3 old cache: a cardio-only day survives retirement, and a queued false is not overwritten", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  oldClient(storage, "alice", { [D1]: { pray: true }, [D2]: { pray: true, lift: true } }, { [D3]: { run: true } });
  // Alice already unticked pray on D2 on this device (queued) before the old cache was merged.
  storage.setItem("mlg1:alice:d:" + D2, JSON.stringify({ t: { pray: false }, c: {}, q: [Q("pray")], r: 1, w: "x" }));
  const a = openApp(storage, srv, "alice");
  await tick(20);
  await a.sync.pull();
  eq(srv.get("alice", D3) && srv.get("alice", D3).cardio, { run: true }, "the cardio-only day went up");
  eq(srv.get("alice", D2).tasks, { pray: false, lift: true }, "the queued false stood; the rest merged");
  eq(a.store[D2].pray, false);
  assert.equal(storage.getItem(LEGACY.storeKey), null, "retired once confirmed");
  eq(a.cardio[D3], { run: true });
});

await test("R3-4 a failed upload makes the pull fail too, with a reason; status shows what is pending", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.lift = true; });
  srv.refuse = ["update", "insert"];
  const r = await app.sync.pull();
  assert.equal(r.ok, false); assert.equal(r.error, "refused");
  const st = app.sync.status();
  eq([st.pending, st.reason], [1, "refused"]);
  srv.refuse = null;
  await app.sync.pull();
  eq(app.sync.status().pending, 0);
});

await test("R3-4 a confirmed upload whose local acknowledgement can't be stored is not reported done, and is redone", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D3, { pray: true });
  const app = openApp(storage, srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.lift = true; });
  storage.fullAll = true;
  assert.equal(await app.sync.flush(), false);
  storage.fullAll = false;
  assert.equal(await app.sync.flush(), true);
  eq(app.sync.dirtyDates(), []);
  eq(srv.get("u1", D3).tasks, { pray: true, lift: true });
});

await test("R3-5 a very large day (CJK) is matched on updated_at only, and a 414 falls back to that", async () => {
  const srv = fakeServer();
  srv.maxUrl = 8000;
  const big = "漢".repeat(2400);
  srv.put("u1", D3, { note: big });
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.pray = true; });
  assert.equal(await app.sync.flush(), true, "went up without a too-long request");
  eq(srv.get("u1", D3).tasks.pray, true);
  srv.maxUrl = 2000;                                  // a server stricter than the guard: 414, then timestamp-only
  srv.put("u1", D2, { note: "漢".repeat(300) });
  await app.sync.pull();
  await app.edit(D2, (t) => { t.lift = true; });
  assert.equal(await app.sync.flush(), true);
  eq(srv.get("u1", D2).tasks.lift, true);
});

await test("R3-7 the next version is at least a full millisecond past the one read", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  srv.get("u1", D3).updated_at = "2030-01-01T00:00:00.123999+00:00";
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.lift = true; });
  await app.sync.flush();
  assert.ok(micros(srv.get("u1", D3).updated_at) >= micros("2030-01-01T00:00:00.123999+00:00") + 1000, srv.get("u1", D3).updated_at);
});

await test("R3-8 flashcard settings and Bible plan ticks get bumped stamps; ticking doesn't touch the plan's stamp", () => {
  const deck = loadModule("deck.js", { offset: -864e5 }).__deckCore;
  const later = Date.now();
  const st = deck.normalize({ s: { n: 5, r: 20, t: later } });
  deck.stampSettings(st);
  assert.ok(st.s.t > later, "settings stamp past the previous one on a slow clock");
  const core = loadModule("bible.js").__bibleCore;
  const prev = core.clean({ plan: { id: "gospels", start: "2026-11-01", done: [0], i: "p1" }, tp: 50 });
  const next = core.clean(prev); next.plan.done = [0, 1];
  core.stampChanges(prev, next);
  assert.equal(next.tp, 50, "a tick leaves the plan's stamp alone");
  assert.ok(next.plan.dx && next.plan.dx[1] && next.plan.dx[1][0] === 1, "the tick itself is stamped");
  const stopped = core.clean(next); stopped.plan = null;
  core.stampChanges(next, stopped);
  assert.ok(stopped.tp > 50, "stopping the plan moves its stamp");
});

await test("R3-10 the old cache's owner comes from this project's own session key only", () => {
  const storage = sharedStorage();
  storage.setItem(LEGACY.storeKey, JSON.stringify({ [D1]: { pray: true } }));
  storage.setItem("sb-otherproject-auth-token", JSON.stringify({ user: { id: "bob" } }));
  const w = loadWindow(storage);
  w.DaySync.noteLegacyOwner(w.localStorage, "sb-hppgdbhadeqzmocqlybw-auth-token", false);
  assert.equal(JSON.parse(storage.getItem("mlg1:legacy-owner")).uid, null, "another project's session doesn't count");
});

await test("R3-11 reserved names are refused even as JSON own properties", () => {
  const w = loadWindow(sharedStorage());
  const out = w.DaySync._sanitize(JSON.parse('{"__proto__":{"evil":1},"constructor":1,"prototype":2,"a":{"__proto__":{"evil":2},"b":1}}'));
  eq(Object.keys(out), ["a"]); eq(Object.keys(out.a), ["b"]);
  assert.equal(out.evil, undefined); assert.equal(out.a.evil, undefined);
  const m = w.AppState._merges.bible(JSON.parse('{"read":{"__proto__":[1]},"marks":[{"book":"__proto__","chapter":1,"verse":1}]}'), {});
  eq(m.read, {}); eq(m.marks, []);
});

await test("R3-12 a 501st bookmark is declined, not made by dropping the oldest", () => {
  const core = loadModule("bible.js").__bibleCore;
  const marks = [];
  for (let i = 1; i <= 500; i++) marks.push({ book: "psalms", chapter: 1 + (i % 150), verse: 1 + Math.floor(i / 150), t: i });
  core.load({ marks });
  assert.equal(core.toggleMark("john", 3, 16), null, "declined");
  const st = core.state();
  assert.equal(st.marks.length, 500); assert.ok(!st.mx || !Object.keys(st.mx).length, "no deletion recorded");
});

await test("R3-13 flashcard counts: a legacy count is one shared baseline, not doubled by two devices", () => {
  const p1 = loadModule("deck.js", { local: { "daily-briefing-device-v1": "phone" } }).__deckCore;
  const l1 = loadModule("deck.js", { local: { "daily-briefing-device-v1": "laptop" } }).__deckCore;
  const legacy = { d: [50, 3, 4] };
  const a = p1.normalize(legacy), b = l1.normalize(legacy);
  assert.equal(p1.usedToday(p1.normalize(MERGE.srs(a, b)), 50), 3, "not doubled");
  p1.applyGrade(a, "n1", 3, 50, "new");
  assert.equal(p1.usedToday(p1.normalize(MERGE.srs(a, b)), 50), 4, "a device's own new word adds to it");
});

// ================================================================== single writer per device
const writerOf = (app) => app.w.Writer;
await testLocks("W1 a second tab opens read-only and can't write, even through the API", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const A = openApp(storage, srv, "u1"), B = openApp(storage, srv, "u1");
  await A.w.AppState.connect(null, "u1"); await B.w.AppState.connect(null, "u1");
  await tick(5);
  assert.equal(writerOf(A).isWriter(), true); assert.equal(writerOf(B).isWriter(), false);
  B.store[D3] = { shower: true }; B.cardio[D3] = {};
  assert.equal(B.sync.persist(D3), false, "refused");
  assert.equal(storage.getItem("mlg1:u1:d:" + D3), null, "nothing written");
  eq(B.store[D3] || {}, {}, "the refused change is taken back off the screen");
  assert.equal(B.w.AppState.set("srs", { v: 1, c: {} }), undefined);
  assert.equal(storage.getItem("mlg1:u1:state"), null);
  eq(await B.sync.pull(), { ok: false, error: "read-only", changed: [] });
  await A.edit(D3, (t) => { t.lift = true; });
  await tick(5);
  eq(B.store[D3], { lift: true }, "the read-only tab follows the writer");
});

await testLocks("W2 'Use here' with a responsive holder: it hands over, and the old tab is read-only", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const A = openApp(storage, srv, "u1"), B = openApp(storage, srv, "u1");
  await tick(5);
  await A.edit(D3, (t) => { t.pray = true; });
  assert.equal(await writerOf(B).takeOver(), true);
  await tick(5);
  assert.equal(writerOf(A).isWriter(), false); assert.equal(writerOf(B).isWriter(), true);
  eq(B.store[D3], { pray: true }, "the new writer reloaded what was stored");
  await B.edit(D3, (t) => { t.lift = true; });
  A.store[D3].journal = true;
  assert.equal(A.sync.persist(D3), false, "the old tab is refused");
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { pray: true, lift: true });
  await B.sync.flush();
  eq(srv.get("u1", D3).tasks, { pray: true, lift: true });
});

await testLocks("W3 'Use here' with a frozen holder: the lock is taken; the woken tab's write is refused by the fencing key", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const A = openApp(storage, srv, "u1"), B = openApp(storage, srv, "u1");
  await tick(5);
  await A.edit(D3, (t) => { t.pray = true; });
  storage.freeze(A.w);
  const t0 = Date.now();
  assert.equal(await writerOf(B).takeOver(), true);
  assert.ok(Date.now() - t0 >= 150, "waited for an answer first");
  storage.thaw(A.w, false);                       // A wakes before hearing anything...
  assert.equal(writerOf(A).isWriter(), true, "...and still believes it writes");
  A.store[D3].lift = true;
  assert.equal(A.sync.persist(D3), false, "the fencing key refuses it");
  assert.equal(writerOf(A).isWriter(), false, "and it goes read-only at once");
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { pray: true });
  await B.edit(D3, (t) => { t.shower = true; });
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { pray: true, shower: true });
});

await test("W4 an edit is stored before anything else happens: kill the tab at once, the next one has it and uploads it", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const A = openApp(storage, srv, "u1");
  await tick(5);
  A.store[D3] = { pray: true }; A.cardio[D3] = { run: true };
  A.sync.persist(D3);
  storage.kill(A.w);                              // crash, before any timer or promise of A runs
  const C = openApp(storage, srv, "u1");
  await tick(5);
  assert.equal(writerOf(C).isWriter(), true, "the crashed tab's lease was released");
  eq(C.store[D3], { pray: true }); eq(C.sync.dirtyDates(), [D3]);
  await C.sync.flush();
  eq(srv.get("u1", D3).tasks, { pray: true }); eq(srv.get("u1", D3).cardio, { run: true });
});

await test("W5 a read-only tab becomes the writer when the writer's tab is gone (shown again or focused)", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1"), B = openApp(storage, null, "u1");
  await tick(5);
  storage.kill(A.w);
  B.w.__fire("focus", {});
  await tick(5);
  assert.equal(writerOf(B).isWriter(), true);
  await B.edit(D3, (t) => { t.pray = true; });
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { pray: true });
});

await test("W6 leaving the page releases the lease; coming back takes it again only if it is free", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1");
  await tick(5);
  A.w.__fire("pagehide", { persisted: true });
  await tick(5);
  const B = openApp(storage, null, "u1");
  await tick(5);
  assert.equal(writerOf(B).isWriter(), true, "the lease was free while A was away");
  A.w.__fire("pageshow", { persisted: true });
  await tick(5);
  assert.equal(writerOf(A).isWriter(), false, "back, but read-only");
});

await testLocks("W7 switching account or signing out while writing: the old account's work stops and its lease is free", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D3, { pray: true });
  const A = openApp(storage, srv, "u1"), B = openApp(storage, srv, "u1");
  await A.sync.pull();
  await A.edit(D3, (t) => { t.lift = true; });
  srv.hold = (kind) => kind === "update";         // A's upload is in flight...
  const p = A.sync.flush();
  await tick(5);
  A.sync.attach(srv.client, "bob"); A.w.AppState.connect(srv.client, "bob");   // ...when A switches account
  srv.hold = null; srv.release();
  assert.equal(await p, false, "the old account's flush gives up");
  await tick(5);
  B.w.__fire("focus", {});
  await tick(5);
  assert.equal(writerOf(B).isWriter(), true, "u1's lease went to the other tab");
  await B.sync.flush();
  eq(srv.get("u1", D3).tasks, { pray: true, lift: true }, "and the queued change still went up");
  await A.edit(D2, (t) => { t.shower = true; });
  assert.ok(storage.getItem("mlg1:bob:d:" + D2), "A writes for bob");
  A.sync.attach(null, null); A.w.AppState.connect(null, null);              // signs out
  A.store[D2] = { lift: true }; A.cardio[D2] = {};
  assert.equal(A.sync.persist(D2), false);
});

await test("W8 without Web Locks: the last tab to claim writes, the other goes read-only; 'Use here' moves it back", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1", { winOpts: { noLocks: true } });
  await tick(5);
  const B = openApp(storage, null, "u1", { winOpts: { noLocks: true } });
  await tick(5);
  assert.equal(writerOf(B).isWriter(), true); assert.equal(writerOf(A).isWriter(), false);
  A.store[D3] = { pray: true }; A.cardio[D3] = {};
  assert.equal(A.sync.persist(D3), false);
  await B.edit(D3, (t) => { t.lift = true; });
  assert.equal(await writerOf(A).takeOver(), true);
  await tick(5);
  assert.equal(writerOf(B).isWriter(), false);
  await A.edit(D3, (t) => { t.shower = true; });
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { lift: true, shower: true });
});

await test("W9 a stalled request times out, frees the upload and is retried", async () => {
  const srv = fakeServer();
  const app = openApp(sharedStorage(), srv, "u1", { winOpts: { timeout: 60 } });
  await app.edit(D3, (t) => { t.pray = true; });
  srv.hold = () => true;                          // nothing ever answers
  const t0 = Date.now();
  assert.equal(await app.sync.flush(), false);
  assert.ok(Date.now() - t0 < 1000, "gave up after the timeout");
  srv.hold = null;
  assert.equal(await app.sync.flush(), true, "not wedged: the next flush runs");
  eq(srv.get("u1", D3).tasks, { pray: true });
});

await test("W10 a row whose updated_at is null is matched with is(null)", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true });
  srv.get("u1", D3).updated_at = null;
  const app = openApp(sharedStorage(), srv, "u1");
  await app.sync.pull();
  await app.edit(D3, (t) => { t.lift = true; });
  assert.equal(await app.sync.flush(), true);
  eq(srv.get("u1", D3).tasks, { pray: true, lift: true });
  assert.ok(srv.calls.some((c) => c[0] === "update" && /is:updated_at/.test(c[1])));
});

await testLocks("W11 'Use here' mid-upload: the old writer's request is cancelled; the new writer has both stores and uploads them", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const A = openApp(storage, srv, "u1"), B = openApp(storage, srv, "u1");
  await A.w.AppState.connect(srv.client, "u1"); await B.w.AppState.connect(srv.client, "u1");
  await A.edit(D3, (t) => { t.pray = true; });
  A.w.AppState.set("srs", { v: 1, c: { w: [1, 1, 0, 0, 5] } });
  srv.hold = (kind) => kind === "select";         // A's upload is waiting on the server...
  const p = A.sync.flush();
  await tick(5);
  assert.equal(await writerOf(B).takeOver(), true);   // ...when B takes over
  assert.equal(await p, false, "the old writer's upload was cancelled");
  srv.hold = null; srv.release();
  assert.equal(A.w.AppState.set("srs", { v: 1, c: {} }), undefined, "the old writer's AppState refuses too");
  eq(B.w.AppState.get("srs").c.w, [1, 1, 0, 0, 5]); eq(B.store[D3], { pray: true });
  assert.equal(await B.sync.flush(), true); assert.equal(await B.w.AppState.flush(), true);
  eq(srv.get("u1", D3).tasks, { pray: true });
  eq(srv.get("u1", "1970-01-01").tasks._state.srs.v.c.w, [1, 1, 0, 0, 5]);
});

// ================================================================== round 5 (review of the single-writer rebuild)
await test("R5-1 an undo is never reversed by an update the network held up: the new writer advances the row first", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D3, { pray: false });
  const A = openApp(storage, srv, "u1"), B = openApp(storage, srv, "u1");
  await A.sync.pull();
  await A.edit(D3, (t) => { t.pray = true; });
  srv.holdExec = (kind) => kind === "update";     // A's update is held up on the way, before the server runs it
  A.sync.flush();
  await tick(10);
  srv.holdExec = null;
  await A.edit(D3, (t) => { t.pray = false; });   // the undo...
  assert.equal(await writerOf(B).takeOver(), true);   // ...then "Use here" in another tab
  assert.equal(await B.sync.flush(), true);
  srv.releaseExec();                               // the held-up update reaches the server only now
  await tick(10);
  eq(srv.get("u1", D3).tasks, { pray: false }, "the late update lost its compare-and-swap");
  await B.sync.pull();
  eq(B.store[D3], { pray: false }); eq(B.sync.dirtyDates(), []);
});

await testLocks("R5-2 a takeover whose fencing key can't be stored is refused: never two writers", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1"), B = openApp(storage, null, "u1");
  await tick(5);
  await A.edit(D3, (t) => { t.pray = true; });
  storage.freeze(A.w);                             // A can't answer, so B takes the lock by force...
  const p = writerOf(B).takeOver();
  await tick(100);
  storage.fullAll = true;                          // ...and storage refuses B's fencing key
  assert.equal(await p, false, "B does not become the writer");
  storage.fullAll = false;
  storage.thaw(A.w, false);
  assert.equal(writerOf(B).isWriter(), false);
  assert.equal(writerOf(B).blocked(), true, "B reports a storage problem, not another tab");
  B.store[D3].lift = true;
  assert.equal(B.sync.persist(D3), false, "B's write is refused");
  await tick(0);                                   // a lock is released asynchronously
  assert.equal(storage.queues.get("mlg1:u1:writer").holder, null, "B released the lock");
  A.store[D3].shower = true;
  assert.equal(A.sync.persist(D3), true, "A is still the one writer");
  eq(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t, { pray: true, shower: true });
});

await test("R5-2 a tab whose claim storage refused claims again once storage works, at the next write attempt", async () => {
  const storage = sharedStorage();
  storage.fullAll = true;                          // storage refuses everything from the start
  const A = openApp(storage, null, "u1");
  await tick(5);
  assert.equal(writerOf(A).isWriter(), false); assert.equal(writerOf(A).blocked(), true);
  storage.fullAll = false;                         // space again
  A.store[D3] = { pray: true }; A.cardio[D3] = {};
  // This attempt starts a new claim. With Web Locks that completes a moment later, so the attempt itself is
  // refused (and put back on screen); without them the claim is immediate and the attempt is stored.
  assert.equal(A.sync.persist(D3), !!process.env.NO_LOCKS);
  await tick(5);
  assert.equal(writerOf(A).isWriter(), true); assert.equal(writerOf(A).blocked(), false);
  await A.edit(D3, (t) => { t.lift = true; });
  assert.equal(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t.lift, true);
});

await testLocks("R5-3 a claim still pending when the page is hidden is dropped: a late grant is handed back", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1");
  A.w.__fire("pagehide", { persisted: true });      // before the (asynchronous) grant
  await tick(5);
  assert.equal(writerOf(A).isWriter(), false);
  assert.equal(storage.queues.get("mlg1:u1:writer").holder, null, "the late grant was handed back");
  A.store[D3] = { pray: true }; A.cardio[D3] = {};
  assert.equal(A.sync.persist(D3), false, "a background edit is refused");
  A.w.__fire("pageshow", { persisted: true }); await tick(5);
  assert.equal(writerOf(A).isWriter(), true, "back on screen, it writes again");
});

await testLocks("R5-3 'Use here' overlapping a focus claim ends with exactly one writer, holding the lock", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1"), B = openApp(storage, null, "u1");
  await tick(5);
  // B gets focus just after A has handed over, before B hears that it has.
  const ch = storage.channels.find((c) => c.win === A.w), post = ch.postMessage.bind(ch);
  ch.postMessage = (d) => { if (d.type === "released") setTimeout(() => B.w.__fire("focus", {}), 0); post(d); };
  assert.equal(await writerOf(B).takeOver(), true);
  await tick(20);
  assert.equal(writerOf(B).isWriter(), true); assert.equal(writerOf(A).isWriter(), false);
  const q = storage.queues.get("mlg1:u1:writer");
  assert.ok(q.holder && q.holder.win === B.w, "B holds the lock");
});

await testLocks("R5-3 a single visible tab always ends up the writer: hidden and shown, back/forward cache, sign-out and in, an abandoned 'Use here', the writer closing", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1"), doc = A.w.document;
  const lone = async (what) => {
    for (let i = 0; i < 30 && !writerOf(A).isWriter(); i++) await tick(10);
    assert.equal(writerOf(A).isWriter(), true, what);
  };
  await lone("start");
  doc.visibilityState = "hidden"; A.w.__fireDoc("visibilitychange"); await tick(10);
  doc.visibilityState = "visible"; A.w.__fireDoc("visibilitychange");
  await lone("hidden, then shown");
  A.w.__fire("pagehide", { persisted: true }); doc.visibilityState = "hidden"; await tick(10);
  assert.equal(writerOf(A).isWriter(), false, "away: the lease is released");
  doc.visibilityState = "visible"; A.w.__fire("pageshow", { persisted: true });
  await lone("restored from the back/forward cache");
  A.sync.attach(null, null); A.w.AppState.connect(null, null);
  A.sync.attach(null, "u1"); A.w.AppState.connect(null, "u1");
  await lone("signed out and in again");
  const B = openApp(storage, null, "u1"); await tick(10);
  assert.equal(await writerOf(B).takeOver(), true);
  const p = writerOf(A).takeOver();
  doc.visibilityState = "hidden"; A.w.__fireDoc("visibilitychange");      // "Use here" abandoned midway
  assert.equal(await p, false);
  storage.kill(B.w);
  doc.visibilityState = "visible"; A.w.__fireDoc("visibilitychange");
  await lone("after an abandoned 'Use here' and the other tab closing");
  const C = openApp(storage, null, "u1"); await tick(10);
  assert.equal(await writerOf(C).takeOver(), true); await tick(10);
  assert.equal(writerOf(A).isWriter(), false);
  storage.kill(C.w);                                 // no event reaches A: it was waiting for the lease
  await lone("the writer tab closed while this one was on screen");
});

await test("R5-4 a day edit the device refused to store survives a pull, and the warning stays until it is stored", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D3, { pray: true });
  const app = openApp(storage, srv, "u1");
  await app.sync.pull();
  storage.fullAll = true;
  await app.edit(D3, (t) => { t.lift = true; });   // refused by the device
  assert.equal(app.sync.status().unsaved, 1);
  const row = srv.get("u1", D3); row.tasks = { pray: true, shower: true }; row.updated_at = srv.nextStamp();   // another device
  await app.sync.pull();                           // still full
  assert.equal(app.store[D3].lift, true, "kept on screen"); assert.equal(app.sync.status().unsaved, 1, "warning stays");
  storage.fullAll = false;
  await app.sync.pull();                           // space again
  assert.equal(app.store[D3].lift, true, "still there");
  assert.equal(app.sync.status().unsaved, 0, "warning cleared once stored");
  assert.equal(JSON.parse(storage.getItem("mlg1:u1:d:" + D3)).t.lift, true);
  await app.sync.pull();
  eq(srv.get("u1", D3).tasks, { pray: true, shower: true, lift: true });
  eq(app.store[D3], { pray: true, shower: true, lift: true });
});

await test("R5-4 an AppState value the device refused to store survives taking the lease again, and saveNow keeps the warning until stored", async () => {
  const storage = sharedStorage();
  const w = loadWindow(storage), S = w.AppState;
  await S.connect(null, "u1");
  S.set("probe", 1);
  storage.fullAll = true;
  S.set("probe", 2);                               // refused by the device
  assert.equal(S.isSaved(), false);
  w.__fire("pagehide", { persisted: true }); await tick(5);
  w.__fire("pageshow", { persisted: true }); await tick(5);   // the lease again, storage still full
  assert.equal(S.get("probe"), 2, "kept"); assert.equal(S.isSaved(), false);
  S.saveNow();
  assert.equal(S.isSaved(), false, "saveNow doesn't clear the warning while it can't store");
  storage.fullAll = false;
  w.__fire("pagehide", { persisted: true }); await tick(5);
  w.__fire("pageshow", { persisted: true }); await tick(5);
  assert.equal(S.get("probe"), 2); assert.equal(S.isSaved(), true);
  assert.equal(JSON.parse(storage.getItem("mlg1:u1:state")).entries.probe.v, 2);
});

await testLocks("R5-7 Writer.setItem writes only while this tab holds the lease and the fencing key", async () => {
  const storage = sharedStorage();
  const A = openApp(storage, null, "u1"), B = openApp(storage, null, "u1");
  await tick(5);
  assert.equal(A.w.Writer.setItem("x", "1"), true);
  assert.equal(B.w.Writer.setItem("x", "2"), false);
  storage.freeze(A.w);
  assert.equal(await writerOf(B).takeOver(), true);
  storage.thaw(A.w, false);
  assert.equal(writerOf(A).isWriter(), true, "A hasn't heard yet");
  assert.equal(A.w.Writer.setItem("x", "3"), false, "the fencing key refuses it");
  assert.equal(storage.getItem("x"), "1");
});

// ================================================================== the editable daily list ("habits" and tasks._plan)
await test("H1 habits: per item the newer change wins, and the merge is the same whichever side is local", () => {
  const m = MERGE.habits;
  const a = { items: { "c-walk1": { label: "Walk", emoji: "🚶", days: [1, 2], order: 15, t: 100 }, shower: { hidden: true, t: 50 } } };
  const b = { items: { "c-walk1": { label: "Long walk", emoji: "🚶", days: [0, 6], order: 15, t: 200 }, shower: { hidden: false, t: 40 }, "c-read22": { label: "Read", t: 10 } } };
  const r = m(a, b);
  eq(r.items["c-walk1"].label, "Long walk"); eq(r.items["c-walk1"].days, [0, 6]);
  eq(r.items.shower.hidden, true, "the newer hide wins over an older show");
  eq(Object.keys(r.items), ["c-read22", "c-walk1", "shower"], "an item only one side has is kept");
  eq(m(b, a), r, "commutative");
});

await test("H2 habits: a deletion beats an older edit and loses to a newer one; the tombstone keeps its name", () => {
  const m = MERGE.habits;
  const del = { items: { "c-walk1": { label: "Walk", emoji: "🚶", del: true, t: 300 } } };
  const olderEdit = { items: { "c-walk1": { label: "Walk far", emoji: "🚶", t: 250 } } };
  const newerEdit = { items: { "c-walk1": { label: "Walk again", emoji: "🚶", t: 350 } } };
  const r1 = m(del, olderEdit).items["c-walk1"];
  eq(r1.del, true); eq(r1.label, "Walk", "the tombstone still names it");
  eq(m(olderEdit, del), m(del, olderEdit));
  const r2 = m(del, newerEdit).items["c-walk1"];
  eq(r2.del, undefined); eq(r2.label, "Walk again");
  eq(m(newerEdit, del), m(del, newerEdit));
});

await test("H3 habits: equal stamps converge on the same item on both devices", () => {
  const m = MERGE.habits;
  const a = { items: { "c-walk1": { label: "Walk", order: 1, t: 500 }, pray: { label: "Morning prayer", t: 70 } } };
  const b = { items: { "c-walk1": { label: "Stroll", order: 2, t: 500 }, pray: { hidden: true, t: 70 } } };
  const ab = m(a, b), ba = m(b, a);
  eq(ab, ba, "both orders give the same result");
  eq(m(ab, a), ab); eq(m(b, ab), ab, "merging again changes nothing");
});

await test("H4 habits: invalid ids, labels, emoji, days and numbers are dropped", () => {
  const m = MERGE.habits;
  const bad = { items: {
    "c-ok12": { label: "  Stretch hips  ", emoji: "🧘", days: [1, 1, 3, 7, -1, 2.5, "4", 0], order: Infinity, hidden: "yes", del: 1, t: "9" },
    "c-UPPER": { label: "Bad id", t: 1 }, "c-ab": { label: "Too short", t: 1 }, "x-abcd": { label: "Wrong prefix", t: 1 },
    "<img src=x>": { label: "Bad", t: 1 },
    "c-nolabel": { emoji: "✅", t: 1 }, "c-blank1": { label: "   ", t: 1 }, "c-num1": { label: 42, t: 1 },
    "c-long1": { label: "x".repeat(80), emoji: "🙂".repeat(20), t: 1 },
    "make-bed": { del: true, days: "every", t: 2 },
    "c-arr1": ["not", "an", "object"]
  } };
  const r = m(bad, {});
  eq(Object.keys(r.items).sort(), ["c-long1", "c-ok12", "make-bed"]);
  eq(r.items["c-ok12"], { label: "Stretch hips", emoji: "🧘", days: [0, 1, 3], t: 0 });
  eq(r.items["c-long1"].label.length, 60); eq(r.items["c-long1"].emoji, undefined, "an over-long emoji is dropped");
  eq(r.items["make-bed"], { t: 2 }, "a built-in can't be deleted, and bad days fall back to every day");
});

await test("H5 habits: reserved keys are refused at every level", () => {
  const w = loadWindow(sharedStorage());
  const evil = JSON.parse('{"items":{"__proto__":{"label":"x","t":9},"constructor":{"label":"y","t":9},"prototype":{"label":"z","t":9},"c-good1":{"label":"Good","t":5,"__proto__":{"polluted":1}}}}');
  const r = w.AppState._merges.habits(evil, JSON.parse('{"__proto__":{"items":{"c-evil1":{"label":"E","t":1}}}}'));
  eq(Object.keys(r.items), ["c-good1"]);
  assert.equal(r.items["c-good1"].polluted, undefined);
  assert.equal(({}).polluted, undefined); assert.equal(({}).label, undefined);
  eq(w.AppState.cleanHabits(null), { items: {} }); eq(w.AppState.cleanHabits({ items: [1, 2] }), { items: {} });
});

await test("H6 habits: two devices editing the list at once both keep their changes through the server", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState;
  await a.connect(srv.client, "u1");
  a.set("habits", { items: { "c-walk1": { label: "Walk", days: [1, 3, 5], order: 15, t: 100 } } }); await a.flush();
  await b.connect(srv.client, "u1");
  srv.offline = true;
  b.set("habits", { items: Object.assign(b.get("habits").items, { shower: { hidden: true, t: 300 } }) });   // phone, offline
  srv.offline = false;
  a.set("habits", { items: Object.assign(a.get("habits").items, { "c-walk1": { label: "Evening walk", days: [1, 3, 5], order: 15, t: 200 } }) });
  await a.flush();
  await b.sync(); await a.sync();
  for (const S of [a, b]) {
    const v = S.get("habits");
    eq(v.items["c-walk1"].label, "Evening walk", "the laptop's rename survived");
    eq(v.items.shower.hidden, true, "the phone's hide survived");
  }
});

await test("H7 _plan merges entry by entry when two devices save the same day (entries are rev * 2 + on)", async () => {
  const srv = fakeServer();
  srv.put("u1", D3, { pray: true, _plan: { pray: 1, shower: 1 } });   // plain 1: on, built-in definition (rev 0)
  const laptop = openApp(sharedStorage(), srv, "u1"), phone = openApp(sharedStorage(), srv, "u1");
  await laptop.sync.pull(); await phone.sync.pull();
  srv.offline = true;
  await phone.edit(D3, (t) => { t["c-walk1"] = true; t._plan["c-walk1"] = 1; });   // added a task on the phone, offline
  srv.offline = false;
  await laptop.edit(D3, (t) => { t._plan.shower = 500 * 2; t._plan["c-yoga1"] = 1; });  // hid Shower (its item t = 500), added another
  await laptop.sync.flush();
  await phone.sync.pull(); await laptop.sync.pull();
  const row = srv.get("u1", D3);
  eq(row.tasks._plan, { pray: 1, shower: 1000, "c-walk1": 1, "c-yoga1": 1 });
  eq(row.tasks["c-walk1"], true);
  eq(phone.store[D3], row.tasks); eq(laptop.store[D3], row.tasks);
});

// The page's own rules for the list and the day's _plan (AppState.habits, used by index.html as is).
const HB = loadWindow(sharedStorage()).AppState.habits;
const D4 = "2026-12-04";
const itemsOf = (S) => HB.clean(S.get("habits")).items;
// What index.html does when the list or today's day changes elsewhere (reconcileToday), minus the writer check.
const reconcile = (dev, day) => { if (HB.reconcileDay(itemsOf(dev.S), day, dev.store[day], dev.cardio[day])) dev.sync.persist(day); };
const reconcile2 = reconcile;
// A device with both stores on one page, as index.html has them.
async function device(srv) {
  const app = openApp(sharedStorage(), srv, "u1");
  app.S = app.w.AppState;
  await app.S.connect(srv.client, "u1");
  await app.sync.pull();
  return app;
}

await test("H8 a day with nothing on its list stays a zero-task day through first save, upload, reload and rollover", async () => {
  const srv = fakeServer();
  srv.put("u1", D2, { pray: true, shower: true });                  // a day from before the list was editable
  const a = await device(srv);
  const hidden = {};
  HB.HABIT_IDS.forEach((id) => { hidden[id] = { hidden: true }; });
  a.S.set("habits", { items: HB.edit({}, hidden, 1000) });
  // First save of the day (a lesson), as persistDay does it: the _plan goes in with the save.
  await a.edit(D3, (t) => { t._learn = { "fr/l1": { s: 1, t: 1, m: [], at: 1 } }; t._plan = HB.planMap(itemsOf(a.S), D3, t._plan); });
  const plan = a.store[D3]._plan;
  eq(Object.keys(plan).length, 14, "every habit is listed"); assert.ok(Object.values(plan).every((v) => v > 0 && v % 2 === 0), "all off, each with its definition's rev");
  await a.sync.flush(); await a.S.flush();
  eq(srv.get("u1", D3).tasks._plan, plan, "uploaded field by field, not lost as an empty map");
  const b = await device(srv);                                       // another device, from the server
  eq(b.store[D3]._plan, plan);
  const reloaded = reopen(a, sharedStorage(), srv, "u1"); await reloaded.sync.pull();
  eq(HB.planFor(itemsOf(b.S), D3, D3, b.store[D3]), [], "today: nothing on the list");
  eq(HB.planFor({}, D3, D4, reloaded.store[D3]), [], "after midnight, even with the list back to its defaults: still nothing");
  eq(HB.planFor({}, D2, D4, b.store[D2]), HB.HABIT_IDS, "a legacy day without _plan counts the 14 built-ins");
  eq(HB.planFor({}, D2, D4, { pray: true, _plan: {} }), [], "an explicit empty _plan counts nothing");
});

for (const order of ["list first", "day first"]) {
  await test("H9 a list edit made where today has no saved day reaches today's _plan, " + order, async () => {
    const srv = fakeServer();
    const a = await device(srv), b = await device(srv);
    await a.edit(D3, (t) => { t.pray = true; t._plan = HB.planMap(itemsOf(a.S), D3, t._plan); });   // A saved today, 14 on the list
    await a.sync.flush();
    eq(srv.get("u1", D3).tasks._plan.shower % 2, 1);
    // B has no record of today and hides Shower: only the list changes there.
    b.S.set("habits", { items: HB.edit(itemsOf(b.S), { shower: { hidden: true } }, Date.now()) });
    assert.equal(b.store[D3], undefined);
    if (order === "list first") {
      await b.S.flush(); await a.S.sync(); reconcile(a, D3); await a.sync.flush();   // A hears the list, then B the day
      await b.sync.pull(); reconcile(b, D3); await b.sync.flush();
    } else {
      await b.sync.pull(); reconcile(b, D3); await b.sync.flush();                   // B hears the day first
      await a.sync.pull(); reconcile(a, D3); await a.sync.flush();                   // A, list still stale, may answer back
      await b.S.flush(); await a.S.sync(); reconcile(a, D3); await a.sync.flush();
      await b.sync.pull(); reconcile(b, D3); await b.sync.flush();
    }
    await a.sync.pull(); await b.sync.pull();
    for (const dev of [a, b]) {
      eq(dev.store[D3]._plan.shower % 2, 0, "Shower is off today's saved list");
      eq(HB.planFor(itemsOf(dev.S), D3, D4, dev.store[D3]).length, 13, "after midnight History counts 13");
      assert.equal(HB.reconcileDay(itemsOf(dev.S), D3, JSON.parse(JSON.stringify(dev.store[D3]))), false, "settled: nothing more to write");
    }
    eq(srv.get("u1", D3).tasks._plan.shower % 2, 0);
    eq(srv.get("u1", D3).tasks.pray, true);
  });
}

await test("H10 at the limit, three devices' copies merge to the same list in every order, keeping tombstones and live tasks", () => {
  const m = HB.merge, base = {};
  for (let i = 0; i < HB.LIMIT - 20; i++) base["c-b" + String(i).padStart(4, "0")] = { label: "B" + i, t: 10 };
  const a = { items: Object.assign({}, base, { "c-gone1": { label: "Gone", del: true, t: 50 } }) };       // deleted here
  const b = { items: Object.assign({}, base, { "c-gone1": { label: "Gone", t: 5 } }) };                    // a stale copy
  const c = { items: Object.assign({}, base) };
  for (let i = 0; i < 25; i++) c.items["c-c" + String(i).padStart(4, "0")] = { label: "C" + i, t: 20 };   // over the limit together
  const copies = { a, b, c }, results = new Set();
  for (const [x, y, z] of [["a", "b", "c"], ["a", "c", "b"], ["b", "a", "c"], ["b", "c", "a"], ["c", "a", "b"], ["c", "b", "a"]]) {
    results.add(JSON.stringify(m(m(copies[x], copies[y]), copies[z])));
    results.add(JSON.stringify(m(copies[x], m(copies[y], copies[z]))));
  }
  eq(results.size, 1, "every order and grouping gives the same list");
  const r = JSON.parse([...results][0]);
  eq(r.items["c-gone1"].del, true, "the deletion is never undone by the stale copy");
  eq(Object.keys(r.items).length, HB.LIMIT - 20 + 1 + 25, "nothing accepted is dropped");
  eq(m(r, r), r, "idempotent");
  assert.equal(HB.canAdd(r.items), false, "the app refuses to add more"); assert.equal(HB.canAdd(base), true);
  // The hard bound against hostile data keeps the built-ins and the lowest ids, whatever the order.
  const x = { items: { shower: { hidden: true, t: 1 } } }, y = { items: {} };
  for (let i = 0; i < 700; i++) { x.items["c-x" + String(i).padStart(4, "0")] = { label: "x", t: 1 }; y.items["c-y" + String(i).padStart(4, "0")] = { label: "y", t: 1 }; }
  const xy = m(x, y);
  eq(Object.keys(xy.items).length, HB.HARD); assert.ok(xy.items.shower);
  eq(m(y, x), xy); eq(m(m(x, y), y), xy); eq(m(x, m(y, x)), xy);
});

await test("H11 one move is exactly one place, even among tasks two devices appended at the same order", () => {
  let items = { "c-aaaa": { label: "A", order: 14, t: 1 }, "c-bbbb": { label: "B", order: 14, t: 1 }, "c-cccc": { label: "C", order: 15, t: 1 } };
  const ids = () => HB.list(items).map((h) => h.id).slice(14);
  eq(ids(), ["c-aaaa", "c-bbbb", "c-cccc"]);
  const step = (id, dir) => {
    const list = HB.list(items), i = list.findIndex((h) => h.id === id), p = HB.move(list, i, dir);
    items = HB.edit(items, p, 1000);
    return Object.keys(p).sort();
  };
  const stamped = step("c-cccc", -1);
  eq(ids(), ["c-aaaa", "c-cccc", "c-bbbb"], "one place up, not two");
  eq(stamped, ["c-bbbb", "c-cccc"], "only the tied neighbour and the moved task change");
  step("c-cccc", -1); eq(ids(), ["c-cccc", "c-aaaa", "c-bbbb"]);
  step("c-aaaa", 1); eq(ids(), ["c-cccc", "c-bbbb", "c-aaaa"]);
  eq(HB.list(items).slice(0, 14).map((h) => h.id), HB.HABIT_IDS, "the built-ins stay put");
  // A task moved above a built-in sorts above it (the Checklist tile renders from this one list).
  items = { "c-dddd": { label: "D", order: 20, t: 1 } };
  for (let k = 0; k < 13; k++) step("c-dddd", -1);
  eq(HB.list(items).map((h) => h.id).slice(0, 3), ["make-bed", "c-dddd", "shower"]);
  assert.equal(HB.move(HB.list(items), 0, -1), null, "the first can't move up");
});

await test("H12 edits stamp only what they change, past the previous stamp even on a slow clock", () => {
  const items = { "c-walk1": { label: "Walk", t: 5000 }, shower: { hidden: true, t: 7 } };
  const next = HB.edit(items, { "c-walk1": { label: "Run", hidden: false } }, 1000);   // clock behind the stamp
  eq(next["c-walk1"], { label: "Run", t: 5001 }); eq(next.shower, items.shower); eq(items["c-walk1"].label, "Walk", "input untouched");
  eq(HB.edit(items, { "<bad>": { label: "x" } }, 1), items, "invalid ids are ignored");
});

await test("H13 today's _plan: first save lists everything, later saves keep what was on it, unknown ids keep their value", () => {
  const items = { shower: { hidden: true, t: 2 }, "c-walk1": { label: "Walk", t: 3 }, "c-old1": { label: "Old", del: true, t: 4 } };
  const first = HB.planMap(items, D3, undefined);
  eq(first.shower, 2 * 2 + 0); eq(first.pray, 1); eq(first["c-walk1"], 3 * 2 + 1); eq(first["c-old1"], 4 * 2 + 0); eq(Object.keys(first).length, 16);
  // A device with an older list (no Shower item, no c-old1) never undoes the entries from newer definitions.
  const later = HB.planMap({ "c-walk1": { label: "Walk", t: 3 } }, D3, Object.assign({}, first, { "c-other9": 1 }));
  eq(later.shower, 4, "the hide (rev 2) beats the built-in default (rev 0)"); eq(later["c-old1"], 8, "unknown here: unchanged"); eq(later["c-other9"], 1);
  // A newer definition there replaces the entry.
  eq(HB.planMap({ shower: { t: 9 } }, D3, first).shower, 9 * 2 + 1, "shown again by a newer edit");
  const day = { pray: true, _plan: first };
  assert.equal(HB.reconcileDay(items, D3, day), false, "already in line");
  assert.equal(HB.reconcileDay(items, D3, {}), false, "nothing saved today: left for the first save");
  const wd = new Date(D3 + "T00:00:00").getDay();
  const offToday = { "c-walk1": { label: "Walk", days: [(wd + 1) % 7], t: 3 } };
  eq(HB.planFor(offToday, D3, D3, null).includes("c-walk1"), false, "not one of today's days");
  eq(HB.planMap(offToday, D3, undefined)["c-walk1"], 3 * 2);
  eq(HB.planFor({}, D3, D4, { _plan: { pray: 1, shower: 0, book: 7, lift: 8, "c-x1234": 3, bad: 5, journal: -1, poem: 1.5 } }), ["pray", "book", "c-x1234"],
    "a past day counts entries whose low bit is 1; plain 1 and 0 are on and off; invalid entries count for nothing");
});

for (const first of ["phone", "laptop"]) {
  await test("H14 a late offline upload of an older plan never undoes a newer one (" + first + " uploads first)", async () => {
    const srv = fakeServer();
    const phone = await device(srv), laptop = await device(srv);
    srv.offline = true;
    // The phone, offline, ticks Book: its first save of today queues the whole plan, Shower on (rev 0).
    await phone.edit(D3, (t) => { t.book = true; t._plan = HB.planMap(itemsOf(phone.S), D3, t._plan); });
    eq(phone.store[D3]._plan.shower, 1);
    // The laptop hides Shower and saves a 13-task day.
    laptop.S.set("habits", { items: HB.edit(itemsOf(laptop.S), { shower: { hidden: true } }, Date.now()) });
    await laptop.edit(D3, (t) => { t.pray = true; t._plan = HB.planMap(itemsOf(laptop.S), D3, t._plan); });
    const newer = laptop.store[D3]._plan.shower;
    assert.ok(newer > 1 && newer % 2 === 0);
    srv.offline = false;
    // After midnight (D3 is now yesterday: nothing reconciles it) the phone reconnects: the list, then its queued day.
    if (first === "laptop") {
      await laptop.S.flush(); await laptop.sync.flush();
      await phone.S.sync(); await phone.sync.flush();
    } else {
      await phone.sync.flush();
      await laptop.S.flush(); await laptop.sync.flush();
      await phone.S.sync();
    }
    await phone.sync.pull(); await laptop.sync.pull();
    const row = srv.get("u1", D3).tasks;
    eq(row._plan.shower, newer, "the newer definition's entry stays");
    eq(row.book, true); eq(row.pray, true);
    for (const dev of [phone, laptop]) {
      eq(dev.store[D3], row, "both devices hold the server's day");
      eq(HB.planFor(itemsOf(dev.S), D3, D4, dev.store[D3]).length, 13, "History counts 13");
      eq(dev.sync.dirtyDates(), [], "nothing left queued");
    }
  });
}

await test("H15 a day with only cardio saved counts as saved: a list edit gives it a plan", async () => {
  const srv = fakeServer();
  const a = await device(srv);
  await a.edit(D3, (t, c) => { c.hike = true; });                        // tasks stays {}
  eq(a.store[D3], {});
  a.S.set("habits", { items: HB.edit(itemsOf(a.S), { shower: { hidden: true } }, Date.now()) });
  assert.equal(HB.daySaved(a.store[D3], a.cardio[D3]), true);
  reconcile2(a, D3);
  await a.sync.flush();
  eq(srv.get("u1", D3).tasks._plan.shower % 2, 0);
  eq(HB.planFor(itemsOf(a.S), D3, D4, srv.get("u1", D3).tasks).length, 13, "after midnight: 13, not the 14 built-ins");
  assert.equal(HB.daySaved({}, {}), false); assert.equal(HB.reconcileDay({}, D3, {}, {}), false, "an untouched day stays empty");
});

await test("H16 the 200-item limit: only an id that already is an item may be saved past it", () => {
  const items = {};
  for (let i = 0; i < HB.LIMIT - 1; i++) items["c-n" + String(i).padStart(4, "0")] = { label: "N", t: 1 };
  assert.equal(HB.canAdd(items, "c-draft01"), true, "item 200 may be added");
  items["c-other01"] = { label: "Filled elsewhere", t: 2 };              // another device filled slot 200
  assert.equal(HB.canAdd(items, "c-draft01"), false, "a kept draft id that never became an item is refused");
  assert.equal(HB.canAdd(items, "c-n0001"), true, "an existing item may still be saved");
  assert.equal(HB.canAdd(items), false);
});

await test("H17 a move with orders at the edge of precision still moves exactly one place", () => {
  const big = 9007199254740992;
  // The full list as the page has it: the 14 built-ins, then three tasks tied at an order too large to step from.
  const list = HB.list({}).concat(["c-aaaa", "c-bbbb", "c-cccc"].map((id) => ({ id, builtin: false, idx: 14, order: big, days: null, hidden: false })));
  const p = HB.move(list, 15, 1);
  assert.ok(p && Object.values(p).every((x) => isFinite(x.order) && Math.abs(x.order) <= 1e9), "renumbered within range");
  let items = {};
  list.forEach((h) => { items[h.id] = { label: h.id, order: big, t: 1 }; });
  eq(HB.clean({ items }).items["c-aaaa"].order, undefined, "absurd orders are dropped by validation");
  items = HB.edit({}, p, 10);
  ["c-aaaa", "c-bbbb", "c-cccc"].forEach((id) => { items[id].label = id; });
  eq(HB.list(items).map((h) => h.id).slice(-3), ["c-aaaa", "c-cccc", "c-bbbb"], "the middle one moved down one place");
  const edge = [{ id: "c-zzzz", order: 1e9 }, { id: "c-yyyy", order: 1e9 }].map((h) => Object.assign({ builtin: false, idx: 14, days: null, hidden: false }, h));
  const q = HB.move(edge, 0, 1);
  assert.ok(Object.values(q).every((x) => Math.abs(x.order) <= 1e9));
});

// Shower's entry 400 = rev 200, off (the newer definition); 201 = rev 100, on (a stale copy).
const planRow = (shower) => ({ pray: true, _plan: { pray: 1, shower } });
const stored = (storage, uid, d) => JSON.parse(storage.getItem("mlg1:" + uid + ":d:" + d));

await test("T1a a plain pull never lowers a _plan entry; the server is corrected; a clean pull queues nothing", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D2, planRow(400));
  const a = openApp(storage, srv, "u1");
  await a.sync.pull();
  eq(a.sync.dirtyDates(), [], "a clean pull leaves the queue alone");
  srv.put("u1", D2, planRow(201));                                     // a stale writer rolls the server back
  await a.sync.pull();
  eq(a.store[D2]._plan.shower, 400, "on screen"); eq(stored(storage, "u1", D2).t._plan.shower, 400, "in storage, which other tabs show");
  eq(a.sync.dirtyDates(), [D2], "queued to correct the server");
  await a.sync.flush(); await a.sync.pull();
  eq(srv.get("u1", D2).tasks._plan.shower, 400, "the server ends at 400");
  eq(a.sync.dirtyDates(), []);
});

await test("T1b acknowledging an unrelated tick never lowers a _plan entry; the server is corrected", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D2, planRow(400));
  const a = openApp(storage, srv, "u1");
  await a.sync.pull();
  srv.put("u1", D2, planRow(201));
  await a.edit(D2, (t) => { t.journal = true; });                      // an unrelated tick, uploaded and acknowledged
  await a.sync.flush();
  eq(a.store[D2]._plan.shower, 400); eq(stored(storage, "u1", D2).t._plan.shower, 400);
  await a.sync.flush(); await a.sync.pull();
  eq(srv.get("u1", D2).tasks._plan.shower, 400); eq(srv.get("u1", D2).tasks.journal, true);
  eq(a.sync.dirtyDates(), []);
});

await test("T1c the old cache's larger _plan entry is kept over a smaller one already here, and sent", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  srv.put("u1", D2, planRow(201));
  const a = openApp(storage, srv, "u1");
  await a.sync.pull();
  eq(a.store[D2]._plan.shower, 201);
  oldClient(storage, "u1", { [D2]: planRow(400) });
  const b = reopen(a, storage, srv, "u1");
  await tick(10);
  eq(b.store[D2]._plan.shower, 400, "imported, not discarded");
  await b.sync.flush(); await b.sync.pull();
  eq(srv.get("u1", D2).tasks._plan.shower, 400);
  eq(b.sync.dirtyDates(), []);
});

// What index.html's reconcileToday does (minus the writer check): settle same-revision clashes by stamping the
// item again at rev + 1 (now 0), saving today's plan from it; otherwise bring the plan in line.
function settle(dev, day) {
  const items = itemsOf(dev.S), clash = HB.planConflicts(items, day, dev.store[day]);
  if (clash.length) {
    const same = {};
    clash.forEach((id) => { same[id] = {}; });
    dev.S.set("habits", { items: HB.edit(items, same, 0, dev.store[day]._plan) });
    dev.store[day]._plan = HB.planMap(itemsOf(dev.S), day, dev.store[day]._plan);
    dev.sync.persist(day);
    return;
  }
  reconcile(dev, day);
}

await test("T2 two definitions stamped with the same revision settle on one: Today and History agree at 13", async () => {
  const srv = fakeServer();
  const a = await device(srv), b = await device(srv);
  a.S.set("habits", { items: { shower: { hidden: true, t: 5101 } } });                    // hid it
  b.S.set("habits", { items: { shower: { days: [0, 1, 2, 3, 4, 5, 6], t: 5101 } } });   // scheduled it, same t
  await a.edit(D3, (t) => { t.pray = true; t._plan = HB.planMap(itemsOf(a.S), D3, t._plan); });
  await b.edit(D3, (t) => { t.book = true; t._plan = HB.planMap(itemsOf(b.S), D3, t._plan); });
  const syncAll = async () => {
    await a.S.flush(); await b.S.flush(); await a.S.sync(); await b.S.sync();
    await a.sync.flush(); await b.sync.flush(); await a.sync.pull(); await b.sync.pull();
  };
  await syncAll();
  eq(itemsOf(a.S), itemsOf(b.S)); eq(itemsOf(a.S).shower.hidden, true, "the list merge picked the hide");
  eq(a.store[D3]._plan.shower, 5101 * 2 + 1, "the plan merge picked on: the clash");
  settle(a, D3); settle(b, D3);                                                          // both at once
  await syncAll();
  settle(a, D3); settle(b, D3); await syncAll();                                         // nothing more to do
  eq(itemsOf(a.S), itemsOf(b.S), "identical items"); eq(itemsOf(a.S).shower, { hidden: true, t: 5102 });
  for (const dev of [a, b]) {
    eq(dev.store[D3]._plan.shower, 5102 * 2, "off, from the restamped definition");
    eq(HB.planFor(itemsOf(dev.S), D3, D3, dev.store[D3]).length, 13, "Today: 13");
    eq(HB.planFor(itemsOf(dev.S), D3, D4, dev.store[D3]).length, 13, "History after midnight: 13");
    eq(HB.planConflicts(itemsOf(dev.S), D3, dev.store[D3]), []);
    eq(dev.sync.dirtyDates(), []);
  }
});

await test("T3 an edit on a slow clock still outranks the definition today's plan was made from", () => {
  const day = { pray: true, _plan: HB.planMap({ shower: { days: [0, 1, 2, 3, 4, 5, 6], t: 5000 } }, D3, null) };
  eq(day._plan.shower, 10001);                                       // the day arrived before its definition
  const items = HB.edit({}, { shower: { hidden: true } }, 4500, day._plan);   // this device's clock says 4500
  eq(items.shower.t, 5001, "stamped past the plan's rev");
  const merged = HB.merge({ items }, { items: { shower: { days: [0, 1, 2, 3, 4, 5, 6], t: 5000 } } }).items;   // now the definition arrives
  eq(merged.shower.hidden, true, "the hide survives");
  assert.equal(HB.reconcileDay(merged, D3, day), true);
  eq(day._plan.shower, 5001 * 2, "the plan entry ends off");
  eq(HB.planFor(merged, D3, D4, day).includes("shower"), false);
});

await test("T4 spreading a tie near the order limit never produces an order validation drops", () => {
  const near = 999999999.25, tied = ["c-aaaa", "c-bbbb", "c-cccc"];
  let items = {};
  tied.forEach((id) => { items[id] = { label: id, order: near, t: 1 }; });
  const list = HB.list(items);
  const p = HB.move(list, list.findIndex((h) => h.id === "c-aaaa"), 1);
  assert.ok(Object.values(p).every((x) => isFinite(x.order) && Math.abs(x.order) <= 1e9), "every order is valid");
  items = HB.clean({ items: HB.edit(items, p, 10) }).items;
  eq(HB.list(items).map((h) => h.id).slice(-3), ["c-bbbb", "c-aaaa", "c-cccc"], "one place down, nothing else moved");
});

await test("T5 an edit to an item stamped at the 2^51 ceiling is refused, never stored as 0", () => {
  const top = Math.pow(2, 51);
  eq(HB.clean({ items: { "c-walk1": { label: "Walk", t: top } } }).items["c-walk1"].t, top, "the ceiling itself is valid");
  eq(HB.edit({ "c-walk1": { label: "Walk", t: top } }, { "c-walk1": { label: "Run" } }, 1), null);
  eq(HB.edit({}, { shower: { hidden: true } }, 1, { shower: top * 2 }), null, "a plan entry at the ceiling too");
  assert.ok(HB.edit({ "c-walk1": { label: "Walk", t: top - 1 } }, { "c-walk1": { label: "Run" } }, 1), "one below still works");
});

await test("F1 the old cache's larger _plan entry wins even over the same entry already queued here", async () => {
  const srv = fakeServer(), storage = sharedStorage();
  const a = openApp(storage, srv, "u1");
  srv.offline = true;
  await a.edit(D2, (t) => { t.pray = true; t._plan = { pray: 1, shower: 201 }; });   // queued at 201, not yet sent
  eq(a.sync.dirtyDates(), [D2]);
  oldClient(storage, "u1", { [D2]: planRow(400) });
  const b = reopen(a, storage, srv, "u1");
  await tick(10);
  eq(b.store[D2]._plan.shower, 400, "imported over the queued smaller entry");
  srv.offline = false;
  await b.sync.flush(); await b.sync.pull();
  eq(srv.get("u1", D2).tasks._plan.shower, 400, "the server ends at 400"); eq(srv.get("u1", D2).tasks.pray, true);
  eq(b.sync.dirtyDates(), []);
  assert.equal(storage.getItem(LEGACY.storeKey), null, "the old cache is retired only after that");
});

// F2: an edit to an existing habit is decided at once (AppState.habits.checkEdit), as index.html's guardedSave does:
// "stale" (online) refuses and changes nothing, "deleted" skips, "ok" saves the patch (with today's plan, as usual).
function tryEdit(dev, day, patches, online = true, undo = false) {
  const items = itemsOf(dev.S), plan = dev.store[day] && dev.store[day]._plan;
  const verdicts = Object.keys(patches).map((id) => HB.checkEdit(items, id, plan, online, undo));
  const verdict = verdicts.includes("stale") ? "stale" : verdicts.includes("deleted") ? "deleted" : "ok";
  if (verdict !== "ok") return verdict;
  dev.S.set("habits", { items: HB.edit(items, patches, Date.now(), plan) });
  if (HB.daySaved(dev.store[day], dev.cardio[day])) { dev.store[day]._plan = HB.planMap(itemsOf(dev.S), day, dev.store[day]._plan); dev.sync.persist(day); }
  return verdict;
}
// Laptop renames c-walk1 and changes its days, saving today (plan entry at that rev); returns { R, days }.
async function laptopRenames(laptop) {
  const wd = new Date(D3 + "T00:00:00").getDay(), days = [wd, (wd + 2) % 7].sort();
  laptop.S.set("habits", { items: HB.edit(itemsOf(laptop.S), { "c-walk1": { label: "Evening walk", days } }, Date.now()) });
  await laptop.edit(D3, (t) => { t.pray = true; t._plan = HB.planMap(itemsOf(laptop.S), D3, t._plan); });
  await laptop.sync.flush(); await laptop.S.flush();
  return { R: itemsOf(laptop.S)["c-walk1"].t, days };
}
async function twoDevicesWithWalk() {
  const srv = fakeServer(), laptop = await device(srv), phone = await device(srv);
  laptop.S.set("habits", { items: { "c-walk1": { label: "Walk", t: 100 } } });
  await laptop.S.flush(); await phone.S.sync();
  eq(itemsOf(phone.S)["c-walk1"].label, "Walk");
  return { srv, laptop, phone };
}
async function hideKeepsRename(phone, laptop, days) {
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "ok", "the list is here now");
  await phone.S.flush(); await phone.sync.flush(); await laptop.S.sync();
  for (const dev of [phone, laptop]) {
    const it = itemsOf(dev.S)["c-walk1"];
    eq([it.hidden, it.label, it.days], [true, "Evening walk", days], "hidden, with the laptop's name and days");
  }
}

await test("G1 a stale device's hide is refused (nothing changes); repeated after the list arrives it keeps the other device's rename and days", async () => {
  const { laptop, phone } = await twoDevicesWithWalk();
  const { R, days } = await laptopRenames(laptop);
  await phone.sync.pull();                                             // the day arrives, the list not yet
  eq(Math.floor(phone.store[D3]._plan["c-walk1"] / 2), R);
  const before = JSON.stringify(phone.S.get("habits"));
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale");
  eq(JSON.stringify(phone.S.get("habits")), before, "nothing stamped or stored");
  await phone.S.sync();                                                // the background fetch lands
  await hideKeepsRename(phone, laptop, days);
});

await test("G2 a list read already in flight when the other device saves: refused, nothing stamped, then the repeat keeps the rename", async () => {
  const { srv, laptop, phone } = await twoDevicesWithWalk();
  let reads = 0;
  srv.hold = (kind) => kind === "select" && ++reads === 1;            // the phone's next list read is answered late
  const inFlight = phone.S.sync();
  await tick(5);
  srv.hold = null;
  const { days } = await laptopRenames(laptop);                       // the laptop saves meanwhile
  await phone.sync.pull();                                             // the newer day plan reaches the phone
  srv.release(); await inFlight;                                       // the old read lands: still the old list
  eq(itemsOf(phone.S)["c-walk1"].label, "Walk");
  const before = JSON.stringify(phone.S.get("habits"));
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale", "refused against the newer plan");
  eq(JSON.stringify(phone.S.get("habits")), before, "nothing stamped");
  await phone.S.sync();
  await hideKeepsRename(phone, laptop, days);
});

await test("G3 offline, a stale device's hide goes onto its local copy at once (newest change per habit wins)", async () => {
  const { srv, laptop, phone } = await twoDevicesWithWalk();
  const { R } = await laptopRenames(laptop);
  await phone.sync.pull();
  srv.offline = true;
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }, false), "ok");
  const mine = itemsOf(phone.S)["c-walk1"];
  eq([mine.hidden, mine.label], [true, "Walk"]); assert.ok(mine.t > R, "stamped past the plan's rev");
  eq(phone.store[D3]._plan["c-walk1"] % 2, 0, "today's plan: off");
});

await test("G4 an ordinary edit to a deleted task leaves the tombstone untouched; only undo restores it", () => {
  const items = { "c-old1": { label: "Old name", del: true, t: 40 } };
  eq(HB.checkEdit(items, "c-old1", null, true, false), "deleted");
  eq(HB.checkEdit(items, "c-old1", null, false, false), "deleted", "offline too");
  eq(HB.checkEdit(items, "c-old1", null, true, true), "ok", "undo may restore it");
  eq(HB.checkEdit(items, "c-old1", { "c-old1": 99 * 2 }, true, true), "stale", "but not against a newer definition while online");
  eq(HB.checkEdit({ "c-new1": { label: "N", t: 5 } }, "c-new1", null, true), "ok");
  eq(HB.checkEdit({}, "c-fresh1", null, true), "ok", "a new id is never stale");
});

await test("U3 a change the device couldn't store can be dropped back to the stored copy, and nothing else", async () => {
  const storage = sharedStorage();
  const w = loadWindow(storage), S = w.AppState;
  await S.connect(null, "u1");
  S.set("habits", { items: { "c-walk1": { label: "Walk", del: true, t: 5 } } });
  assert.equal(S.revert("habits"), false, "nothing unsaved: nothing to drop");
  const heard = []; S.subscribe((k) => heard.push(k));
  storage.fullAll = true;
  S.set("habits", { items: { "c-walk1": { label: "Walk", t: 6 } } });   // the restore, refused by storage
  assert.equal(S.isSaved(), false); eq(S.get("habits").items["c-walk1"].del, undefined);
  assert.equal(S.revert("habits"), true);
  eq(S.get("habits").items["c-walk1"], { label: "Walk", del: true, t: 5 }, "back to what is stored");
  assert.equal(S.isSaved(), true); eq(heard, ["habits"], "subscribers repaint");
  storage.fullAll = false;
  S.saveNow();
  eq(JSON.parse(storage.getItem("mlg1:u1:state")).entries.habits.v.items["c-walk1"].del, true, "the dropped change is never stored later");
});

await test("V1a while the list can't be read, repeated hides stay refused; once it arrives the hide keeps the rename and days", async () => {
  const { srv, laptop, phone } = await twoDevicesWithWalk();
  const { days } = await laptopRenames(laptop);
  await phone.sync.pull();                                             // the newer day plan, not the list
  const before = JSON.stringify(phone.S.get("habits"));
  srv.offline = true;                                                  // reads fail, though the browser says online
  for (let k = 0; k < 3; k++) {
    eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale", "attempt " + (k + 1) + " refused");
    assert.equal(await phone.S.sync(), false, "the read failed");
  }
  eq(JSON.stringify(phone.S.get("habits")), before, "nothing stamped");
  srv.offline = false;
  await phone.S.sync();                                                // a read that delivers the laptop's definition
  await hideKeepsRename(phone, laptop, days);
});

await test("V1b a read that started before the other device's write lands late: the hide stays refused", async () => {
  const { srv, laptop, phone } = await twoDevicesWithWalk();
  let reads = 0;
  srv.hold = (kind) => kind === "select" && ++reads === 1;
  const late = phone.S.sync();
  await tick(5);
  srv.hold = null;
  const { days } = await laptopRenames(laptop);
  await phone.sync.pull();
  srv.release(); assert.equal(await late, true, "the older read succeeds");
  const before = JSON.stringify(phone.S.get("habits"));
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale");
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale", "still refused on a repeat");
  eq(JSON.stringify(phone.S.get("habits")), before);
  await phone.S.sync();
  await hideKeepsRename(phone, laptop, days);
});

await test("HW1 a downloaded newer list the device can't store is dropped by revert; edits stay refused until a later sync delivers it again", async () => {
  const { srv, laptop, phone } = await twoDevicesWithWalk();
  const { days } = await laptopRenames(laptop);
  // The phone's nearly full storage takes the day but refuses the (larger) list.
  const ls = phone.w.localStorage, put = ls.setItem;
  let listFull = true;
  ls.setItem = (k, v) => { if (listFull && k === "mlg1:u1:state") { const e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; } return put(k, v); };
  await phone.sync.pull();                                             // today's day, with the laptop's plan entry
  await phone.S.sync();                                                // the laptop's list arrives, but isn't stored
  eq(itemsOf(phone.S)["c-walk1"].label, "Evening walk"); assert.equal(phone.S.isSaved(), false);
  assert.equal(phone.S.revert("habits"), true);                        // closing the sheet: back to what is stored
  eq(itemsOf(phone.S)["c-walk1"].label, "Walk");
  const before = JSON.stringify(phone.S.get("habits"));
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale", "Hide refused: no exemption");
  eq(tryEdit(phone, D3, { "c-walk1": { hidden: true } }), "stale", "and again");
  eq(JSON.stringify(phone.S.get("habits")), before, "nothing stamped");
  await laptop.S.sync();
  eq(itemsOf(laptop.S)["c-walk1"].label, "Evening walk", "the laptop keeps its name");
  eq(itemsOf(laptop.S)["c-walk1"].days, days, "and its weekdays");
  listFull = false;                                                    // space again
  await phone.S.sync();                                                // a later sync delivers the list again
  eq(itemsOf(phone.S)["c-walk1"].label, "Evening walk"); assert.equal(phone.S.isSaved(), true, "stored now");
  await hideKeepsRename(phone, laptop, days);
});

// ---- Personal agenda (independent of the recurring habit list) ----
const agenda = loadWindow(sharedStorage()).AppState.agenda;
const storyId = "d-20261201-s-evening";
const baseTask = agenda.edit({}, storyId, {title:"One story", day:D1, issue:D1}, 0, 100);
await test("A1 a late completion, reopen, and deferral keep their own dates across rollover", async () => {
  eq(agenda.groups(baseTask,D2).today.map(r=>r.id),[storyId]);
  const scheduled = agenda.edit(baseTask,storyId,{day:D3},100,99);
  eq(scheduled[storyId].t,101); eq(agenda.groups(scheduled,D2).later.length,1);
  const done = agenda.edit(scheduled,storyId,{done:D3},101,102);
  eq(agenda.groups(done,D4).today.length,0); eq(agenda.groups(done,D4).done.length,1);
  eq(agenda.groups(agenda.edit(done,storyId,{done:""},102,103),D4).today.length,1);
});
await test("A2 an edit to an old copy does not reopen a completed item, including a repeated Dispatch action",async()=>{
  const a = agenda.edit(baseTask,storyId,{done:D1},100,200);
  const b = agenda.edit(baseTask,storyId,{star:true},100,300);
  const copy = agenda.edit({},storyId,{title:"Same story",day:D1},0,400);
  const x = agenda.merge(a,b);
  eq(x[storyId].done,D1); eq(x[storyId].star,true);
  eq(agenda.merge(copy,x)[storyId].done,D1);
  eq(agenda.merge(a,b),agenda.merge(b,a));
  eq(agenda.merge(x,x),x); eq(agenda.merge(x,copy),agenda.merge(a,agenda.merge(b,copy)));
  const reopen=agenda.edit(x,storyId,{done:""},300,310);
  eq(agenda.merge(reopen,a)[storyId].done,"");
});
await test("A3 stale edits, reserved keys, malformed dates, overflow and empty titles are refused",async()=>{
  eq(agenda.edit(baseTask,storyId,{title:"late"},99,150),null);
  eq(agenda.edit(baseTask,storyId,{title:"   "},100,300),null);
  eq(agenda.edit(baseTask,"constructor",{title:"Invalid",day:D2},0,300),null);
  eq(agenda.edit(baseTask,storyId,{day:"2026-02-31"},100,300),null);
  eq(agenda.merge(JSON.parse('{"__proto__":{},"constructor":{},"bogus":{"day":"2026-02-31"}}')),{});
  eq(agenda.edit(baseTask,storyId,{star:true},100,2**51+1),null);
  const removed=agenda.edit(baseTask,storyId,{removed:true},100,101);
  eq(agenda.groups(agenda.merge(baseTask,removed),D2).today.length,0);
  eq(agenda.edit(removed,storyId,{day:D2,title:"New"},101,102),null);
});
await test("A4 two devices sync independent plans, a completed task stays done and habits stay separate",async()=>{
  const srv=fakeServer(), laptop=await device(srv);
  laptop.S.set("agenda",baseTask); await laptop.S.flush();
  const phone=await device(srv); eq(phone.S.get("agenda"),baseTask);
  const at=agenda.edit(phone.S.get("agenda"),storyId,{done:D1},100,200);
  const bt=agenda.edit(laptop.S.get("agenda"),storyId,{star:true},100,300);
  phone.S.set("agenda",at);
  laptop.S.set("agenda",agenda.edit(bt,"p-1234567890abcdef12345678",{day:D2,title:"One errand"},0,400));
  await Promise.all([phone.S.sync(),laptop.S.sync()]);
  await phone.S.sync(); await laptop.S.sync();
  eq(phone.S.get("agenda"),laptop.S.get("agenda"));
  eq(agenda.groups(phone.S.get("agenda"),D2).today.length,1);
  eq(agenda.groups(laptop.S.get("agenda"),D2).done.length,1);
  assert.equal(srv.get("u1",D1),undefined);assert.equal(laptop.S.get("habits"),undefined);
  await laptop.S.connect(srv.client,"u2"); assert.equal(laptop.S.get("agenda"),undefined);
});
await test("A5 Eastern date follows both clock changes and year boundaries",async()=>{
  eq(agenda.eastern("2026-06-12T03:55:00Z"),"2026-06-11");
  eq(agenda.eastern("2026-12-12T04:59:59Z"),"2026-12-11");
  eq(agenda.eastern("2026-12-12T05:00:00Z"),"2026-12-12");
  eq(agenda.shift("2026-12-31",1),"2027-01-01");
  eq(agenda.shift("2028-02-28",1),"2028-02-29");
});
await test("A6 focus stays at three after merging more starred items",async()=>{
  let items={};
  for(let i=1;i<=6;i++) items=agenda.edit(items,storyId+i,{day:D1,title:"Thing "+i,star:true},0,100+i);
  eq(agenda.groups(items,D1).today.filter(r=>r.star).map(r=>r.title),["Thing 4","Thing 5","Thing 6"]);
  eq(agenda.groups(items,D1).today.length,6);
});

await test("A7 an offline task edit cannot revive a removal, and restoring it starts a clean lifetime",async()=>{
  const gone = agenda.edit(baseTask,storyId,{removed:true},100,110);
  const older = agenda.edit(baseTask,storyId,{done:D1,star:true,title:"Old draft"},100,500);
  eq(agenda.merge(gone,older),gone);
  eq(agenda.merge(older,gone),gone);
  eq(gone[storyId],{removed:true,t:110});
  const back = agenda.edit(gone,storyId,{title:"Returned",day:D2,issue:D1,removed:false,restore:true},110,80);
  eq(back[storyId].t,111);
  eq(agenda.merge(older,back),back);
  eq(agenda.groups(back,D2).today.length,1);
  const staleAdd=agenda.edit({},storyId,{title:"Another copy",day:D3,issue:D1,restore:true,removed:false},0,600);
  eq(agenda.merge(gone,staleAdd),gone);
});
await test("A8 undo restores a completed story, explicitly adding it again creates an open task",async()=>{
  const done=agenda.edit(baseTask,storyId,{done:D1},100,110);
  const gone=agenda.edit(done,storyId,{removed:true},110,120);
  const undo=agenda.edit(gone,storyId,{...done[storyId],removed:false,restore:true},120,130);
  const back=agenda.edit(gone,storyId,{title:"One story",issue:D1,day:D2,removed:false,restore:true},120,130);
  eq(agenda.groups(undo,D2).done.length,1);
  eq(agenda.groups(back,D2).today.length,1);
  eq(back[storyId].done,"");
  eq(agenda.merge(back,done),back);
});
await test("A9 simultaneous title, scheduling, focus and completion edits combine by field",async()=>{
  const renamed=agenda.edit(baseTask,storyId,{title:"New headline",day:D1},100,120);
  const scheduled=agenda.edit(baseTask,storyId,{title:"One story",day:D2},100,130);
  const starred=agenda.edit(baseTask,storyId,{star:true},100,140);
  const done=agenda.edit(baseTask,storyId,{done:D2},100,150);
  const joined=agenda.merge(agenda.merge(renamed,scheduled),agenda.merge(starred,done));
  const task=joined[storyId];
  eq([task.title,task.day,task.star,task.done],["New headline",D2,true,D2]);
  const repeat=agenda.edit({},storyId,{title:"Original copy",day:D3,issue:D1},0,300);
  const newTask=agenda.merge(joined,repeat)[storyId];
  eq([newTask.title,newTask.day,newTask.star,newTask.done],["New headline",D2,true,D2]);
});
await test("A10 the edit form detects an incoming change even if the row clock is unchanged",async()=>{
  const marked=agenda.edit(baseTask,storyId,{star:true},100,200);
  const shown=agenda.groups(marked,D1).today[0];
  const renamed=agenda.edit(baseTask,storyId,{title:"Incoming title"},100,110);
  const current=agenda.merge(marked,renamed);
  eq(current[storyId].t,shown.t);
  eq(agenda.edit(current,storyId,{title:"Outdated form"},shown,210),null);
  const fresh=agenda.groups(current,D1).today[0];
  eq(agenda.edit(current,storyId,{day:D3},fresh,210)[storyId].title,"Incoming title");
  eq(agenda.edit(current,storyId,{day:D3},{...fresh,id:"d-20261201-s-other"},211),null);
});
await test("A11 merges converge for deletion, restore, reopen, equal timestamps and reordered edits",async()=>{
  const gone=agenda.edit(baseTask,storyId,{removed:true},100,150);
  const back=agenda.edit(gone,storyId,{title:"One story",issue:D1,day:D2,restore:true},150,160);
  const done=agenda.edit(baseTask,storyId,{done:D1},100,140);
  const copies=[baseTask,gone,back,done,agenda.edit(done,storyId,{done:""},140,145),
    agenda.edit(baseTask,storyId,{title:"Other title"},100,140),
    agenda.edit(baseTask,storyId,{title:"Equal edit",day:D3},100,140),
    agenda.edit(back,storyId,{star:true},160,170)];
  for(const a of copies) {
    eq(agenda.merge(a,a),a);
    for(const b of copies){
      eq(agenda.merge(a,b),agenda.merge(b,a));
      for(const c of copies) eq(agenda.merge(a,agenda.merge(b,c)),agenda.merge(agenda.merge(a,b),c));
    }
  }
});
await test("A12 extra starred tasks stay editable, and renaming one does not change recent focus",async()=>{
  let rows={};
  for(let i=1;i<=4;i++)rows=agenda.edit(rows,storyId+i,{title:"Task "+i,day:D1,star:true},0,100+i);
  const hidden = agenda.groups(rows,D1).today.find(x=>!x.star);
  const renamed = agenda.edit(rows,hidden.id,{title:"Still visible"},hidden,120);
  eq(agenda.groups(renamed,D1).today.filter(x=>x.star).map(x=>x.title),["Task 2","Task 3","Task 4"]);
  eq(agenda.groups(renamed,D1).today.filter(x=>!x.star).map(x=>x.title),["Still visible"]);
});
await test("A13 two devices converge after an offline completion races a deletion",async()=>{
  const srv=fakeServer(), first=await device(srv);
  first.S.set("agenda",baseTask);await first.S.flush();
  const other=await device(srv);
  first.S.set("agenda",agenda.edit(first.S.get("agenda"),storyId,{removed:true},100,200));
  await first.S.flush();
  other.S.set("agenda",agenda.edit(other.S.get("agenda"),storyId,{done:D2},100,300));
  await other.S.flush();await first.S.sync();
  eq(other.S.get("agenda"),first.S.get("agenda"));
  eq(other.S.get("agenda")[storyId],{removed:true,t:200});
});

const noteA="n-0123456789abcdef01234567", noteB="n-abcdef0123456789abcdef01";
const sampleNote={text:"A question",subject:"French",tags:["Jean-Guy"],prompt:"Prompt",source:"A lesson",href:"#learn/french-b1-b2/u1-l1"};
await test("K1 vault: two offline devices merge independent notes, metadata and a grade and keep account boundaries",async()=>{
  const srv=fakeServer(), first=await device(srv), v=first.S.vault;
  const start=v.edit({},noteA,undefined,sampleNote,D1,100);
  first.S.set("vault",start);await first.S.flush();
  const second=await device(srv);
  eq(second.S.get("vault"),start);
  srv.offline=true;
  const text=v.edit(start,noteA,start.notes[noteA],{...sampleNote,text:"Changed"},D2,50);
  assert.equal(text.notes[noteA].t,101);
  const other=v.edit(start,noteA,start.notes[noteA],{...sampleNote,tags:["Québec"]},D2,201);
  other.reviews[noteA]={t:210,basis:100,due:D3,box:1,lapses:0,passed:true,log:{[D2]:[210,3]}};
  first.S.set("vault",text);
  second.S.set("vault",v.edit(other,noteB,undefined,sampleNote,D2,220));
  await Promise.all([first.S.flush(),second.S.flush()]);
  assert.ok(first.S.isDirty() && second.S.isDirty());
  srv.offline=false;
  await Promise.all([first.S.sync(),second.S.sync()]);
  await first.S.sync();await second.S.sync();
  const result=first.S.get("vault");
  eq(result,second.S.get("vault"));
  eq(result.notes[noteA].text,"Changed");
  eq(result.notes[noteA].tags,["Québec"]);
  eq(result.notes[noteA].day,D1);eq(result.notes[noteB].day,D2);
  eq(result.reviews,other.reviews);
  eq(srv.get("u1","1970-01-01").tasks._state.vault.v,result);
  assert.equal(srv.get("u1",D1),undefined);
  await first.S.connect(srv.client,"u2");
  assert.equal(first.S.get("vault"),undefined);
});
await test("K2 vault: deleting a note purges its card through sync despite a later stale save",async()=>{
  const srv=fakeServer(), first=await device(srv), v=first.S.vault;
  const start=v.edit({},noteA,undefined,sampleNote,D1,100);
  first.S.set("vault",start);await first.S.flush();
  const second=await device(srv);
  first.S.set("vault",v.edit(start,noteA,start.notes[noteA],null,D1,200));
  await first.S.flush();
  const stale=v.edit(start,noteA,start.notes[noteA],{...sampleNote,subject:"History"},D2,300);
  stale.reviews[noteA]={t:350,basis:100,box:2,due:D3,lapses:0,passed:true,log:{[D2]:[350,3]}};
  second.S.set("vault",stale);await second.S.flush();await first.S.sync();
  eq(first.S.get("vault"),{notes:{[noteA]:{removed:true,t:200}},reviews:{},activity:[]});
  eq(second.S.get("vault"),first.S.get("vault"));
  eq(v.edit(first.S.get("vault"),noteA,start.notes[noteA],sampleNote,D3,400),null);
});

// Saved filters (AppState.filters) merge through the real AppState path, like habits.
await test("FL1 filters: two devices editing saved filters at once both keep their changes through the server", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState, F = a.filters;
  const f1 = "f-000000000001", f2 = "f-000000000002";
  await a.connect(srv.client, "u1");
  a.set("filters", { items: F.edit({}, { [f1]: { name: "Calls", spec: { any: ["calls"], future: { x: 1 } } } }, 100) }); await a.flush();
  await b.connect(srv.client, "u1");
  eq(b.get("filters").items[f1].spec, { any: ["calls"], future: { x: 1 } }, "unknown keys arrive intact");
  srv.offline = true;
  b.set("filters", { items: F.edit(F.clean(b.get("filters")).items, { calls: { hidden: true }, [f2]: { name: "Errands", spec: { any: ["errands"] } } }, 300) });
  srv.offline = false;
  a.set("filters", { items: F.edit(F.clean(a.get("filters")).items, { [f1]: { name: "Phone calls" } }, 200) });
  await a.flush();
  await b.sync(); await b.flush(); await a.sync();
  for (const S of [a, b]) {
    const v = S.get("filters").items;
    eq(v[f1].name, "Phone calls", "the laptop's rename survived");
    eq(v[f1].spec.future, { x: 1 }, "the future key survived");
    eq(v.calls.hidden, true, "the phone's hide survived");
    eq(v[f2].name, "Errands", "the phone's new filter survived");
  }
  eq(a.get("filters"), b.get("filters"));
  eq(srv.get("u1", "1970-01-01").tasks._state.filters.v, a.get("filters"));
});

// Planner release 2 (architecture spec sections 2, 8.2 and 9) through the real AppState and day sync paths.
await test("PL1 recurring task: two devices complete the same occurrence offline and converge on one successor", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState, M = a.agenda;
  const id = "d-20261214-water", S = M.occId(M.seriesOf(id), 1);
  await a.connect(srv.client, "u1");
  a.set("agenda", M.edit({}, id, { title: "Water plants", day: "2026-12-14", rec: M.rule({ unit: "week", days: [1, 4] }, "2026-12-14", id) }, 0, 100));
  await a.flush();
  await b.connect(srv.client, "u1");
  eq(b.get("agenda"), a.get("agenda"));
  srv.offline = true;
  a.set("agenda", M.edit(a.get("agenda"), id, { done: "2026-12-14" }, 100, 200));       // laptop: Monday, next Thu 17th
  b.set("agenda", M.edit(b.get("agenda"), id, { done: "2026-12-18" }, 100, 300));       // phone: Friday, next Mon 21st
  await a.flush(); await b.flush();
  srv.offline = false;
  await a.sync(); await b.sync(); await a.sync();
  const v = a.get("agenda");
  eq(v, b.get("agenda"), "both devices hold the same agenda");
  eq(Object.keys(v).sort(), [id, S].sort(), "one successor at the derived id");
  eq(v[id].done, "2026-12-18"); eq(v[S].day, "2026-12-21", "the next day follows the completion that won");
  eq(v[S].rec.g, v[S].t, "still pristine");
  eq(M.heal(v), null, "nothing left to heal");
  eq(srv.get("u1", "1970-01-01").tasks._state.agenda.v, v);
});
await test("PL2 recurring task: a completion from a device that only merged it is healed into the same row", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState, M = a.agenda;
  const id = "d-20261216-bins", S = M.occId(M.seriesOf(id), 1);
  await a.connect(srv.client, "u1");
  a.set("agenda", M.edit({}, id, { title: "Bins", day: "2026-12-16", rec: M.rule({ unit: "day", every: 2 }, "2026-12-16", id) }, 0, 100));
  await a.flush();
  // An old release completes it: it writes the row without rec and without a successor.
  const row = a.get("agenda")[id], old = { ...row, done: "2026-12-16", doneAt: 200, t: 200 };
  delete old.rec; delete old.recAt;
  await b.connect(srv.client, "u1");
  b.set("agenda", { [id]: old }); await b.flush();
  await a.sync();
  const merged = a.get("agenda");
  eq(merged[id].rec, row.rec, "the rule survives the old release");
  eq(merged[S], undefined);
  const healed = M.heal(merged);
  a.set("agenda", healed); await a.flush(); await b.sync();
  eq(b.get("agenda")[S].day, "2026-12-18");
  eq(M.heal(b.get("agenda")), null, "the other device heals nothing more");
  eq(M.heal(M.merge(merged)), healed, "a second device healing the same data writes the identical row");
});
await test("PL3 streak pause: two devices pause and resume days offline and converge through the server", async () => {
  const srv = fakeServer();
  const a = loadWindow(sharedStorage()).AppState, b = loadWindow(sharedStorage()).AppState, Z = a.streak;
  await a.connect(srv.client, "u1");
  a.set("streak", Z.set({}, "2026-12-20", "2026-12-24", true, 100)); await a.flush();
  await b.connect(srv.client, "u1");
  srv.offline = true;
  a.set("streak", Z.set(Z.clean(a.get("streak")), "2026-12-22", "2026-12-22", false, 200));   // resume one day
  b.set("streak", Z.set(Z.clean(b.get("streak")), "2026-12-30", "2026-12-31", true, 150));    // pause two more
  await a.flush(); await b.flush();
  srv.offline = false;
  await a.sync(); await b.sync(); await a.sync();
  eq(a.get("streak"), b.get("streak"));
  eq(Z.ranges(a.get("streak")), [{ from: "2026-12-20", to: "2026-12-21", days: 2 }, { from: "2026-12-23", to: "2026-12-24", days: 2 }, { from: "2026-12-30", to: "2026-12-31", days: 2 }]);
  eq(srv.get("u1", "1970-01-01").tasks._state.streak.v, a.get("streak"));
});
await test("PL4 journal line: saved in the day row as one whole value, read only through journal.clean", async () => {
  const srv = fakeServer(), a = await device(srv);
  const J = a.S.journal;
  await a.edit(D2, (t) => { t._journal = { text: "Quiet, good day.", t: 100 }; t.journal = true; });
  await a.sync.flush();
  eq(srv.get("u1", D2).tasks._journal, { text: "Quiet, good day.", t: 100 });
  const b = await device(srv);
  eq(J.clean(b.store[D2]._journal), { text: "Quiet, good day.", t: 100 });
  // Removed as _run is: null, which reads as no entry.
  await b.edit(D2, (t) => { t._journal = null; });
  await b.sync.flush(); await a.sync.pull();
  eq(J.clean(a.store[D2]._journal), null);
  eq(a.store[D2].journal, true, "the habit tick is a separate field and stays");
});

console.log(`\n${passed} passed, ${failed} failed` + (skipped ? `, ${skipped} skipped` : ""));
// Retries the app schedules after a failed upload (with backoff) would otherwise keep the process alive.
process.exit(failed ? 1 : 0);
