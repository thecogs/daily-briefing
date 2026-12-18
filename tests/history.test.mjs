import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import history from '../history.js';

const {period, shift, nextMonth} = history;
const context = {window:{}, console, setTimeout:()=>0, clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),context);
const {DaySync, AppState} = context.window;

function model(today, store, items = {}, cardio = {}) {
  return {
    store, recordedDay:key=>DaySync.isDayKey(key) && !!store[key] && AppState.habits.daySaved(store[key],cardio[key]),
    countDay(key, state) {
      const plan = AppState.habits.planFor(items, key, today, state);
      return {plan, total:plan.length, done:plan.filter(id=>state[id]).length};
    }
  };
}

test('Calendar paging clamps the date to the destination month', () => {
  assert.equal(nextMonth('2028-01-31',1),'2028-02-29');
  assert.equal(nextMonth('2027-03-31',-1),'2027-02-28');
  assert.equal(nextMonth('2026-12-15',1),'2027-01-15');
  assert.equal(nextMonth('2027-01-15',-1),'2026-12-15');
});

test('Civil dates survive daylight-saving transitions and year boundaries', () => {
  assert.equal(shift('2026-03-08',1),'2026-03-09');
  assert.equal(shift('2026-11-01',1),'2026-11-02');
  assert.equal(shift('2027-01-01',-1),'2026-12-31');
});

test('Trends follow saved plans, exclude unscheduled checks, and preserve unknown days as gaps', () => {
  const today = '2026-12-12';
  const store = Object.freeze({
    '2026-12-09': {_plan:{pray:23,book:18,'c-math':3},pray:true,book:true,_learn:{demo:true}},
    '2026-12-11': {_plan:{pray:24,'c-math':3},pray:true,'c-math':true},
    '2026-12-13': {_plan:{pray:25},pray:true}
  });
  const stats = period(model(today,store),today,'2026-12-09','2026-12-13');
  assert.deepEqual([stats.done,stats.total,stats.recorded],[2,3,2]);
  assert.equal(stats.days.length,5);
  assert.equal(stats.days[1].counts,null);
  assert.equal(stats.days[4].counts,null);
  assert.deepEqual([...stats.habits.keys()],['pray','c-math']);
  assert.equal(stats.habits.get('pray').total,1);
  assert.deepEqual([...stats.habits.get('c-math').days.values()],[false,true]);
});

test('The old 14-habit list, an all-off plan and the current list each retain their own rules', () => {
  const today = '2026-12-12';
  const store = {
    '2026-12-10': {book:true},
    '2026-12-11': {_plan:{book:0},book:true},
    [today]: {_plan:{book:1},book:true,pray:true}
  };
  const stats = period(model(today,store,{book:{hidden:true,t:1}}),today,'2026-12-10',today);
  assert.deepEqual(stats.days.map(d=>d.counts.total),[14,0,13]);
  assert.equal(stats.recorded,3);
  assert.equal(stats.habits.get('book').total,1);
  assert.equal(stats.done,2);
});

test('No habits, no records and the AppState row never create completions', () => {
  const today='1970-01-03';
  const data = model(today,{'1970-01-01':{pray:true,_state:{}},'1970-01-02':{_plan:{}}});
  const stats = period(data,today,'1970-01-01',today);
  assert.deepEqual([stats.habits.size,stats.total,stats.done,stats.recorded],[0,0,0,1]);
});

test('Calendar and Trends agree across a month boundary without double-counting extra ticks', () => {
  const today = '2028-03-02';
  const data = model(today,{
    '2028-02-29': {_plan:{pray:1,book:0},pray:true,book:true},
    '2028-03-01': {_plan:{pray:1,book:1},book:true}
  });
  const calendar = period(data,today,'2028-02-29',today,false);
  const trends = period(data,today,'2028-02-29',today);
  assert.deepEqual([calendar.done, calendar.total, calendar.recorded],[2,3,2]);
  assert.deepEqual(calendar.days,trends.days);
  assert.equal(calendar.habits.size,0);
  assert.equal(trends.habits.size,2);
});

test('A new day stays unrecorded until the first saved task or cardio entry', () => {
  const today = '2026-12-12';
  const store = {[today]:{}};
  const stats = cardio => period(model(today,store,{},cardio),today,today,today);
  assert.equal(stats({[today]:{}}).recorded,0);
  assert.equal(stats({}).total,0);
  assert.equal(stats({[today]:{minutes:30}}).recorded,1);
  store[today].pray = true;
  assert.equal(stats({}).done,1);
});

