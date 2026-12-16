// Exercise the actual Focus controls against the real agenda model. No network or browser dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

class Element {
  constructor(tag) {
    this.tag=tag; this.value=""; this.dataset={}; this.childNodes=[]; this.className="";
  }
  append(...children) { this.childNodes.push(...children); }
  replaceChildren(...children) { this.childNodes=children; }
  setAttribute(name,value) { this[name]=value; }
  addEventListener(name,fn) { this['on'+name]=fn; }
  showModal() { this.open=true; }
  close() { this.open=false; this.onclose?.(); }
  focus() { this.focused=true; }
  get nodes() { return [this,...this.childNodes.flatMap(node=>node.nodes||[])]; }
  querySelector(tag) { return this.nodes.find(n=>n.tag===tag); }
  get text() { return [this.textContent,...this.childNodes.map(n=>n.text)].filter(Boolean).join(" "); }
}
const day='2026-03-08', submit={preventDefault(){}};
function app(rows=[], weather, today=day) {
  const view=new Element('main'), window=new Element('window');
  const document={createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag),
    getElementById:id=>view.nodes.find(n=>n.id===id),addEventListener(){}};
  let tick, notify;
  const env=vm.createContext({window,document,crypto,AbortController,setTimeout(){},clearTimeout(){},setInterval:fn=>tick=fn});
  for (const name of ['state.js','focus.js']) vm.runInContext(readFileSync(new URL('../'+name,import.meta.url),'utf8'),env);
  const data={agenda:{}}, state={
    agenda:{...window.AppState.agenda,eastern:()=>today}, account:()=>1,
    get:key=>data[key], set:(key,value)=>data[key]=value, isSaved:()=>true,
    subscribe:fn=>notify=fn
  };
  rows.forEach((row,i)=>{
    data.agenda=state.agenda.edit(data.agenda,'p-'+String(i).padStart(24,'0'),{day:today,...row},0,100+i);
    assert.ok(data.agenda);
  });
  const focus=window.Focus;
  focus.init({view,state,weather,onEdit(){}});
  focus.show(true);
  const all=cls=>view.nodes.filter(n=>n.className.split(' ').includes(cls));
  return {view,state,data,all,first:cls=>all(cls)[0],label:text=>view.nodes.find(n=>n['aria-label']===text),
    records:()=>Object.values(data.agenda),tick,notify,focus};
}

test('Focus separates continuing and timed events from tasks and renders titles as text',()=>{
  const a=app([
    {title:'Concert',kind:'event',time:'19:00'},
    {title:'Show',kind:'event',time:'14:00',endTime:'15:30'},
    {title:'Trip',kind:'event',day:'2026-03-07',end:'2026-03-10'},
    {title:'Old',kind:'event',day:'2026-03-05'},
    {title:'<b>task</b>'},{title:'Late',day:'2026-03-05',end:'2026-03-07'},
    {title:'Finished',done:day}
  ]);
  assert.deepEqual(a.all('fc-event').map(n=>n.text.replace(/\s+/g,' ')),[
    'Continuing · Through Mar 10 · Day 2 of 4 Trip','2:00 – 3:30 PM · 1 hr 30 min Show','7:00 PM Concert'
  ]);
  assert.equal(a.label('Finish Trip'),undefined);
  assert.equal(a.first('fc-name').querySelector('span').textContent,'<b>task</b>');
  assert.match(a.first('fc-late').text,/1 day overdue · Mar 5 – Mar 7/);
  assert.match(a.first('fc-done').text,/1 done today Finished/);
  assert.equal(a.focus.timing({time:'11:45',endTime:'12:15',day},day),'11:45 AM – 12:15 PM');
});

test('Star, finish and undo preserve priority and refuse stale actions',()=>{
  const a=app([{title:'Read'}]);
  const stale=a.label('Finish Read');
  a.label('Star Read').onclick();
  stale.onclick();
  assert.match(a.first('fc-status').text,/changed/);
  assert.equal(a.records()[0].done,'');
  a.label('Finish Read').onclick();
  assert.equal(a.records()[0].done,day);
  assert.equal(a.records()[0].star,false);
  const undo=a.first('fc-status').querySelector('button');
  assert.ok('focusWrite' in undo.dataset);
  undo.onclick();
  assert.equal(a.records()[0].done,'');
  assert.equal(a.records()[0].star,true);
});

