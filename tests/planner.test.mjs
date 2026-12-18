// Exercise the actual picker, form and AppState.agenda without external dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

class Element {
  constructor(tag) { this.tag=tag; this.value=""; this.dataset={}; this.style={}; this.childNodes=[]; }
  append(...nodes) { this.childNodes.push(...nodes); }
  replaceChildren(...nodes) { this.childNodes=nodes; }
  addEventListener(name,fn) { this['on'+name]=fn; }
  setAttribute(name,value) { this[name]=value; }
  focus() { this.focused=true; }
  getAttribute(name) { return this[name] ?? null; }
  get nodes() { return [this,...this.childNodes.flatMap(node=>node.nodes||[])]; }
  querySelectorAll() { return []; }
  querySelector(tag) { return this.nodes.find(node=>node.tag===tag); }
}

function planner(day,workspace=false) {
  const home=new Element('section'), body=new Element('body'), window=new Element('window');
  const document={body,documentElement:{hasAttribute:name=>workspace && name==='data-workspace'},createElement:tag=>new Element(tag),createTextNode:s=>s,addEventListener(){}};
  const noop=()=>{};
  const env=vm.createContext({window,document,AbortController,crypto,setTimeout:noop,clearTimeout:noop,setInterval:noop});
  for (const name of ['state.js','dispatch.js']) vm.runInContext(readFileSync(new URL('../'+name,import.meta.url),'utf8'),env);
  let records={};
  const state={agenda:{...window.AppState.agenda,eastern:()=>day},account:()=>1,get:()=>records,
    set:(key,value)=>records=value,isSaved:()=>true,subscribe:noop};
  window.DispatchDesk.init({home,reader:new Element('main'),state,account:1,client:()=>null});
  const find=cls=>home.nodes.filter(n=>n.className===cls);
  return {find,hasDraft:()=>window.DispatchDesk.hasDraft(),records:()=>Object.values(records),next:async date=>{ day=date; await window.DispatchDesk.refresh(); }};
}

test('A future date controls capture, keeps drafts, and filters the first segment only',async()=>{
  const {find,records,next}=planner('2026-12-30');
  const days=find('dp-week-day'), form=find('dp-form dp-capture')[0];
  const input=form.querySelector('input');
  input.value='Annual review';
  form.querySelector('select').value='morning';
  days[2].onclick();
  form.onsubmit({preventDefault(){}});
  assert.equal(records()[0].day,'2027-01-01');
  assert.equal(records()[0].period,'morning');
  assert.equal(find('dp-title')[0].textContent,'Annual review');
  assert.match(days[2]['aria-label'],/1 open/);
  find('dp-week-step')[1].onclick();
  assert.equal(days[2].dataset.date,'2027-01-08');
  assert.equal(find('dp-title').length,0);
  find('dp-filter').find(b=>b.textContent.startsWith('Later')).onclick();
  assert.equal(find('dp-title')[0].textContent,'Annual review');
  find('dp-week-reset')[0].onclick();
  assert.equal(find('dp-title').length,0);
  await next('2027-01-02');
  assert.equal(days[0].dataset.date,'2027-01-02');
  assert.equal(find('dp-title')[0].textContent,'Annual review');
  assert.equal(find('dp-carry')[0].textContent,'From Jan 1');
});

test('An active edit blocks week changes without losing the field value',()=>{
  const {find}=planner('2026-03-08');
  const form=find('dp-form dp-capture')[0];
  form.querySelector('input').value='Original';
  form.onsubmit({preventDefault(){}});
  find('dp-title')[0].onclick();
  find('dp-form dp-editor')[0].querySelector('input').value='Unsaved edit';
  find('dp-week-step')[1].onclick();
  assert.equal(find('dp-week-day')[0].dataset.date,'2026-03-08');
  assert.equal(find('dp-form dp-editor')[0].querySelector('input').value,'Unsaved edit');
});

function capture(day) {
  const desk=planner(day), form=desk.find('dp-form dp-capture')[0];
  const input=form.querySelector('input'), period=form.querySelector('select');
  const apply=desk.find('dp-suggestion')[0];
  return {...desk, input, period, apply, type(text){input.value=text; input.oninput();},
    add(){form.onsubmit({preventDefault(){}});}};
}

test('The suggestion never changes a task submitted literally',()=>{
  const p=capture('2026-12-31');
  p.type('Pick up bread tomorrow morning');
  assert.match(p.apply.textContent,/Jan 1, 2027 · Morning/);
  assert.equal(p.input.value,'Pick up bread tomorrow morning');
  p.add();
  assert.equal(p.records()[0].title,'Pick up bread tomorrow morning');
  assert.equal(p.records()[0].day,'2026-12-31');
  assert.equal(p.records()[0].period,undefined);
  assert.equal(p.apply.hidden,true);
});

