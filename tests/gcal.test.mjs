import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const window={}, env=vm.createContext({window,URL,AbortController,setTimeout(){},clearTimeout(){},crypto});
for (const file of ['state.js','gcal.js']) vm.runInContext(readFileSync(new URL('../'+file,import.meta.url),'utf8'),env);
const G=window.GCal, model=window.AppState.agenda;
const plain=x=>JSON.parse(JSON.stringify(x));
const now=Date.parse('2026-03-09T03:55:00Z'), span=G.range(now);
const event={id:'home/a',calendar:'home',title:'<b>Morning</b>',day:'2026-03-08',end:'',time:'09:00',endTime:'10:00',
  all_day:false,status:'confirmed',declined:false,type:'default',location:'Room B',link:'https://example.org/event',
  recurring:false,updated:''};
const info={connected:true,account:'fixture',scope_ok:true,connected_at:new Date(now).toISOString(),
  calendars:[{id:'home',summary:'Home',primary:true,selected:true},{id:'school',summary:'School',selected:false}]};
const payload={...span,fetched_at:new Date(now).toISOString(),events:[event],partial:[]};
function setup(opts={}) {
  let clock=now, held=true, online=true;
  const calls=[],pauses=[],store=opts.store || new Map(),account=opts.account || 'fixture';
  const writer={account:()=>account,isWriter:()=>held,canWrite:()=>held,
    setItem(key,value) {
      const own='daily-briefing:gcal:v1:'+account;
      assert.ok(key===own || key===own+':probe',key);
      store.set(key,value);
      return true;
    }};
  const replies={status:info,events:payload,disconnect:{connected:false},connect:{url:'https://accounts.google.com/consent'}};
  const api=G.create({account,writer,now:()=>clock,online:()=>online,pause:ms=>{ pauses.push(ms); clock+=ms; return Promise.resolve(); },storage:{getItem:k=>store.get(k),removeItem:k=>store.delete(k)},url:'/calendar',
    fetch:async(url,init)=>{
      assert.equal(url,'/calendar');
      assert.equal(init.method,'POST');
      const body=JSON.parse(init.body);
      calls.push(body);
      const result=replies[body.action];
      return {ok:!result?.error,json:()=>typeof result==='function'?result():result};
    },...opts});
  return {api,replies,store,calls,pauses,writer,advance:ms=>clock+=ms,clock:()=>clock,hold:x=>held=x,online:x=>online=x};
}

test('Eastern window crosses midnight and daylight saving in whole calendar days',()=>{
  assert.deepEqual(plain(span),{from:'2026-01-07',to:'2027-04-12'});
  assert.equal(G.range(now+5*60000).from,'2026-01-08');
  assert.equal(G.range(NaN),null);
});

test('Only valid, unique, non-declined events reach display rows. Titles stay plain text',()=>{
  const bad=[{day:'2026-02-30'},{time:'24:00'},{endTime:'11:60'},{all_day:true},{end:'2026-03-07'},
    {declined:'false'},{title:{}},{status:'cancelled'},{day:'2028-06-01'},{id:'another/a'}];
  for (const name of ['__proto__','prototype','constructor']) {
    bad.push({id:name},{id:'home/'+name},{calendar:name,id:name+'/1'});
  }
  const events=[...bad.map((patch,i)=>({...event,id:'home/b'+i,...patch})),event,event,
    {...event,id:'home/no',declined:true},{...event,id:'home/b',time:'',endTime:'',all_day:true,end:'2026-03-12',
      link:'javascript:alert(1)',title:'x'.repeat(1000),location:'l'.repeat(3000)}];
  const rows=G.rowsOf({...payload,events});
  assert.equal(rows.length,2);
  assert.deepEqual(plain(rows[0]),{kind:'event',readonly:true,source:'gcal',id:'gcal:home/a',title:event.title,
    day:event.day,end:'',time:'09:00',endTime:'10:00',link:event.link,location:event.location,calendar:'home'});
  assert.equal(rows[1].title.length,300);
  assert.equal(rows[1].location.length,500);
  assert.equal(rows[1].link,'');
  assert.equal(rows[1].end,'2026-03-12');
  assert.equal(model.edit({},rows[0].id,rows[0],0,100),null);
  for (const link of ['http://example.org','https://user@example.org','data:,example','https://','//example.org']) {
    assert.equal(G.rowsOf({...payload,events:[{...event,link}]})[0].link,'');
  }
});

