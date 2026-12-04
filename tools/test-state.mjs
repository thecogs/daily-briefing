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

console.log(`\n${passed} passed, ${failed} failed` + (skipped ? `, ${skipped} skipped` : ""));
// Retries the app schedules after a failed upload (with backoff) would otherwise keep the process alive.
process.exit(failed ? 1 : 0);
