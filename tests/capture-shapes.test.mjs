// The rows capture_item writes (architecture section 11.4, supabase/migrations/20261218000000_capture_item.sql)
// must pass the app's own validators unchanged and merge cleanly with a device that has never seen them.
// tests/capture-rpc.sql checks the function writes exactly these rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

// URL is needed by the vault's link check.
const sandbox = {window: {}, console, URL, setTimeout: () => 0, clearTimeout() {}};
vm.runInNewContext(readFileSync(new URL('../state.js', import.meta.url), 'utf8'), sandbox);
const {agenda, vault} = sandbox.window.AppState;
// Results come from another realm: compare as plain JSON.
const plain = v => JSON.parse(JSON.stringify(v));
const eq = (a, b, msg) => assert.deepStrictEqual(plain(a), plain(b), msg);

// The id rule of section 11.3 step 2.
const OWNER = '6f1c2e9a-4b7d-4c1e-9a2b-3c4d5e6f7a8b';
const itemId = (kind, key) => (kind === 'task' ? 'p-' : 'n-') +
  createHash('sha256').update(OWNER + ':' + kind + ':' + key, 'utf8').digest('hex').slice(0, 24);
const S = 1797000000000;              // a capture stamp (ms)
const TODAY = '2026-12-17';           // the Eastern day at capture

// Section 11.4, literally.
const TASK_MIN = {title: 'Call the bank', day: TODAY, done: '', star: false, issue: '', t: S};
const TASK_FULL = {title: 'Fix <div> layout', day: '2026-12-20', done: '', star: false, issue: '', t: S,
  period: 'evening', periodAt: S, time: '18:30', timeAt: S, endTime: '19:15', endTimeAt: S,
  tags: ['a', 'a-c', 'a1', 'ab', 'calls'], tagsAt: S,
  note: 'Line one\nhttps://example.org/a', noteAt: S, deadline: '2026-12-24', deadlineAt: S};
const TASK_SOMEDAY = {title: 'Learn the cello', day: '9999-12-31', done: '', star: false, issue: '', t: S,
  deadline: '2027-01-02', deadlineAt: S};
const TASK_TIMED = {title: 'Dentist', day: '2026-12-18', done: '', star: false, issue: '', t: S,
  time: '09:00', timeAt: S};
const NOTE_FULL = {day: TODAY, t: S, text: '<div>quoted</div>\nsecond line', subject: 'Reading',
  tags: ['Ideas', 'to read <later>'], source: 'A book, p. 12', href: 'https://example.org/a?b=1#c', prompt: 'What did it say?',
  at: {text: S, subject: S, tags: S, source: S, href: S, prompt: S}};
const NOTE_MIN = {day: TODAY, t: S, text: 'Just this', subject: 'Inbox', tags: [], source: '', href: '', prompt: '',
  at: {text: S, subject: S, tags: S, source: S, href: S, prompt: S}};

const ids = {
  min: itemId('task', 'task-minimal-1'), full: itemId('task', 'task-full-0001'), someday: itemId('task', 'someday-0001'),
  timed: itemId('task', 'timed-000001'), note: itemId('note', 'note-full-0001'), noteMin: itemId('note', 'note-min-0001')
};
const captured = () => ({[ids.min]: TASK_MIN, [ids.full]: TASK_FULL, [ids.someday]: TASK_SOMEDAY, [ids.timed]: TASK_TIMED});
const capturedVault = () => ({notes: {[ids.note]: NOTE_FULL, [ids.noteMin]: NOTE_MIN}, reviews: {}, activity: []});

test('capture ids have the shapes the app keeps', () => {
  for (const k of ['min', 'full', 'someday', 'timed']) assert.match(ids[k], /^p-[a-f0-9]{24}$/);
  for (const k of ['note', 'noteMin']) assert.match(ids[k], /^n-[a-f0-9]{24}$/);
  // A different key, kind or owner gives a different id.
  assert.notEqual(itemId('task', 'task-minimal-1'), itemId('note', 'task-minimal-1'));
  assert.notEqual(itemId('task', 'task-minimal-1'), itemId('task', 'task-minimal-2'));
});

test('a minimal and a timed captured task pass agenda.merge unchanged', () => {
  const out = agenda.merge({[ids.min]: TASK_MIN, [ids.timed]: TASK_TIMED});
  eq(out[ids.min], TASK_MIN);
  eq(out[ids.timed], TASK_TIMED);
  // No kind: a captured item with a time is a timed task, never an event.
  assert.equal('kind' in out[ids.timed], false);
});

