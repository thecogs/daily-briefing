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

// ---- Planner features: the real PlannerUI, Shutdown and (optionally) Filters modules inside Focus.
class Node2 extends Element {
  getAttribute(name) { return this[name]; }
  querySelectorAll(sel) {
    const [cls,tag]=sel.split(' ');
    const scope=this.nodes.filter(n=>n.className?.split?.(' ').includes(cls.slice(1)));
    return [...new Set(scope.flatMap(n=>n.nodes.filter(x=>x.tag===tag)))];
  }
}
function plan(rows=[], {at=day+'T15:00:00Z', journal, filters=false, hash='#focus', ui=true}={}) {
  const view=new Node2('main'), window=new Node2('window'), location={hash};
  let now=Date.parse(at), notify;
  class Clock extends Date { static now(){ return now; } }
  const document={createElement:tag=>new Node2(tag),createElementNS:(_,tag)=>new Node2(tag),
    createTextNode:text=>Object.assign(new Node2('#text'),{textContent:text}),
    getElementById:id=>view.nodes.find(n=>n.id===id),addEventListener(){},querySelector:()=>null};
  const env=vm.createContext({window,document,location,crypto,AbortController,URL,Date:Clock,
    setTimeout(){},clearTimeout(){},setInterval(){}});
  const files=['state.js',...(ui ? ['planner-ui.js','shutdown.js'] : []),...(filters ? ['filters.js'] : []),'focus.js'];
  for (const name of files) vm.runInContext(readFileSync(new URL('../'+name,import.meta.url),'utf8'),env);
  const model=window.AppState.agenda;
  const data={agenda:{}}, state={
    agenda:{...model,eastern:()=>day}, account:()=>1, journal:window.AppState.journal,
    ...(filters ? {filters:window.AppState.filters} : {}),
    get:key=>data[key], set:(key,value)=>data[key]=value, isSaved:()=>true, subscribe:fn=>notify=fn
  };
  const ids=rows.map((row,i)=>{
    const id='p-'+String(i).padStart(24,'0');
    const {repeat,...rest}=row, patch={day,...rest};
    if (repeat) patch.rec=model.rule(repeat,patch.day,id);
    data.agenda=model.edit(data.agenda,id,patch,0,100+i);
    assert.ok(data.agenda,JSON.stringify(row));
    return id;
  });
  window.Focus.init({view,state,onEdit(){},journal,useHere(){}});
  const show=h=>{ location.hash=h; const p=h.slice(1).split('/'); window.Focus.show(true,window.Filters?.route(p)||''); };
  show(hash);
  const all=cls=>view.nodes.filter(n=>n.className?.split?.(' ').includes(cls));
  const form=()=>all('fc-editor')[0];
  return {view,state,data,model,ids,all,first:cls=>all(cls)[0],form,show,focus:window.Focus,window,
    label:text=>view.nodes.find(n=>n['aria-label']===text),
    named:text=>view.nodes.find(n=>n.tag==='button' && n.textContent===text),
    within:(cls,tag)=>form().nodes.find(n=>n.className?.split?.(' ').includes(cls))?.nodes.filter(n=>n.tag===tag)||[],
    wrap:cls=>form().nodes.find(n=>n.className?.split?.(' ').includes(cls)),
    row:id=>data.agenda[id],live:()=>Object.entries(data.agenda).filter(([,r])=>!r.removed),
    submit:()=>form().onsubmit(submit),setNow:iso=>{now=Date.parse(iso);},notify:key=>notify(key)};
}
const inputsOf=f=>f.nodes.filter(n=>n.tag==='input');
const edit=(a,id)=>a.focus.edit({...a.row(id),id},false);