test('Broken responses, excessive counts and hostile getters do not throw',()=>{
  for (const raw of [null,undefined,[],{}, {...payload,events:new Array(10001)}, {...payload,to:'2040-01-01'},
    {...payload,partial:{}},{...payload,events:[null]}, {...payload,get events(){throw Error();}}]) {
    assert.equal(G.clean(raw),null);
    assert.deepEqual(plain(G.rowsOf(raw)),[]);
  }
});

test('Cache is immediate, account-local, 15 minutes old at expiry and fenced on every write',async()=>{
  const a=setup();
  assert.equal((await a.api.refresh()).status,'ok');
  assert.deepEqual(a.calls,[{action:'status'},{action:'events',...span}]);
  assert.deepEqual([...a.store.keys()],[a.api.key]);
  assert.equal(setup({store:a.store,account:'other'}).api.snapshot().rows.length,0);
  const b=setup({store:a.store});
  b.hold(false);
  assert.equal(b.api.snapshot().rows.length,1);
  for (const op of [()=>b.api.refresh(true),()=>b.api.select(['home']),()=>b.api.connect(),()=>b.api.disconnect()]) {
    assert.equal((await op()).status,'readonly');
  }
  assert.equal(b.calls.length,0);
  b.hold(true);
  b.advance(4*60000);
  assert.equal((await b.api.refresh()).status,'cached');
  b.advance(60000);
  assert.equal(b.api.snapshot().stale,true,'Eastern midnight moves the query');
  const c=setup({now:()=>Date.parse('2026-03-08T19:30:00Z')});
  c.replies.events={...payload,fetched_at:'2026-03-08T19:15:00Z'};
  await c.api.refresh();
  assert.equal(c.api.snapshot().stale,false,'age counts from this device’s own fetch, not the server clock');
  assert.equal((await c.api.refresh()).status,'cached');
  assert.equal(c.calls.length,2);
  b.advance(-60000);
  b.replies.events=()=>{b.hold(false); return {...payload,events:[]};};
  assert.equal((await b.api.refresh(true)).status,'readonly');
  assert.equal(b.api.snapshot().rows.length,1);
  assert.equal(setup({store:b.store}).api.snapshot().rows.length,1);
});

test('Refresh failures keep good data and surface each server code and retry delay',async()=>{
  for (const error of ['unauthenticated','forbidden','not_connected','scope_missing','reconnect_required',
    'rate_limited','bad_request','upstream']) {
    const a=setup();
    await a.api.refresh();
    const saved=a.store.get(a.api.key);
    a.replies.events={error,retry_after:42};
    const result=await a.api.refresh(true);
    assert.equal(result.status,error);
    assert.equal(a.api.snapshot().stale,true);
    assert.equal(a.api.snapshot().rows.length,1);
    const kept=JSON.parse(a.store.get(a.api.key)), before=JSON.parse(saved);
    assert.deepEqual([kept.info,kept.data,kept.checked],[before.info,before.data,before.checked],'the cached copy is unchanged');
    assert.equal(kept.failure,error,'and the failure is remembered beside it');
    if (error==='rate_limited') {
      assert.equal(result.retryAt,now+42000);
      await a.api.refresh(true);
      assert.equal(a.calls.length,4);
    }
  }
});

test('Offline, local preview, malformed responses and storage failures resolve without agenda writes',async()=>{
  const a=setup();
  await a.api.refresh();
  a.online(false);
  assert.equal((await a.api.refresh(true)).status,'offline');
  assert.equal(a.calls.length,2);
  assert.equal(a.api.snapshot().rows.length,1);
  assert.ok(a.api.snapshot().stale);
  a.online(true);
  for (const raw of [null,{...payload,from:'2026-01-08'},()=>{throw Error();}]) {
    a.replies.events=raw;
    assert.equal((await a.api.refresh(true)).status,'upstream');
    assert.equal(a.api.snapshot().rows.length,1);
  }
  const local=setup({local:true});
  assert.equal((await local.api.refresh()).status,'local');
  assert.equal(local.calls.length,0);
  const blocked=setup({storage:{getItem(){throw Error();}}});
  blocked.writer.setItem=()=>false;
  assert.equal((await blocked.api.refresh()).status,'storage');
  assert.equal(blocked.api.snapshot().rows.length,1);
  assert.ok(blocked.api.snapshot().stale);
  const invalid=setup({fetch(){throw Error();}});
  assert.equal((await invalid.api.connect()).status,'upstream');
});

