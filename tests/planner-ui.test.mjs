// PlannerUI against the real agenda model, in a small fake DOM. No network or browser dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// Objects from the vm sandbox have that realm's prototypes; compare their JSON form.
const plain = v => v === undefined ? v : JSON.parse(JSON.stringify(v));
const same = (a, b, msg) => assert.deepEqual(plain(a), plain(b), msg);
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

class Node {
  constructor(tag) {
    this.tag = tag; this.childNodes = []; this.dataset = {}; this.attrs = {};
    this.className = ''; this.value = ''; this.hidden = false; this.disabled = false;
  }
  append(...kids) { for (const k of kids) { k.parentNode = this; this.childNodes.push(k); } }
  replaceChildren(...kids) { this.childNodes = []; this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  focus() { Node.active = this; }
  get nodes() { return [this, ...this.childNodes.flatMap(n => n.nodes || [n])]; }
  get text() {
    if (this.tag === '#text') return this.textContent;
    return [this.textContent, ...this.childNodes.map(n => n.text)].filter(Boolean).join(' ');
  }
  all(cls) { return this.nodes.filter(n => n.className?.split?.(' ').includes(cls)); }
  find(fn) { return this.nodes.find(fn); }
  byLabel(text) { return this.nodes.find(n => n.attrs?.['aria-label'] === text); }
}

function load() {
  const window = {};
  const document = {
    createElement: tag => new Node(tag),
    createTextNode: text => Object.assign(new Node('#text'), {textContent: text})
  };
  const env = vm.createContext({window, document, URL, crypto, console, setTimeout() {}, clearTimeout() {}});
  vm.runInContext(read('state.js'), env);
  vm.runInContext(read('planner-ui.js'), env);
  return {UI: window.PlannerUI, A: window.AppState.agenda};
}
const {UI, A} = load();
const today = '2026-12-17';            // a Thursday
const id = n => 'p-' + String(n).padStart(24, '0');
let clock = 1000;
// A saved row from the real model, as a selector hands it out (with id).
function make(patch, n = 1, src = {}) {
  const next = A.edit(src, id(n), {title: 'Task', day: today, ...patch}, 0, ++clock);
  assert.ok(next, 'row ' + JSON.stringify(patch));
  return {src: next, row: {...next[id(n)], id: id(n)}};
}
// A host save(): edits with the row as expected and records the call.
function host(src) {
  const calls = [];
  const h = {
    src, calls, refuse: false,
    save(row, patch, label, undo) {
      calls.push({row, patch, label, undo});
      if (h.refuse) return false;
      const next = A.edit(h.src, row.id, patch, row, ++clock);
      if (!next) return false;
      h.src = next;
      return {...next[row.id], id: row.id};
    },
    undo(i = calls.length - 1) {
      const c = calls[i], cur = {...h.src[c.row.id], id: c.row.id};
      const next = A.edit(h.src, c.row.id, c.undo, cur, ++clock);
      assert.ok(next, 'undo applies: ' + JSON.stringify(c.undo));
      h.src = next;
      return next[c.row.id];
    }
  };
  return h;
}
const form = () => new Node('form');

test('no HTML parsing in planner-ui.js and only theme tokens in planner.css', () => {
  const js = read('planner-ui.js');
  for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'localStorage', 'AppState.set', 'Writer'])
    assert.ok(!js.includes(bad), 'planner-ui.js uses ' + bad);
  assert.ok(!/max\s*=\s*"9999-12-31"/.test(js));
  const css = read('planner.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css), 'no hex colours');
  assert.ok(!/\b(?:rgba?|hsla?|oklch|lab|lch|hwb)\(/i.test(css), 'no literal colour functions');
  assert.ok(!/:\s*(?:white|black|red|green|blue|gray|grey)\b/i.test(css), 'no named colours');
  const html = read('index.html');
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)/g))
    assert.ok(html.includes(name + ':') || html.includes(name + ' :'), name + ' is a token in index.html');
  assert.match(css, /pointer:\s*coarse/);
  assert.match(css, /min-height:44px/);
});