test('a captured task with every field passes agenda.merge unchanged (needs note and deadline in state.js)', () => {
  eq(agenda.merge({[ids.full]: TASK_FULL})[ids.full], TASK_FULL);
});

test('a captured Someday task passes agenda.merge unchanged (needs deadline in state.js)', () => {
  eq(agenda.merge({[ids.someday]: TASK_SOMEDAY})[ids.someday], TASK_SOMEDAY);
  if (typeof agenda.isSomeday === 'function') assert.equal(agenda.isSomeday(TASK_SOMEDAY), true);
});

test('tags are written in plain code-unit order, which the app requires', () => {
  const sorted = [...TASK_FULL.tags].sort();
  assert.deepEqual(TASK_FULL.tags, sorted);
  // The same tags in a punctuation-ignoring order are dropped by the app with their clock.
  const locale = {...TASK_MIN, tags: ['a', 'a1', 'ab', 'a-c', 'calls'], tagsAt: S};
  const out = agenda.merge({[ids.min]: locale})[ids.min];
  assert.equal('tags' in out, false);
  assert.equal('tagsAt' in out, false);
});

test('captured notes pass vault.merge unchanged', () => {
  const out = vault.merge(capturedVault());
  eq(out.notes[ids.note], NOTE_FULL);
  eq(out.notes[ids.noteMin], NOTE_MIN);
  eq(out.reviews, {});
  eq(out.activity, []);
});

test('captured tasks merge cleanly with a local copy that lacks them, in either order', () => {
  const local = {
    'd-20261216-gym': {title: 'Gym', day: '2026-12-16', done: '', star: true, issue: '', t: S + 5, starAt: S + 5},
    [ids.min.replace(/.$/, c => (c === '0' ? '1' : '0'))]: {removed: true, t: S - 1}
  };
  const remote = captured();
  const ab = agenda.merge(local, remote), ba = agenda.merge(remote, local);
  eq(ab, ba);
  for (const [id, row] of Object.entries(remote)) eq(ab[id], row, id);
  for (const [id, row] of Object.entries(local)) eq(ab[id], agenda.merge({[id]: row})[id], id);
  // Merging again changes nothing.
  eq(agenda.merge(ab, remote), ab);
  eq(agenda.merge(ab, local), ab);
});

test('captured notes merge cleanly with a local vault that lacks them, keeping its reviews and activity', () => {
  const localNote = {day: '2026-12-10', t: S - 100, text: 'Mine', subject: 'Inbox', tags: [], source: '', href: '', prompt: '',
    at: {text: S - 100, subject: S - 100, tags: S - 100, source: S - 100, href: S - 100, prompt: S - 100}};
  const local = {notes: {'n-0123456789abcdef01234567': localNote},
    reviews: {'n-0123456789abcdef01234567': {t: S - 50, basis: S - 50, due: '2026-12-20', box: 2, lapses: 0, passed: true, log: {}}},
    activity: ['2026-12-10']};
  const remote = capturedVault();
  const ab = vault.merge(local, remote), ba = vault.merge(remote, local);
  eq(ab, ba);
  eq(ab.notes[ids.note], NOTE_FULL);
  eq(ab.notes[ids.noteMin], NOTE_MIN);
  eq(ab.notes['n-0123456789abcdef01234567'], localNote);
  eq(ab.reviews, vault.merge(local).reviews);
  eq(ab.activity, ['2026-12-10']);
  eq(vault.merge(ab, remote), ab);
});

test('a captured task is an ordinary row: the app can complete and edit it', () => {
  const src = agenda.merge(captured());
  const done = agenda.edit(src, ids.min, {done: TODAY, star: false}, {...src[ids.min], id: ids.min}, S + 10);
  assert.ok(done, 'completion refused');
  assert.equal(done[ids.min].done, TODAY);
  const moved = agenda.edit(src, ids.timed, {day: '2026-12-19'}, {...src[ids.timed], id: ids.timed}, S + 10);
  assert.ok(moved, 'move refused');
  assert.equal(moved[ids.timed].time, '09:00');
  // A later edit on a device always outranks the captured definition.
  eq(agenda.merge(src, moved)[ids.timed], moved[ids.timed]);
});

test('a captured note is an ordinary note: the app can edit it', () => {
  const src = vault.merge(capturedVault());
  const values = {...NOTE_MIN, text: 'Just this, edited'};
  const next = vault.edit(src, ids.noteMin, src.notes[ids.noteMin], values, TODAY, S + 10);
  assert.ok(next, 'edit refused');
  assert.equal(next.notes[ids.noteMin].text, 'Just this, edited');
  assert.equal(next.notes[ids.noteMin].at.subject, S);
});