test('Connect restricts navigation to Google. Selection hides removed calendars, disconnect clears device data',async()=>{
  const a=setup();
  assert.equal((await a.api.connect()).url,a.replies.connect.url);
  for (const url of ['javascript:alert(1)','https://accounts.google.com.example.org','https://example.org/']) {
    a.replies.connect={url};
    assert.equal((await a.api.connect()).status,'upstream');
  }
  await a.api.refresh(true);
  assert.equal((await a.api.select(['constructor'])).status,'bad_request');
  assert.equal((await a.api.select([])).status,'selection');
  a.replies.select={...info,calendars:info.calendars.map(c=>({...c,selected:!c.selected}))};
  a.replies.events={...payload,events:[{...event,id:'school/1',calendar:'school'}]};
  assert.equal((await a.api.select(['school'])).status,'ok');
  assert.deepEqual(a.calls.at(-2),{action:'select',calendars:['school']});
  assert.equal(a.api.snapshot().rows[0].calendar,'school');
  assert.equal((await a.api.disconnect()).status,'disconnected');
  assert.equal(a.api.snapshot().rows.length,0);
  assert.equal(setup({store:a.store}).api.snapshot().rows.length,0);
  assert.ok(!a.store.get(a.api.key).includes(event.title));
});

test('Partial calendars retain missing events only within the same connection',async()=>{
  const a=setup();
  await a.api.refresh();
  a.replies.events={...payload,events:[],partial:['home']};
  assert.equal((await a.api.refresh(true)).status,'partial');
  assert.equal(a.api.snapshot().rows.length,1);
  assert.equal(a.api.snapshot().stale,true);
  a.replies.status={...info,account:'different'};
  await a.api.refresh(true);
  assert.equal(a.api.snapshot().rows.length,0);
});

test('A primary alias is resolved to the selected calendar, including partial responses',async()=>{
  const a=setup();
  a.replies.events={...payload,events:[{...event,calendar:'primary',id:'primary/a'}]};
  await a.api.refresh(true);
  assert.equal(a.api.snapshot().rows[0].id,'gcal:home/a');
  a.replies.events={...payload,events:[],partial:['primary']};
  assert.equal((await a.api.refresh(true)).status,'partial');
  assert.equal(a.api.snapshot().rows[0].id,'gcal:home/a');
});

test('Calendar data from a different selection cannot reappear from storage',()=>{
  const key='daily-briefing:gcal:v1:fixture';
  const data={...payload,events:[event,{...event,calendar:'school',id:'school/a'}]};
  const store=new Map([[key,JSON.stringify({info,data})]]);
  const a=setup({store});
  assert.deepEqual(plain(a.api.snapshot().rows.map(e=>e.calendar)),['home']);
});

test('A server clock ahead of the device never makes a fresh refresh look out of date',async()=>{
  for (const ahead of [2000,5*60000]) {
    const a=setup();
    a.replies.events={...payload,fetched_at:new Date(now+ahead).toISOString()};
    assert.equal((await a.api.refresh()).status,'ok');
    const s=a.api.snapshot();
    assert.equal(s.stale,false,ahead+' ms ahead');
    assert.equal(s.updated,new Date(now+ahead).toISOString(),'the server time is still shown');
    assert.equal(setup({store:a.store}).api.snapshot().stale,false,'another tab reads the same age');
    assert.equal((await a.api.refresh()).status,'cached');
    a.advance(15*60000);
    assert.equal(a.api.snapshot().stale,true);
  }
});

test('The cache keeps only displayed fields and stays within its storage budget',async()=>{
  const a=setup();
  await a.api.refresh();
  const saved=JSON.parse(a.store.get(a.api.key));
  assert.deepEqual(Object.keys(saved.data.events[0]).sort(),['calendar','day','end','endTime','id','link','location','time','title']);
  assert.ok(a.store.get(a.api.key).length<1500000);
  // 5,000 events with long text would be about 4 MB: keep the ones nearest today and say so.
  const today=window.AppState.agenda.eastern(now);
  const big=Array.from({length:5000},(_,i)=>({...event,id:'home/x'+i,title:'T'.repeat(300),location:'L'.repeat(300),
    link:'https://example.org/'+'p'.repeat(200),day:model.shift(today,(i%2 ? 1 : -1)*Math.floor(i/40)),end:''}));
  const b=setup();
  b.replies.events={...payload,events:big};
  const result=await b.api.refresh();
  assert.equal(result.status,'trimmed');
  const raw=b.store.get(b.api.key);
  assert.ok(raw.length<=1500000,'stored '+raw.length);
  const kept=JSON.parse(raw).data.events;
  assert.ok(kept.length>1000 && kept.length<5000);
  const far=e=>Math.abs(Date.parse(e.day)-Date.parse(today));
  const dropped=big.filter(e=>!kept.some(k=>k.id===e.id));
  assert.ok(Math.max(...kept.map(far))<=Math.min(...dropped.map(far)),'nearest days kept');
  const snap=b.api.snapshot();
  assert.equal(snap.status,'trimmed');
  assert.equal(snap.stale,false);
  assert.equal(snap.rows.length,kept.length);
  assert.equal(setup({store:b.store}).api.snapshot().status,'trimmed');
});