test('dayLabel prints Someday, relative days and dates', () => {
  assert.equal(UI.dayLabel({day: A.SOMEDAY}, today), 'Someday');
  assert.equal(UI.dayLabel(A.SOMEDAY, today), 'Someday');
  assert.equal(UI.dayLabel({day: A.SOMEDAY, kind: 'event'}, today), 'Dec 31, 9999');
  assert.equal(UI.dayLabel({day: today}, today), 'Today');
  assert.equal(UI.dayLabel('2026-12-18', today), 'Tomorrow');
  assert.equal(UI.dayLabel('2026-12-16', today), 'Yesterday');
  assert.equal(UI.dayLabel('2026-12-25', today), 'Dec 25');
  assert.equal(UI.dayLabel('2027-01-04', today), 'Jan 4, 2027');
  assert.equal(UI.dayLabel('2027-01-04'), 'Jan 4');
  assert.equal(UI.dayLabel({day: '9999-12-30'}, '9999-12-30'), 'Today');
  assert.equal(UI.dayLabel('2026-02-30', today), '');
  assert.equal(UI.dayLabel(null, today), '');
  assert.equal(UI.dayLabel({}, today), '');
});

test('repeatLabel covers every rule shape', () => {
  const cases = [
    [{unit: 'day'}, 'Every day'],
    [{unit: 'day', every: 3}, 'Every 3 days'],
    [{unit: 'week', days: [1]}, 'Every Mon'],
    [{unit: 'week', days: [4, 2]}, 'Every Tue, Thu'],
    [{unit: 'week', days: [0, 1]}, 'Every Mon, Sun'],
    [{unit: 'week', days: [1, 2, 3, 4, 5]}, 'Every weekday'],
    [{unit: 'week', days: [0, 1, 2, 3, 4, 5, 6]}, 'Every day'],
    [{unit: 'week'}, 'Every week'],
    [{unit: 'week', every: 2}, 'Every 2 weeks'],
    [{unit: 'week', every: 2, days: [2, 4]}, 'Every 2 weeks on Tue, Thu'],
    [{unit: 'month'}, 'Every month'],
    [{unit: 'month', every: 6}, 'Every 6 months'],
    [{unit: 'year'}, 'Every year'],
    [{unit: 'day', every: 3, after: true}, 'Every 3 days after completion'],
    [{unit: 'week', days: [1], until: '2027-06-01'}, 'Every Mon until Jun 1, 2027'],
    [{unit: 'month', after: true, until: '2026-12-31'}, 'Every month after completion until Dec 31']
  ];
  for (const [spec, label] of cases) assert.equal(UI.repeatLabel(spec, today), label, JSON.stringify(spec));
  // A stored rule: a weekly rule without days repeats on the weekday of its date.
  assert.equal(UI.repeatLabel(A.rule({unit: 'week'}, today, id(1)), today), 'Every Thu');
  assert.equal(UI.repeatLabel(A.rule({unit: 'week', every: 2}, today, id(1)), today), 'Every 2 weeks');
  assert.equal(UI.repeatLabel(A.rule({unit: 'month'}, today, id(1)), today), 'Every month');
  assert.equal(UI.repeatLabel(A.rule({unit: 'day', every: 2, after: true, until: '2027-01-31'}, today, id(1)), today),
    'Every 2 days after completion until Jan 31, 2027');
  for (const bad of [null, undefined, 3, 'day', {}, {unit: 'hour'}, {unit: 'day', every: 0}, {unit: 'day', every: 1000},
    {unit: 'month', days: [1]}, {unit: 'day', until: '2026-02-30'}, {s: 'bad', unit: 'day'}])
    assert.equal(UI.repeatLabel(bad, today), '', JSON.stringify(bad));
});

