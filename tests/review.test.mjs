// Exercise Review through the shell route, real agenda, filter chips and Focus editor.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');

class Element {
  constructor(tag) {
    this.tag=tag; this.className=''; this.dataset={}; this.childNodes=[]; this.value='';
    this.style={setProperty(k,v){this[k]=v;}};
  }
  append(...nodes) { this.childNodes.push(...nodes); }
  replaceChildren(...nodes) { this.childNodes=nodes; }
  addEventListener(type,fn) { this['on'+type]=fn; }
  setAttribute(k,v) { this[k]=v; }
  focus() { this.focused=true; }
  get nodes() { return [this,...this.childNodes.flatMap(n=>n.nodes)]; }
  get text() { return [this.textContent,...this.childNodes.map(n=>n.text)].filter(v=>v!==undefined).join(' '); }
  find(cls) { return this.nodes.find(n=>n.className.split(' ').includes(cls)); }
  querySelector(tag) {
    if (tag==='.ft-line input') return this.find('ft-line').querySelector('input');
    if (tag.startsWith('.')) return this.find(tag.slice(1));
    return this.nodes.find(n=>n.tag===tag);
  }
  showModal() { this.open=true; }
  close() { this.open=false; this.onclose?.(); }
}
const today='2026-12-16';
const late={title:'Book a table',day:'2026-12-09',tags:['calls']};
function app(rows=[late]) {
  const window=new Element('window'), view=new Element('main'), focus=new Element('main'), body=new Element('body');
  const location={hash:'#review'}, listeners=[], timers=new Map();
  const document={body,createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t),
    getElementById:id=>view.nodes.find(n=>n.id===id),addEventListener(){}};
  let now=Date.parse(today+'T20:00:00Z'), seq=0, edits=0;
  class Clock extends Date { static now(){return now;} }
  const env=vm.createContext({document,location,window,Date:Clock,crypto,
    setTimeout(fn){timers.set(++seq,fn);return seq;},clearTimeout(id){timers.delete(id);}});
  for (const file of ['state.js','weekreview.js','filters.js','focus.js','review.js']) vm.runInContext(read(file),env);
  const shell=read('index.html');
  vm.runInContext(shell.slice(shell.indexOf('function routeOf('),shell.indexOf('function refreshShortcuts(')),env);
  const data={agenda:{}};
  const state={agenda:window.AppState.agenda,filters:window.AppState.filters,account:()=>1,
    get:k=>data[k],set:(k,v)=>data[k]=v,isSaved:()=>true,subscribe:fn=>listeners.push(fn)};
  rows.forEach((row,i)=>{
    data.agenda=state.agenda.edit(data.agenda,'p-'+String(i).padStart(24,'0'),{day:today,...row},0,100+i);
    assert.ok(data.agenda);
  });
  window.Focus.init({state,view:focus,onEdit(){}});
  window.Review.init({state,view,onEdit(){edits++;},countHabits:day=>day==='2026-12-08' ? {done:4,planned:5} : undefined});
  function visit(hash) {
    location.hash=hash;
    const route=env.routeOf(hash.slice(1).split('/'));
    window.Review.show(route.view==='review',route.anchor);
    window.Focus.show(route.view==='focus',route.filter);
    return route;
  }
  visit('#review');
  return {state,data,view,visit,focus,window,location,
    get edits(){return edits;},
    first:cls=>view.find(cls), row:()=>Object.values(data.agenda)[0],
    control:name=>view.nodes.find(n=>(n['aria-label']||n.textContent)===name),
    advance:iso=>{now=Date.parse(iso);for(const fn of [...timers.values()]) if(fn.name==='tick') fn();},
    sync:()=>listeners.forEach(fn=>fn('agenda'))};
}