test('Editor: date inputs stop before the Someday sentinel, and Someday saves no date, time or star',()=>{
  const a=plan();
  a.first('fc-primary').onclick();
  const dates=a.form().nodes.filter(n=>n.type==='date');
  assert.ok(dates.length>=3 && dates.every(d=>d.max==='9999-12-30'));
  const [title,start,end,time,until]=inputsOf(a.form());
  title.value='Learn Welsh'; time.value='09:00';
  const box=a.within('pl-someday','input')[0];
  box.checked=true; box.onchange();
  assert.ok([start,end,time,until].every(i=>i.disabled),'date and time inputs are disabled while on');
  a.submit();
  assert.equal(a.first('fc-sheet').open,false,a.first('fc-error')?.text);
  const [[id,r]]=a.live();
  assert.deepEqual([r.day,r.time||'',r.star,r.kind||''],[a.model.SOMEDAY,'',false,'']);
  assert.match(a.first('fc-status').text,/Added under Someday/);
  // Reopened, the toggle is on and the date input holds a real day; turning it off plans it.
  edit(a,id);
  const again=a.within('pl-someday','input')[0];
  assert.equal(again.checked,true);
  assert.equal(inputsOf(a.form())[1].value,day);
  again.checked=false; again.onchange();
  inputsOf(a.form())[1].value='2026-03-10';
  a.submit();
  assert.equal(a.row(id).day,'2026-03-10');
});

test('Editor: filing a repeating, starred, timed task under Someday clears its rule',()=>{
  const a=plan([{title:'Gym',time:'07:00',star:true,repeat:{unit:'day'}}]);
  const [id]=a.ids;
  edit(a,id);
  const box=a.within('pl-someday','input')[0];
  box.checked=true; box.onchange();
  // The repeat select still says Daily: a Someday task holds no rule, so saving ends the series (rec: null).
  a.submit();
  assert.equal(a.first('fc-sheet').open,false,a.first('fc-error')?.text);
  const r=a.row(id);
  assert.deepEqual([r.day,r.time||'',r.star,r.rec??null],[a.model.SOMEDAY,'',false,null]);
  assert.match(a.first('fc-status').text,/under Someday\. It no longer repeats\./);
  assert.equal(Object.keys(a.data.agenda).length,1,'no successor is scheduled');
});

test('Editor: deadline saves, and converting to an event hides task fields and clears deadline and repeat',()=>{
  const a=plan([{title:'Report',repeat:{unit:'week'}}]);
  const [id]=a.ids;
  edit(a,id);
  const dl=a.within('pl-deadline','input')[0];
  dl.value='2026-03-06'; dl.oninput();
  assert.match(a.wrap('pl-deadline').text,/before the planned date/,'flagged, not refused');
  dl.value='2026-03-12';
  a.submit();
  assert.equal(a.row(id).deadline,'2026-03-12');
  assert.ok(a.row(id).rec,'the rule is untouched by a plain edit');
  assert.equal(a.row(id).rec.at,day);
  edit(a,id);
  const kind=a.form().querySelector('select');
  kind.value='event'; kind.onchange();
  for (const cls of ['pl-someday','pl-deadline','pl-repeat','pl-scope','pl-steps-edit']) assert.equal(a.wrap(cls).hidden,true,cls);
  assert.equal(a.wrap('pl-note-field').hidden,undefined,'notes stay for events');
  a.submit();
  assert.equal(a.first('fc-sheet').open,false,a.first('fc-error')?.text);
  const r=a.row(id);
  assert.deepEqual([r.kind,r.deadline||'',r.rec??null],['event','',null]);
});

test('Editor: a new weekly repeat takes its series from the saved row id',()=>{
  const a=plan();
  a.first('fc-primary').onclick();
  inputsOf(a.form())[0].value='Bins';
  const unit=a.within('pl-repeat','select')[0];
  unit.value='week'; unit.onchange();
  a.submit();
  const [[id,r]]=a.live();
  assert.equal(r.rec.s,a.model.seriesOf(id));
  assert.deepEqual([r.rec.n,r.rec.at,r.rec.unit],[0,day,'week']);
  // A repeat badge on the row.
  assert.match(a.all('pl-badges').map(b=>b.text).join(' '),/Every Sun/);
});