test('A refused or failed cache write never reports success or touches other keys',async()=>{
  const store=new Map([['daily-briefing:other','keep']]);
  const a=setup({store});
  a.writer.setItem=()=>false;
  assert.equal((await a.api.refresh()).status,'storage');
  assert.equal(a.api.snapshot().stale,true);
  assert.deepEqual([...store],[['daily-briefing:other','keep']]);
  const b=setup({store});
  b.writer.setItem=()=>{ throw new Error('QuotaExceededError'); };
  assert.equal((await b.api.refresh()).status,'storage');
  assert.deepEqual([...store],[['daily-briefing:other','keep']]);
});

test('More than 5,000 events keep the first 5,000 instead of rejecting the reply',async()=>{
  const many=Array.from({length:5001},(_,i)=>({...event,id:'home/m'+i}));
  const data=G.clean({...payload,events:many});
  assert.equal(data.events.length,5000);
  assert.equal(data.events.at(-1).id,'home/m4999');
  assert.equal(data.trimmed,true);
});

test('An empty calendar is a success, even when every event was declined or unusable',async()=>{
  const a=setup();
  a.replies.events={...payload,events:[{...event,id:'home/z',day:'2026-02-30'},{...event,id:'home/y',time:'25:00'}]};
  assert.equal((await a.api.refresh()).status,'ok');
  assert.equal(a.api.snapshot().rows.length,0);
  a.replies.events={...payload,events:[{...event,declined:true}]};
  assert.equal((await a.api.refresh(true)).status,'ok');
  assert.equal(a.api.snapshot().rows.length,0);
  assert.equal(a.api.snapshot().stale,false);
  assert.equal(G.clean({...payload,events:[null]}),null,'a non-object entry is still a broken reply');
});

test('reconnect_required keeps the cached rows; only a real disconnect clears them',async()=>{
  const a=setup();
  await a.api.refresh();
  const saved=a.store.get(a.api.key);
  a.replies.status={error:'reconnect_required'};
  assert.equal((await a.api.refresh(true)).status,'reconnect_required');
  assert.equal(a.api.snapshot().rows.length,1);
  assert.equal(a.api.snapshot().stale,true);
  assert.equal(a.api.snapshot().info.connected,true);
  assert.deepEqual(JSON.parse(a.store.get(a.api.key)).data,JSON.parse(saved).data);
  a.replies.status={connected:false};
  assert.equal((await a.api.refresh(true)).status,'disconnected');
  assert.equal(a.api.snapshot().rows.length,0);
});

test('A rate limit delays refresh and select but never connect or disconnect',async()=>{
  const a=setup();
  await a.api.refresh();
  a.replies.status={error:'rate_limited',retry_after:600};
  await a.api.refresh(true);
  const before=a.calls.length;
  assert.equal((await a.api.refresh(true)).status,'rate_limited');
  assert.equal((await a.api.select(['home'])).status,'rate_limited');
  assert.equal(a.calls.length,before);
  assert.equal((await a.api.connect()).url,a.replies.connect.url);
  assert.equal((await a.api.disconnect()).status,'disconnected');
  assert.deepEqual(a.calls.slice(before).map(c=>c.action),['connect','disconnect']);
});

test('Only read-only events from the overlay reach Focus and Month, and manual rows are unchanged',()=>{
  const src=model.edit({},'p-'+'b'.repeat(24),{day:'2026-03-08',title:'Mine',kind:'event',time:'12:00'},0,100);
  const copy=JSON.stringify(src);
  const good={id:'gcal:home/a',kind:'event',readonly:true,title:'Google',day:'2026-03-08',end:'',time:'09:00',endTime:''};
  const overlay=[good,{...good,id:'gcal:x1',readonly:false},{...good,id:'gcal:x2',readonly:undefined},
    {...good,id:'gcal:x3',kind:'task'},{...good,id:'gcal:x4',kind:undefined},{...good,id:'gcal:x5',day:'2026-02-30'},null];
  const ids=list=>plain(list.map(r=>r.id));
  assert.deepEqual(ids(model.focus(src,'2026-03-08',overlay).events),['gcal:home/a','p-'+'b'.repeat(24)]);
  assert.deepEqual(ids(model.between(src,'2026-03-01','2026-03-31',overlay)),['gcal:home/a','p-'+'b'.repeat(24)]);
  const plainRows=model.between(src,'2026-03-01','2026-03-31');
  assert.deepEqual(plain(model.between(src,'2026-03-01','2026-03-31',overlay).filter(r=>!r.readonly)),plain(plainRows));
  assert.equal(JSON.stringify(src),copy);
  assert.deepEqual(ids(model.focus(src,'2026-03-08',[{...good,readonly:false}]).events),['p-'+'b'.repeat(24)]);
});