test('badges show each state in words with data-state, and nothing for an empty row', () => {
  const badgesOf = row => {
    const p = new Node('div'), out = UI.badges(p, row, today);
    return {p, out, list: out ? out.childNodes.map(b => [b.dataset.kind, b.textContent, b.dataset.state || '']) : []};
  };
  const plain = badgesOf(make({}).row);
  assert.equal(plain.out, null);
  assert.equal(plain.p.childNodes.length, 0);

  const states = [
    ['2026-12-10', 'late', 'Past deadline · Dec 10'],
    [today, 'today', 'Deadline today'],
    ['2026-12-18', 'soon', 'Deadline tomorrow'],
    ['2026-12-20', 'soon', 'Deadline Dec 20'],
    ['2026-12-21', 'later', 'Deadline Dec 21'],
    ['2027-02-01', 'later', 'Deadline Feb 1, 2027']
  ];
  for (const [deadline, state, text] of states) {
    const {p, out, list} = badgesOf(make({deadline}).row);
    assert.equal(out.className, 'pl-badges');
    assert.equal(p.childNodes[0], out);
    same(list, [['deadline', text, state]]);
  }

  let {src, row} = make({title: '<img src=x onerror=alert(1)>', deadline: '2026-12-10', note: 'See https://example.com',
    rec: A.rule({unit: 'week', days: [2, 4]}, today, id(1)),
    steps: {s00000001: {text: 'One'}, s00000002: {text: 'Two'}}});
  src = A.edit(src, id(1), {steps: {s00000001: {on: true}}}, row, ++clock);
  row = {...src[id(1)], id: id(1)};
  same(badgesOf(row).list, [
    ['deadline', 'Past deadline · Dec 10', 'late'], ['repeat', 'Every Tue, Thu', ''],
    ['steps', '1/2 steps', ''], ['note', 'Note', '']
  ]);
  src = A.edit(src, id(1), {steps: {s00000002: {on: true}}}, row, ++clock);
  same(badgesOf({...src[id(1)], id: id(1)}).list.find(b => b[0] === 'steps'), ['steps', '2/2 steps', 'done']);

  // Skipped: closed, so no deadline badge; the repeat stays visible.
  const skip = make({rec: A.rule({unit: 'day'}, today, id(2)), deadline: today}, 2);
  const closed = A.edit(skip.src, id(2), {done: today, skip: true, star: false}, skip.row, ++clock);
  same(badgesOf({...closed[id(2)], id: id(2)}).list, [['repeat', 'Every day', ''], ['skipped', 'Skipped', '']]);

  // Events ignore deadline, rule and steps even when a merge left them there.
  const event = {title: 'Show', day: today, kind: 'event', deadline: '2026-12-10', note: 'x',
    rec: A.rule({unit: 'day'}, today, id(3)), steps: {s00000001: {text: 'a', order: 0, t: 1}}, t: 5};
  same(badgesOf(event).list, [['note', 'Note', '']]);
  assert.equal(UI.badges(new Node('div'), {removed: true, t: 5}, today), null);
  assert.equal(UI.badges(new Node('div'), null, today), null);
});

test('note builds links only from noteParts, with safe attributes', () => {
  const p = new Node('div');
  const text = 'Read https://example.com/a?b=1. Not javascript:alert(1) or http://plain.example\nhttps://user:pw@evil.example <b>x</b>';
  const out = UI.note(p, text);
  assert.equal(out.className, 'pl-note');
  assert.equal(p.childNodes[0], out);
  const links = out.childNodes.filter(n => n.tag === 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].href, 'https://example.com/a?b=1');
  assert.equal(links[0].textContent, 'https://example.com/a?b=1');
  assert.equal(links[0].target, '_blank');
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.ok(out.childNodes.every(n => n.tag === 'a' || n.tag === '#text'));
  assert.equal(out.childNodes.map(n => n.textContent).join(''), text);
  same(out.childNodes.map(n => n.tag), A.noteParts(text).map(x => x.href ? 'a' : '#text'));
  for (const empty of ['', '   ', null, undefined, 5]) assert.equal(UI.note(new Node('div'), empty), null);
  const many = Array.from({length: 25}, (_, i) => 'https://e.example/' + i).join(' ');
  assert.equal(UI.note(new Node('div'), many).childNodes.filter(n => n.tag === 'a').length, 20);
});

test('noteField reads a clean note or shows an error', () => {
  const f = form(), get = UI.noteField(f, 'Old note');
  const area = f.find(n => n.tag === 'textarea'), error = f.all('pl-error')[0];
  assert.equal(get.wrap.parentNode, f);
  assert.equal(area.value, 'Old note');
  assert.equal(area.maxLength, A.NOTE_MAX);
  area.value = '  line one\r\nline\ttwo  ';
  assert.equal(get(), 'line one\nline two');
  area.value = '';
  assert.equal(get(), '');
  area.value = 'x'.repeat(A.NOTE_MAX + 1);
  assert.equal(get(), null);
  assert.match(error.textContent, /2000 characters \(now 2001\)/);
  assert.equal(area.getAttribute('aria-invalid'), 'true');
  assert.equal(Node.active, area);
  area.value = 'bell\u0007';
  assert.equal(get(), null);
  area.value = 'fine';
  assert.equal(get(), 'fine');
  assert.equal(error.textContent, '');
  assert.equal(area.getAttribute('aria-invalid'), 'false');
  assert.equal(UI.noteField(form(), null)(), '');
});

