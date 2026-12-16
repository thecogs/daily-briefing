// weather.js against an injected fetch: never touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,setTimeout,clearTimeout,AbortController,Intl,Promise,Date,JSON,Math};
vm.runInNewContext(readFileSync(new URL('../weather.js',import.meta.url),'utf8'),sandbox);
const W=sandbox.window.Weather;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);

// Shapes checked live against the Open-Meteo APIs on 2026-12-16.
const FORECAST={latitude:42.365166,longitude:-71.0618,timezone:'America/New_York',
  current_units:{time:'iso8601',temperature_2m:'°F',weather_code:'wmo code',is_day:''},
  current:{time:'2026-12-16T12:45',interval:900,temperature_2m:52.8,weather_code:61,is_day:1},
  daily_units:{time:'iso8601'},
  daily:{time:['2026-12-16','2026-12-17'],weather_code:[71,3],temperature_2m_max:[59.2,40.1],temperature_2m_min:[32.1,28.4],precipitation_probability_max:[74,null]}};
const SEARCH={results:[
  {id:4930956,name:'Boston',latitude:42.35843,longitude:-71.05977,country_code:'US',timezone:'America/New_York',country:'United States',admin1:'Massachusetts',postcodes:['02108']},
  {id:5109797,name:'Boston',latitude:42.62895,longitude:-78.73753,country:'United States',admin1:'New York'},
  {name:'<script>',latitude:1,longitude:1},
  {name:'Nowhere',latitude:120,longitude:0}],generationtime_ms:0.4};

// AppState stand-in with the real merge registered by weather.js.
function fakeState({readOnly=false}={}) {
  const m={}, merges={};
  return {m,merges,registerMerge:(k,fn)=>merges[k]=fn,get:k=>k in m?plain(m[k]):undefined,
    set:(k,v)=>readOnly?undefined:(m[k]=plain(v),plain(v))};
}
function fakeWriter(acct='u1') {
  const store=new Map();
  return {store,account:()=>acct,setItem:(k,v)=>{store.set(k,v);return true;},
    storage:{getItem:k=>store.has(k)?store.get(k):null}};
}
function reply(body,{ok=true,status=200}={}) { return Promise.resolve({ok,status,json:()=>Promise.resolve(body)}); }
function setup(opts={}) {
  const state=fakeState(opts), writer=fakeWriter(), calls=[];
  let clock=opts.now??Date.parse('2026-12-16T15:00:00Z');
  const fetch=opts.fetch||((url,init)=>{calls.push({url,init}); return reply(opts.body||FORECAST);});
  const w=W.create({fetch:(u,i)=>{if(opts.fetch)calls.push({url:u,init:i}); return fetch(u,i);},state,writer,storage:writer.storage,
    now:()=>clock,online:()=>opts.online??true,timeout:opts.timeout});
  return {w,state,writer,calls,tick:ms=>clock+=ms};
}

test('Saved place: strict validation, rounding, clearing and newest-wins merge',()=>{
  eq(W.clean({name:' Boston, MA ',lat:42.35843,lon:-71.05977,t:5}),{name:'Boston, MA',lat:42.36,lon:-71.06,t:5});
  for (const bad of [null,[],{name:'x',lat:91,lon:0,t:1},{name:'x',lat:0,lon:-181,t:1},{name:'',lat:0,lon:0,t:1},
    {name:'x',lat:'1',lon:0,t:1},{name:'x',lat:NaN,lon:0,t:1},{name:'x',lat:0,lon:0,t:0},{name:'x',lat:0,lon:0,t:2**52},
    {name:'a\u0000b',lat:0,lon:0,t:1},{name:'<b>',lat:0,lon:0,t:1},{name:'x'.repeat(121),lat:0,lon:0,t:1}])
    assert.equal(W.clean(bad),null,JSON.stringify(bad));
  eq(W.clean({cleared:true,name:'x',t:3}),{cleared:true,t:3});
  const a={name:'A',lat:1,lon:1,t:10}, b={name:'B',lat:2,lon:2,t:20}, c={cleared:true,t:15}, d={name:'D',lat:3,lon:3,t:20};
  const all=[a,b,c,d,{junk:true}];
  for (const x of all) for (const y of all) {
    eq(W.merge(x,y),W.merge(y,x));
    for (const z of all) eq(W.merge(x,W.merge(y,z)),W.merge(W.merge(x,y),z));
  }
  eq(W.merge(a,c),c); eq(W.merge(b,c),b);
});