// --- second review round -----------------------------------------------------------------

test('R9: a failed refresh is remembered with the cache, so a reload re-checks and still warns',async()=>{
  for (const error of ['reconnect_required','scope_missing','upstream']) {
    const a=setup();
    await a.api.refresh();
    a.replies.status={error};
    assert.equal((await a.api.refresh(true)).status,error);
    // A reload one minute later: still out of date, still the same message, and it asks the server again.
    const b=setup({store:a.store});
    b.advance(60000);
    const s=b.api.snapshot();
    assert.deepEqual([s.status,s.stale,s.rows.length],[error,true,1],error);
    b.replies.status=info;
    assert.equal((await b.api.refresh()).status,'ok');
    assert.deepEqual(b.calls.map(c=>c.action),['status','events'],'re-checked without being forced');
    // Success clears the remembered failure for the next reload.
    const c=setup({store:b.store});
    c.advance(60000);
    assert.deepEqual([c.api.snapshot().status,c.api.snapshot().stale],['ok',false]);
    assert.equal((await c.api.refresh()).status,'cached');
  }
});

test('R9: a remembered rate limit is respected after a reload, then re-checked',async()=>{
  const a=setup();
  await a.api.refresh();
  a.replies.status={error:'rate_limited',retry_after:60};
  await a.api.refresh(true);
  const b=setup({store:a.store});
  assert.equal(b.api.snapshot().status,'rate_limited');
  assert.equal(b.api.snapshot().retryAt,now+60000);
  assert.equal((await b.api.refresh()).status,'rate_limited');
  assert.equal(b.calls.length,0,'nothing sent before the retry time');
  b.advance(60000);
  assert.equal((await b.api.refresh()).status,'ok');
  assert.equal(b.calls.length,2);
  // A hostile retry time is capped at a day.
  const raw=JSON.parse(a.store.get(a.api.key));
  const c=setup({store:new Map([[a.api.key,JSON.stringify({...raw,retryAt:Number.MAX_SAFE_INTEGER})]])});
  assert.ok(c.api.snapshot().retryAt<=now+86400000);
});

test('R9: an outcome write that fails never leaves a copy that looks fresh',async()=>{
  const removed=[], store=new Map();
  const a=setup({store,storage:{getItem:k=>store.get(k),removeItem:k=>{removed.push(k);store.delete(k);}}});
  await a.api.refresh();
  removed.length=0;
  a.replies.status={error:'upstream'};
  a.writer.setItem=()=>false;
  assert.equal((await a.api.refresh(true)).status,'upstream','the failure is reported, not storage');
  assert.deepEqual(removed,[a.api.key]);
  assert.equal(a.store.has(a.api.key),false);
  assert.equal(a.api.snapshot().rows.length,1,'this tab keeps showing what it had');
});

test('R10: unticking a calendar with a trimmed cache still fetches events and keeps the other calendar',async()=>{
  const two={...info,calendars:info.calendars.map(c=>({...c,selected:true}))};
  const a=setup();
  a.replies.status=two;
  a.replies.events={...payload,trimmed:true,events:[event,{...event,id:'school/1',calendar:'school'}]};
  assert.equal((await a.api.refresh()).status,'trimmed');
  assert.equal(a.api.snapshot().rows.length,2);
  a.replies.select=info;
  a.replies.events={...payload,trimmed:true,events:[event]};
  const result=await a.api.select(['home']);
  assert.equal(result.status,'trimmed');
  assert.deepEqual(a.calls.slice(-2).map(c=>c.action),['select','events'],'the events request was not aborted');
  assert.deepEqual(plain(a.api.snapshot().rows.map(r=>r.id)),['gcal:home/a']);
  // A failed events step leaves the remaining rows in place.
  a.replies.select=two;
  a.replies.events={error:'upstream'};
  assert.equal((await a.api.select(['home','school'])).status,'upstream');
  assert.deepEqual(plain(a.api.snapshot().rows.map(r=>r.id)),['gcal:home/a']);
});