test('A fourth priority is refused and the launch choice can be reversed',()=>{
  const a=app(['A','B','C','D'].map(title=>({title})));
  for (const name of ['A','B','C','D']) a.label('Star '+name).onclick();
  assert.equal(a.records().filter(r=>r.star).length,3);
  const home=a.first('fc-home');
  assert.equal(home['aria-checked'],'false');
  home.onclick(); assert.equal(a.data.home,'focus');
  home.onclick(); assert.equal(a.data.home,'today');
});

test('A refused or invalid submission keeps the structured event draft for retry',()=>{
  const a=app();
  a.first('fc-primary').onclick();
  const form=a.first('fc-editor'), dialog=a.first('fc-sheet');
  const [title,start,end,time,until]=form.nodes.filter(n=>n.tag==='input');
  title.value='Evening shift';
  form.querySelector('select').value='event';
  time.value='21:00'; until.value='02:00';
  form.onsubmit(submit);
  assert.match(a.first('fc-error').text,/later/);
  end.value='2026-03-09';
  const set=a.state.set;
  a.state.set=()=>undefined;
  form.onsubmit(submit);
  assert.equal(dialog.open,true);
  assert.equal(title.value,'Evening shift');
  assert.match(a.first('fc-error').text,/Use here/);
  a.state.set=set;
  form.onsubmit(submit);
  assert.equal(dialog.open,false);
  assert.equal(a.records()[0].day,start.value);
  assert.equal(a.records()[0].endTime,'02:00');
  a.first('fc-event').onclick();
  const edit=a.first('fc-editor');
  const date=edit.nodes.find(n=>n.type==='date');
  date.value='2026-03-10'; date.onchange(); edit.onsubmit(submit);
  assert.equal(a.records()[0].end,'2026-03-11');
  assert.equal(a.all('fc-event').length,0);
});

test('A failed local save reverts before reporting progress',()=>{
  const a=app([{title:'Walk'}]), original=a.data.agenda;
  a.state.isSaved=()=>false;
  a.state.revert=k=>{assert.equal(k,'agenda');a.data[k]=original;};
  a.label('Finish Walk').onclick();
  assert.equal(a.records()[0].done,'');
  assert.match(a.first('fc-status').text,/Free some space/);
});

test('Eastern rollover updates the agenda while preserving a draft',()=>{
  const a=app([{title:'Read'},{title:'Lunch',kind:'event'}]);
  a.label('Edit Read').onclick();
  const title=a.first('fc-editor').querySelector('input');
  title.value='My draft';
  a.state.agenda.eastern=()=>'2026-03-09';
  a.tick();
  assert.match(a.first('fc-late').text,/1 day overdue/);
  assert.equal(a.all('fc-event').length,0);
  assert.equal(a.first('fc-editor').querySelector('input').value,'My draft');
});

test('Weather search, selection, stale data, retries and clearing',async()=>{
  let place, status='unset', forced;
  const weather={
    location:()=>place,search:async()=>({ok:true,results:[{label:'Boston, Massachusetts'}]}),
    setLocation:r=>{place={name:r.label}; status='ok'; return {ok:true};},
    clearLocation:()=>{place=null;status='unset';return {ok:true};},
    today:async opts=>{
      forced=opts.force;
      return {status,stale:status==='ok',current:{icon:'snow',label:'Snow',temp:30},high:34,low:25,precip:0};
    }
  };
  const a=app([],weather);
  await new Promise(setImmediate);
  assert.match(a.first('fc-sky').text,/Choose a city/);
  a.first('fc-place').onclick();
  const form=a.first('fc-search');
  form.querySelector('input').value='Boston';
  await form.onsubmit(submit);
  const result=a.first('fc-results').querySelector('button');
  assert.ok('focusWrite' in result.dataset);
  result.onclick(); await new Promise(setImmediate);
  assert.match(a.first('fc-sky').text,/Boston.*30°F Snow.*0% precipitation.*Out of date/);
  assert.ok(a.first('fc-forecast').querySelector('svg'));
  for (const [key,message] of [['offline',/offline/],['timeout',/timed out/],['error',/unavailable/]]) {
    status=key;
    await a.first('fc-forecast').querySelector('button').onclick();
    assert.equal(forced,true);
    assert.match(a.first('fc-sky').text,message);
  }
  a.first('fc-place').onclick();
  a.view.nodes.find(n=>n.textContent==='Clear location').onclick();
  await new Promise(setImmediate);
  assert.match(a.first('fc-sky').text,/Choose a city/);
});