test('setLocation stamps past the previous copy and reports a read-only tab',()=>{
  const {w,state}=setup();
  assert.equal(typeof state.merges.weather,'function','merge registered');
  assert.equal(w.location(),null);
  const r=w.setLocation({name:'Boston',label:'Boston, Massachusetts, United States',lat:42.35843,lon:-71.05977});
  assert.equal(r.ok,true);
  eq(w.location(),{name:'Boston, Massachusetts, United States',lat:42.36,lon:-71.06,t:Date.parse('2026-12-16T15:00:00Z')});
  state.m.weather.t=Date.parse('2027-01-01T00:00:00Z');                  // another device's clock ran ahead
  const r2=w.setLocation({name:'Salem',lat:42.5,lon:-70.9});
  assert.equal(r2.location.t,Date.parse('2027-01-01T00:00:00Z')+1);
  assert.equal(w.clearLocation().ok,true);
  assert.equal(w.location(),null);
  eq(w.setLocation({name:'x',lat:200,lon:0}),{ok:false,reason:'invalid'});
  eq(w.setLocation('Boston'),{ok:false,reason:'invalid'});
  const ro=setup({readOnly:true});
  eq(ro.w.setLocation({name:'Boston',lat:1,lon:1}),{ok:false,reason:'read-only'});
});

test('search() parses and filters results and builds a safe URL',async()=>{
  const {w,calls}=setup({fetch:()=>reply(SEARCH)});
  const r=await w.search('  Boston & co ');
  assert.equal(r.ok,true);
  eq(r.results,[
    {name:'Boston',label:'Boston, Massachusetts, United States',lat:42.36,lon:-71.06,country:'United States',admin1:'Massachusetts'},
    {name:'Boston',label:'Boston, New York, United States',lat:42.63,lon:-78.74,country:'United States',admin1:'New York'}]);
  assert.match(calls[0].url,/^https:\/\/geocoding-api\.open-meteo\.com\/v1\/search\?name=Boston%20%26%20co&count=5&language=en&format=json$/);
  assert.equal(calls[0].init.credentials,'omit');
  eq(await w.search('B'),{ok:false,reason:'empty'});
  eq(W.parseSearch({generationtime_ms:0.1}),[],'no results key means no match');
  assert.equal(W.parseSearch({results:'x'}),null);
  const bad=setup({fetch:()=>reply({results:'x'})});
  eq(await bad.w.search('Boston'),{ok:false,reason:'error'});
});

test('parseForecast validates every field it uses',()=>{
  eq(W.parseForecast(FORECAST,'2026-12-16'),{date:'2026-12-16',
    current:{temp:53,code:61,label:'Light rain',icon:'rain',isDay:true},high:59,low:32,precip:74});
  eq(W.parseForecast(FORECAST,'2026-12-17').precip,null);
  assert.equal(W.parseForecast(FORECAST,'2026-12-20').date,'2026-12-16','falls back to the first day');
  const broken=[
    f=>{f.current.temperature_2m='52';}, f=>{f.current.weather_code=61.5;}, f=>{f.current.weather_code=100;},
    f=>{f.current.is_day=true;}, f=>{f.daily.time.pop();}, f=>{f.daily.temperature_2m_max[0]=null;},
    f=>{f.daily.precipitation_probability_max[0]=101;}, f=>{f.daily.time[0]='2026-13-01';},
    f=>{f.daily.temperature_2m_min[0]=99;}, f=>{delete f.current;}, f=>{f.daily={};}];
  for (const breakIt of broken) { const f=structuredClone(FORECAST); breakIt(f); assert.equal(W.parseForecast(f,'2026-12-16'),null,breakIt.toString()); }
  assert.equal(W.parseForecast({error:true,reason:'Latitude must be in range'},'2026-12-16'),null);
  eq(W.label(0),{label:'Clear',icon:'clear'}); eq(W.label(42),{label:'Unknown',icon:'unknown'}); eq(W.label('0'),{label:'Unknown',icon:'unknown'});
});

test('today(): unset, fetch, fresh cache, then refresh after the TTL',async()=>{
  const s=setup();
  eq(await s.w.today(),{status:'unset'});
  assert.equal(s.calls.length,0);
  s.w.setLocation({name:'Boston',lat:42.35843,lon:-71.05977});
  const r=await s.w.today();
  assert.equal(r.status,'ok'); assert.equal(r.place,'Boston'); assert.equal(r.date,'2026-12-16');
  assert.equal(r.high,59); assert.equal(r.stale,false); assert.equal(r.unit,'F');
  assert.match(s.calls[0].url,/^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=42\.36&longitude=-71\.06&/);
  assert.match(s.calls[0].url,/temperature_unit=fahrenheit/);
  assert.equal(s.writer.store.has('mlg1:u1:weather-cache'),true,'stored through Writer.setItem');
  await s.w.today();
  assert.equal(s.calls.length,1,'fresh cache');
  s.tick(W.TTL+1);
  await s.w.today();
  assert.equal(s.calls.length,2,'refreshed after the TTL');
  await s.w.today({force:true});
  assert.equal(s.calls.length,3,'force skips the cache');
});