test('deadlineField uses the real-date range and flags an early deadline', () => {
  let day = '2026-12-20';
  const f = form(), get = UI.deadlineField(f, '2026-12-19', {day: () => day});
  const input = f.find(n => n.tag === 'input'), hint = f.all('pl-hint')[0];
  assert.equal(input.type, 'date');
  assert.equal(input.min, '1900-01-01');
  assert.equal(input.max, '9999-12-30');
  assert.equal(get(), '2026-12-19');
  assert.equal(hint.textContent, 'This deadline is before the planned date.');
  day = '2026-12-18';
  get.update();
  assert.equal(hint.textContent, '');
  day = A.SOMEDAY;
  get.update();
  assert.equal(hint.textContent, '');
  f.byLabel('Clear deadline').onclick();
  assert.equal(input.value, '');
  assert.equal(get(), '');
  input.value = '9999-12-31';
  assert.equal(get(), null);
  assert.match(f.all('pl-error')[0].textContent, /Dec 30, 9999/);
  input.value = '2026-02-30';
  assert.equal(get(), null);
  input.value = '2027-01-05';
  assert.equal(get(), '2027-01-05');
  assert.equal(UI.deadlineField(form(), A.SOMEDAY).input.value, '');
  assert.equal(UI.deadlineField(form(), 'junk')(), '');
});

test('somedayField disables the date and time inputs while on', () => {
  const date = new Node('input'), time = new Node('input'), f = form();
  const get = UI.somedayField(f, true, [date, time]);
  assert.equal(get(), true);
  assert.equal(date.disabled, true);
  assert.equal(time.disabled, true);
  get.input.checked = false;
  get.input.onchange();
  assert.equal(get(), false);
  assert.equal(date.disabled, false);
  get.set(true);
  assert.equal(time.disabled, true);
  assert.equal(UI.somedayField(form(), false, date)(), false);
  assert.equal(date.disabled, false);
  assert.match(f.text, /Someday/);
});