test('The desk shows ongoing events on each date, without checkboxes or past carryover',()=>{
  const home=new Element('section'), window=new Element('window');
  const document={body:new Element('body'),createElement:tag=>new Element(tag),createTextNode:s=>s,addEventListener(){}};
  const env=vm.createContext({window,document,crypto,AbortController,setInterval(){},setTimeout(){},clearTimeout(){}});
  for (const name of ['state.js','dispatch.js','focus.js']) vm.runInContext(readFileSync(new URL('../'+name,import.meta.url),'utf8'),env);
  const a=app([{title:'Conference',kind:'event',time:'09:30',end:'2026-03-09'},
    {title:'Ended',kind:'event',day:'2026-03-07'},{title:'Email'}]);
  window.DispatchDesk.init({home,reader:new Element('main'),state:a.state,account:1,client:()=>null,timing:window.Focus.timing});
  const find=cls=>home.nodes.filter(n=>n.className===cls);
  assert.equal(find('dp-check').length,1);
  assert.equal(find('dp-event-mark').length,1);
  assert.equal(find('dp-event-mark')[0]['aria-hidden'],'true','the event glyph is decorative');
  assert.match(find('dp-list')[0].text,/9:30 AM/);
  assert.doesNotMatch(find('dp-list')[0].text,/Ended/);
  find('dp-week-day')[1].onclick();
  assert.match(find('dp-list')[0].text,/Conference.*Continuing/);
  assert.equal(find('dp-check').length,0);
  find('dp-week-day')[2].onclick();
  assert.equal(find('dp-event-mark').length,0);
});

test('An event an old client marked done opens and saves in Focus, clearing the stray completion',()=>{
  const a=app([{title:'Recital',kind:'event',time:'18:00'}]);
  const [id]=Object.keys(a.data.agenda), row=a.data.agenda[id];
  a.data.agenda={[id]:{...row,done:day,doneAt:row.t+1,t:row.t+1}};      // as an earlier release could leave it
  a.notify?.('agenda');
  a.focus.show(true);
  const ev=a.all('fc-event').find(n=>n.text.includes('Recital'));
  ev.onclick();
  const form=a.first('fc-editor');
  form.nodes.find(n=>n.tag==='input').value='Recital (moved)';
  form.onsubmit(submit);
  assert.equal(a.first('fc-sheet').open,false,a.first('fc-error')?.text);
  assert.equal(a.records()[0].title,'Recital (moved)');
  assert.equal(a.records()[0].done,'');
});

test('Four merged stars: Focus and the desk agree on three, and a merged starred event takes no slot',()=>{
  const a=app(['A','B','C','D','Party'].map(title=>({title})));
  const ids=Object.keys(a.data.agenda);
  // Simulate merges: every task starred on some device, and "Party" became an event elsewhere.
  a.data.agenda=Object.fromEntries(ids.map((id,i)=>{
    const r=a.data.agenda[id], t=r.t+10+i;
    return [id,{...r,star:true,starAt:t,t,...(r.title==='Party'?{kind:'event',kindAt:t}:{})}];
  }));
  a.focus.show(true);
  const starred=a.all('fc-task').filter(n=>n.nodes.some(x=>x['aria-pressed']==='true'));
  const groups=a.state.agenda.groups(a.data.agenda,day).today.filter(r=>r.star);
  assert.equal(starred.length,3);
  assert.equal(groups.length,3);
  assert.ok(!groups.some(r=>r.title==='Party'));
  assert.deepEqual(starred.map(n=>n.text.split(' ')[0]).sort(),Array.from(groups,r=>r.title).sort());
});