// ---- Journal line, "On this day" and paused days (architecture spec 8.4 and 9) ----

const {onThisDay} = history;
const clean = AppState.journal.clean;
const line = (text, t = 5) => ({text, t});

test('onThisDay: same month and day in earlier years, most recent first, at most five', () => {
  const store = {
    '2019-12-17': {_journal:line('Snow on the hills')},
    '2020-12-17': {_journal:line('First frost')},
    '2021-12-17': {_journal:line('Quiet day')},
    '2022-12-17': {_journal:line('Long walk')},
    '2023-12-17': {_journal:line('Read by the fire')},
    '2024-12-17': {_journal:line('Bread came out well')},
    '2025-12-17': {_journal:line('  Trimmed  ')},
    '2026-12-17': {_journal:line('Today is not a memory')},
    '2027-12-17': {_journal:line('Nor is the future')},
    '2025-12-16': {_journal:line('Wrong day')},
    '2025-11-17': {_journal:line('Wrong month')}
  };
  const got = onThisDay(store, '2026-12-17', clean);
  assert.deepEqual(got.map(e => e.day), ['2025-12-17','2024-12-17','2023-12-17','2022-12-17','2021-12-17']);
  assert.equal(got[0].text, 'Trimmed');
  assert.deepEqual(Object.keys(got[0]).sort(), ['day','text']);
});

test('onThisDay: Feb 29 matches only Feb 29, and Feb 28 never pulls in a leap day', () => {
  const store = {
    '2024-02-29': {_journal:line('Leap day')},
    '2024-02-28': {_journal:line('Day before')},
    '2025-02-28': {_journal:line('Ordinary 28th')},
    '2025-03-01': {_journal:line('March')}
  };
  assert.deepEqual(onThisDay(store, '2028-02-29', clean).map(e => e.text), ['Leap day']);
  assert.deepEqual(onThisDay(store, '2027-02-28', clean).map(e => e.text), ['Ordinary 28th','Day before']);
  assert.deepEqual(onThisDay(store, '2027-03-01', clean).map(e => e.text), ['March']);
});

test('onThisDay: invalid lines, hostile stores and bad arguments give nothing and never throw', () => {
  const trap = {};
  Object.defineProperty(trap, '_journal', {get() { throw new Error('boom'); }, enumerable:true});
  const store = {
    '1970-01-01': {_journal:line('Sentinel row'), _state:{}},
    '2025-12-17': {_journal:{text:'Too\nmany lines', t:5}},
    '2024-12-17': {_journal:{text:'x'.repeat(281), t:5}},
    '2023-12-17': {_journal:{text:'No stamp'}},
    '2022-12-17': trap,
    '2021-12-17': null,
    '2020-12-17': 'not a day',
    '2019-12-17': {_journal:line('Kept')},
    '2019-12-17x': {_journal:line('Bad key')},
    'constructor': {_journal:line('Proto')},
    '2018-02-31': {_journal:line('Not a real date')}
  };
  assert.deepEqual(onThisDay(store, '2026-12-17', clean), [{day:'2019-12-17', text:'Kept'}]);
  assert.deepEqual(onThisDay(store, '2026-12-17', () => { throw new Error('clean'); }), []);
  assert.deepEqual(onThisDay(store, '2026-12-17', null), []);
  assert.deepEqual(onThisDay(null, '2026-12-17', clean), []);
  assert.deepEqual(onThisDay(store, 'yesterday', clean), []);
  assert.deepEqual(onThisDay(store, '2026-02-31', clean), []);
  const hostile = new Proxy({}, {ownKeys() { throw new Error('keys'); }});
  assert.deepEqual(onThisDay(hostile, '2026-12-17', clean), []);
  assert.deepEqual(onThisDay({'1970-01-01':{_journal:line('x')}}, '1971-01-01', clean), []);
  assert.deepEqual(onThisDay({'2025-12-17':{_journal:line('Only a string clean')}}, '2026-12-17', v => v.text), [{day:'2025-12-17', text:'Only a string clean'}]);
});