test('Editor: scope "This one only" detaches the occurrence; "All upcoming" edits the series',()=>{
  const a=plan([{title:'Water plants',repeat:{unit:'day'}}]);
  const [id]=a.ids, s=a.row(id).rec.s;
  edit(a,id);
  const radios=a.within('pl-scope','input');
  assert.equal(radios.length,2);
  assert.equal(radios[0].checked,true,'All upcoming is the default');
  inputsOf(a.form())[0].value='Water plants (balcony)';
  radios[0].checked=false; radios[1].checked=true;
  a.submit();
  const one=a.row(id), next=a.row(a.model.occId(s,1));
  assert.equal(one.title,'Water plants (balcony)');
  assert.equal(one.rec??null,null,'this row becomes an ordinary task');
  assert.equal(next.title,'Water plants','the series carries on from the unedited row');
  assert.equal(next.day,'2026-03-09');
  // All upcoming on the successor: the rename is kept with its rule; a date change re-anchors the series.
  a.focus.edit({...next,id:a.model.occId(s,1)},false);
  inputsOf(a.form())[0].value='Water all plants';
  inputsOf(a.form())[1].value='2026-03-11';
  a.submit();
  const moved=a.row(a.model.occId(s,1));
  assert.deepEqual([moved.title,moved.day,moved.rec.at,moved.rec.s],['Water all plants','2026-03-11','2026-03-11',s]);
  // Doesn't repeat: stop repeating.
  a.focus.edit({...moved,id:a.model.occId(s,1)},false);
  const unit=a.within('pl-repeat','select')[0];
  unit.value=''; unit.onchange();
  a.submit();
  assert.equal(a.row(a.model.occId(s,1)).rec??null,null);
});

test('Editor: notes render with safe links only, and a checklist is added, renamed and saved',()=>{
  const a=plan([{title:'Plan trip'}]);
  const [id]=a.ids;
  edit(a,id);
  const note=a.wrap('pl-note-field').querySelector('textarea');
  note.value='Hotels: https://example.com/list. Not javascript:alert(1) or http://plain.example';
  const add=a.within('pl-steps-edit','input').at(-1);
  add.value='Book train';
  a.label('Add step').onclick();
  add.value='Pack';                                     // pending text is included as a step
  a.submit();
  assert.equal(a.first('fc-sheet').open,false,a.first('fc-error')?.text);
  const r=a.row(id);
  assert.match(r.note,/^Hotels/);
  assert.deepEqual([...a.model.steps.list(r).map(s=>s.text)],['Book train','Pack']);
  const shown=a.first('pl-note');
  const links=shown.nodes.filter(n=>n.tag==='a');
  assert.deepEqual(links.map(l=>[l.href,l.target,l.rel]),[['https://example.com/list','_blank','noopener noreferrer']]);
  assert.match(shown.text,/javascript:alert\(1\)/,'other schemes stay text');
  assert.match(a.all('pl-badges').map(b=>b.text).join(' '),/0\/2 steps.*Note/);
  // Clearing the note saves the empty note.
  edit(a,id);
  a.wrap('pl-note-field').querySelector('textarea').value='';
  a.submit();
  assert.equal(a.row(id).note||'','');
  assert.equal(a.first('pl-note'),undefined);
});

test('Tray: More opens read-only, ticks steps with Undo, and every saving control is fenced',()=>{
  const a=plan([{title:'Clean',steps:{s00000001:{text:'Kitchen',order:1},s00000002:{text:'Bath',order:2}}}]);
  const [id]=a.ids;
  const more=a.label('More options for Clean');
  assert.ok(more);
  assert.equal('focusWrite' in more.dataset,false,'opening is allowed in a read-only tab');
  assert.equal(more['aria-expanded'],'false');
  assert.equal(a.first('pl-tray'),undefined);
  more.onclick();
  const tray=a.first('pl-tray');
  assert.equal(a.label('Hide options for Clean')['aria-expanded'],'true');
  assert.equal(tray.id,more['aria-controls']);
  const boxes=tray.nodes.filter(n=>n.tag==='input');
  assert.equal(boxes.length,2);
  assert.ok(boxes.every(b=>'focusWrite' in b.dataset));
  assert.ok(tray.nodes.filter(n=>n.tag==='button').every(b=>'focusWrite' in b.dataset));
  boxes[0].onchange();
  assert.equal(a.model.steps.progress(a.row(id)).done,1);
  assert.match(a.first('fc-status').text,/Ticked “Kitchen”/);
  // The tray stays open after the repaint, and focus returns to the same step.
  const again=a.first('pl-tray').nodes.filter(n=>n.tag==='input');
  assert.equal(again[0].checked,true);
  assert.equal(again[0].focused,true);
  a.first('fc-status').querySelector('button').onclick();
  assert.equal(a.model.steps.progress(a.row(id)).done,0);
  assert.match(a.first('fc-status').text,/Change undone/);
});

