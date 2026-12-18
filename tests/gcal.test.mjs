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
  const calls=[],store=opts.store || new Map(),account=opts.account || 'fixture';
  const writer={account:()=>account,isWriter:()=>held,canWrite:()=>held,
    setItem(key,value) { assert.equal(key,'daily-briefing:gcal:v1:'+account); store.set(key,value); return true; }};
  const replies={status:info,events:payload,disconnect:{connected:false},connect:{url:'https://accounts.google.com/consent'}};
  const api=G.create({account,writer,now:()=>clock,online:()=>online,storage:{getItem:k=>store.get(k)},url:'/calendar',
    fetch:async(url,init)=>{
      assert.equal(url,'/calendar');
      assert.equal(init.method,'POST');
      const body=JSON.parse(init.body);
      calls.push(body);
      const result=replies[body.action];
      return {ok:!result?.error,json:()=>typeof result==='function'?result():result};
    },...opts});
  return {api,replies,store,calls,writer,advance:ms=>clock+=ms,hold:x=>held=x,online:x=>online=x};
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
  assert.equal(c.api.snapshot().stale,true);
  await c.api.refresh();
  assert.equal(c.calls.length,4);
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
    assert.equal(a.store.get(a.api.key),saved);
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
