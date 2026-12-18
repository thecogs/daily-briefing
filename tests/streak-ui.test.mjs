// The streak pause dialog (streak.js, architecture spec section 9) with the real AppState.streak rules from
// state.js and a stand-in for AppState's storage, writer and account.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const base = {window:{}, console, setTimeout:() => 0, clearTimeout() {}};
vm.runInNewContext(read('state.js'), base);
const Raw = base.window.AppState.streak;
// The rules live in another realm: hand back plain values so deepEqual compares structure only.
const plain = v => v == null ? v : JSON.parse(JSON.stringify(v));
const Rules = {...Raw, ranges:v => plain(Raw.ranges(v)), set:(...x) => plain(Raw.set(...x)), merge:(a, b) => plain(Raw.merge(a, b))};

class Node {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this.parentElement = null;
    this.attrs = {}; this.dataset = {}; this._text = ''; this.className = ''; this.hidden = false;
    this.value = ''; this.listeners = {};
  }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  set innerHTML(v) { throw new Error('innerHTML used'); }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n === this.doc.body; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'open') this.open = true; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === 'string') { this._text += n; continue; }
      n.parentElement?.children.splice(n.parentElement.children.indexOf(n), 1);
      n.parentElement = this; this.children.push(n);
    }
  }
  replaceChildren(...nodes) { this.children.forEach(c => c.parentElement = null); this.children = []; this.append(...nodes); }
  showModal() { if (this.open) throw new Error('already open'); this.open = true; this.doc.modals++; }
  close() { if (!this.open) return; this.open = false; (this.listeners.close || []).forEach(fn => fn({type:'close'})); }
  focus() { this.doc.activeElement = this; }
  get all() { return [this, ...this.children.flatMap(c => c.all)]; }
  find(test) { return this.all.find(test) || null; }
  has(cls) { return this.className.split(' ').includes(cls); }
}

function app({today = '2026-12-17', stored = {paused:{}}, account = 'user-1', writer = true, saveOK = true, now = 1_800_000_000_000} = {}) {
  const doc = {activeElement:null, modals:0};
  doc.createElement = tag => new Node(tag, doc);
  doc.body = new Node('body', doc);
  class Clock extends Date { static now() { return now; } }
  const ctx = vm.createContext({window:{AppState:{streak:Rules}}, document:doc, Date:Clock, Intl, console});
  vm.runInContext(read('streak.js'), ctx);
  let value = stored, disk = stored;
  const log = {sets:[], reverts:[], changes:0, useHere:[]};
  const state = {
    streak: Rules,
    account: () => account,
    get: key => key === 'streak' ? structuredClone(value) : undefined,
    set(key, v) { log.sets.push([key, v]); if (!writer) return undefined; value = v; if (saveOK) disk = v; return v; },
    isSaved: () => saveOK,
    revert(key) { log.reverts.push(key); value = disk; return true; }
  };
  const S = ctx.window.Streak;
  S.init({state, today:() => today, useHere:btn => log.useHere.push(btn), onChange:() => log.changes++});
  const trigger = new Node('button', doc);
  doc.body.append(trigger);
  const dialog = () => doc.body.find(n => n.has('sk-dialog'));
  const q = cls => dialog().find(n => n.has(cls));
  const byText = text => dialog().find(n => n.tagName === 'BUTTON' && n.textContent === text);
  return {S, doc, log, trigger, dialog, q, byText,
    value:() => value, disk:() => disk,
    set(opts) { ({account = account, writer = writer, saveOK = saveOK, now = now} = {account, writer, saveOK, now, ...opts}); },
    from:() => q('sk-form').find(n => n.tagName === 'INPUT' && n.name === 'from'),
    to:() => q('sk-form').find(n => n.tagName === 'INPUT' && n.name === 'to'),
    submit(from, to) {
      if (from !== undefined) this.from().value = from;
      if (to !== undefined) this.to().value = to;
      let prevented = false;
      q('sk-form').onsubmit({preventDefault() { prevented = true; }});
      assert.ok(prevented, 'the form never navigates');
    },
    error:() => q('sk-error').textContent,
    status:() => q('sk-status').textContent,
    ranges:() => q('sk-ranges').children.map(li => li.find(n => n.has('sk-range-dates')).textContent + ' · ' + li.find(n => n.has('sk-range-days')).textContent),
    resume:i => q('sk-ranges').children[i].find(n => n.has('sk-resume')).onclick()};
}