test('Applying a phrase updates the week and draft only. Add uses the new date and period.',()=>{
  const p=capture('2026-12-31');
  p.type('Pick up bread tomorrow morning');
  p.apply.onclick();
  assert.equal(p.input.value,'Pick up bread');
  assert.equal(p.period.value,'morning');
  assert.equal(p.records().length,0);
  assert.equal(p.find('dp-week-day')[1]['aria-pressed'],'true');
  p.add();
  assert.equal(p.records()[0].title,'Pick up bread');
  assert.equal(p.records()[0].day,'2027-01-01');
  assert.equal(p.records()[0].period,'morning');
});

test('Weekdays, explicit dates and durations use calendar days and respect a manually chosen period',()=>{
  for (const [phrase,date] of [['next Friday','2026-03-13'],['on Sunday','2026-03-08'],['in 2 weeks','2026-03-20'],['2028-02-29','2028-02-29']]) {
    const p=capture('2026-03-06');
    p.period.value='evening';
    p.type('Call mum '+phrase);
    p.apply.onclick();
    p.add();
    assert.equal(p.records()[0].title,'Call mum');
    assert.equal(p.records()[0].day,date);
    assert.equal(p.records()[0].period,'evening');
  }
});

test('Skip empty titles, embedded words, invalid dates and stale suggestions after midnight',async()=>{
  const p=capture('2026-12-31');
  for (const text of ['tomorrow morning','Get Tomorrowland tickets','Visit on Friday at 6','Call Jack 2027-02-29','Pay 2026-12-29']) {
    p.type(text);
    assert.equal(p.apply.hidden,true,text);
  }
  p.type('Call Jack tomorrow afternoon');
  await p.next('2027-01-01');
  assert.match(p.apply.textContent,/Jan 2 · Daytime/);
  p.apply.onclick(); p.add();
  assert.equal(p.records()[0].day,'2027-01-02');
});

test('Dictation punctuation is removed only with a recognised and accepted schedule',()=>{
  const p=capture('2026-03-06');
  p.type('Call mum, next Friday, in the morning.');
  assert.equal(p.input.value,'Call mum, next Friday, in the morning.');
  p.apply.onclick();
  assert.equal(p.input.value,'Call mum');
  p.add();
  assert.equal(p.records()[0].day,'2026-03-13');
  assert.equal(p.records()[0].period,'morning');
});

test('An unsubmitted draft survives schedule keyboard navigation and a date change', async()=>{
  const {find,hasDraft,next}=planner('2026-12-30');
  const form=find('dp-form dp-capture')[0], input=form.querySelector('input');
  assert.equal(hasDraft(),false);
  input.value='Read tomorrow';
  input.oninput();
  input.onkeydown({key:'ArrowDown',preventDefault(){}});
  assert.equal(find('dp-suggestion')[0].focused,true);
  await next('2026-12-31');
  assert.equal(hasDraft(),true);
  assert.equal(input.value,'Read tomorrow');
  form.onsubmit({preventDefault(){}});
  assert.equal(hasDraft(),false);
});

test('Week counts carried tasks just once and selecting a date preserves a draft',async()=>{
  const p=capture('2026-12-31');
  p.type('Carried task');p.add();
  p.type('French in 2 days');p.apply.onclick();p.add();
  await p.next('2027-01-01');
  p.type('Keep this draft');
  p.find('dp-filter').find(b=>b.textContent==='Week').onclick();
  const days=p.find('dp-week-entry');
  assert.equal(days.length,7);
  assert.match(p.find('dp-week-count')[0].textContent,/2 open tasks · 1 carried over/);
  assert.match(days[0]['aria-label'],/1 open. Carried task/);
  assert.match(days[1]['aria-label'],/1 open. French/);
  assert.match(days[6]['aria-label'],/0 open/);
  p.find('dp-week-step')[1].onclick();
  assert.equal(p.find('dp-week-entry')[0].dataset.date,'2027-01-08');
  p.find('dp-week-step')[0].onclick();
  p.find('dp-week-entry')[1].onclick();
  assert.equal(p.find('dp-title')[0].textContent,'French');
  assert.equal(p.input.value,'Keep this draft');
  assert.equal(p.records().length,2);
});