test('Tray: Tomorrow, Next week and Someday move without a star, and Undo puts each back',()=>{
  const a=plan([{title:'Call bank',star:true}]);
  const [id]=a.ids;
  const tray=()=>{ a.label('More options for Call bank')?.onclick(); return a.first('pl-tray'); };
  const act=name=>tray().nodes.find(n=>n.dataset.action===name);
  assert.equal(act('today'),undefined,'already today');
  assert.equal(act('skip'),undefined,'not a repeating task');
  for (const [name,where] of [['tomorrow','2026-03-09'],['nextWeek','2026-03-09'],['someday',a.model.SOMEDAY]]) {
    act(name).onclick();
    assert.deepEqual([a.row(id).day,a.row(id).star],[where,false],name);
    const undo=a.first('fc-status').querySelector('button');
    assert.ok('focusWrite' in undo.dataset);
    assert.equal(undo.focused,true);
    undo.onclick();
    assert.deepEqual([a.row(id).day,a.row(id).star],[day,true],name+' undone');
  }
  assert.match(a.first('fc-status').text,/Change undone/);
});

test('Tray: Skip closes a repeating occurrence as Skipped, schedules the next, and Undo retracts it',()=>{
  const a=plan([{title:'Run',repeat:{unit:'day'}}]);
  const [id]=a.ids, next=a.model.occId(a.row(id).rec.s,1);
  a.label('More options for Run').onclick();
  a.first('pl-tray').nodes.find(n=>n.dataset.action==='skip').onclick();
  assert.equal(a.model.skipped(a.row(id)),true);
  assert.equal(a.row(next).day,'2026-03-09');
  const done=a.first('fc-done');
  assert.match(done.text,/1 done today/);
  assert.equal(done.nodes.find(n=>n.className==='fc-skipped').textContent,'Skipped');
  a.first('fc-status').querySelector('button').onclick();
  assert.equal(a.row(id).done,'');
  assert.ok(a.row(next).retract && !a.model.isLive(a.row(next)) && !a.model.groups(a.data.agenda,day).later.length,'the pristine successor is retracted');
  // Finishing a skipped row from the done list and undoing keeps it skipped.
  assert.ok(a.label('Hide options for Run'),'the tray stays open across repaints');
  a.first('pl-tray').nodes.find(n=>n.dataset.action==='skip').onclick();
  a.label('Reopen Run').onclick();
  assert.equal(a.row(id).done,'');
  a.first('fc-status').querySelector('button').onclick();
  assert.equal(a.model.skipped(a.row(id)),true);
});

test('Deadlines card appears only with an upcoming deadline, with Someday labels and no star',()=>{
  const a=plan([{title:'Today task'}]);
  assert.equal(a.first('fc-deadlines'),undefined,'no empty card');
  const b=plan([{title:'Tax return',day:'2026-03-20',deadline:'2026-03-10'},
    {title:'Novel',day:'9999-12-31',deadline:'2026-03-09'},
    {title:'Far',day:'2026-03-20',deadline:'2026-03-30'},
    {title:'Due now',deadline:'2026-03-08'}]);
  const card=b.first('fc-deadlines');
  assert.ok(card);
  assert.equal(card.querySelector('h2').text.replace(/\s+/g,' '),'Deadlines 2');
  assert.match(card.text,/Novel Someday.*Deadline tomorrow.*Tax return Mar 20.*Deadline Mar 10/);
  assert.doesNotMatch(card.text,/Far|Due now/);
  assert.equal(b.label('Star Novel'),undefined);
  assert.equal(b.label('Star Tax return'),undefined);
  // Rows in Due today carry a badge instead.
  assert.match(b.first('fc-tasks').childNodes[0].text,/Due now.*Deadline today/);
  // The card order: due, overdue, deadlines, done.
  assert.deepEqual(b.first('fc-tasks').childNodes.map(n=>n.className),
    ['fc-card','fc-card fc-late','fc-card fc-deadlines','fc-card fc-done']);
});