// A localStorage stand-in with a quota, like a browser's (UTF-16: two bytes a character).
function quota(limit,seed=[]) {
  const map=new Map(seed), used=()=>[...map].reduce((n,[k,v])=>n+2*(k.length+v.length),0);
  return {map,used,getItem:k=>map.has(k)?map.get(k):null,removeItem:k=>map.delete(k),
    setItem(k,v){const old=map.get(k);map.set(k,v);if(used()>limit){old===undefined?map.delete(k):map.set(k,old);throw new Error('QuotaExceededError');}}};
}
test('R11: the cache leaves 256 KB of headroom for the app, trimming further or storing nothing',async()=>{
  const today=window.AppState.agenda.eastern(now);
  const big=Array.from({length:3000},(_,i)=>({...event,id:'home/x'+i,title:'T'.repeat(100),location:'',
    day:model.shift(today,(i%2 ? 1 : -1)*Math.floor(i/60)),end:''}));
  const run=async limit=>{
    const ls=quota(limit,[['daily-briefing:other','k'.repeat(1000)]]);
    const a=setup({store:ls.map,storage:ls});
    a.writer.setItem=(k,v)=>{ try { ls.setItem(k,v); return true; } catch { return false; } };
    a.replies.events={...payload,events:big};
    const result=await a.api.refresh();
    assert.deepEqual([...ls.map.keys()].filter(k=>k!==a.api.key),['daily-briefing:other'],'no probe left, other keys untouched');
    assert.equal(ls.map.get('daily-briefing:other'),'k'.repeat(1000));
    return {a,ls,result};
  };
  // Plenty of room: everything is kept.
  const roomy=await run(20e6);
  assert.equal(roomy.result.status,'ok');
  assert.equal(JSON.parse(roomy.ls.map.get(roomy.a.api.key)).data.events.length,3000);
  const full=roomy.ls.used();
  // The whole cache fits, but not with 256 KB to spare: trimmed further, nearest today kept.
  const tight=await run(full+300000);
  assert.equal(tight.result.status,'trimmed');
  const kept=JSON.parse(tight.ls.map.get(tight.a.api.key)).data.events;
  assert.ok(kept.length>0 && kept.length<3000,String(kept.length));
  assert.ok(tight.ls.used()+2*256*1024<=full+300000,'headroom left');
  const far=e=>Math.abs(Date.parse(e.day)-Date.parse(today));
  const dropped=big.filter(e=>!kept.some(k=>k.id===e.id));
  assert.ok(Math.max(...kept.map(far))<=Math.min(...dropped.map(far)),'nearest days kept');
  // Not even an empty cache leaves room: nothing is stored and storage is reported.
  const none=await run(2*256*1024);
  assert.equal(none.result.status,'storage');
  assert.equal(none.ls.map.has(none.a.api.key),false);
  assert.equal(none.a.api.snapshot().rows.length,3000,'this tab still shows the events');
});

test('R12: a 404 from the function means not set up: quiet, no repeat within the hour unless asked',async()=>{
  const sent=[];
  const fetch404=async(url,init)=>{ sent.push(JSON.parse(init.body)); return {ok:false,status:404,json:async()=>{ throw new Error('html'); }}; };
  const a={calls:sent}, b=setup({fetch:fetch404});
  assert.equal((await b.api.refresh()).status,'not_set_up');
  assert.equal(b.api.snapshot().status,'not_set_up');
  assert.equal(a.calls.length,1);
  assert.equal((await b.api.refresh(true)).status,'not_set_up','an automatic forced check waits');
  b.advance(59*60000);
  const c=setup({store:b.store,fetch:fetch404});
  assert.equal((await c.api.refresh(true)).status,'not_set_up');
  assert.equal(a.calls.length,2,'a reload asks once (F1)');
  assert.equal((await c.api.refresh(true)).status,'not_set_up');
  assert.equal(a.calls.length,2,'then that page waits for the hour');
  assert.equal((await b.api.refresh('explicit')).status,'not_set_up');
  assert.equal(a.calls.length,3,'an explicit Refresh asks again');
  b.advance(61*60000);
  await b.api.refresh();
  assert.equal(a.calls.length,4,'and so does the next check after an hour');
});