test('An invalid place is reported as such, not as a read-only tab',async()=>{
  const weather={location:()=>null,search:async()=>({ok:true,results:[{label:'Nowhere'}]}),
    setLocation:()=>({ok:false,reason:'invalid'}),clearLocation:()=>({ok:true}),today:async()=>({status:'unset'})};
  const a=app([],weather);
  await new Promise(setImmediate);
  a.first('fc-place').onclick();
  const form=a.first('fc-search');
  form.querySelector('input').value='Nowhere';
  await form.onsubmit(submit);
  a.first('fc-results').querySelector('button').onclick();
  const msg=a.first('fc-error').text;
  assert.doesNotMatch(msg,/Use here/);
  assert.match(msg,/place/i);
});

test('A blocked write inside the Focus sheet flashes its own read-only notice',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const start=html.indexOf('function readOnlyNotes'), flash=html.slice(start,html.indexOf('["click", "keydown", "submit"]',start));
  assert.match(flash,/function flashReadOnly/);
  assert.match(flash,/querySelector\("\.fc-lease"\)/);
  assert.match(html,/\.fc-lease\.is-flash/);
});

test('Edit details hands a quick-entry draft to the Focus sheet',()=>{
  const a=app();
  let added=[];
  const inputs=()=>a.first('fc-editor').nodes.filter(n=>n.tag==='input');
  // A timed draft drops its period; an untimed task keeps it, with its tags.
  a.focus.prefill({title:'Call',kind:'',day,time:'',period:'morning',tags:['calls']},row=>added.push(row));
  inputs()[3].value='15:00';
  a.first('fc-editor').onsubmit(submit);
  a.focus.prefill({title:'Study',kind:'',day,time:'',period:'evening',tags:['study']},row=>added.push(row));
  a.first('fc-editor').onsubmit(submit);
  a.focus.prefill({title:'Gig',kind:'',day,time:'',period:'evening',tags:[]},row=>added.push(row));
  a.first('fc-editor').querySelector('select').value='event';
  a.first('fc-editor').onsubmit(submit);
  const [call,study,gig]=added;
  assert.deepEqual([call.time,call.period||'',[...call.tags]],['15:00','',['calls']]);
  assert.deepEqual([study.period,[...study.tags]],['evening',['study']]);
  assert.equal(gig.period||'','');
  // An over-long title is reported as such, before any save.
  a.focus.prefill({title:'a'.repeat(181),kind:'',day,tags:[]},row=>added.push(row));
  a.first('fc-editor').onsubmit(submit);
  assert.equal(a.first('fc-error').text,'Shorten the title to 180 characters.');
  assert.equal(a.first('fc-sheet').open,true);
  assert.equal(a.records().length,3);
});