test('streak.js never uses innerHTML', () => {
  assert.doesNotMatch(read('streak.js').replace(/\/\*[\s\S]*?\*\//g, ''), /innerHTML/);
});

test('Opening builds one dialog: read-only note, From and To defaulting to today, and fenced saving controls', () => {
  const a = app();
  assert.equal(a.S.open(a.trigger), true);
  const d = a.dialog();
  assert.equal(d.tagName, 'DIALOG');
  assert.equal(d.open, true);
  assert.equal(d.getAttribute('aria-labelledby'), d.find(n => n.tagName === 'H2').id);
  assert.equal(d.find(n => n.tagName === 'H2').textContent, 'Pause streak');
  for (const input of [a.from(), a.to()]) {
    assert.equal(input.type, 'date');
    assert.equal(input.value, '2026-12-17');
    assert.equal(input.min, '1900-01-01');
    assert.equal(input.max, '9999-12-30');
  }
  assert.equal(a.doc.activeElement, a.from());
  const form = a.q('sk-form');
  assert.equal(form.tagName, 'FORM');
  const submit = form.find(n => n.tagName === 'BUTTON');
  assert.equal(submit.type, 'submit');
  assert.equal(submit.textContent, 'Pause streak');
  assert.equal(submit.dataset.streakWrite, '');
  const lease = a.q('sk-lease');
  assert.equal(lease.textContent, 'This tab is read-only. Use here');
  const use = lease.find(n => n.tagName === 'BUTTON');
  assert.equal(use.dataset.streakWrite, undefined, 'Use here is never fenced');
  use.onclick({currentTarget:use});
  assert.deepEqual(a.log.useHere, [use]);
  assert.equal(a.q('sk-empty').hidden, false);
  assert.equal(a.q('sk-ranges').hidden, true);
  assert.equal(a.q('sk-error').getAttribute('role'), 'alert');
  assert.equal(a.q('sk-status').getAttribute('role'), 'status');
  // Reopening reuses the same dialog.
  a.dialog().close();
  a.S.open(a.trigger);
  assert.equal(a.doc.body.all.filter(n => n.has('sk-dialog')).length, 1);
});

test('Pause streak saves the range through AppState.streak.set, lists it, and tells the shell', () => {
  const a = app();
  a.S.open(a.trigger);
  a.submit('2026-12-20', '2026-12-24');
  assert.equal(a.error(), '');
  assert.match(a.status(), /^Paused .+20 – .+24\.$/);
  assert.equal(a.log.sets.length, 1);
  assert.equal(a.log.sets[0][0], 'streak');
  assert.deepEqual(Rules.ranges(a.value()), [{from:'2026-12-20', to:'2026-12-24', days:5}]);
  for (const d of ['2026-12-20', '2026-12-24']) assert.deepEqual(a.value().paused[d], [1, 1_800_000_000_000]);
  assert.equal(a.log.changes, 1);
  assert.equal(a.ranges().length, 1);
  assert.match(a.ranges()[0], /20 – .+24 · 5 days$/);
  const resume = a.q('sk-ranges').children[0].find(n => n.has('sk-resume'));
  assert.equal(resume.textContent, 'Resume');
  assert.equal(resume.dataset.streakWrite, '');
  assert.match(resume.getAttribute('aria-label'), /^Resume .+, 5 days$/);
  assert.equal(a.q('sk-empty').hidden, true);
  // A second, separate range and a single day.
  a.submit('2026-12-01', '2026-12-01');
  assert.deepEqual(a.ranges().map(r => r.split(' · ')[1]), ['1 day', '5 days']);
  assert.equal(a.log.changes, 2);
});

test('Resume clears that range with a newer stamp and moves focus to the list heading', () => {
  const start = Rules.set({paused:{}}, '2026-12-20', '2026-12-22', true, 5000);
  const a = app({stored:start, now:1000});   // a slow clock: the stamp still moves past the stored one
  a.S.open(a.trigger);
  assert.equal(a.ranges().length, 1);
  a.resume(0);
  assert.equal(a.error(), '');
  assert.match(a.status(), /^Resumed /);
  assert.deepEqual(Rules.ranges(a.value()), []);
  assert.deepEqual(a.value().paused['2026-12-21'], [0, 5001]);
  assert.equal(a.log.changes, 1);
  assert.equal(a.q('sk-empty').hidden, false);
  assert.equal(a.doc.activeElement, a.dialog().find(n => n.tagName === 'H3'));
  // Merged with the older pause from another device, the resume wins.
  assert.deepEqual(Rules.ranges(Rules.merge(start, a.value())), []);
});

test('Bad ranges are refused with clear words and nothing is saved', () => {
  const a = app();
  a.S.open(a.trigger);
  const cases = [
    [['', '2026-12-20'], 'Choose a From date and a To date.'],
    [['2026-12-20', 'soon'], 'Choose a From date and a To date.'],
    [['2026-02-30', '2026-03-01'], 'Choose a From date and a To date.'],
    [['1899-12-31', '1900-01-02'], 'Choose a From date and a To date.'],
    [['9999-12-30', '9999-12-31'], 'Choose a From date and a To date.'],
    [['2026-12-21', '2026-12-20'], 'Choose a To date on or after the From date.'],
    [['2026-01-01', '2026-03-04'], 'Pause at most 62 days at a time.']
  ];
  for (const [[from, to], message] of cases) {
    a.submit(from, to);
    assert.equal(a.error(), message, from + ' to ' + to);
    assert.equal(a.status(), '');
  }
  assert.equal(a.log.sets.length, 0);
  assert.equal(a.log.changes, 0);
  // 62 days exactly is allowed.
  a.submit('2026-01-01', '2026-03-03');
  assert.equal(a.error(), '');
  assert.deepEqual(Rules.ranges(a.value()).map(r => r.days), [62]);
});

test('Days already paused are not saved again, and more than 366 paused days are refused', () => {
  let v = {paused:{}};
  for (let m = 0; m < 6; m++) {                       // 6 runs of 61 days, 366 in all
    const from = new Date(Date.UTC(2020, 0, 1) + m * 70 * 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.UTC(2020, 0, 1) + (m * 70 + 60) * 86400000).toISOString().slice(0, 10);
    v = Rules.set(v, from, to, true, 100 + m);
  }
  assert.equal(Rules.ranges(v).reduce((n, r) => n + r.days, 0), 366);
  const a = app({stored:v});
  a.S.open(a.trigger);
  a.submit('2020-01-01', '2020-01-05');
  assert.equal(a.error(), '');
  assert.equal(a.status(), 'Those days are already paused.');
  a.submit('2020-01-01', '2020-01-01');
  assert.equal(a.status(), 'That day is already paused.');
  a.submit('2026-12-17', '2026-12-17');
  assert.equal(a.error(), 'At most 366 days can be paused. Resume some first.');
  assert.equal(a.log.sets.length, 0);
  // Resuming one range makes room again.
  a.resume(0);
  a.submit('2026-12-17', '2026-12-17');
  assert.equal(a.error(), '');
  assert.equal(a.log.sets.length, 2);
});

test('A read-only tab, a signed-out page and a failed device save never report a pause', () => {
  const ro = app({writer:false});
  ro.S.open(ro.trigger);
  ro.submit('2026-12-20', '2026-12-21');
  assert.equal(ro.error(), 'This tab is read-only. Choose Use here to save in this tab.');
  assert.equal(ro.status(), '');
  assert.equal(ro.log.changes, 0);
  assert.equal(ro.ranges().length, 0);
  assert.equal(ro.from().value, '2026-12-20', 'the chosen dates stay for a retry');
  ro.set({writer:true});
  ro.submit();
  assert.equal(ro.error(), '');
  assert.equal(ro.ranges().length, 1);

  const out = app({account:null});
  out.S.open(out.trigger);
  out.submit('2026-12-20', '2026-12-21');
  assert.equal(out.error(), 'Sign in to save a pause.');
  assert.equal(out.log.sets.length, 0);

  const full = app({saveOK:false});
  full.S.open(full.trigger);
  full.submit('2026-12-20', '2026-12-21');
  assert.equal(full.error(), 'Couldn’t save on this device. Free some space and try again.');
  assert.deepEqual(full.log.reverts, ['streak']);
  assert.deepEqual(Rules.ranges(full.value()), [], 'put back to what is stored');
  assert.equal(full.ranges().length, 0, 'the list shows what is on disk');
  assert.equal(full.log.changes, 0);

  const resumeRO = app({stored:Rules.set({paused:{}}, '2026-12-01', '2026-12-02', true, 9), writer:false});
  resumeRO.S.open(resumeRO.trigger);
  resumeRO.resume(0);
  assert.equal(resumeRO.error(), 'This tab is read-only. Choose Use here to save in this tab.');
  assert.equal(resumeRO.ranges().length, 1);
});

test('Closing returns focus to the trigger; reopening resets the dates and messages', () => {
  const a = app();
  a.S.open(a.trigger);
  a.submit('2026-12-21', '2026-12-20');
  assert.notEqual(a.error(), '');
  a.dialog().find(n => n.tagName === 'BUTTON' && n.textContent === 'Close').onclick();
  assert.equal(a.dialog().open, false);
  assert.equal(a.doc.activeElement, a.trigger);
  const other = new Node('button', a.doc);
  a.S.open(other);
  assert.equal(a.error(), '');
  assert.equal(a.from().value, '2026-12-17');
  assert.equal(a.to().value, '2026-12-17');
  a.dialog().close();                                   // Escape closes the dialog the same way
  assert.equal(a.doc.activeElement, other);
});

test('Changing From past To moves To along; hostile stored values read as nothing paused', () => {
  const a = app({stored:{paused:{'2026-12-01':[1, 'x'], '__proto__':[1, 5], 'nope':[1, 5], '2026-12-02':[2, 5]}}});
  a.S.open(a.trigger);
  assert.equal(a.ranges().length, 0);
  a.from().value = '2026-12-25';
  a.from().onchange();
  assert.equal(a.to().value, '2026-12-25');
  a.from().value = '2026-12-20';
  a.from().onchange();
  assert.equal(a.to().value, '2026-12-25', 'an earlier From leaves To alone');
  for (const bad of [null, 'streak', 42, [], {paused:null}]) {
    const b = app({stored:bad});
    b.S.open(b.trigger);
    assert.equal(b.ranges().length, 0);
  }
});

test('Open before init, or with a bad init, does nothing; a failing today() falls back to the device date', () => {
  const doc = {activeElement:null, createElement:tag => new Node(tag, doc)};
  doc.body = new Node('body', doc);
  const ctx = vm.createContext({window:{AppState:{streak:Rules}}, document:doc, Date, Intl, console});
  vm.runInContext(read('streak.js'), ctx);
  assert.equal(ctx.window.Streak.open(null), false);
  assert.equal(ctx.window.Streak.init(null), false);
  assert.equal(ctx.window.Streak.open(null), false);
  assert.equal(doc.body.children.length, 0);
  ctx.window.Streak.init({state:{get:() => undefined, account:() => 'u', set:v => v, isSaved:() => true}, today() { throw new Error('x'); }});
  assert.equal(ctx.window.Streak.open(null), true);
  const from = doc.body.find(n => n.tagName === 'INPUT' && n.name === 'from');
  assert.match(from.value, /^\d{4}-\d{2}-\d{2}$/);
});

test('Regression: coalesced pause longer than 62 days can still be resumed cleanly', () => {
  let s = Rules.set({paused:{}}, '2026-01-01', '2026-02-28', true, 10);
  s = Rules.set(s, '2026-03-01', '2026-03-10', true, 20);
  assert.deepEqual(Rules.ranges(s), [{from:'2026-01-01', to:'2026-03-10', days:69}]);
  const a = app({stored:s});
  a.S.open(a.trigger);
  assert.equal(a.ranges().length, 1);
  a.resume(0);
  assert.equal(a.error(), '');
  assert.deepEqual(Rules.ranges(a.value()), [], 'all 69 paused days resumed in one save');
});
