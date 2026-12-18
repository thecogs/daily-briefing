// The real Focus, Month, callback route and Google Calendar controls, with no browser or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const now=Date.parse('2026-12-16T18:00:00Z'), day='2026-12-16', account='test';
const info={connected:true,account:'Test user',scope_ok:true,calendars:[
  {id:'one',summary:'Home',selected:true},{id:'two',summary:'Classes',selected:false}]};
const sample={id:'one/1',calendar:'one',title:'<b>Early</b>',day,time:'07:30',endTime:'08:00',end:'',
  status:'confirmed',declined:false,all_day:false,location:'Room A',link:'https://example.org/event'};
const shell=read('index.html');
class Element {
  constructor(tag) {
    this.tag=tag; this.dataset={}; this.children=[]; this.className='';
    this.style={setProperty(){}}; this.classList={toggle(){}};
  }
  get nodes(){return [this,...this.children.flatMap(n=>n.nodes)];}
  get text(){return [this.textContent,...this.children.map(n=>n.text)].filter(Boolean).join(' ');}
  insertBefore(node,ref){node.parent=this;this.children.splice(ref?this.children.indexOf(ref):this.children.length,0,node);}
  append(...nodes){for(const n of nodes)this.insertBefore(n);}
  prepend(n){this.insertBefore(n,this.children[0]);}
  remove(){this.parent.children=this.parent.children.filter(n=>n!==this);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  replaceWith(n){this.parent.insertBefore(n,this);this.remove();}
  addEventListener(type,fn){this['on'+type]=fn;}
  removeEventListener(){}
  setAttribute(k,v){this[k]=v;}
  contains(n){return this.nodes.includes(n);}
  matches(s){
    if(s.startsWith('.'))return this.className.split(' ').includes(s.slice(1));
    if(s.startsWith('[data-date'))return this.dataset.date===s.split('"')[1];
    if(s==='[data-gc-control]')return 'gcControl' in this.dataset;
    if(s==='dialog[open]')return this.tag==='dialog'&&!!this.open;
    if(s===':modal')return !!this.modal;
    return this.tag===s;
  }
  closest(s){return this.matches(s)?this:this.parent.closest(s);}
  querySelectorAll(s){return this.nodes.filter(n=>n.matches(s));}
  querySelector(s){return this.nodes.find(n=>n.matches(s));}
  getBoundingClientRect(){return {top:0,bottom:200};}
  focus(){this.focused=true;}
  close(){this.open=false;this.modal=false;this.onclose?.();}
  showModal(){this.open=true;this.modal=true;}
  button(label){return this.querySelectorAll('button').find(b=>b.text===label);}
}
async function app({held=true,connected=true,local=false,seed=false,store=new Map(),eventsAt=now,dialogs=[],respond}={}) {
  const lease={held};
  const window=Object.assign(new Element('window'),{scrollBy(){},innerHeight:900,navigator:{onLine:true}});
  const document=Object.assign(new Element('document'),{createElement:t=>new Element(t),createElementNS:(_,t)=>new Element(t),
    getElementById:id=>document.nodes.find(n=>n.id===id),body:new Element('body')});
  const focus=new Element('main'), month=new Element('main'), controls=new Element('div'), calls=[],writes=[];
  month.clientWidth=1200;
  document.append(document.body);
  document.body.append(focus,month,controls);
  controls.id='gc-controls';
  for (const id of ['gc-settings','gc-status','gc-result','accountMenu']) document.body.append(Object.assign(new Element('div'),{id}));
  class Clock extends Date { static now(){return now;} }
  for (const d of dialogs) document.body.append(d);
  const history={state:{kept:true},replaced:[],replaceState(state,_,hash){this.replaced.push([state,hash]);}};
  const env=vm.createContext({window,document,crypto,URL,AbortController,Response,Date:Clock,getComputedStyle:()=>({top:'0px'}),
    setInterval(){},setTimeout(){},clearTimeout(){},history,sessionInProgress:()=>false,crossword:{busy:()=>false}});
  for(const file of ['state.js','weekreview.js','gcal.js','monthgrid.js','month.js','focus.js']) vm.runInContext(read(file),env);
  vm.runInContext(shell.slice(shell.indexOf('function routeOf('),shell.indexOf('function refreshShortcuts(')),env);
  const agenda=window.AppState.agenda;
  const src=agenda.edit({},'p-'+'a'.repeat(24),{day,title:'Manual',kind:'event',time:'12:00'},0,100);
  const state={account:()=>account,agenda,get:k=>k==='agenda'?src:null,subscribe(){},set:()=>assert.fail('agenda write')};
  window.Focus.init({view:focus,state,onEdit(){}});
  window.Month.init({view:month,state,setMonth(){}});
  const events={...window.GCal.range(now),fetched_at:new Date(eventsAt).toISOString(),partial:[],events:[
    sample,{...sample,id:'one/2',title:'Later',time:'16:00',endTime:''},
    {...sample,id:'one/3',title:'Trip',day:'2026-12-15',end:'2026-12-23',all_day:true,time:'',endTime:''}]};
  const replies={status:connected?info:{connected:false},events,disconnect:{connected:false},select:info,
    connect:{url:'https://accounts.google.com/consent'}};
  if (seed) store.set('daily-briefing:gcal:v1:'+account,JSON.stringify({info,data:events}));
  const writer={isWriter:()=>lease.held,account:()=>account,canWrite:()=>lease.held,onChange(){},settled:()=>Promise.resolve(lease.held),
    setItem(k,v){if(!lease.held)return false;writes.push(k);store.set(k,v);return true;}};
  const options={writer,account,local,busy:()=>false,signedIn:()=>true,pause:async()=>{},
    storage:{getItem:k=>store.get(k) ?? null,removeItem:k=>store.delete(k)},
    update(){window.Focus.refresh();window.Month.refresh();},
    fetch:async(_,init)=>{const body=JSON.parse(init.body);calls.push(body);
      if (respond) return respond(body);
      const result=replies[body.action];return {ok:!result.error,json:()=>result};}};
  window.location={assign:url=>window.assigned=url};
  window.GCal.init(options);
  window.Focus.show(true);
  await new Promise(resolve=>setImmediate(resolve));
  return {window,document,focus,month,controls,calls,writes,src,replies,env,options,store,history,lease,
    prompt:focus.querySelector('.gc-prompt'),result:document.getElementById('gc-result')};
}

test('Focus shares event order and detail but no edits, filter results or review counts',async()=>{
  const {window:w,document,focus,src,env}=await app();
  const rows=focus.querySelectorAll('.fc-event');
  assert.deepEqual(rows.map(n=>n.querySelector('.fc-what').text),['Trip','<b>Early</b>','Manual','Later']);
  assert.match(rows[1]['aria-label'],/^View .*Google Calendar/);
  rows[1].onclick();
  const detail=document.querySelector('.gc-detail'),link=detail.querySelector('a');
  assert.equal(detail.open,true);
  assert.match(detail.text,/Room A Home/);
  assert.equal(link.href,sample.link);
  assert.equal(link.target,'_blank');
  assert.equal(link.rel,'noopener noreferrer');
  assert.equal(detail.querySelector('input'),undefined);
  assert.equal(focus.querySelector('.fc-editor'),undefined);
  detail.button('Done').onclick();
  rows[2].onclick();
  assert.equal(focus.querySelector('.fc-sheet').open,true);
  assert.equal(focus.querySelector('.fc-editor').querySelector('input').value,'Manual');
  assert.equal(Object.keys(src).length,1);
  assert.equal(w.WeekReview.build(src,day).ahead.events,1);
  assert.equal(w.AppState.agenda.filter(src,vm.runInContext('({kind:"event"})',env),{today:day}).length,1);
  assert.equal(w.AppState.agenda.focus(src,day).events.length,1);
});

test('Month lanes, singles and the day dialog open Google detail or the manual editor',async()=>{
  const {window:w,document,month,focus}=await app();
  w.Month.show(true);
  assert.deepEqual(month.querySelectorAll('.mo-bar').map(n=>n.style.gridColumn),['2 / span 6','1 / span 3']);
  const singles=month.querySelectorAll('.mo-single');
  assert.deepEqual(singles.map(n=>n.dataset.id),['gcal:one/1','p-'+'a'.repeat(24),'gcal:one/2']);
  for (const n of [singles[0],month.querySelector('.mo-bar')]) {
    n.onclick();
    assert.ok(document.querySelector('.gc-detail').open);
    document.querySelector('.gc-detail').close();
  }
  month.querySelector('[data-date="'+day+'"]').onclick();
  const rows=month.querySelectorAll('.mo-detail');
  assert.deepEqual(rows.map(n=>n.querySelector('strong').text),['Trip','<b>Early</b>','Manual','Later']);
  rows[0].onclick();
  assert.ok(document.querySelector('.gc-detail').open);
  assert.ok(month.querySelector('.mo-dialog').open);
  document.querySelector('.gc-detail').close();
  rows[2].onclick();
  assert.ok(focus.querySelector('.fc-sheet').open);
});

test('Connection prompt is dismissible, draft safe and uses the account action',async()=>{
  const a=await app({connected:false});
  const label='Connect Google Calendar';
  assert.ok(a.prompt.button(label));
  assert.match(a.controls.text,/read-only/);
  assert.ok('gcalWrite' in a.prompt.button(label).dataset);
  a.prompt.button('Dismiss').onclick();
  assert.equal(a.prompt.button(label),undefined);
  await a.controls.button(label).onclick();
  assert.equal(a.window.assigned,a.replies.connect.url);
  const b=await app({connected:false});
  b.options.busy=()=>true;
  b.window.GCal.init(b.options);
  await new Promise(resolve=>setImmediate(resolve));
  await b.prompt.button(label).onclick();
  assert.equal(b.window.assigned,undefined);
  assert.match(b.result.text,/draft/);
});

test('Selection, refresh, reconnect and confirmed disconnect use fenced controls',async()=>{
  const a=await app(), {controls,replies,calls,window:w}=a;
  assert.match(controls.text,/Test user/);
  assert.match(controls.text,/Updated/);
  const box=controls.querySelectorAll('input')[1];
  box.checked=true;
  await box.onchange();
  assert.deepEqual(calls.at(-2),{action:'select',calendars:['one','two']});
  for(const error of ['not_connected','scope_missing','reconnect_required']) {
    replies.status={error};
    await controls.button('Refresh').onclick();
    assert.ok(controls.button('Connect Google Calendar'));
    assert.match(a.prompt.text,/out of date/);
    assert.equal(a.focus.querySelectorAll('.gc-event').length,3);
  }
  w.confirm=()=>false;
  controls.button('Disconnect').onclick();
  assert.equal(calls.at(-1).action,'status');
  w.confirm=()=>true;
  await controls.button('Disconnect').onclick();
  assert.equal(calls.at(-1).action,'disconnect');
  assert.equal(a.focus.querySelectorAll('.gc-event').length,0);
  assert.ok(controls.button('Connect Google Calendar'));
  assert.match(shell,/WRITE_CONTROLS = \[[^;]*"\[data-gcal-write\]"/);
});

test('Readonly tab and local preview paint cache without network or writes',async()=>{
  for(const opts of [{held:false},{local:true}]) {
    const a=await app({...opts,seed:true});
    assert.equal(a.focus.querySelectorAll('.gc-event').length,3);
    a.focus.querySelector('.gc-event').onclick();
    assert.ok(a.document.querySelector('.gc-detail').open);
    if(!opts.local) await a.controls.button('Refresh').onclick();
    else assert.equal(a.document.getElementById('gc-settings').hidden,true);
    assert.equal(a.calls.length,0);
    assert.equal(a.writes.length,0);
  }
});

test('Calendar return uses the saved home, replaces the hash and only renders known messages',async()=>{
  const {env,window:w,result,calls,history}=await app();
  w.AppState.get=()=> 'focus';
  const parts=['calendar','connected'], route=env.routeOf(parts);
  assert.equal(route.tab,'focus');
  assert.equal(route.view,'focus');
  assert.equal(env.calendarReturn(parts,route),'#focus');
  assert.deepEqual(history.replaced,[[{kept:true},'#focus']],'the callback address is replaced, keeping history state');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(result.text,'Google Calendar connected.');
  assert.equal(calls.at(-1).action,'events');
  w.AppState.get=()=>null;
  assert.equal(env.calendarReturn(['calendar','failed','denied'],env.routeOf(['calendar','failed','denied'])),'#today');
  assert.deepEqual(history.replaced.at(-1),[{kept:true},'#today']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(result.text,/didn’t connect\. Access was declined/);
  for(const code of ['denied','state','scope','exchange','server','constructor','<b>bad</b>']) {
    await w.GCal.callback(['calendar','failed',code]);
    assert.match(result.text,/didn’t connect/);
    assert.doesNotMatch(result.text,/constructor|<b>/);
  }
});

const xwFrame=(modal=false)=>Object.assign(new Element('dialog'),{className:'xw-frame',open:true,modal});
test('Connect starts with the crossword panel open; only a modal draft dialog blocks it',async()=>{
  const label='Connect Google Calendar';
  for (const modal of [false,true]) {
    const a=await app({connected:false,dialogs:[xwFrame(modal)]});
    a.options.busy=a.env.calendarBusy;
    a.window.GCal.init(a.options);
    await new Promise(resolve=>setImmediate(resolve));
    await a.prompt.button(label).onclick();
    assert.equal(a.window.assigned,a.replies.connect.url,'Focus prompt, crossword modal='+modal);
    assert.equal(a.calls.at(-1).action,'connect');
    a.window.assigned=undefined;
    await a.controls.button(label).onclick();
    assert.equal(a.window.assigned,a.replies.connect.url,'Account');
    assert.doesNotMatch(a.result.text || '',/draft/);
  }
  const b=await app({connected:false,dialogs:[xwFrame()]});
  b.options.busy=b.env.calendarBusy;
  b.window.GCal.init(b.options);
  await new Promise(resolve=>setImmediate(resolve));
  const detail=Object.assign(new Element('dialog'),{className:'gc-detail'});
  b.document.body.append(detail);
  detail.showModal();
  assert.equal(b.env.calendarBusy(),false,'the calendar’s own detail dialog holds no draft');
  const sheet=Object.assign(new Element('dialog'),{className:'fc-sheet'});
  b.document.body.append(sheet);
  sheet.showModal();
  const before=b.calls.length;
  await b.controls.button(label).onclick();
  assert.equal(b.window.assigned,undefined);
  assert.equal(b.calls.length,before);
  assert.match(b.result.text,/draft/);
  b.env.crossword.busy=()=>true;
  sheet.close();
  assert.equal(b.env.calendarBusy(),true,'an active crossword still counts');
});

test('A server clock ahead of the device still reports a fresh connection',async()=>{
  for (const ahead of [2000,5*60000]) {
    const a=await app({eventsAt:now+ahead});
    await a.window.GCal.callback(['calendar','connected']);
    assert.equal(a.result.text,'Google Calendar connected.',ahead+' ms ahead');
    assert.doesNotMatch(a.prompt.text || '',/out of date/);
    assert.doesNotMatch(a.month.querySelector('.gc-month').text || '',/out of date/);
  }
});

test('A revoked token keeps the events, offers Connect and never says disconnected',async()=>{
  const a=await app();
  a.replies.status={error:'reconnect_required'};
  await a.controls.button('Refresh').onclick();
  assert.equal(a.focus.querySelectorAll('.gc-event').length,3);
  assert.ok(a.prompt.button('Connect Google Calendar'));
  assert.ok(a.controls.button('Connect Google Calendar'));
  assert.match(a.result.text,/Connect Google Calendar again/);
  assert.doesNotMatch(a.result.text+a.controls.text,/disconnected/i);
  assert.match(a.prompt.text,/out of date/);
});

test('An event ending at midnight shows 11:59 PM in Focus and in the detail dialog',async()=>{
  const a=await app();
  a.replies.events={...a.replies.events,events:[
    {...sample,id:'one/late',title:'Late show',time:'22:00',endTime:'23:59'},
    {...sample,id:'one/night',title:'Night shift',day,end:'2026-12-17',time:'23:00',endTime:'23:59'}]};
  await a.controls.button('Refresh').onclick();
  const rows=a.focus.querySelectorAll('.gc-event');
  const by=t=>rows.find(n=>n.querySelector('.fc-what').text===t);
  assert.match(by('Late show').text,/10:00 – 11:59 PM/);
  assert.match(by('Night shift').text,/Through Dec 17 at 11:59 PM/);
  by('Night shift').onclick();
  assert.match(a.document.querySelector('.gc-detail').text,/Dec 16, 2026 at 11:00 PM – Dec 17, 2026 at 11:59 PM ET/);
  a.document.querySelector('.gc-detail').close();
  by('Late show').onclick();
  assert.match(a.document.querySelector('.gc-detail').text,/Dec 16, 2026 at 10:00 PM – 11:59 PM ET/);
});

test('Dismissing the Focus prompt is remembered on this device; Account still offers Connect',async()=>{
  const store=new Map();
  const a=await app({connected:false,store});
  a.prompt.button('Dismiss').onclick();
  assert.equal(a.prompt.button('Connect Google Calendar'),undefined);
  assert.ok(a.writes.includes('daily-briefing:gcal-prompt:v1:'+account));
  const b=await app({connected:false,store});
  assert.equal(b.prompt.button('Connect Google Calendar'),undefined,'still dismissed after a reload');
  assert.ok(b.controls.button('Connect Google Calendar'));
  const other=await app({connected:false,store:new Map()});
  assert.ok(other.prompt.button('Connect Google Calendar'));
  const reader=await app({connected:false,held:false,
    store:new Map([['daily-briefing:gcal:v1:'+account,JSON.stringify({info:{connected:false},data:null})]])});
  assert.ok(reader.prompt.button('Connect Google Calendar'));
  reader.prompt.button('Dismiss').onclick();
  assert.equal(reader.prompt.button('Connect Google Calendar'),undefined,'a read-only tab still hides it for now');
});

test('Month says when the visible month lies outside the Google Calendar window',async()=>{
  const a=await app();
  const line=()=>a.month.querySelector('.gc-range').text || '';
  a.window.Month.show(true);
  assert.equal(line(),'');
  a.window.Month.show(true,'2028-06');
  assert.match(line(),/Google Calendar events are shown only from Oct 17, 2026 to Jan 20, 2028\./);
  a.window.Month.show(true,'2026-08');
  assert.match(line(),/shown only from/);
  a.window.Month.show(true,'2027-06');
  assert.equal(line(),'');
  const off=await app({connected:false});
  off.window.Month.show(true,'2028-06');
  assert.equal(off.month.querySelector('.gc-range').text || '','','nothing to say when not connected');
});

// --- second review round -----------------------------------------------------------------

const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('R12: before the function is deployed, Account says so quietly, with no prompt, banner or repeat',async()=>{
  const missing=()=>({ok:false,status:404,json:async()=>{ throw new Error('not JSON'); }});
  const a=await app({respond:missing});
  const status=a.document.getElementById('gc-status');
  assert.equal(status.textContent,'Google Calendar isn’t set up yet.');
  assert.equal(a.calls.length,1);
  assert.equal(a.prompt.children.length,0,'no Focus prompt');
  assert.equal(a.result.text || '','','no banner');
  assert.equal(a.controls.button('Connect Google Calendar'),undefined);
  assert.doesNotMatch(a.controls.text+status.textContent,/Couldn’t reach/);
  a.document.onvisibilitychange();
  a.window.ononline();
  await settle();
  assert.equal(a.calls.length,1,'returning to the tab does not ask again within the hour');
  await a.controls.button('Refresh').onclick();
  assert.equal(a.calls.length,2,'Refresh asks again');
  assert.equal(status.textContent,'Google Calendar isn’t set up yet.');
});

test('R14: losing the lease during Connect stops the trip to Google',async()=>{
  const a=await app({connected:false});
  let asked=0;
  a.options.busy=()=>{ if (++asked===2) a.lease.held=false; return false; };
  a.window.GCal.init(a.options);
  await settle();
  await a.controls.button('Connect Google Calendar').onclick();
  assert.equal(a.calls.at(-1).action,'connect');
  assert.equal(asked,2);
  assert.equal(a.window.assigned,undefined);
});

test('R14: Focus.edit never opens the editor for a Google Calendar row',async()=>{
  const a=await app();
  const row=a.window.GCal.rows()[0];
  assert.equal(row.readonly,true);
  a.window.Focus.edit(row,false,()=>assert.fail('saved'));
  assert.ok(!a.focus.querySelector('.fc-sheet').open);
  a.window.Focus.edit({...row,readonly:false,id:'p-'+'a'.repeat(24)},false,()=>{});
  assert.equal(a.focus.querySelector('.fc-sheet').open,true,'the same call opens the editor for a manual row');
});

test('R14: calendar calls carry the session only for the booted account, and only from the writing tab',async()=>{
  const {env,window:w}=await app();
  const sent=[];
  const me={id:'user-a'}, other={id:'user-b'};
  let session={user:me,access_token:'session-token'}, held=true;
  Object.assign(env,{bootedAs:'user-a',currentUser:me,SUPABASE_ANON_KEY:'anon-key',
    supa:{auth:{getSession:async()=>({data:{session}})}},fetch:async(url,init)=>{ sent.push([url,init]); return 'sent'; }});
  w.Writer={canWrite:id=>held && id==='user-a'};
  const go=()=>env.calendarFetch('/fn',{headers:{'Content-Type':'application/json'}});
  assert.equal(await go(),'sent');
  assert.deepEqual(sent[0][1].headers,{'Content-Type':'application/json',Authorization:'Bearer session-token',apikey:'anon-key'});
  for (const [name,change] of [['another session',()=>{session={user:other,access_token:'t'};}],['no session',()=>{session=null;}],
    ['signed out here',()=>{env.currentUser=null;}],['another current user',()=>{env.currentUser=other;}]]) {
    session={user:me,access_token:'session-token'}; env.currentUser=me;
    change();
    const r=await go();
    assert.equal(r.status,401,name);
    assert.deepEqual(await r.json(),{error:'unauthenticated'});
  }
  session={user:me,access_token:'session-token'}; env.currentUser=me; held=false;
  await assert.rejects(go(),x=>x==='readonly');
  assert.equal(sent.length,1,'nothing else was sent');
});

test('R14: the offline cache installs the calendar script and styles',()=>{
  const sw=read('sw.js');
  const core=vm.runInNewContext(sw.slice(sw.indexOf('var CORE = ['),sw.indexOf('];',sw.indexOf('var CORE = ['))+2)+';CORE');
  for (const file of ['gcal.js','gcal.css']) assert.ok(core.includes(file),file);
  const version=sw.match(/var VERSION = "([^"]+)";/)?.[1] || '';
  assert.ok(version>='2026-12-17.calendar-6',version);
});

// --- third review round ------------------------------------------------------------------

const rejected=()=>{ throw new TypeError('Failed to fetch'); };
test('T1: a fetch the browser rejects before the function is deployed is the quiet line, checked at most hourly',async()=>{
  const a=await app({respond:rejected});
  const status=a.document.getElementById('gc-status');
  assert.equal(status.textContent,'Google Calendar isn’t set up yet.');
  assert.equal(a.calls.length,2,'the first rejection is retried once (F5)');
  assert.equal(a.prompt.children.length,0,'no Focus prompt');
  assert.equal(a.result.text || '','','no banner');
  assert.equal(a.controls.button('Connect Google Calendar'),undefined);
  assert.doesNotMatch(a.controls.text+status.textContent,/Couldn’t reach/);
  for (let i=0;i<4;i++) {
    a.document.onvisibilitychange();
    a.window.ononline();
    await settle();
  }
  assert.equal(a.calls.length,2,'returning to the tab does not ask again within the hour');
  await a.controls.button('Refresh').onclick();
  assert.ok(a.calls.length>2,'Refresh asks again');
  assert.equal(status.textContent,'Google Calendar isn’t set up yet.');
  assert.equal(a.result.text,'Google Calendar isn’t set up yet.','the owner\'s own Refresh is answered');
});

test('T1: with a saved calendar, a rejected fetch still says it couldn\'t reach Google Calendar',async()=>{
  const a=await app({seed:true,respond:rejected});
  assert.equal(a.calls.length,0,'the saved copy is fresh');
  await a.controls.button('Refresh').onclick();
  const status=a.document.getElementById('gc-status');
  assert.equal(status.textContent,'Couldn’t reach Google Calendar. Try again.');
  assert.equal(a.focus.querySelectorAll('.gc-event').length,3,'events kept');
  a.document.onvisibilitychange();
  await settle();
  assert.equal(a.calls.length,2,'a return to the tab checks again');
});

test('T7: the router hands a #calendar/... address to calendarReturn',()=>{
  const src=shell.slice(shell.indexOf('var currentTab = null'),shell.indexOf('function refreshShortcuts('))+
    shell.slice(shell.indexOf('function hashParts('),shell.indexOf('// ---- #story'));
  const seen=[], view=()=>({style:{}});
  const ctx=vm.createContext({console,
    window:{GCal:{callback:parts=>seen.push(['callback',parts])},AppState:{get:k=>k==='home'?'focus':null}},
    location:{hash:'#calendar/failed/denied'},
    history:{state:{kept:true},replaceState(state,_,hash){ seen.push(['replace',hash]); ctx.location.hash=hash; }},
    document:{querySelectorAll:()=>[],body:{setAttribute(){}}},
    views:{today:view(),focus:view()},TABS:[],tabBtns:{},domReady:true,rolledOver:false,motion:null,crossword:null,
    fifteen:null,sectionMenu:{},updateRiviera(){},refreshShortcuts(){},renderHistoryTab(){},showStory(){},
    sessionInProgress:()=>false});
  vm.runInContext(src+';route();',ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(seen)),[['callback',['calendar','failed','denied']],['replace','#focus']]);
  assert.equal(ctx.views.focus.style.display,'','the saved home is shown');
  assert.equal(ctx.views.today.style.display,'none');
  vm.runInContext('route();',ctx);
  assert.equal(seen.length,2,'handled once: the replaced address is the routed one');
});

// --- fourth review round -----------------------------------------------------------------

const drain=async()=>{ for (let i=0;i<20;i++) await settle(); };
const notFound=()=>({ok:false,status:404,json:async()=>{ throw new Error('not JSON'); }});
const connectLabel='Connect Google Calendar';
test('F1: once the function is deployed, a reload within the hour offers Connect',async()=>{
  const store=new Map();
  const a=await app({respond:notFound,store});
  assert.equal(a.controls.button(connectLabel),undefined);
  assert.match(store.get('daily-briefing:gcal:v1:'+account),/not_set_up/);
  const b=await app({connected:false,store});
  assert.equal(b.calls.length,1,'the page load asks once');
  assert.ok(b.controls.button(connectLabel));
  assert.ok(b.prompt.button(connectLabel));
  assert.notEqual(b.document.getElementById('gc-status').textContent,'Google Calendar isn’t set up yet.');
});

test('F3: a failed Connect keeps Connect in Focus and Account and says it failed',async()=>{
  for (const how of ['502','rejected']) {
    for (const start of [{error:'reconnect_required'},{error:'not_connected'}]) {
      const states={status:start};
      const a=await app({seed:start.error==='reconnect_required',respond:body=>{
        if (body.action==='connect') {
          if (how==='rejected') rejected();
          return {ok:false,status:502,json:async()=>{ throw new SyntaxError('html'); }};
        }
        const r=states[body.action];
        return {ok:!r.error,json:()=>r};
      }});
      if (start.error==='reconnect_required') await a.controls.button('Refresh').onclick();
      const where=how+' after '+start.error;
      assert.ok(a.controls.button(connectLabel),where);
      await a.controls.button(connectLabel).onclick();
      assert.equal(a.calls.at(-1).action,'connect');
      assert.equal(a.window.assigned,undefined);
      assert.ok(a.prompt.button(connectLabel),where+': Focus');
      assert.ok(a.controls.button(connectLabel),where+': Account');
      assert.match(a.result.text,/Couldn’t reach Google Calendar/,where);
      assert.equal(JSON.parse(a.store.get('daily-briefing:gcal:v1:'+account)).failure,start.error,where+': nothing new remembered');
    }
  }
});

test('F4: an old copy shows no out-of-date line while it refreshes on open; a failure or a read-only tab shows it',async()=>{
  const line=a=>[a.prompt.text,a.month.querySelector('.gc-month').text,a.controls.text].join(' ');
  for (const outcome of ['ok','fail']) {
    let release;
    const hold=new Promise(r=>release=r);
    const a=await app({seed:true,eventsAt:now-20*60000,respond:async body=>{
      await hold;
      const r=outcome==='fail' ? {error:'upstream'} : a.replies[body.action];
      return {ok:!r.error,json:()=>r};
    }});
    assert.equal(a.calls.length,1,'the refresh is under way');
    assert.doesNotMatch(line(a),/out of date/,'no line while it refreshes');
    release();
    await drain();
    if (outcome==='ok') assert.doesNotMatch(line(a),/out of date/);
    else assert.match(a.prompt.text,/out of date/,'shown once the refresh fails');
  }
  const reader=await app({held:false,seed:true,eventsAt:now-20*60000});
  await drain();
  assert.match(reader.prompt.text,/out of date/,'a read-only tab can’t refresh, so it says so');
  let release;
  const hold=new Promise(r=>release=r);
  const off=await app({seed:true,eventsAt:now-20*60000,respond:async()=>{ await hold; return {ok:false,json:()=>({error:'upstream'})}; }});
  off.window.navigator.onLine=false;
  off.window.onoffline();
  assert.match(off.prompt.text,/out of date/,'offline shows it');
  release();
  await drain();
});

test('Switching Google accounts takes the old account’s events off the screen at once',async()=>{
  const a=await app();
  assert.equal(a.focus.querySelectorAll('.gc-event').length,3);
  const events=a.replies.events;
  let release;
  a.replies.status={...a.replies.status,account:'other@example.com'};
  a.replies.events=new Promise(resolve=>{ release=()=>resolve({...events,events:[]}); });
  const done=a.controls.button('Refresh').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(a.calls.at(-1).action,'events','the new account’s events are still loading');
  assert.equal(a.focus.querySelectorAll('.gc-event').length,0,'the previous account’s events are gone while they load');
  release();
  await done;
  assert.equal(a.focus.querySelectorAll('.gc-event').length,0);
});