test('Completed, ahead and open loops share one agenda and count habit days only where logged',()=>{
  const a=app([late,{title:'Read <chapter>',day:'2026-12-08',done:'2026-12-08',tags:['study']},
    {title:'Choir',kind:'event',day:'2026-12-11',time:'19:00'},
    {title:'Trip',kind:'event',day:'2026-12-18',end:'2026-12-21'},
    {title:'Course',day:'2026-12-13',end:'2026-12-18',tags:['study']},
    {title:'Run',star:true},{title:'Gift'}]);
  assert.match(a.first('rv-past').text,/Tuesday, Dec 8.*Read <chapter>.*Friday, Dec 11.*Choir.*7:00 PM/);
  assert.match(a.first('rv-ahead').text,/Today.*Run.*Trip.*Through Dec 21/);
  assert.match(a.first('rv-summary').text,/33%.*1 of 3 tasks due.*4 of 5 across 1 logged day.*#study · 1/);
  assert.match(a.first('rv-loops').text,/Overdue · 1.*Book a table.*Missed last week · 1.*Course.*Starred · 1.*Run.*Untagged · 1.*Gift/);
  assert.equal(a.control('Finish Choir'),undefined);
  a.control('Filter by #calls').onclick();
  assert.equal(a.location.hash,'#focus/calls');
});

test('Week links shift the anchor seven days and invalid routes return to this review',()=>{
  const a=app([]);
  assert.equal(a.first('rv-range').text,'Dec 7 – 13, 2026');
  assert.match(a.view.text,/No tasks due.*No tasks completed.*Nothing scheduled.*No open loops/);
  a.visit(a.control('Previous week').href);
  assert.equal(a.first('rv-range').text,'Nov 30 – Dec 6, 2026');
  a.visit(a.control('Next week').href);
  assert.equal(a.first('rv-range').text,'Dec 7 – 13, 2026');
  a.visit('#review/2027-01-04');
  assert.equal(a.first('rv-range').text,'Dec 28, 2026 – Jan 3, 2027');
  assert.equal(a.control('This week').href,'#review');
  for (const bad of ['2026-02-29','2026-12-16/extra','constructor','<script>','9999-12-31']) {
    a.visit('#review/'+bad);
    assert.equal(a.first('rv-range').text,'Dec 7 – 13, 2026');
  }
  assert.equal(a.visit('#learn/review').view,'learn');
});

test('A completion and Undo retain the star, use the real Eastern day when paged and reject stale edits',()=>{
  const a=app();
  a.visit('#review/2026-12-23');
  const stale=a.control('Finish Book a table');
  a.control('Star Book a table').onclick();
  assert.equal(a.row().star,true);
  stale.onclick();assert.match(a.first('rv-status').text,/changed/);
  const finish=a.control('Finish Book a table');
  assert.ok('reviewWrite' in finish.dataset);
  finish.onclick();
  assert.equal(a.row().done,today);
  assert.equal(a.row().star,false);
  assert.equal(a.control('Finish Book a table'),undefined);
  assert.ok('reviewWrite' in a.control('Undo').dataset);
  a.control('Undo').onclick();
  assert.equal(a.row().done,'');assert.equal(a.row().star,true);
  a.control('Unstar Book a table').onclick();
  assert.equal(a.row().star,false);
  assert.equal(a.edits,4);
});

test('Three-star cap is shared with Focus',()=>{
  const a=app([late,...['One','Two','Three'].map(title=>({title,star:true}))]);
  a.control('Star Book a table').onclick();
  assert.match(a.first('rv-status').text,/Three tasks/);assert.equal(a.edits,0);
});

test('Reschedule presets and picked date preserve the length of a span and clear future priority',()=>{
  for (const [action,day] of [['Today',today],['Tomorrow','2026-12-17'],['Next week','2026-12-21'],['Move','2027-01-03']]) {
    const a=app([{...late,star:true,end:'2026-12-11'}]);
    a.control('Reschedule Book a table').onclick();
    const pane=a.first('rv-move');
    pane.querySelector('input').value=day;
    const button=pane.nodes.find(n=>n.textContent===action);
    assert.ok('reviewWrite' in button.dataset);
    button.onclick();
    assert.equal(a.row().day,day);
    assert.equal(a.row().end,a.state.agenda.shift(day,2));
    assert.equal(a.row().star,day===today);
    assert.equal(a.first('rv-move'),undefined);
  }
});

test('Refusals keep the row and selected date for retry, including a storage rollback',()=>{
  const a=app(), before=a.data.agenda, set=a.state.set;
  a.control('Reschedule Book a table').onclick();
  const input=a.first('rv-move').querySelector('input');
  input.value='2027-03-03';input.oninput();
  a.state.set=()=>undefined;
  a.control('Move').onclick();
  assert.match(a.first('rv-status').text,/Use here/);assert.equal(a.row().day,late.day);
  a.state.set=set;a.state.isSaved=()=>false;
  a.state.revert=k=>{a.data[k]=before;a.sync();};
  a.control('Move').onclick();
  assert.match(a.first('rv-status').text,/Free some space/);
  assert.equal(a.row().day,late.day);assert.equal(a.edits,0);
  assert.equal(a.first('rv-move').querySelector('input').value,'2027-03-03');
  a.state.isSaved=()=>true;
  a.control('Move').onclick();assert.equal(a.row().day,'2027-03-03');
});

test('Add context and Edit reuse the Focus sheet against the existing row',()=>{
  const a=app();
  a.control('Add context to Book a table').onclick();
  const sheet=a.focus.find('fc-sheet'), input=sheet.querySelector('.ft-line input');
  assert.ok(sheet.open && input.focused);
  input.value='home';
  sheet.find('fc-editor').onsubmit({preventDefault(){}});
  assert.deepEqual([...a.row().tags],['calls','home']);
  a.control('Edit Book a table').onclick();
  const form=sheet.find('fc-editor');
  form.querySelector('input').value='Table for two';
  form.onsubmit({preventDefault(){}});
  assert.ok(a.control('Finish Table for two'));
  assert.equal(Object.keys(a.data.agenda).length,1);
});

test('Sunday prompt stays dismissed on Monday, returns the following Sunday and keeps the permanent entry',()=>{
  const a=app();
  function show(iso) { a.advance(iso);a.visit('#focus');return a.focus.find('fc-review'); }
  assert.equal(show('2026-12-20T04:59:00Z').text,'Weekly review');
  const sunday=show('2026-12-20T05:00:00Z');
  assert.match(sunday.text,/Review your week/);
  sunday.querySelector('button').onclick();
  assert.equal(show('2026-12-21T12:00:00Z').text,'Weekly review');
  assert.match(show('2026-12-27T12:00:00Z').text,/Review your week/);
  assert.match(show('2026-12-28T12:00:00Z').text,/Review your week/);
  assert.equal(show('2026-12-29T12:00:00Z').text,'Weekly review');
});

test('An open review rolls forward on Eastern Sunday without moving a pinned date',()=>{
  const a=app();
  a.advance('2026-12-20T04:59:00Z');assert.equal(a.first('rv-range').text,'Dec 7 – 13, 2026');
  a.advance('2026-12-20T05:00:00Z');assert.equal(a.first('rv-range').text,'Dec 14 – 20, 2026');
  a.visit('#review/2026-12-16');a.advance('2026-12-28T05:00:00Z');
  assert.equal(a.first('rv-range').text,'Dec 7 – 13, 2026');
});

test('Undo stays available after a refused save and a future priority keeps its date',()=>{
  const a=app([late,{title:'Gifts',day:'2026-12-22'}]);
  const set=a.state.set;
  a.control('Finish Book a table').onclick();
  a.state.set=()=>undefined;a.control('Undo').onclick();
  assert.match(a.first('rv-status').text,/Use here.*Undo/);
  a.state.set=set;a.control('Undo').onclick();
  assert.equal(a.row().done,'');
  a.control('Star Gifts').onclick();
  const future=Object.values(a.data.agenda)[1];
  assert.ok(future.star);assert.equal(future.day,'2026-12-22');
});

test('Shell counts only recorded, planned habits and caches every review asset',()=>{
  const shell=read('index.html'), window={};
  const store={
    '1970-01-01':{_state:{}},'2026-12-07':{},
    '2026-12-08':{_plan:{cardio:1,stretch:0,lift:1},_learn:{course:1},cardio:true,stretch:true}
  };
  const env=vm.createContext({window,store,setTimeout(){},clearTimeout(){},key:today,cardioLog:{},habitItems:()=>({})});
  vm.runInContext(read('state.js'),env);
  env.H=window.AppState.habits;
  env.isDayKey=window.DaySync.isDayKey;
  for (const [from,to] of [['function planFor(','function plannedToday('],['function recordedDay(','var weekOffset']])
    vm.runInContext(shell.slice(shell.indexOf(from),shell.indexOf(to)),env);
  assert.equal(env.reviewHabitCounts('1970-01-01'),undefined);
  assert.equal(env.reviewHabitCounts('2026-12-07'),undefined);
  assert.deepEqual({...env.reviewHabitCounts('2026-12-08')},{done:1,planned:2});
  assert.match(shell,/countHabits: reviewHabitCounts/);
  assert.match(shell,/var WRITE_CONTROLS = \[\s*"\[data-review-write\]"/);
  const core=read('sw.js').match(/var CORE = \[([^\]]*)\]/)[1];
  for (const asset of ['weekreview.js','review.js','review.css']) {
    assert.ok(core.includes('"'+asset+'"'));assert.ok(shell.includes('"'+asset+'"'));
  }
});

test('A reschedule draft cannot overwrite an intervening remote edit',()=>{
  const a=app();
  a.control('Reschedule Book a table').onclick();
  const [id]=Object.keys(a.data.agenda);
  a.data.agenda=a.state.agenda.edit(a.data.agenda,id,{title:'Table booked'},a.row().t,500);
  a.sync();
  a.control('Tomorrow').onclick();
  assert.match(a.first('rv-status').text,/changed/);
  assert.equal(a.row().day,late.day);
  assert.ok(a.control('Edit Table booked'));
});