test('R14: a device clock that went backwards marks the cache out of date',async()=>{
  const a=setup();
  await a.api.refresh();
  assert.equal(a.api.snapshot().stale,false);
  a.advance(-60000);
  assert.equal(a.api.snapshot().stale,true);
});

// --- third review round ---------------------------------------------------------------------

const failedFetch=()=>{ throw new TypeError('Failed to fetch'); };
test('T1: before any reply, a fetch the browser rejects while online means not set up, checked at most hourly',async()=>{
  let sent=0;
  const reject=async()=>{ sent++; failedFetch(); };
  const b=setup({fetch:reject});
  assert.equal((await b.api.refresh()).status,'not_set_up');
  assert.equal(b.api.snapshot().status,'not_set_up');
  assert.equal(sent,2,'the first rejection is retried once (F5)');
  for (let i=0;i<5;i++) {
    b.advance(5*60000);
    assert.equal((await b.api.refresh(true)).status,'not_set_up','a return to the tab');
  }
  assert.equal(sent,2,'returns to the tab within the hour do not ask again');
  const c=setup({store:b.store,fetch:reject});
  assert.equal((await c.api.refresh(true)).status,'not_set_up');
  assert.equal(sent,4,'a reload checks again, retrying once (F1)');
  assert.equal((await b.api.refresh('explicit')).status,'not_set_up');
  assert.equal(sent,5,'Refresh asks again; the page already saw a rejection minutes ago');
  b.advance(61*60000);
  assert.equal((await b.api.refresh(true)).status,'not_set_up');
  assert.equal(sent,6,'and so does the first check after an hour');
});

test('T1: a rejected fetch is an ordinary failure once the function has answered, offline, or on a timeout',async()=>{
  let rejecting=false, sent=0;
  const a=setup({fetch:async(_,init)=>{
    sent++;
    if (rejecting) failedFetch();
    return {ok:true,json:()=>({status:info,events:payload})[JSON.parse(init.body).action]};
  }});
  assert.equal((await a.api.refresh()).status,'ok');
  rejecting=true;
  assert.equal((await a.api.refresh(true)).status,'upstream');
  assert.equal(a.api.snapshot().rows.length,1,'rows kept');
  assert.equal((await a.api.refresh(true)).status,'upstream');
  assert.equal(sent,4,'and it checks again on every return');
  // Only a {connected:false} reply so far: still the function answered.
  const d=setup();
  d.replies.status={connected:false};
  await d.api.refresh();
  const e=setup({store:d.store,fetch:async()=>failedFetch()});
  assert.equal((await e.api.refresh(true)).status,'upstream');
  // A fresh device that went offline during the call, or a timeout, is not "not set up".
  let checks=0;
  const wentOffline=setup({online:()=>++checks<2,fetch:async()=>failedFetch()});
  assert.notEqual((await wentOffline.api.refresh()).status,'not_set_up');
  assert.equal(checks,2,'online is checked again after the rejection');
  const timeout=setup({fetch:async()=>{ throw Object.assign(new Error('aborted'),{name:'AbortError'}); }});
  assert.equal((await timeout.api.refresh()).status,'upstream');
});

test('T2: a selection refused because the connection changed re-reads status and keeps the rows',async()=>{
  const a=setup();
  await a.api.refresh();
  a.replies.select={error:'conflict'};
  const r=await a.api.select(['school']);
  assert.equal(r.status,'conflict');
  assert.deepEqual(a.calls.slice(-3).map(c=>c.action),['select','status','events']);
  assert.equal(a.api.snapshot().rows.length,1);
  assert.equal(a.api.snapshot().status,'ok');
  assert.equal(JSON.parse(a.store.get(a.api.key)).failure,undefined,'nothing is remembered as a failure');
  // A different account since: the old account's rows go, as on any account change.
  a.replies.status={...info,account:'someone else'};
  a.replies.events={...payload,events:[]};
  assert.equal((await a.api.select(['school'])).status,'conflict');
  assert.equal(a.api.snapshot().rows.length,0);
});

// --- fourth review round ------------------------------------------------------------------