test('today() reads the stored cache in a new instance and ignores a corrupt one',async()=>{
  const s=setup();
  s.w.setLocation({name:'Boston',lat:42.36,lon:-71.06});
  await s.w.today();
  const again=W.create({fetch:()=>{throw new Error('should not fetch');},state:s.state,writer:s.writer,storage:s.writer.storage,now:()=>Date.parse('2026-12-16T15:10:00Z')});
  assert.equal((await again.today()).status,'ok');
  s.writer.store.set('mlg1:u1:weather-cache','{"place":"42.36,-71.06","date":"2026-12-16","fetchedAt":1,"data":{"current":"x"}}');
  let fetched=0;
  const fresh=W.create({fetch:()=>{fetched++; return reply(FORECAST);},state:s.state,writer:s.writer,storage:s.writer.storage,now:()=>Date.parse('2026-12-16T15:10:00Z')});
  assert.equal((await fresh.today()).status,'ok'); assert.equal(fetched,1);
});

test('Failures come back as data: offline, HTTP error, bad JSON, timeout, abort',async()=>{
  const base={now:Date.parse('2026-12-16T15:00:00Z')};
  const run=async(opts,call=w=>w.today())=>{const s=setup({...base,...opts}); s.w.setLocation({name:'B',lat:1,lon:1}); return call(s.w);};
  eq(await run({online:false}),{status:'offline',reason:'offline'});
  eq(await run({fetch:()=>reply({},{ok:false,status:500})}),{status:'error',reason:'error'});
  eq(await run({fetch:()=>Promise.resolve({ok:true,json:()=>Promise.reject(new SyntaxError('x'))})}),{status:'error',reason:'error'});
  eq(await run({fetch:()=>Promise.reject(new TypeError('Failed to fetch'))}),{status:'error',reason:'error'});
  eq(await run({fetch:()=>{throw new Error('sync throw');}}),{status:'error',reason:'error'});
  eq(await run({fetch:()=>reply({error:true,reason:'bad'})}),{status:'error',reason:'error'});
  eq(await run({fetch:()=>new Promise(()=>{}),timeout:20}),{status:'timeout',reason:'timeout'});
  const ctl=new AbortController();
  const pending=run({fetch:()=>new Promise(()=>{}),timeout:5000},w=>w.today({signal:ctl.signal}));
  ctl.abort();
  eq(await pending,{status:'aborted',reason:'aborted'});
  // A forecast without today's date is not shown as today's.
  const other=structuredClone(FORECAST); other.daily.time=['2026-12-20','2026-12-21'];
  eq(await run({fetch:()=>reply(other)}),{status:'error',reason:'error'});
});

test('A failed refresh shows the same day’s cached copy, marked stale; another day’s copy is never shown',async()=>{
  let mode='ok';
  const s=setup({fetch:()=>mode==='ok'?reply(FORECAST):Promise.reject(new TypeError('down'))});
  s.w.setLocation({name:'Boston',lat:42.36,lon:-71.06});
  await s.w.today();
  mode='down'; s.tick(W.TTL+1);
  const r=await s.w.today();
  assert.equal(r.status,'ok'); assert.equal(r.stale,true); assert.equal(r.reason,'error');
  s.tick(24*3600*1000);                                                    // the next Eastern day
  eq(await s.w.today(),{status:'error',reason:'error'});
  // A new place never reuses the old place's forecast.
  mode='down';
  const t=setup({fetch:()=>mode==='ok'?reply(FORECAST):Promise.reject(new TypeError('down'))});
  mode='ok'; t.w.setLocation({name:'A',lat:1,lon:1}); await t.w.today();
  mode='down'; t.w.setLocation({name:'B',lat:2,lon:2});
  eq(await t.w.today(),{status:'error',reason:'error'});
});

test('Concurrent today() calls share one request; the cache is kept per account',async()=>{
  const s=setup();
  s.w.setLocation({name:'Boston',lat:42.36,lon:-71.06});
  const [a,b]=await Promise.all([s.w.today(),s.w.today()]);
  eq(a,b); assert.equal(s.calls.length,1);
  let acct='u1'; const store=new Map(); let fetched=0;
  const writer={account:()=>acct,setItem:(k,v)=>{store.set(k,v);return true;}};
  const w=W.create({fetch:()=>{fetched++; return reply(FORECAST);},state:s.state,writer,storage:{getItem:k=>store.get(k)??null},
    now:()=>Date.parse('2026-12-16T15:00:00Z')});
  await w.today(); acct='u2'; await w.today();
  assert.equal(fetched,2,'a second account does not read the first account’s cache');
});