test('Shutdown mounts in Focus, gets the journal hook and paints with the same instant in both branches',()=>{
  const saved=[];
  const journal={day:()=>day,read:()=>null,canTick:()=>true,save:(text,tick)=>{saved.push([text,tick]);return 'ok';},onThisDay:()=>[]};
  const a=plan([{title:'Inbox zero'}],{journal,filters:true});
  const host=a.first('fc-shutdown');
  assert.ok(host && a.view.childNodes.includes(host));
  assert.ok(a.named('Evening shutdown'));
  assert.equal(a.first('sd-card').hidden,true,'morning: no card');
  a.setNow(day+'T23:00:00Z');                           // 7 PM Eastern
  a.notify('agenda');
  assert.equal(a.first('sd-card').hidden,false);
  assert.match(a.first('sd-card').text,/1 task still open today · no line for today yet/);
  // Filtered view: the card is still painted.
  a.show('#focus/calls');
  assert.ok(a.first('ft-results'));
  assert.equal(a.first('sd-card').hidden,false);
  a.named('Start shutdown').onclick();
  assert.match(a.first('fc-sheet').text,/Unfinished today.*Inbox zero.*One line about today/);
  a.named('Move 1 to tomorrow').onclick();
  assert.equal(Object.values(a.data.agenda)[0].day,'2026-03-09');
  const line=a.first('sd-form').nodes.find(n=>n.name==='line');
  line.value='Good day.';
  a.first('sd-form').onsubmit(submit);
  assert.deepEqual(saved,[['Good day.',false]],'the journal tick stays off unless chosen');
});

test('Without PlannerUI and Shutdown, Focus still edits and lists tasks',()=>{
  const a=plan([{title:'Plain'}],{ui:false});
  assert.equal(a.first('fc-shutdown'),undefined);
  assert.equal(a.label('More options for Plain')['aria-expanded'],'false');
  a.label('More options for Plain').onclick();
  assert.equal(a.first('pl-tray'),undefined);
  a.label('Edit Plain').onclick();
  assert.equal(a.wrap('pl-someday'),undefined);
  inputsOf(a.form())[0].value='Plain 2';
  a.submit();
  assert.equal(a.row(a.ids[0]).title,'Plain 2');
});