test('The schedule lists each event with its start, range, length and a stable tone',()=>{
  const a=app([
    {title:'Standup',kind:'event',time:'09:00',endTime:'09:30'},
    {title:'Lunch',kind:'event',time:'12:00',endTime:'13:00'},
    {title:'Review',kind:'event',time:'14:15',endTime:'16:45'},
    {title:'Holiday',kind:'event'},
    {title:'Trip',kind:'event',day:'2026-03-07',end:'2026-03-09',time:'08:00',endTime:'11:00'},
    {title:'Flight',kind:'event',time:'22:00',end:'2026-03-09'},
    {title:'Call Mom'}
  ]);
  const card=a.first('fc-events'), list=card.querySelector('ol');
  assert.equal(card.querySelector('h2').text.replace(/\s+/g,' '),'Schedule 6');
  assert.equal(list.className,'fc-timeline');
  assert.equal(list['aria-label'],'Today’s events');
  const slots=a.all('fc-slot');
  assert.equal(slots.length,6,'tasks never enter the schedule');
  assert.ok(slots.every(s=>s.tag==='li'));
  // All-day and continuing first, then by start time; the column is decorative, the block's label says when.
  assert.deepEqual(a.all('fc-at').map(n=>n.textContent),['All day','Ongoing','9 AM','12 PM','2:15 PM','10 PM']);
  assert.ok(a.all('fc-at').every(n=>n['aria-hidden']==='true' && n.tag==='time'));
  assert.equal(a.all('fc-at')[2].datetime,'2026-03-08T09:00');
  assert.equal(a.all('fc-at')[0].datetime,'2026-03-08');
  assert.deepEqual(slots.map(s=>s.className),
    ['fc-slot fc-all-day','fc-slot fc-continues','fc-slot','fc-slot','fc-slot','fc-slot']);
  assert.deepEqual(a.all('fc-length').map(n=>n.textContent),
    [' · Day 2 of 3',' · 30 min',' · 1 hour',' · 2 hr 30 min',' · Day 1 of 2']);
  assert.ok(a.label('Edit Standup, 9:00 – 9:30 AM, 30 min'));
  assert.ok(a.label('Edit Trip, Continuing · Through Mar 9 at 11:00 AM, Day 2 of 3'));
  assert.ok(a.label('Edit Holiday, All day'));
  // Every block carries a palette tone, and a repaint keeps it.
  const tones=()=>a.all('fc-block').map(n=>n.dataset.tone);
  const before=tones();
  assert.ok(before.every(t=>['navy','teal','plum','forest','gold','brick'].includes(t)));
  a.notify('agenda');
  assert.deepEqual(tones(),before);
  // A block still opens the editor and its title stays text.
  a.label('Edit Lunch, 12:00 – 1:00 PM, 1 hour').onclick();
  assert.equal(a.first('fc-editor').querySelector('input').value,'Lunch');
});

test('Schedule measures elapsed Eastern hours across clock changes and keeps uncertain ranges visible',()=>{
  for (const [date,hours,uncertain] of [['2026-03-08',2,'02:15'],['2026-11-01',4,'01:15']]) {
    const a=app([
      {title:'Shift',kind:'event',time:'00:30',endTime:'03:30'},
      {title:'Uncertain',kind:'event',time:uncertain,endTime:'03:30'},
      {title:'Start only',kind:'event',time:'12:30'}
    ],undefined,date);
    assert.deepEqual(a.all('fc-length').map(n=>n.textContent),[' · '+hours+' hours']);
    assert.ok(a.label('Edit Shift, 12:30 – 3:30 AM, '+hours+' hours'));
    assert.equal(a.all('fc-start-only').length,1);
    assert.equal(a.first('fc-start-only').textContent,'12:30 PM');
    assert.match(a.all('fc-event')[1].querySelector('small').textContent,/ – 3:30 AM$/);
  }
});

test('An empty day shows the empty note and no timeline',()=>{
  const a=app([{title:'Only a task'}]);
  assert.equal(a.first('fc-timeline'),undefined);
  assert.equal(a.first('fc-events').querySelector('p').textContent,'No events scheduled today.');
  assert.ok(a.first('fc-tasks'));
});

test('The schedule styles are scoped to the workspace design and use theme tokens only',()=>{
  const css=readFileSync(new URL('../focus.css',import.meta.url),'utf8');
  const block=css.slice(css.indexOf('/* Workspace schedule'));
  assert.ok(block.length>0 && css.includes('/* Workspace schedule'));
  const rules=block.replace(/\/\*[\s\S]*?\*\//g,'').split('}').map(r=>r.split('{')).filter(p=>p.length>1);
  assert.ok(rules.length>20);
  for (const parts of rules) {
    const selector=parts[parts.length-2].trim();
    for (const one of selector.split(/,(?![^(]*\))/)) assert.match(one,/^html\[data-workspace\]/,'unscoped rule: '+one);
  }
  assert.doesNotMatch(block,/#[0-9a-f]{3,8}\b/i,'no hard-coded colours');
  for (const t of ['navy','teal','plum','forest','gold','brick']) assert.match(block,new RegExp('data-tone="'+t+'"\\]\\s*\\{--tone:var\\(--'+t+'\\)'));
  // Outside the workspace design the time column stays hidden, so other designs keep their look.
  assert.match(css,/\.fc-at \{display:none\}/);
});