test('Week identifies remaining tasks on a busy date without counting finished work',()=>{
  const p=capture('2026-12-11');
  for (const title of ['Read', 'French', 'Walk']) {p.type(title);p.add();}
  p.find('dp-check')[0].onclick();
  p.find('dp-filter').find(b=>b.textContent==='Week').onclick();
  assert.equal(p.find('dp-more-tasks').length,1);
  assert.equal(p.find('dp-more-tasks')[0].textContent,'+1 more');
  assert.match(p.find('dp-week-entry')[0]['aria-label'],/2 open/);
  assert.match(p.find('dp-week-count')[0].textContent,/2 open tasks/);
});

test('Workspace puts quick entry first and keeps the date picker available for future tasks',()=>{
  const {find,records}=planner('2026-12-16',true);
  const quick=find('dp-quick')[0], plan=find('dp-plan')[0];
  assert.equal(find('dp-board')[0].childNodes[0],quick);
  assert.equal(quick.open,true);
  assert.equal(plan.getAttribute('aria-expanded'),'false');
  plan.onclick();
  assert.equal(plan.getAttribute('aria-expanded'),'true');
  const form=find('dp-form dp-capture')[0];
  form.querySelector('input').value='Library';
  find('dp-week-day')[1].onclick();
  form.onsubmit({preventDefault(){}});
  assert.equal(records()[0].day,'2026-12-17');
  assert.equal(records()[0].title,'Library');
  assert.equal(find('dp-quick')[0],quick);
});

test('A collapsed date picker identifies its draft and stays folded when the task list refreshes',()=>{
  const {find}=planner('2026-12-16',true);
  const plan=find('dp-plan')[0], input=find('dp-form dp-capture')[0].querySelector('input');
  plan.onclick();
  find('dp-week-day')[1].onclick();
  input.value='Library';
  plan.onclick();
  assert.equal(plan.textContent,'Resume draft · Dec 17');
  find('dp-filter')[2].onclick();
  assert.equal(plan.getAttribute('aria-expanded'),'false');
  assert.equal(input.value,'Library');
  plan.onclick();
  assert.equal(plan.getAttribute('aria-expanded'),'true');
  assert.equal(find('dp-week-day')[1].getAttribute('aria-pressed'),'true');
});

test('The date picker and capture stop at Dec 30, 9999: the next day is the Someday marker',()=>{
  const {find,records}=planner('9999-12-24');
  const days=find('dp-week-day'), next=find('dp-week-step')[1], week=find('dp-week')[0];
  assert.equal(days[6].dataset.date,'9999-12-30');
  assert.equal(next.disabled,true);
  days[6].onclick();
  week.onkeydown({key:'ArrowRight',target:days[6],preventDefault(){}});
  assert.equal(days[6]['aria-pressed'],'true');
  assert.ok(days.every(b=>b.dataset.date!=='9999-12-31'));
  const form=find('dp-form dp-capture')[0];
  form.querySelector('input').value='Far future';
  form.onsubmit({preventDefault(){}});
  assert.equal(records()[0].day,'9999-12-30');
  const tab=name=>find('dp-filter').find(b=>b.textContent.startsWith(name));
  assert.equal(tab('Later').textContent,'Later  1');
  assert.equal(tab('Someday').textContent,'Someday  0');
});

test('The Someday tab sits after Later, keeps the capture draft and never changes the picked date',()=>{
  const p=capture('2026-12-16');
  p.type('Learn the cello');p.add();
  p.find('dp-title')[0].onclick();
  const editor=p.find('dp-form dp-editor')[0];
  editor.nodes.find(n=>n.textContent==='Someday').onclick();
  editor.onsubmit({preventDefault(){}});
  assert.equal(p.records()[0].day,'9999-12-31');
  const names=p.find('dp-filter').map(b=>b.textContent.split(' ')[0]);
  assert.deepEqual(names,['Today','Week','Later','Someday','Done']);
  assert.equal(p.find('dp-filter')[3]['aria-pressed'],'true');
  assert.equal(p.find('dp-title')[0].textContent,'Learn the cello');
  p.find('dp-week-day')[2].onclick();
  p.type('Draft');
  p.find('dp-filter')[3].onclick();
  assert.equal(p.input.value,'Draft');
  assert.equal(p.find('dp-week-day')[2]['aria-pressed'],'true');
  p.find('dp-filter')[2].onclick();
  assert.equal(p.find('dp-title').length,0,'Later holds no Someday task');
  assert.equal(p.find('dp-week-day').reduce((n,b)=>n+Number(/ (\d+) open/.exec(b['aria-label'])[1]),0),0,'the week strip never counts it');
});