test('Focus styles for planner rows use theme tokens and no markup is parsed',()=>{
  const js=readFileSync(new URL('../focus.js',import.meta.url),'utf8');
  assert.doesNotMatch(js,/innerHTML|insertAdjacentHTML|outerHTML/);
  const css=readFileSync(new URL('../focus.css',import.meta.url),'utf8');
  const block=css.slice(css.indexOf('/* Planner details'),css.indexOf('/* Workspace schedule'));
  assert.ok(block.includes('.fc-more'));
  assert.doesNotMatch(block,/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
});

test('prefill carries deadline, repeat or rec, note and Someday into the new item',()=>{
  for (const ui of [true,false]) {
    const a=plan([],{ui});
    const added=[];
    a.focus.prefill({title:'Pay rent',kind:'',day,tags:[],deadline:'2026-03-12',repeat:{unit:'month',every:1},
      note:'Portal: https://example.com/pay'},row=>added.push(row));
    a.submit();
    assert.equal(a.first('fc-sheet').open,false,'a draft without period or tags still saves');
    const [[id,r]]=a.live();
    assert.equal(r.deadline,'2026-03-12');
    assert.equal(r.note,'Portal: https://example.com/pay');
    assert.deepEqual([r.rec.unit,r.rec.every,r.rec.at,r.rec.s,r.rec.n],['month',1,day,a.model.seriesOf(id),0],
      'the series comes from the saved row id');
    // A full rule (rec) is accepted as well as an editor spec (repeat).
    a.focus.prefill({title:'Stretch',kind:'',day,tags:[],rec:r.rec},row=>added.push(row));
    a.submit();
    const stretch=a.live().find(([,x])=>x.title==='Stretch');
    assert.equal(stretch[1].rec.unit,'month');
    assert.equal(stretch[1].rec.s,a.model.seriesOf(stretch[0]));
    a.focus.prefill({title:'Learn Welsh',kind:'',day,tags:[],someday:true},row=>added.push(row));
    a.submit();
    assert.equal(a.live().find(([,x])=>x.title==='Learn Welsh')[1].day,a.model.SOMEDAY,ui ? 'with PlannerUI' : 'without');
    assert.equal(added.length,3);
  }
});

test('Regression: selecting Someday + "This one only" on a repeating task keeps the series alive',()=>{
  const a=plan([{title:'Weekly review',repeat:{unit:'week'}}]);
  const [id]=a.ids, next=a.model.occId(a.row(id).rec.s,1);
  edit(a,id);
  const someday=a.wrap('pl-someday').querySelector('input');
  someday.checked=true; someday.onchange();
  const radios=a.within('pl-scope','input');
  radios[0].checked=false; radios[1].checked=true;
  a.submit();
  assert.equal(a.row(id).day,a.model.SOMEDAY);
  assert.equal(a.row(id).rec,null);
  assert.ok(a.row(next) && !a.row(next).removed,'successor created for the remaining series');
  assert.equal(a.row(next).day,'2026-03-15');
  assert.doesNotMatch(a.first('fc-status').text,/no longer repeats/);
});

test('Regression: selecting "This one only" together with "Doesn\'t repeat" detaches one occurrence and keeps the series alive',()=>{
  const a=plan([{title:'Daily stretch',repeat:{unit:'day'}}]);
  const [id]=a.ids, next=a.model.occId(a.row(id).rec.s,1);
  edit(a,id);
  const unit=a.within('pl-repeat','select')[0];
  unit.value=''; unit.onchange();
  const radios=a.within('pl-scope','input');
  radios[0].checked=false; radios[1].checked=true;
  a.submit();
  assert.equal(a.row(id).rec,null);
  assert.ok(a.row(next) && !a.row(next).removed,'successor created so series continues');
  assert.equal(a.row(next).day,'2026-03-09');
  assert.doesNotMatch(a.first('fc-status').text,/no longer repeats/);
});

test('Regression: renaming a repeating task when PlannerUI is missing preserves its repeat rule',()=>{
  const a=plan([{title:'Morning walk',repeat:{unit:'day'}}],{ui:false});
  const [id]=a.ids;
  const beforeRec=a.row(id).rec;
  edit(a,id);
  inputsOf(a.form())[0].value='Brisk morning walk';
  a.submit();
  assert.equal(a.row(id).title,'Brisk morning walk');
  assert.deepEqual(a.row(id).rec,beforeRec,'repeat rule preserved without PlannerUI');
});

test('Regression: moving the last occurrence past its repeat until date still allows renaming it in Focus',()=>{
  const a=plan([{title:'Renew card',repeat:{unit:'day',until:day},deadline:'2026-03-09'}]);
  const [id]=a.ids;
  // Move this occurrence to tomorrow (past rec.until === day, while rec.at stays day).
  a.label('More options for Renew card').onclick();
  a.first('pl-tray').nodes.find(n=>n.dataset.action==='tomorrow').onclick();
  assert.equal(a.row(id).day,'2026-03-09');
  assert.equal(a.row(id).rec.until,day);
  // Open editor and rename without changing the date or repeat rule.
  a.focus.edit({...a.row(id),id},false);
  inputsOf(a.form())[0].value='Renew debit card';
  a.submit();
  assert.equal(a.first('fc-sheet').open,false,'save succeeds without refusing unchanged repeat until');
  assert.equal(a.row(id).title,'Renew debit card');
  assert.equal(a.row(id).rec.until,day);
});

test('Regression: detaching "This one only" while moving the date past repeat until succeeds',()=>{
  const a=plan([{title:'Short series',repeat:{unit:'day',until:'2026-03-09'}}]);
  const [id]=a.ids, next=a.model.occId(a.row(id).rec.s,1);
  edit(a,id);
  inputsOf(a.form())[1].value='2026-03-12'; // past until 2026-03-09
  const radios=a.within('pl-scope','input');
  radios[0].checked=false; radios[1].checked=true; // "This one only"
  a.submit();
  assert.equal(a.first('fc-sheet').open,false,'detach past until succeeds');
  assert.equal(a.row(id).day,'2026-03-12');
  assert.equal(a.row(id).rec,null);
  assert.ok(a.row(next) && a.row(next).day==='2026-03-09');
});
