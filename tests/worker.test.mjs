import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,existsSync} from 'node:fs';
import vm from 'node:vm';

const base='https://example.org/briefing/';
function worker(options={}) {
  const events={};
  const ctx={URL, Request, Intl, Date, Set, setTimeout, clearTimeout,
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
