import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';

const base='https://example.org/briefing/';
function worker(options={}) {
  const events={};
  const ctx={URL, Request, Intl, Date, Set, AbortController, setTimeout, clearTimeout,
    self:{registration:{scope:base},location:new URL(base),addEventListener:(name,fn)=>events[name]=fn},
    ...options};
  vm.runInNewContext(readFileSync(new URL('../sw.js',import.meta.url),'utf8'),ctx);
  return {ctx,events};
}
test('Every required static file, manifest icon and optional path exists in this release',()=>{
  const {ctx}=worker(),manifest=JSON.parse(readFileSync(new URL('../manifest.webmanifest',import.meta.url)));
  for(const file of [...ctx.CORE,...ctx.OPTIONAL,...manifest.icons.map(i=>i.src)]) {
    assert.ok(existsSync(new URL('../'+file,import.meta.url)),file);
  }
  for(const shortcut of manifest.shortcuts) assert.equal(new URL(shortcut.url,base).pathname,'/briefing/');
  assert.equal(new Set(ctx.CORE).size,ctx.CORE.length);
});
test('Navigation, shell and Bible requests still load online if Cache Storage refuses access',async()=>{
  const {events}=worker({caches:{open:async()=>{throw Error('Storage unavailable');}},fetch:async req=>req.url});
  for(const path of ['index.html','shell.css','data/bible/index.json']){
    let result;
    events.fetch({request:{method:'GET',url:base+path,headers:new Headers(),mode:path==='index.html'?'navigate':'cors'},respondWith:p=>result=p});
    assert.equal(await result,base+path);
  }
});
test('The service worker leaves callbacks, other origins, other projects and writes alone',()=>{
  const {events}=worker();
  for(const path of ['?code=','?error=','?error_description=','?access_token=','../other/','https://example.net/news','sw.js']) {
    events.fetch({request:new Request(new URL(path,base)),respondWith:()=>assert.fail(path)});
  }
  for (const init of [{method:'POST'},{headers:{range:'bytes=0-7'}}]) {
    events.fetch({request:new Request(base,init),respondWith:()=>assert.fail('Request intercepted')});
  }
});

test('A partial download reports the count of current entries in this scope only',async()=>{
  const files=['courses/study.json','courses/old-name.json','data/bible/john.json'];
  const cache={
    match:async path=>({json:async()=>path.includes('/courses/') ? {courses:['study','french']} : {books:[{id:'john'},{id:'job'}]}}),
    keys:async()=>files.map(name=>new Request(base+name)).concat(new Request('https://example.org/courses/french.json'))
  };
  const {events}=worker({caches:{open:async()=>cache}});
  let waiting,counts;
  events.message({data:'offline-library',ports:[{postMessage:value=>counts=value}],waitUntil:p=>waiting=p});
  await waiting;
  assert.deepEqual(JSON.parse(JSON.stringify(counts)),[[1,2],[1,2]]);
});

test('A failed optional resource still permits installation, with only mapped books in scope',async()=>{
  const saved=new Set();
  const cache={
    addAll:async requests=>requests.forEach(r=>saved.add(r.url)),
    add:async req=>{if (req.url.endsWith('/walnut.jpg')) throw Error('Miss');saved.add(req.url);},
    match:async path=>saved.has(path), put:async path=>saved.add(path)
  };
  const response=value=>({type:'basic',ok:true,status:200,clone(){return this;},json:async()=>value});
  const {events,ctx}=worker({caches:{open:async()=>cache},fetch:async req=>
    response(req.url.includes('/courses/') ? {courses:['biology','../escape']} : new Proxy({},{
      get:()=>({readings:[{dr:[{book:'john'},{}]},{dr:null}],masses:[{readings:[{dr:[{book:'luke'}]}]}]})
    }))
  });
  let installed=false,waiting;
  ctx.self.skipWaiting=async()=>{installed=true;};
  events.install({waitUntil:promise=>waiting=promise});
  await waiting;
  assert.equal(installed,true);
  for(const name of ['courses/index.json','courses/biology.json','data/bible/psalms.json','data/bible/john.json','data/bible/luke.json']) assert.ok(saved.has(base+name),name);
  assert.equal(saved.has(base+'data/bible/undefined.json'),false);
  assert.ok([...saved].every(url=>url.startsWith(base)));
});

test('Installation warms the real course catalogue and the lesson bibliographies for offline reading',async()=>{
  const index=JSON.parse(readFileSync(new URL('../courses/index.json',import.meta.url)));
  const saved=new Set(), cache={
    addAll:async reqs=>reqs.forEach(r=>saved.add(r.url)),
    add:async req=>saved.add(req.url),match:async key=>saved.has(key),
    put:async key=>saved.add(key)
  };
  const {ctx,events}=worker({caches:{open:async()=>cache},fetch:async req=>({
    type:'basic',ok:true,status:200,clone(){return this;},
    json:async()=>req.url===base+'courses/index.json'?index:{}
  })});
  ctx.self.skipWaiting=async()=>{};
  let waiting;
  events.install({waitUntil:promise=>waiting=promise});
  await waiting;
  assert.ok(saved.has(base+'data/lesson-sources.json'));
  assert.ok(saved.has(base+'courses/index.json'));
  for(const id of index.courses) assert.ok(saved.has(base+'courses/'+id+'.json'),id);
});

test('Activation retires old versions under this exact scope and keeps the current books',async()=>{
  const removed=[];
  const {ctx,events}=worker({caches:{
    keys:async()=>[ctx.SHELL_CACHE,ctx.BIBLE_CACHE,ctx.PREFIX+'shell:previous',
      ctx.PREFIX+'bible:old','daily-briefing:/another/:shell:previous',ctx.PREFIX+'other'],
    delete:async key=>removed.push(key)
  }});
  let waiting,claimed=false;
  ctx.self.clients={claim:()=>{claimed=true;}};
  events.activate({waitUntil:promise=>waiting=promise});
  await waiting;
  assert.equal(claimed,true);
  assert.deepEqual(removed,[ctx.PREFIX+'shell:previous',ctx.PREFIX+'bible:old']);
});

test('Every script and stylesheet loaded at startup belongs to the atomic shell',()=>{
  const {ctx}=worker();
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const expected=Array.from(html.matchAll(/<(?:script\b[^>]*src|link\b[^>]*rel="stylesheet"[^>]*href)="([^"]+)"/g),m=>m[1].replace(/^\.\//,''));
  assert.ok(expected.includes('state.js') && expected.includes('shell.css'));
  for(const name of expected) assert.ok(ctx.CORE.includes(name),name);
});

test('The planner release ships its new modules in the atomic shell and the "Add task" shortcut first',()=>{
  const {ctx}=worker(),manifest=JSON.parse(readFileSync(new URL('../manifest.webmanifest',import.meta.url)));
  for(const file of ['planner-ui.js','planner.css','shutdown.js','shutdown.css','streak.js']) assert.ok(ctx.CORE.includes(file),file);
  assert.equal(ctx.VERSION,'2026-12-18.planner-1');
  assert.equal(ctx.BIBLE_VERSION,'1');
  assert.deepEqual(manifest.shortcuts[0],{name:'Add task',short_name:'Add',description:'Open quick entry in Focus',url:'./#focus/add'});
  assert.equal(new URL(manifest.shortcuts[0].url,base).hash,'#focus/add');
});