test('repeatField reads a spec that rule() accepts, null for none, undefined on error', () => {
  let day = today;
  const f = form(), get = UI.repeatField(f, null, {day: () => day});
  const unit = f.find(n => n.tag === 'select'), every = f.find(n => n.type === 'number');
  const detail = f.all('pl-repeat-detail')[0], days = f.all('pl-day'), summary = f.all('pl-summary')[0];
  const after = f.find(n => n.type === 'checkbox'), until = f.find(n => n.type === 'date');
  assert.equal(get(), null);
  assert.equal(detail.hidden, true);
  assert.equal(until.max, '9999-12-30');
  same(days.map(d => d.textContent), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

  unit.value = 'week'; unit.onchange();
  assert.equal(detail.hidden, false);
  same(get(), {unit: 'week', every: 1});
  days[1].onclick(); days[3].onclick();
  assert.equal(days[1].getAttribute('aria-pressed'), 'true');
  assert.equal(summary.textContent, 'Every Tue, Thu');
  same(get(), {unit: 'week', every: 1, days: [2, 4]});
  assert.ok(A.rule(get(), day, id(1)));

  after.checked = true; after.onchange();
  assert.equal(get(), undefined);
  assert.match(f.all('pl-error')[0].textContent, /not both/);
  after.checked = false;
  days[1].onclick(); days[3].onclick();

  every.value = '0';
  assert.equal(get(), undefined);
  assert.equal(every.getAttribute('aria-invalid'), 'true');
  every.value = '2.5';
  assert.equal(get(), undefined);
  every.value = '3'; unit.value = 'day'; unit.onchange();
  assert.equal(f.all('pl-unit')[0].textContent, 'days');
  after.checked = true;
  same(get(), {unit: 'day', every: 3, after: true});

  until.value = '2026-12-01';
  assert.equal(get(), undefined);
  assert.match(f.all('pl-error')[0].textContent, /on or after/);
  until.value = '2027-03-01';
  same(get(), {unit: 'day', every: 3, after: true, until: '2027-03-01'});
  until.value = '9999-12-31';
  assert.equal(get(), undefined);
  until.value = '';

  day = A.SOMEDAY;
  assert.equal(get(), undefined);
  assert.match(f.all('pl-error')[0].textContent, /Someday/);
  day = today;
  every.value = '0';
  unit.value = ''; unit.onchange();
  assert.equal(every.disabled, true, 'hidden repeat interval is disabled so native validation cannot block Save');
  assert.equal(until.disabled, true);
  assert.equal(get(), null);
  assert.equal(f.all('pl-error')[0].textContent, '');
  unit.value = 'day'; unit.onchange();
  assert.equal(every.disabled, false, 'interval re-enables when repeat is chosen again');
  unit.value = ''; unit.onchange();

  // Prefilled from a stored rule: unchanged it reads back the same spec.
  const rec = A.rule({unit: 'week', every: 2, days: [1, 5], until: '2027-06-01'}, today, id(1));
  const g = form(), again = UI.repeatField(g, rec, {day: today});
  same(again(), A.repeatSpec(rec));
  same(A.rule(again(), today, id(1), rec), rec);
  same(UI.repeatField(form(), {unit: 'month', every: 2}, {day: today})(), {unit: 'month', every: 2});
});

test('scopeField reads all or one', () => {
  const f = form(), get = UI.scopeField(f);
  const radios = f.nodes.filter(n => n.type === 'radio');
  assert.equal(get(), 'all');
  assert.equal(radios[0].name, radios[1].name);
  assert.notEqual(radios[0].name, UI.scopeField(form()).wrap.nodes.find(n => n.type === 'radio').name, 'unique group per form');
  radios[0].checked = false; radios[1].checked = true;
  assert.equal(get(), 'one');
  assert.match(f.text, /All upcoming.*This one only/s);
});

test('stepsField returns step patches that edit() accepts', () => {
  const {src, row} = make({steps: {s00000001: {text: 'One', order: 0}, s00000002: {text: 'Two', order: 1}, s00000003: {text: 'Three', order: 2}}});
  const f = form(), get = UI.stepsField(f, row);
  same(get(), {});
  const inputs = () => f.all('pl-step-row').map(li => li.childNodes[0]);
  same(inputs().map(i => i.value), ['One', 'Two', 'Three']);

  // Rename, delete, add one through the button and leave one pending in the box.
  inputs()[0].value = '  First  '; inputs()[0].oninput();
  f.byLabel('Delete step 2').onclick();
  const box = f.find(n => n.attrs?.placeholder === 'Next step' || n.placeholder === 'Next step');
  box.value = 'Four';
  f.byLabel('Add step').onclick();
  assert.equal(box.value, '');
  box.value = 'Five';
  const patch = get();
  assert.equal(box.value, '');
  const added = Object.keys(patch).filter(k => !['s00000001', 's00000002', 's00000003'].includes(k));
  assert.equal(added.length, 2);
  assert.ok(added.every(k => A.steps.ID_RE.test(k)));
  same(patch.s00000001, {text: 'First'});
  same(patch.s00000002, {del: true});
  assert.equal(patch.s00000003, undefined);
  same(added.map(k => patch[k]), [{text: 'Four', order: 3}, {text: 'Five', order: 4}]);
  const next = A.edit(src, id(1), {steps: patch}, row, ++clock);
  assert.ok(next);
  same(A.steps.list(next[id(1)]).map(s => s.text), ['First', 'Three', 'Four', 'Five']);
  // Reading again gives the same patch (the pending step was added once).
  same(get(), patch);

  // Reorder: Three to the top renumbers only what changed.
  const g = form(), get2 = UI.stepsField(g, row);
  g.byLabel('Move step 3 up').onclick();
  g.byLabel('Move step 2 up').onclick();
  const order = get2();
  const moved = A.edit(src, id(1), {steps: order}, row, ++clock);
  same(A.steps.list(moved[id(1)]).map(s => s.text), ['Three', 'One', 'Two']);
  assert.ok(Object.values(order).every(p => Object.keys(p).join() === 'order'));

  // A blank step is refused with focus on it.
  const h = form(), get3 = UI.stepsField(h, row);
  const first = h.all('pl-step-row')[0].childNodes[0];
  first.value = '   '; first.oninput();
  assert.equal(get3(), null);
  assert.equal(Node.active, first);
  assert.match(h.all('pl-error')[0].textContent, /every step/);

  // A new row: empty, then one step.
  const n = form(), get4 = UI.stepsField(n);
  same(get4(), {});
  n.find(n => n.placeholder === 'Next step').value = 'Only';
  const one = get4();
  same(Object.values(one), [{text: 'Only', order: 0}]);
  assert.ok(A.edit({}, id(9), {title: 'New', day: today, steps: one}, 0, ++clock));
  const bad = form(), get5 = UI.stepsField(bad);
  bad.find(n => n.placeholder === 'Next step').value = 'x'.repeat(141);
  assert.equal(get5(), null);
});

test('stepsField counts deleted steps toward the limit', () => {
  const steps = {};
  for (let i = 0; i < A.steps.LIMIT - 1; i++) steps['s' + i.toString(16).padStart(8, '0')] = {text: 'S' + i};
  let {src, row} = make({steps});
  src = A.edit(src, id(1), {steps: {s00000000: {del: true}}}, row, ++clock);
  row = {...src[id(1)], id: id(1)};
  const f = form(), get = UI.stepsField(f, row);
  const box = f.find(n => n.placeholder === 'Next step');
  box.value = 'Last';
  f.byLabel('Add step').onclick();
  assert.equal(box.disabled, true);
  assert.match(box.placeholder, /full/);
  const patch = get();
  assert.ok(A.edit(src, id(1), {steps: patch}, row, ++clock));
  box.disabled = false;
  box.value = 'One more';
  assert.equal(get(), null);
  assert.match(f.all('pl-error')[0].textContent, /up to 40 steps/);

  // A merged checklist with 41 steps (exceeding LIMIT=40) still allows unrelated saves, renames, and deletions.
  const s39 = {};
  for (let i = 0; i < 39; i++) s39['s' + i.toString(16).padStart(8, '0')] = {text: 'Step ' + i};
  const base41 = make({steps: s39});
  const devA = A.edit(base41.src, id(1), {steps: {saaaa0001: {text: 'From A'}}}, base41.row, ++clock);
  const devB = A.edit(base41.src, id(1), {steps: {sbbbb0002: {text: 'From B'}}}, base41.row, ++clock);
  const merged41 = A.merge(devA, devB);
  assert.equal(Object.keys(merged41[id(1)].steps).length, 41);
  const f41 = form(), get41 = UI.stepsField(f41, {...merged41[id(1)], id: id(1)});
  const patch41 = get41();
  assert.ok(patch41 !== null, 'reading with zero new steps succeeds even at 41 stored steps');
  assert.ok(A.edit(merged41, id(1), {note: 'Unrelated edit', steps: patch41}, {...merged41[id(1)], id: id(1)}, ++clock), 'unrelated note edit succeeds at 41 stored steps');
  f41.byLabel('Delete step 1').onclick();
  const delPatch = get41();
  assert.ok(delPatch && Object.values(delPatch).some(p => p.del === true), 'deleting a step succeeds at 41 stored steps');
  assert.ok(A.edit(merged41, id(1), {note: 'After delete', steps: delPatch}, {...merged41[id(1)], id: id(1)}, ++clock));
});

test('tray ticks steps through save with an undo, and reverts a refused tick', () => {
  const {src, row} = make({title: 'Pack', steps: {s00000001: {text: 'Socks'}, s00000002: {text: 'Shoes'}}});
  const h = host(src), t = UI.tray(row, today, {save: h.save, write: 'reviewWrite'});
  assert.equal(t.className, 'pl-tray');
  const boxes = t.nodes.filter(n => n.type === 'checkbox');
  assert.equal(boxes.length, 2);
  assert.ok(boxes.every(b => 'reviewWrite' in b.dataset));
  assert.equal(t.all('pl-steps')[0].attrs['aria-label'], 'Checklist for Pack');

  boxes[0].checked = true; boxes[0].onchange();
  same(h.calls[0].patch, {steps: {s00000001: {on: true}}});
  same(h.calls[0].undo, {steps: {s00000001: {on: false}}});
  assert.equal(h.calls[0].label, 'Ticked “Socks”.');
  assert.equal(A.steps.progress(h.src[id(1)]).done, 1);
  assert.equal(t.all('pl-step')[0].dataset.on, 'true');

  // The second tick uses the saved row as expected, so it isn't refused as stale.
  boxes[1].checked = true; boxes[1].onchange();
  assert.notEqual(h.calls[1].row, row);
  assert.equal(h.calls[1].row.steps.s00000001.on, true);
  assert.equal(A.steps.progress(h.src[id(1)]).done, 2);
  assert.equal(h.src[id(1)].done, '', 'ticking every step never completes the task');

  h.undo(1);
  assert.equal(A.steps.progress(h.src[id(1)]).done, 1);

  h.refuse = true;
  boxes[0].checked = false; boxes[0].onchange();
  assert.equal(boxes[0].checked, true, 'a refused untick is put back');
  assert.equal(t.all('pl-step')[0].dataset.on, 'true');
});

test('tray actions: patches, undo and where they apply', () => {
  const names = ['today', 'tomorrow', 'nextWeek', 'someday', 'skip'];
  const actionsOf = (row, day = today) => UI.tray(row, day, {save: () => true, actions: names}).all('pl-action').map(b => b.dataset.action);

  // A starred multi-day task planned yesterday.
  const {src, row} = make({title: 'Write', day: '2026-12-16', end: '2026-12-17', star: true});
  same(actionsOf(row), ['today', 'tomorrow', 'nextWeek', 'someday']);
  const h = host(src);
  // Hosts repaint the tray after every save and undo; do the same here.
  let t = UI.tray(row, today, {save: h.save, actions: names});
  const repaint = () => { t = UI.tray({...h.src[id(1)], id: id(1)}, today, {save: h.save, actions: names}); };
  const btn = name => t.all('pl-action').find(b => b.dataset.action === name);
  assert.ok(t.all('pl-action').every(b => 'focusWrite' in b.dataset));
  assert.equal(btn('nextWeek').attrs['aria-label'], 'Move Write to next week, Dec 21');
  assert.equal(btn('nextWeek').title, 'Dec 21, 2026');

  btn('tomorrow').onclick();
  same(h.calls[0].patch, {day: '2026-12-18', star: false});
  same(h.calls[0].undo, {day: '2026-12-16', end: '2026-12-17', star: true});
  assert.equal(h.calls[0].label, 'Moved to tomorrow.');
  assert.equal(h.src[id(1)].day, '2026-12-18');
  assert.equal(h.src[id(1)].end, '2026-12-19', 'the span moves with the day');
  let back = h.undo();
  repaint();
  same([back.day, back.end, back.star], ['2026-12-16', '2026-12-17', true]);

  btn('nextWeek').onclick();
  same(h.calls[1].patch, {day: '2026-12-21', star: false});
  assert.equal(h.calls[1].label, 'Moved to next week (Dec 21).');
  h.undo();
  repaint();

  btn('someday').onclick();
  same(h.calls[2].patch, {day: A.SOMEDAY, star: false});
  const s = h.src[id(1)];
  assert.ok(A.isSomeday(s));
  assert.equal(s.end || '', '');
  assert.equal(UI.dayLabel(s, today), 'Someday');
  back = h.undo();
  repaint();
  same([back.day, back.end, back.star], ['2026-12-16', '2026-12-17', true]);

  btn('today').onclick();
  same(h.calls[3].patch, {day: today});
  assert.equal(h.src[id(1)].day, today);

  // Next Monday from a Sunday and from a Monday.
  const nextWeek = d => UI.tray(make({day: '2026-12-01'}, 7).row, d, {save: (r, p) => (nextWeek.p = p), actions: ['nextWeek']});
  nextWeek('2026-12-20').all('pl-action')[0].onclick();
  assert.equal(nextWeek.p.day, '2026-12-21');
  nextWeek('2026-12-21').all('pl-action')[0].onclick();
  assert.equal(nextWeek.p.day, '2026-12-28');

  // Not shown: same day, completed rows, events (someday, skip), skip without a rule, Someday rows (someday, skip).
  same(actionsOf(make({}, 2).row), ['tomorrow', 'nextWeek', 'someday']);
  same(actionsOf(make({done: today}, 3).row), []);
  same(actionsOf(make({kind: 'event', time: '09:00'}, 4).row), ['tomorrow', 'nextWeek']);
  same(actionsOf(make({day: A.SOMEDAY}, 5).row), ['today', 'tomorrow', 'nextWeek']);
  same(actionsOf(make({}, 6).row, '9999-12-30'), ['today', 'someday'], 'no tomorrow or next week past Dec 30, 9999');
  same(actionsOf(make({}, 6).row, 'bad'), []);
  same(UI.tray(make({}, 6).row, today, {save: () => true}).childNodes, [], 'no actions asked, no steps: empty');
});

test('tray Someday and Skip on a repeating task', () => {
  const rec = A.rule({unit: 'week', days: [4]}, today, id(1));
  const {src, row} = make({title: 'Gym', time: '07:00', rec, star: true});
  const h = host(src), opts = {save: h.save, actions: ['someday', 'skip'], write: 'dpWrite'};
  let t = UI.tray(row, today, opts);
  const btn = name => t.all('pl-action').find(b => b.dataset.action === name);
  assert.ok(t.all('pl-action').every(b => 'dpWrite' in b.dataset));
  assert.equal(btn('skip').attrs['aria-label'], 'Skip this occurrence of Gym');

  btn('skip').onclick();
  same(h.calls[0].patch, {done: today, skip: true, star: false});
  same(h.calls[0].undo, {done: '', skip: false, star: true});
  assert.equal(h.calls[0].label, 'Skipped this one.');
  assert.ok(A.skipped(h.src[id(1)]));
  const next = A.occId(rec.s, 1);
  assert.equal(h.src[next].day, '2026-12-24', 'skipping schedules the next occurrence');
  const back = h.undo();
  assert.equal(back.done, '');
  assert.equal(back.star, true);
  assert.ok(h.src[next].retract && !A.isLive(h.src[next]) && !A.groups(h.src, today).later.length, 'undo retracts the pristine successor');
  t = UI.tray({...h.src[id(1)], id: id(1)}, today, opts);

  btn('someday').onclick();
  assert.equal(h.calls[1].label, 'Moved to Someday. It will not repeat.');
  same(h.calls[1].patch, {day: A.SOMEDAY, star: false, rec: null});
  same(h.calls[1].undo, {day: today, end: '', star: true, time: '07:00', endTime: '', rec});
  const s = h.src[id(1)];
  assert.ok(A.isSomeday(s));
  assert.equal(s.rec, null);
  assert.equal(s.time || '', '');
  const restored = h.undo();
  same([restored.day, restored.time, restored.star], [today, '07:00', true]);
  same(A.repeatSpec(restored.rec), A.repeatSpec(rec));
});

test('tray tolerates bad input and an unsafe write key', () => {
  const {row} = make({steps: {s00000001: {text: 'a'}}});
  const t = UI.tray(row, today, {save: () => true, write: 'data-x"y', actions: ['tomorrow']});
  assert.ok(t.nodes.filter(n => n.tag === 'input' || n.tag === 'button').every(n => 'focusWrite' in n.dataset));
  assert.equal(UI.tray(null, today).childNodes.length, 0);
  const noSave = UI.tray(row, today, {actions: ['tomorrow']});
  const box = noSave.nodes.find(n => n.type === 'checkbox');
  box.checked = true; box.onchange();
  assert.equal(box.checked, false, 'without a save nothing changes');
  const event = {title: 'E', day: today, kind: 'event', steps: {s00000001: {text: 'a', order: 0, t: 1}}, t: 5, id: id(8)};
  assert.equal(UI.tray(event, today, {save: () => true}).nodes.filter(n => n.type === 'checkbox').length, 0);
});

test('Regression: Tomorrow -> Undo does not restore a rollover-suppressed star', () => {
  const yesterday = '2026-12-15';
  const base = A.edit({}, id(1), {title: 'Report', day: yesterday}, 0, 100);
  const rolled = A.edit(base, id(1), {day: today, star: false}, 100, 200);
  const starredYesterday = A.edit(base, id(1), {star: true}, 100, 300);
  const merged = A.merge(rolled, starredYesterday);
  const viewRow = A.focus(merged, today).due[0];
  assert.equal(viewRow.star, false, 'star from yesterday is suppressed on today');
  assert.equal(viewRow.focusOverflow, true);
  let savedUndo = null;
  const t = UI.tray(viewRow, today, {
    actions: ['tomorrow'],
    save: (_r, _patch, _label, undo) => { savedUndo = undo; return true; }
  });
  const btn = t.all('pl-action').find(b => b.dataset.action === 'tomorrow');
  btn.onclick();
  assert.equal(savedUndo.star, false, 'Undo patch keeps the suppressed star off');
});
