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
function app(rows=[late],{planner=false}={}) {
  const window=new Element('window'), view=new Element('main'), focus=new Element('main'), body=new Element('body');
  const location={hash:'#review',replace(h){this.hash=h;this.replaced=(this.replaced||0)+1;}}, listeners=[], timers=new Map();
  const document={body,createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t),
    getElementById:id=>view.nodes.find(n=>n.id===id),addEventListener(){}};
  let now=Date.parse(today+'T20:00:00Z'), seq=0, edits=0;
  class Clock extends Date { static now(){return now;} }
  const env=vm.createContext({document,location,window,Date:Clock,crypto,
    setTimeout(fn){timers.set(++seq,fn);return seq;},clearTimeout(id){timers.delete(id);}});
  for (const file of ['state.js','weekreview.js','filters.js','focus.js','review.js',...(planner ? ['planner-ui.js'] : [])]) vm.runInContext(read(file),env);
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
  return {state,data,view,visit,focus,window,location,timers,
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
  // Only contexts with a completion: #calls has none this week.
  assert.match(a.first('rv-summary').text,/33%.*1 of 3 tasks due.*4 of 5 across 1 logged day.* Completed by context #study · 1$/);
  assert.equal(a.first('rv-loops').find('rv-list').role,'list');
  assert.equal(a.first('rv-loop').tag,'li');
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
  for (const bad of ['2026-02-29','2026-12-16/extra','constructor','<script>','9999-12-31','9999-12-15','2201-01-01','1899-12-31']) {
    a.visit('#review/'+bad);
    assert.equal(a.first('rv-range').text,'Dec 7 – 13, 2026');
    assert.equal(a.location.hash,'#review',bad);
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
  // Following the reminder's own link dismisses it for that Sunday too.
  show('2027-01-03T12:00:00Z').nodes.find(n=>n.textContent==='Review your week').onclick();
  assert.equal(show('2027-01-03T13:00:00Z').text,'Weekly review');
  assert.equal(show('2027-01-04T12:00:00Z').text,'Weekly review');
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
  // A task planned after today has no star control (Focus would not show its star).
  assert.equal(a.control('Star Gifts'),undefined);
  assert.equal(a.view.nodes.find(n=>n.id==='rv-star-'+Object.keys(a.data.agenda)[1]),undefined);
});

test('A stored star on a future task is not shown, and paging ahead does not offer one',()=>{
  const a=app([late,{title:'Gifts',day:'2026-12-22',star:true}]);
  assert.equal(a.control('Unstar Gifts'),undefined);
  assert.equal(a.control('Star Gifts'),undefined);
  assert.doesNotMatch(a.first('rv-ahead').text,/Starred task Gifts/);
  a.visit('#review/2026-12-27');
  assert.equal(a.control('Unstar Gifts'),undefined);assert.equal(a.control('Star Gifts'),undefined);
  // Finishing it and undoing never puts a star back on a future task.
  a.control('Finish Gifts').onclick();a.control('Undo').onclick();
  assert.equal(Object.values(a.data.agenda)[1].star,false);
});

test('Starring is refused when three others were starred meanwhile on another device',()=>{
  const a=app([late,{title:'One'},{title:'Two'},{title:'Three'}]);
  const star=a.control('Star Book a table');
  for (const [id,row] of Object.entries(a.data.agenda)) if (row.title!=='Book a table')
    a.data.agenda=a.state.agenda.edit(a.data.agenda,id,{star:true},row.t,600);
  star.onclick();
  assert.match(a.first('rv-status').text,/Three tasks are starred/);
  assert.equal(a.row().star,false);assert.equal(a.edits,0);
});

test('Undo refused after a remote edit drops the Undo button and dismisses itself',()=>{
  const a=app();
  a.control('Finish Book a table').onclick();
  const undo=a.control('Undo'), [id]=Object.keys(a.data.agenda);
  a.data.agenda=a.state.agenda.edit(a.data.agenda,id,{title:'Booked'},a.row().t,900);
  undo.onclick();
  assert.match(a.first('rv-status').text,/changed/);
  assert.equal(a.control('Undo'),undefined);
  assert.equal(a.row().done,today);
  a.advance(today+'T20:01:00Z');
  for (const fn of [...a.timers.values()]) if (fn.name!=='tick') fn();
  assert.equal(a.first('rv-status').childNodes.length,0);
});

test('After a conflict the open Reschedule pane uses the current row, so the next try saves',()=>{
  const a=app();
  a.control('Reschedule Book a table').onclick();
  const [id]=Object.keys(a.data.agenda);
  a.data.agenda=a.state.agenda.edit(a.data.agenda,id,{title:'Table booked'},a.row().t,500);
  a.sync();
  a.control('Tomorrow').onclick();
  assert.match(a.first('rv-status').text,/changed/);
  assert.ok(a.first('rv-move'),'pane stays open');
  a.control('Tomorrow').onclick();
  assert.equal(a.row().day,'2026-12-17');
});

test('Next week moves to the coming Monday from Saturday, Sunday and Monday',()=>{
  for (const [iso,monday] of [['2026-12-19T17:00:00Z','2026-12-21'],['2026-12-20T17:00:00Z','2026-12-21'],['2026-12-21T17:00:00Z','2026-12-28']]) {
    const a=app([{...late,day:'2026-12-01'}]);
    a.advance(iso);a.visit('#review');
    a.control('Reschedule Book a table').onclick();
    a.first('rv-move').nodes.find(n=>n.textContent==='Next week').onclick();
    assert.equal(a.row().day,monday,iso);
  }
});

test('Reschedule from a pinned past week uses the real today',()=>{
  const a=app([{...late,day:'2026-11-20',star:true}]);
  a.visit('#review/2026-12-02');
  assert.match(a.first('rv-loops').text,/Dates relative to Dec 2, 2026/);
  a.control('Reschedule Book a table').onclick();
  a.control('Today').onclick();
  assert.equal(a.row().day,today);assert.equal(a.row().star,true);
});

test('The unfinished group is named for the week under review',()=>{
  const a=app([{title:'Plan',day:'2026-12-15',end:'2026-12-27',tags:['calls']}]);
  assert.doesNotMatch(a.first('rv-loops').text,/Missed/);
  a.advance('2026-12-20T17:00:00Z');
  assert.match(a.first('rv-past').text,/^This week/);
  assert.match(a.first('rv-loops').text,/Unfinished this week · 1.*Plan/);
  a.visit('#review/2026-12-23');
  assert.match(a.first('rv-past').text,/^Week in review/);
  assert.match(a.first('rv-loops').text,/Missed that week · 1.*Plan/);
  a.advance('2026-12-21T17:00:00Z');a.visit('#review');
  assert.match(a.first('rv-loops').text,/Missed last week · 1.*Plan/);
});

test('Paging is announced through one mounted live region and stops at the date bounds',()=>{
  const a=app([]);
  const live=a.view.find('rv-announce');
  assert.equal(live['aria-live'],'polite');
  assert.equal(a.first('rv-range')['aria-live'],undefined);
  a.visit(a.control('Previous week').href);
  assert.equal(a.view.find('rv-announce'),live);
  assert.equal(live.textContent,'Reviewing Nov 30 – Dec 6, 2026.');
  a.visit('#review/2200-12-31');
  assert.equal(a.location.hash,'#review/2200-12-31');
  assert.equal(a.control('Next week').href,undefined);
  assert.equal(a.control('Next week')['aria-disabled'],'true');
  assert.ok(a.control('Previous week').href);
  a.visit('#review/1900-01-06');
  assert.equal(a.control('Previous week').href,undefined);
  assert.equal(a.control('Next week').href,'#review/1900-01-13');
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

const SOMEDAY='9999-12-31';

test('Past deadline is the fifth group, deadlines mark the days ahead and rows carry PlannerUI badges',()=>{
  const a=app([late,
    {title:'Report',day:'2026-12-18',deadline:'2026-12-14',tags:['calls']},
    {title:'Visa',day:'2026-12-17',deadline:'2026-12-22',tags:['calls']},
    {title:'Paint',day:'2026-12-15',end:'2026-12-27',tags:['calls']},
    {title:'Run',star:true,tags:['calls']},{title:'Gift'}],{planner:true});
  assert.match(a.first('rv-loops').text,/Overdue · 1.*Book a table.*Past deadline · 1.*Report.*Starred · 1.*Run.*Untagged · 1.*Gift/);
  const report=a.view.nodes.find(n=>n.id?.startsWith('rv-')&&n.className==='rv-loop'&&n.text.includes('Report'));
  const badge=report.find('pl-badge');
  assert.equal(badge.dataset.state,'late');
  assert.match(badge.textContent,/Past deadline · Dec 14/);
  const ahead=a.first('rv-ahead');
  assert.match(ahead.text,/1 deadline/);
  assert.match(ahead.text,/Tuesday, Dec 22 ⚑ Deadline\s+Visa Deadline · planned Tomorrow$/);
  const mark=ahead.nodes.find(n=>n.className==='rv-item rv-deadline');
  assert.equal(mark.tag,'li');assert.equal(mark.find('rv-mark')['aria-hidden'],'true');
  // The planned task itself also carries the deadline badge in its day.
  assert.match(ahead.text,/Thursday, Dec 17.*Visa.*Deadline Dec 22/);
  // A deadline is a marker, not a task: the caption counts are unchanged.
  assert.match(ahead.text,/· 5 tasks · 0 events · 1 deadline/);
});

test('Reschedule date input stops before the Someday sentinel',()=>{
  const a=app();
  a.control('Reschedule Book a table').onclick();
  const input=a.first('rv-move').querySelector('input');
  assert.equal(input.max,'9999-12-30');
  input.value=SOMEDAY;input.oninput();
  a.control('Move').onclick();
  assert.match(a.first('rv-status').text,/valid date/);
  assert.equal(a.row().day,late.day);assert.equal(a.edits,0);
});

test('Someday triage: count, link to Focus, Reschedule out of Someday and Finish, all fenced',()=>{
  const a=app([{title:'Learn the cello',day:SOMEDAY,tags:['study']},{title:'Attic',day:SOMEDAY}],{planner:true});
  const box=a.first('rv-someday');
  assert.ok(box);
  assert.match(box.text,/^Someday 2 .*Attic.*Someday.*Learn the cello.*See all in Focus/);
  assert.doesNotMatch(a.view.text,/9999/);
  assert.equal(box.nodes.find(n=>n.textContent==='See all in Focus').href,'#focus/someday');
  // Not open loops, never ahead, and no star control.
  assert.match(a.first('rv-loops').text,/No open loops/);
  assert.doesNotMatch(a.first('rv-ahead').text,/Attic|cello/);
  assert.equal(a.control('Star Attic'),undefined);
  a.control('Reschedule Attic').onclick();
  const pane=a.first('rv-move');
  assert.equal(pane.querySelector('input').value,'','the sentinel is never offered as a date');
  const todayBtn=pane.nodes.find(n=>n.textContent==='Today');
  assert.ok('reviewWrite' in todayBtn.dataset);
  todayBtn.onclick();
  const attic=Object.values(a.data.agenda).find(r=>r.title==='Attic');
  assert.equal(attic.day,today);
  assert.match(a.first('rv-someday').text,/^Someday 1 /);
  const finish=a.control('Finish Learn the cello');
  assert.ok('reviewWrite' in finish.dataset);
  finish.onclick();
  assert.equal(a.first('rv-someday'),undefined,'the section goes once nothing is left');
  a.control('Undo').onclick();
  assert.match(a.first('rv-someday').text,/^Someday 1 .*Learn the cello/);
  assert.equal(a.edits,3);
});

test('Someday shows at most 50 rows and says how many there are',()=>{
  const a=app(Array.from({length:55},(_,i)=>({title:'Idea '+String(i).padStart(2,'0'),day:SOMEDAY})));
  const box=a.first('rv-someday');
  assert.match(box.text,/Showing 50 of 55/);
  assert.equal(box.nodes.filter(n=>n.className==='rv-loop').length,50);
});

test('A skipped occurrence is listed as Skipped in the completed week and never counted',()=>{
  for (const planner of [true,false]) {
    const a=app([{title:'Water plants',day:'2026-12-08',done:'2026-12-08'},
      {title:'Gym',day:'2026-12-09',done:'2026-12-09',skip:true}],{planner});
    const past=a.first('rv-past');
    assert.match(past.text,/1 task · 0 events · 1 skipped/);
    assert.match(past.text,/Wednesday, Dec 9 – Skipped\s+Gym Skipped$/);
    const item=past.nodes.find(n=>n.className==='rv-item rv-task rv-skipped');
    assert.equal(item.find('rv-mark').textContent,'–');
    assert.equal(past.nodes.filter(n=>n.textContent==='Skipped').length,1,'labelled once, by the badge or the fallback');
    if (planner) assert.equal(item.find('pl-badge').dataset.kind,'skipped');
    else assert.equal(item.find('pl-badges'),undefined);
    assert.match(a.first('rv-summary').text,/100%.*1 task completed.*1 of 1 tasks due/);
  }
});

test('Without PlannerUI the review still renders deadlines, Someday and loops',()=>{
  const a=app([{title:'Report',day:'2026-12-18',deadline:'2026-12-14'},{title:'Visa',day:SOMEDAY,deadline:'2026-12-22'}]);
  assert.equal(a.window.PlannerUI,undefined);
  assert.match(a.first('rv-loops').text,/Past deadline · 1.*Report/);
  assert.match(a.first('rv-ahead').text,/Deadline\s+Visa Deadline · planned Someday$/);
  assert.match(a.first('rv-someday').text,/Visa.*Someday/);
  assert.equal(a.view.find('pl-badges'),undefined);
});

test('Review code builds the page without innerHTML',()=>{
  assert.doesNotMatch(read('review.js'),/innerHTML|insertAdjacentHTML|outerHTML/);
  assert.doesNotMatch(read('review.css'),/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
});