const notFound=()=>({ok:false,status:404,json:async()=>{ throw new Error('html'); }});
test('F1: a page load re-checks a stored not_set_up at once; returns within that page stay hourly',async()=>{
  let deployed=false;
  const sent=[];
  const fetch=async(_,init)=>{
    const body=JSON.parse(init.body);
    sent.push(body.action);
    if (!deployed) return notFound();
    return {ok:true,json:()=>({status:{connected:false}})[body.action]};
  };
  const a=setup({fetch});
  assert.equal((await a.api.refresh()).status,'not_set_up');
  // Within the same page, returns to the tab wait for the hour.
  a.advance(5*60000);
  assert.equal((await a.api.refresh(true)).status,'not_set_up');
  assert.equal(sent.length,1);
  // The function is deployed; the owner reloads ten minutes later.
  deployed=true;
  const b=setup({store:a.store,fetch});
  b.advance(10*60000);
  assert.equal((await b.api.refresh()).status,'disconnected','a reload asks at once');
  assert.equal(sent.length,2);
  assert.equal(b.api.snapshot().info.connected,false,'so Connect is offered');
  // A reload that still finds no function asks once, then its own returns wait again.
  deployed=false;
  const d=setup({store:new Map([[a.api.key,JSON.stringify({info:null,data:null,checked:0,retryAt:0,failure:'not_set_up',failedAt:now})]]),fetch});
  d.advance(10*60000);
  assert.equal((await d.api.refresh(true)).status,'not_set_up');
  assert.equal(sent.length,3);
  d.advance(5*60000);
  assert.equal((await d.api.refresh(true)).status,'not_set_up');
  assert.equal(sent.length,3,'the same page waits for the hour');
});

test('F2: reconnecting the same account keeps the offline calendar until new events are saved',async()=>{
  const a=setup();
  await a.api.refresh();
  a.replies.status={...info,connected_at:new Date(now+60000).toISOString()};
  a.replies.events={error:'upstream'};
  assert.equal((await a.api.refresh(true)).status,'upstream');
  assert.equal(a.api.snapshot().rows.length,1,'rows kept');
  assert.equal(a.api.snapshot().stale,true,'and marked out of date');
  const b=setup({store:a.store});
  assert.deepEqual([b.api.snapshot().rows.length,b.api.snapshot().stale],[1,true],'a reload still shows them');
  // The replacement arrives: it replaces the old rows.
  b.replies.status=a.replies.status;
  b.replies.events={...payload,events:[{...event,id:'home/new',title:'New'}]};
  assert.equal((await b.api.refresh(true)).status,'ok');
  assert.deepEqual(plain(b.api.snapshot().rows.map(r=>r.id)),['gcal:home/new']);
  // Another account still clears first.
  b.replies.status={...info,account:'someone else'};
  b.replies.events={error:'upstream'};
  assert.equal((await b.api.refresh(true)).status,'upstream');
  assert.equal(b.api.snapshot().rows.length,0);
});

test('F3: a failed Connect leaves the reconnect state and never records not set up',async()=>{
  for (const how of ['502','rejected','404']) {
    let fail=false;
    const a=setup({fetch:async(_,init)=>{
      const body=JSON.parse(init.body);
      if (fail && body.action==='connect') {
        if (how==='rejected') failedFetch();
        return how==='404' ? notFound() : {ok:false,status:502,json:async()=>{ throw new SyntaxError('html'); }};
      }
      const r=a.replies[body.action];
      return {ok:!r.error,json:()=>r};
    }});
    // A fresh device the server says is not connected, and one whose token was revoked.
    for (const status of [{error:'not_connected'},{error:'reconnect_required'}]) {
      a.replies.status=status;
      fail=false;
      assert.equal((await a.api.refresh(true)).status,status.error);
      fail=true;
      const r=await a.api.connect();
      assert.notEqual(r.status,'not_set_up',how);
      assert.equal(a.api.snapshot().status,status.error,how+': Connect is still offered');
      assert.equal(JSON.parse(a.store.get(a.api.key)??'{}').failure ?? status.error,status.error);
      await a.api.refresh();
    }
  }
});

test('F5: one rejected fetch on a new device is retried after a few seconds; a success then is a success',async()=>{
  let n=0;
  const a=setup({fetch:async(_,init)=>{
    n++;
    if (n===1) failedFetch();
    return {ok:true,json:()=>({status:info,events:payload})[JSON.parse(init.body).action]};
  }});
  assert.equal((await a.api.refresh()).status,'ok');
  assert.equal(n,3,'status (rejected), status again, events');
  assert.equal(a.pauses.length,1);
  assert.ok(a.pauses[0]>=3000,'a few seconds apart');
  assert.equal(JSON.parse(a.store.get(a.api.key)).failure,undefined);
  // Two rejections a few seconds apart: not set up.
  const at=[];
  const b=setup({fetch:async()=>{ at.push(b.clock()); failedFetch(); }});
  assert.equal((await b.api.refresh()).status,'not_set_up');
  assert.equal(at.length,2);
  assert.ok(at[1]-at[0]>=3000);
});
