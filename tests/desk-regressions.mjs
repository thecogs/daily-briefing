import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const sandbox={window:{},console,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(source('state.js'),sandbox);
const model=sandbox.window.AppState.agenda;
const day = '2026-12-11', taskID = 'd-20261211-s-orange';
const added = model.edit({}, taskID, {title:'Citrus',day,issue:day}, 0,100);
const done = model.edit(added,taskID,{done:day},100,200);
test('Deletion stays deleted if the other device marks an older copy done',()=>{
  const del = model.edit(added,taskID,{removed:true},100,110);
  const merged = model.merge(del,done);
  assert.equal(merged[taskID].removed,true);
});
test('Explicit undo of a removal retains the completion, but a new add from the issue becomes an open task',()=>{
  const del = model.edit(done,taskID,{removed:true},200,210);
  const undo = model.edit(del,taskID,{...done[taskID],removed:false,restore:true},210,220);
  assert.equal(undo[taskID].done,day);
  const add = model.edit(del,taskID,{title:'Citrus',day,issue:day,removed:false,restore:true},210,220);
  assert.equal(model.groups(add,day).today.length,1);
});
test('Concurrent independent metadata edits do not wipe out the other device’s change',()=>{
 const rename = model.edit(added,taskID,{title:'Changed title'},100,110);
 const star = model.edit(added,taskID,{star:true},100,120);
 const merged = model.merge(rename,star);
 assert.equal(merged[taskID].star,true);
 assert.equal(merged[taskID].title,'Changed title');
});
test('Tombstones, completions, renames, and reopens are commutative, idempotent, and associative',()=>{
 const states=[added,done,model.edit(added,taskID,{removed:true},100,210),model.edit(done,taskID,{title:'Changed'},200,210),model.edit(done,taskID,{done:''},200,230),model.edit(added,taskID,{star:true},100,140)];
 for(const a of states){
   assert.deepEqual(model.merge(a,a),a);
   for(const b of states){
     assert.deepEqual(model.merge(a,b),model.merge(b,a));
     for(const c of states){assert.deepEqual(model.merge(a,model.merge(b,c)),model.merge(model.merge(a,b),c));}
   }
 }
});
test('Merge of concurrent devices never drops separate tasks',()=>{
 let a={}, b={};
 for(let i=0;i<80;i++){const id=taskID+i;
   if(i%2===0)a=model.edit(a,id,{title:'A '+i,day},0,100+i);
   else b=model.edit(b,id,{title:'B '+i,day},0,100+i);
 }
 assert.equal(model.groups(model.merge(a,b),day).today.length,80);
});
test('Eastern date after a westbound midnight crossing',()=>{
 assert.equal(model.eastern('2026-12-11T21:48:00-08:00'),'2026-12-12');
 assert.equal(model.eastern('2026-12-12T05:40:00+01:00'),'2026-12-11');
});
test('Clock shifts always preserve the next calendar day',()=>{
 assert.equal(model.shift('2026-03-08',1),'2026-03-09');
 assert.equal(model.shift('2026-11-01',1),'2026-11-02');
});
test('Service worker excludes private sources and OAuth even during offline reload',async()=>{
 const origin='https://example.org/', scope=origin+'app/', events={}, cache=new Map();
 const caches={open:async()=>({match:async k=>cache.get(k.url||k),put:async(k,v)=>cache.set(k.url||k,v)})};
 const self={registration:{scope},location:{origin:new URL(origin).origin},addEventListener:(k,fn)=>{events[k]=fn}};
 const env={self,caches,URL,Request,setTimeout,clearTimeout,fetch:async()=>{throw Error('offline')}};
 vm.runInNewContext(source('sw.js'),env);
 async function call(url,method='GET'){
   let responded=false, wait;
   events.fetch({request:new Request(url,{method}),respondWith(p){responded=true;wait=p;}});
   return responded ? await wait : undefined;
 }
 cache.set(scope+'dispatch.js','offline');
 assert.equal(await call(scope+'dispatch.js'),'offline');
 assert.equal(await call('https://example.supabase.co/rest/v1/dispatch_editions'),undefined);
 assert.equal(await call('https://drive.google.com/open?id=abc'),undefined);
 assert.equal(await call(scope+'?code=a'),undefined);
 assert.equal(await call(scope+'?error=test'),undefined);
 assert.equal(await call(scope+'dispatch.js','POST'),undefined);
 assert.ok(env.CORE.includes('dispatch.js'));
 for(const file of env.CORE.filter(x=>x!=='./')) assert.ok(source(file).length>0);
});