// A small DOM: enough of Element, selectors and document for history.js's render().
class Node {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.parentElement = null;
    this.attrs = {}; this.dataset = {}; this.style = {setProperty(k, v) { this[k] = v; }};
    this.hidden = false; this.disabled = false; this._text = ''; this.className = '';
    const self = this;
    this.classList = {
      add(...c) { const s = new Set(self.className.split(' ').filter(Boolean)); c.forEach(x => s.add(x)); self.className = [...s].join(' '); },
      remove(...c) { self.className = self.className.split(' ').filter(x => x && !c.includes(x)).join(' '); },
      contains(c) { return self.className.split(' ').includes(c); }
    };
  }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children.forEach(c => c.parentElement = null); this.children = []; }
  set innerHTML(v) { this.children = []; this.append(new Node('circle', this.ownerDocument), new Node('circle', this.ownerDocument)); }
  get lastElementChild() { return this.children.at(-1) || null; }
  get childElementCount() { return this.children.length; }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n === this.ownerDocument.root; }
  setAttribute(k, v) { if (k === 'id') this.id = v; else if (k === 'class') this.className = String(v); else this.attrs[k] = String(v); }
  getAttribute(k) { return k === 'id' ? this.id || null : k === 'class' ? this.className : this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k === 'hidden' ? this.hidden : k in this.attrs; }
  _detach(n) { if (n.parentElement) n.parentElement.children = n.parentElement.children.filter(c => c !== n); n.parentElement = this; return n; }
  append(...nodes) { for (const n of nodes) { if (typeof n === 'string') { this._text += n; continue; } this.children.push(this._detach(n)); } }
  prepend(...nodes) { for (const n of nodes.reverse()) this.children.unshift(this._detach(n)); }
  replaceChildren(...nodes) { this.children.forEach(c => c.parentElement = null); this.children = []; this.append(...nodes); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; }
  _insert(n, offset) {
    const p = this.parentElement; n.remove(); n.parentElement = p;
    p.children.splice(p.children.indexOf(this) + offset, 0, n);
  }
  after(n) { this._insert(n, 1); }
  before(n) { this._insert(n, 0); }
  contains(n) { for (; n; n = n.parentElement) if (n === this) return true; return false; }
  focus() { this.ownerDocument.activeElement = this; }
  getClientRects() { return [1]; }
  scrollIntoView() {}
  matches(sel) { return sel.split(',').some(s => matchChain(this, parse(s.trim()), null)); }
  closest(sel) { for (let n = this; n; n = n.parentElement) if (n.matches(sel)) return n; return null; }
  get descendants() { return this.children.flatMap(c => [c, ...c.descendants]); }
  querySelectorAll(sel) { return this.descendants.filter(n => sel.split(',').some(s => matchChain(n, parse(s.trim()), this))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
// Selectors: compound parts (tag, #id, .class, [attr], [attr="v"], :scope, :not([attr])) joined by ' ' or ' > '.
function parse(sel) {
  const steps = [];
  let comb = ' ';
  for (const tok of sel.replace(/\s*>\s*/g, ' > ').split(/\s+/)) {
    if (tok === '>') { comb = '>'; continue; }
    steps.push({comb, parts: tok.match(/:not\(\[[^\]]+\]\)|:scope|\[[^\]]+\]|[#.]?[\w-]+/g)});
    comb = ' ';
  }
  return steps;
}
function compound(n, parts, scope) {
  return parts.every(p => {
    if (p === ':scope') return n === scope;
    if (p.startsWith(':not(')) return !compound(n, [p.slice(5, -1)], scope);
    if (p[0] === '#') return n.id === p.slice(1);
    if (p[0] === '.') return n.classList.contains(p.slice(1));
    if (p[0] === '[') {
      const [, k, v] = p.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      return v === undefined ? n.hasAttribute(k) : n.getAttribute(k) === v;
    }
    return n.tagName === p.toUpperCase();
  });
}
function matchChain(n, steps, scope, i = steps.length - 1) {
  if (!n || !compound(n, steps[i].parts, scope)) return false;
  if (i === 0) return true;
  if (steps[i].comb === '>') return matchChain(n.parentElement, steps, scope, i - 1);
  for (let p = n.parentElement; p; p = p.parentElement) if (matchChain(p, steps, scope, i - 1)) return true;
  return false;
}
function page() {
  const doc = {activeElement:null};
  doc.createElement = tag => new Node(tag, doc);
  doc.createElementNS = (_, tag) => new Node(tag, doc);
  doc.root = new Node('html', doc);
  doc.body = doc.createElement('body');
  doc.root.append(doc.body);
  doc.getElementById = id => doc.root.descendants.find(n => n.id === id) || null;
  doc.querySelector = sel => doc.root.querySelector(sel);
  const view = doc.createElement('section'); view.id = 'view-history';
  const header = doc.createElement('header');
  const week = doc.createElement('div'); week.id = 'historyWeek';
  const list = doc.createElement('div'); list.id = 'historyList';
  view.append(header, week, list);
  doc.body.append(view);
  const ctx = vm.createContext({window:{}, document:doc, console, requestAnimationFrame:() => 0});
  vm.runInContext(readFileSync(new URL('../history.js', import.meta.url), 'utf8'), ctx);
  // The shell's list: one .hist-day per recorded day, newest first, as renderHistoryTab builds it.
  function entries(keys) {
    list.replaceChildren(...keys.map(k => {
      const day = doc.createElement('div'); day.className = 'hist-day'; day.id = 'entry-' + k;
      const head = doc.createElement('div'); head.className = 'hist-day-head'; head.textContent = k;
      const chips = doc.createElement('div'); chips.className = 'hist-chips';
      day.append(head, chips);
      return day;
    }));
  }
  const H = ctx.window.BriefHistory;
  return {doc, view, header, week, list, entries, H,
    mode(name) { header.querySelector('.bh-picker').children.find(b => b.textContent === name).onclick(); },
    days:() => doc.getElementById('historyPeriod').querySelectorAll('.bh-grid button')};
}
function data(today, store, extra = {}) {
  return {...model(today, store), todayKey:() => today, habitMeta:id => ({label:id}), ...extra};
}

test('render: each day shows its reflection line once, as text, right after the heading', () => {
  const today = '2026-12-17';
  const store = {
    '2026-12-17': {pray:true, _journal:line('<b>not bold</b> & safe')},
    '2026-12-16': {pray:true},
    '2026-12-15': {pray:true, _journal:line('Plain string accepted too')}
  };
  const p = page();
  p.entries(Object.keys(store));
  const calls = [];
  const journal = key => {
    calls.push(key);
    if (key === '2026-12-15') return 'Plain string accepted too';
    return clean(store[key]?._journal);
  };
  p.H.render(data(today, store, {journal}));
  p.H.render(data(today, store, {journal}));           // a second render never doubles the line
  const lines = p.list.querySelectorAll('.bh-journal');
  assert.equal(lines.length, 2);
  const first = p.doc.getElementById('entry-2026-12-17');
  assert.equal(first.children[1].className, 'bh-journal');
  assert.equal(first.children[1].tagName, 'P');
  assert.equal(first.children[1].textContent, '<b>not bold</b> & safe');
  assert.equal(first.children[1].children.length, 0, 'text only, no parsed markup');
  assert.equal(p.doc.getElementById('entry-2026-12-16').querySelector('.bh-journal'), null);
  assert.equal(p.doc.getElementById('entry-2026-12-15').querySelector('.bh-journal').textContent, 'Plain string accepted too');
  assert.ok(calls.includes('2026-12-16'));
});

test('render: without the new callbacks, or with failing ones, History draws as before', () => {
  const today = '2026-12-17';
  const store = {'2026-12-17': {pray:true, _journal:line('Hidden without a callback')}, '2025-12-17': {_journal:line('Memory')}};
  for (const extra of [{}, {journal:() => { throw new Error('x'); }, paused:() => { throw new Error('y'); }}, {journal:'nope', paused:42}]) {
    const p = page();
    p.entries(['2026-12-17']);
    p.H.render(data(today, store, extra));
    assert.equal(p.list.querySelector('.bh-journal'), null);
    assert.equal(p.doc.getElementById('historyOnThisDay'), null);
    p.mode('Month');
    assert.ok(p.days().length >= 28);
    assert.ok(p.days().every(b => !b.classList.contains('bh-paused') && !/paused/.test(b.getAttribute('aria-label'))));
  }
});

test('render: "On this day" sits above the list in Week and Month, and hides in Trends', () => {
  const today = '2026-12-17';
  const store = {
    '2026-12-17': {pray:true},
    '2025-12-17': {pray:true, _journal:line('Last year')},
    '2024-12-17': {_journal:line('Two years ago')},
    '2025-12-16': {_journal:line('Not today')}
  };
  const p = page();
  p.entries(['2026-12-17', '2025-12-17']);
  const journal = key => clean(store[key]?._journal);
  p.H.render(data(today, store, {journal}));
  const section = p.doc.getElementById('historyOnThisDay');
  assert.ok(section);
  assert.equal(section.tagName, 'SECTION');
  assert.ok(section.classList.contains('bh-onthisday'));
  const siblings = p.view.children;
  assert.equal(siblings.indexOf(section) + 1, siblings.indexOf(p.list), 'directly above the list');
  assert.equal(section.hidden, false);
  const items = section.querySelectorAll('li');
  assert.deepEqual(items.map(li => li.querySelector('.bh-otd-text').textContent), ['Last year', 'Two years ago']);
  assert.ok(items.every(li => li.querySelector('.bh-otd-year').textContent.length > 0));
  assert.equal(section.getAttribute('aria-labelledby'), section.querySelector('h3').id);
  p.mode('Month');
  assert.equal(section.hidden, false);
  p.mode('Trends');
  assert.equal(section.hidden, true);
  p.mode('Week');
  assert.equal(section.hidden, false);
  p.H.render(data(today, store, {journal}));
  assert.equal(p.view.querySelectorAll('.bh-onthisday').length, 1, 'one section after a re-render');
  // Nothing from earlier years: no section at all.
  p.H.render(data('2026-12-18', store, {journal}));
  assert.equal(p.doc.getElementById('historyOnThisDay'), null);
});

test('render: Month marks paused days in words and visually; History stays read-only', () => {
  const today = '2026-12-17';
  const store = {'2026-12-10': {pray:true}, '2026-12-11': {_plan:{pray:1}}};
  const streak = AppState.streak.set({paused:{}}, '2026-12-11', '2026-12-12', true, 1000);
  const paused = key => AppState.streak.isPaused(streak, key);
  const p = page();
  p.entries(['2026-12-11', '2026-12-10']);
  const frozen = JSON.stringify(store);
  p.H.render(data(today, store, {paused}));
  p.mode('Month');
  const marked = p.days().filter(b => b.classList.contains('bh-paused'));
  assert.equal(marked.length, 2);
  for (const b of marked) {
    assert.match(b.getAttribute('aria-label'), /, streak paused$/);
    const mark = b.querySelector('.bh-pause-mark');
    assert.equal(mark.getAttribute('aria-hidden'), 'true');
  }
  assert.match(marked[0].getAttribute('aria-label'), /December 11/);
  const plain = p.days().filter(b => !b.classList.contains('bh-paused'));
  assert.ok(plain.every(b => !/paused/.test(b.getAttribute('aria-label')) && !b.querySelector('.bh-pause-mark')));
  const summary = p.doc.getElementById('historyPeriod').querySelector('.bh-paused-count');
  assert.equal(summary.textContent, '2 days with the streak paused');
  assert.equal(JSON.stringify(store), frozen, 'store untouched');
  assert.equal(p.doc.root.querySelectorAll('[data-streak-write]').length, 0, 'no saving control in History');
});

test('render: a paused future day is still described, and a month with none has no paused count', () => {
  const today = '2026-12-17';
  const p = page();
  p.entries([]);
  p.H.render(data(today, {}, {paused:key => key === '2026-12-24'}));
  p.mode('Month');
  const b = p.days().find(x => /December 24/.test(x.getAttribute('aria-label')));
  assert.equal(b.disabled, true);
  assert.match(b.getAttribute('aria-label'), /Upcoming, streak paused$/);
  const q = page();
  q.entries([]);
  q.H.render(data(today, {}, {paused:() => false}));
  q.mode('Month');
  assert.equal(q.doc.getElementById('historyPeriod').querySelector('.bh-paused-count'), null);
});

test('browser global exposes BriefHistory.onThisDay for the shell journal hook', () => {
  const p = page();
  assert.equal(typeof p.H.onThisDay, 'function');
  const store = {
    '2026-12-17': {_journal:line('Today')},
    '2025-12-17': {_journal:line('Last year')},
    '2024-12-17': {_journal:line('Two years ago')}
  };
  assert.deepEqual(Array.from(p.H.onThisDay(store, '2026-12-17', clean), r => ({day:r.day, text:r.text})), [
    {day:'2025-12-17', text:'Last year'},
    {day:'2024-12-17', text:'Two years ago'}
  ]);
});
