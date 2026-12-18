// AppState.agenda checklist (architecture spec section 3): per-step CRDT with a definition register (t) and a
// tick register (onAt), patches through edit(), bounds, readers and helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,URL,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const model=sandbox.window.AppState.agenda, St=model.steps;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const T='2026-12-16', ID='d-20261216-pack';
const sid=n=>'s'+n.toString(16).padStart(8,'0');
const base=()=>model.edit({},ID,{title:'Pack',day:T},0,100);
const row=(src)=>({id:ID,...src[ID]});

test('valid() cleans steps one by one and omits an empty map',()=>{
  const r={title:'Pack',day:T,done:'',star:false,issue:'',t:50};
  const v=model.merge({[ID]:{...r,steps:{
    [sid(1)]:{text:'  Passport  ',order:2,t:40,on:true,onAt:45},
    [sid(2)]:{text:'Charger',order:1,t:50,del:true},
    [sid(3)]:{text:'Late',order:3,t:51},                      // definition newer than the row
    [sid(4)]:{text:'',order:1,t:10},
    [sid(5)]:{text:'x'.repeat(141),order:1,t:10},
    [sid(6)]:{text:'Bad\u0007bell',order:1,t:10},
    [sid(7)]:{text:'NaN order',order:NaN,t:10},
    [sid(8)]:{text:'Huge order',order:2e9,t:10},
    [sid(9)]:{text:'Odd flags',order:0,t:10,del:'yes',on:1,onAt:99},
    S12345678:{text:'Bad id',order:0,t:10},
    __proto__x:{text:'x',order:0,t:1},
    [sid(10)]:'not an object'}}})[ID];
  eq(v.steps,{[sid(1)]:{text:'Passport',order:2,t:40,on:true,onAt:45},[sid(2)]:{text:'Charger',order:1,t:50,del:true},
    [sid(9)]:{text:'Odd flags',order:0,t:10}});
  const none=model.merge({[ID]:{...r,steps:{[sid(4)]:{text:'',order:0,t:1}}}})[ID];
  assert.equal('steps' in none,false);
  assert.equal('steps' in model.merge({[ID]:{...r,steps:[]}})[ID],false);
  const proto=model.merge(JSON.parse(`{"${ID}":{"title":"P","day":"${T}","done":"","star":false,"issue":"","t":5,"steps":{"__proto__":{"text":"x","order":0,"t":1}}}}`))[ID];
  assert.equal('steps' in proto,false);
});

test('edit() adds, renames, reorders, deletes, restores, ticks and unticks with the right clocks',()=>{
  let s=model.edit(base(),ID,{steps:{[sid(1)]:{text:' Passport '},[sid(2)]:{text:'Charger'},[sid(3)]:{text:'Snacks',order:-5}}},100,110);
  eq(s[ID].steps,{[sid(1)]:{text:'Passport',order:0,t:110},[sid(2)]:{text:'Charger',order:1,t:110},[sid(3)]:{text:'Snacks',order:-5,t:110}});
  eq(St.list(row(s)).map(x=>x.text),['Snacks','Passport','Charger']);
  // A new step without an order goes after the highest live one.
  s=model.edit(s,ID,{steps:{[sid(4)]:{text:'Book'}}},110,120);
  assert.equal(s[ID].steps[sid(4)].order,2);
  // Tick: only onAt moves; the definition clock stays.
  s=model.edit(s,ID,{steps:{[sid(1)]:{on:true}}},120,130);
  eq(s[ID].steps[sid(1)],{text:'Passport',order:0,t:110,on:true,onAt:130});
  // Rename: only t moves; the tick stays.
  s=model.edit(s,ID,{steps:{[sid(1)]:{text:'Passports'}}},130,140);
  eq(s[ID].steps[sid(1)],{text:'Passports',order:0,t:140,on:true,onAt:130});
  // Untick: on goes, onAt stays as an explicit untick.
  s=model.edit(s,ID,{steps:{[sid(1)]:{on:false}}},140,150);
  eq(s[ID].steps[sid(1)],{text:'Passports',order:0,t:140,onAt:150});
  // Equal values are not changes.
  const same=model.edit(s,ID,{steps:{[sid(1)]:{text:'Passports',order:0,on:false,del:false}}},150,160);
  eq(same[ID].steps,s[ID].steps);
  // Delete keeps a tombstone; restore brings it back.
  s=model.edit(s,ID,{steps:{[sid(2)]:{del:true}}},150,170);
  eq(s[ID].steps[sid(2)],{text:'Charger',order:1,t:170,del:true});
  assert.ok(!St.list(row(s)).some(x=>x.id===sid(2)));
  s=model.edit(s,ID,{steps:{[sid(2)]:{del:false}}},170,180);
  eq(s[ID].steps[sid(2)],{text:'Charger',order:1,t:180});
  // A new step after a deleted high one: the deleted order does not count.
  s=model.edit(s,ID,{steps:{[sid(4)]:{del:true}}},180,190);
  s=model.edit(s,ID,{steps:{[sid(5)]:{text:'Socks'}}},190,200);
  assert.equal(s[ID].steps[sid(5)].order,2);
  // A step created ticked.
  s=model.edit(s,ID,{steps:{[sid(6)]:{text:'Done already',on:true}}},200,210);
  eq(s[ID].steps[sid(6)],{text:'Done already',order:3,t:210,on:true,onAt:210});
  // Steps on a brand new row.
  const fresh=model.edit({},ID,{title:'New',day:T,steps:{[sid(1)]:{text:'One'}}},0,50);
  eq(fresh[ID].steps,{[sid(1)]:{text:'One',order:0,t:50}});
  assert.ok(model.edit(base(),ID,{steps:{}},100,110),'an empty patch is fine');
});

test('A bad step patch refuses the whole edit',()=>{
  const s=model.edit(base(),ID,{steps:{[sid(1)]:{text:'One'}}},100,110);
  for (const p of [[],'x',null,{bad:{text:'x'}},{[sid(1)]:'x'},{[sid(1)]:{color:'red'}},{[sid(1)]:{text:''}},{[sid(1)]:{text:'   '}},
    {[sid(1)]:{text:'x'.repeat(141)}},{[sid(1)]:{text:'a\nb'}},{[sid(1)]:{order:'1'}},{[sid(1)]:{order:Infinity}},{[sid(1)]:{order:1e9+1}},
    {[sid(1)]:{del:1}},{[sid(1)]:{on:'true'}},
    {[sid(2)]:{order:1}},                                    // a new step needs text
    {[sid(2)]:{text:'x',del:true}}])                         // deleted at birth
    assert.equal(model.edit(s,ID,{steps:p},110,120),null,JSON.stringify(p));
  const g={}; Object.defineProperty(g,sid(1),{enumerable:true,get(){throw new Error('boom');}});
  assert.equal(model.edit(s,ID,{steps:g},110,120),null,'never throws');
  assert.ok(model.edit(s,ID,{steps:{[sid(1)]:{text:'x'.repeat(140)}}},110,120),'140 characters is the limit');
});

test('LIMIT counts tombstones in edit(); HARD keeps the lowest ids in a merge',()=>{
  assert.equal(St.LIMIT,40); assert.equal(St.HARD,80); assert.equal(St.TEXT_MAX,140);
  const many={}; for (let i=0;i<40;i++) many[sid(i)]={text:'t'+i};
  let s=model.edit(base(),ID,{steps:many},100,110);
  assert.equal(Object.keys(s[ID].steps).length,40);
  assert.equal(model.edit(s,ID,{steps:{[sid(99)]:{text:'one more'}}},110,120),null,'refused at the limit');
  s=model.edit(s,ID,{steps:{[sid(0)]:{del:true}}},110,120);
  assert.equal(model.edit(s,ID,{steps:{[sid(99)]:{text:'one more'}}},120,130),null,'tombstones count');
  assert.ok(model.edit(s,ID,{steps:{[sid(5)]:{text:'rename is fine'}}},120,130));
  const over={}; for (let i=0;i<41;i++) over[sid(i)]={text:'t'+i};
  assert.equal(model.edit(base(),ID,{steps:over},100,110),null);
  // Two devices each add 40 different steps: the union is kept up to HARD, lowest ids first.
  const a={}, b={}, c={};
  for (let i=0;i<60;i++) a[sid(i)]={text:'a'+i,order:i,t:5};
  for (let i=40;i<100;i++) b[sid(i)]={text:'b'+i,order:i,t:5};
  for (let i=70;i<130;i++) c[sid(i)]={text:'c'+i,order:i,t:6};
  const R=st=>({[ID]:{title:'P',day:T,done:'',star:false,issue:'',t:10,steps:st}});
  const m=model.merge(R(a),R(b))[ID].steps;
  assert.equal(Object.keys(m).length,80); assert.ok(m[sid(0)]); assert.ok(m[sid(79)]); assert.ok(!m[sid(80)]);
  eq(model.merge(model.merge(R(a),R(b)),R(c)),model.merge(R(a),model.merge(R(b),R(c))),'associative above the bound');
  eq(model.merge(R(a),R(c)),model.merge(R(c),R(a)));
});

test('Two registers per step: a tick and a rename on two devices never overwrite each other',()=>{
  const start=model.edit(base(),ID,{steps:{[sid(1)]:{text:'Passport'},[sid(2)]:{text:'Charger'}}},100,110);
  const phone=model.edit(start,ID,{steps:{[sid(1)]:{on:true}}},110,200);            // ticks on the phone
  const laptop=model.edit(start,ID,{steps:{[sid(1)]:{text:'Passports',order:5},[sid(2)]:{on:true}}},110,300);
  for (const m of [model.merge(phone,laptop),model.merge(laptop,phone)]) {
    eq(m[ID].steps[sid(1)],{text:'Passports',order:5,t:300,on:true,onAt:200});
    eq(m[ID].steps[sid(2)],{text:'Charger',order:1,t:110,on:true,onAt:300});
  }
  // Tick versus untick: the newer onAt wins; equal stamps: ticked wins.
  const tick=model.edit(start,ID,{steps:{[sid(1)]:{on:true}}},110,200);
  const untick=model.edit(tick,ID,{steps:{[sid(1)]:{on:false}}},200,250);
  assert.equal(model.merge(tick,untick)[ID].steps[sid(1)].on,undefined);
  const tieA=model.edit(start,ID,{steps:{[sid(1)]:{on:true}}},110,400);
  const tieB=model.merge({[ID]:{...start[ID],t:400,steps:{...start[ID].steps,[sid(1)]:{text:'Passport',order:0,t:110,onAt:400}}}});
  for (const m of [model.merge(tieA,tieB),model.merge(tieB,tieA)]) eq(m[ID].steps[sid(1)],{text:'Passport',order:0,t:110,on:true,onAt:400});
  // Equal definition stamps with different content pick the same copy everywhere.
  const d1=model.edit(start,ID,{steps:{[sid(1)]:{text:'Alpha'}}},110,500), d2=model.edit(start,ID,{steps:{[sid(1)]:{text:'Beta'}}},110,500);
  eq(model.merge(d1,d2),model.merge(d2,d1));
  // A delete on one device and a tick on the other: both registers survive; the step stays deleted.
  const del=model.edit(start,ID,{steps:{[sid(2)]:{del:true}}},110,600);
  const tk=model.edit(start,ID,{steps:{[sid(2)]:{on:true}}},110,650);
  const both=model.merge(del,tk)[ID].steps[sid(2)];
  assert.equal(both.del,true); assert.equal(both.on,true);
  // Steps added on two devices offline are united.
  const x=model.edit(start,ID,{steps:{[sid(7)]:{text:'Phone add'}}},110,700), y=model.edit(start,ID,{steps:{[sid(8)]:{text:'Laptop add'}}},110,710);
  eq(St.list(row(model.merge(x,y))).map(v=>v.text).sort(),['Charger','Laptop add','Passport','Phone add']);
});

test('A copy that lacks the steps field (an old release) never erases them',()=>{
  const s=model.edit(base(),ID,{steps:{[sid(1)]:{text:'Passport'}}},100,110);
  const old={[ID]:{...s[ID],title:'Renamed on old tab',titleAt:900,t:900}}; delete old[ID].steps;
  const m=model.merge(s,old)[ID];
  assert.equal(m.title,'Renamed on old tab'); eq(m.steps,s[ID].steps);
  eq(model.merge(old,s),model.merge(s,old));
});

test('Merge laws hold for random step histories',()=>{
  let seed=3; const rnd=n=>{ seed=(seed*1103515245+12345)%2147483648; return seed%n; };
  const texts=['A','B','C'];
  function copy(){
    const steps={};
    const n=rnd(5);
    for (let i=0;i<n;i++){
      const e={text:texts[rnd(3)],order:rnd(3),t:1+rnd(4)};
      if (rnd(3)===0) e.del=true;
      if (rnd(2)) e.on=true;
      if (rnd(2)) e.onAt=1+rnd(4);
      steps[sid(rnd(4))]=e;
    }
    return {[ID]:{title:'P',day:T,done:'',star:false,issue:'',t:5,steps}};
  }
  for (let i=0;i<500;i++){
    const a=copy(), b=copy(), c=copy();
    eq(model.merge(a,b),model.merge(b,a),'commutative');
    eq(model.merge(model.merge(a,b),c),model.merge(a,model.merge(b,c)),'associative');
    eq(model.merge(a,a),model.merge(a),'idempotent');
    eq(model.merge(model.merge(a)),model.merge(a),'a fixpoint');
  }
});

test('Events: steps cannot be changed on one, and readers ignore steps a merge left on it',()=>{
  const ev=model.edit({},ID,{title:'Party',day:T,kind:'event'},0,100);
  assert.equal(model.edit(ev,ID,{steps:{[sid(1)]:{text:'Cake'}}},100,110),null);
  assert.equal(model.edit({},ID,{title:'Party',day:T,kind:'event',steps:{[sid(1)]:{text:'Cake'}}},0,100),null);
  // Turning a task with steps into an event keeps them (ignored), as the spec's rule only blocks changing them.
  const t=model.edit(base(),ID,{steps:{[sid(1)]:{text:'Cake'}}},100,110);
  const turned=model.edit(t,ID,{kind:'event'},110,120);
  assert.ok(turned); assert.ok(turned[ID].steps);
  eq(St.list(row(turned)),[]); eq(St.progress(row(turned)),{done:0,total:0});
  assert.equal(model.edit(turned,ID,{steps:{[sid(1)]:{on:true}}},120,130),null);
  assert.ok(model.edit(turned,ID,{title:'Renamed'},120,130),'unrelated edits still work');
});

test('Ticking the last step never completes the task, and completing never ticks steps',()=>{
  let s=model.edit(base(),ID,{steps:{[sid(1)]:{text:'One'},[sid(2)]:{text:'Two'}}},100,110);
  s=model.edit(s,ID,{steps:{[sid(1)]:{on:true},[sid(2)]:{on:true}}},110,120);
  assert.equal(s[ID].done,''); eq(St.progress(row(s)),{done:2,total:2});
  let t=model.edit(base(),ID,{steps:{[sid(1)]:{text:'One'}}},100,110);
  t=model.edit(t,ID,{done:T},110,120);
  eq(St.progress(row(t)),{done:0,total:1});
});

test('Helpers: list, progress, move and newId',()=>{
  let s=model.edit(base(),ID,{steps:{[sid(3)]:{text:'C',order:1},[sid(1)]:{text:'A',order:1},[sid(2)]:{text:'B',order:0},[sid(4)]:{text:'D',order:2}}},100,110);
  s=model.edit(s,ID,{steps:{[sid(4)]:{del:true},[sid(3)]:{on:true}}},110,120);
  const list=St.list(row(s));
  eq(list,[{id:sid(2),text:'B',on:false,order:0},{id:sid(1),text:'A',on:false,order:1},{id:sid(3),text:'C',on:true,order:1}]);
  eq(St.progress(row(s)),{done:1,total:3});
  eq(St.list(null),[]); eq(St.list({}),[]); eq(St.progress({}),{done:0,total:0});
  // Moving the last one up spreads the tie and lands it exactly one place up.
  const moves=St.move(list,2,-1);
  const moved=model.edit(s,ID,{steps:moves},120,130);
  eq(St.list(row(moved)).map(x=>x.text),['B','C','A']);
  assert.equal(St.move(list,0,-1),null);
  assert.equal(St.newId(()=>[0,1,250,255]),'s0001faff');
  assert.match(St.newId(),St.ID_RE); assert.match(St.newId(),/^s[a-f0-9]{8}$/);
});

test('Regression: restoring a removed task with >40 merged steps succeeds while ordinary edits still cap at 40',()=>{
  const init={};
  for (let i=1;i<=39;i++) init[sid(i)]={text:'Step '+i,order:i};
  const s0=model.edit({},ID,{title:'Big list',day:T,steps:init},0,100);
  const devA=model.edit(s0,ID,{steps:{[sid(40)]:{text:'Step 40',order:40}}},100,200);
  const devB=model.edit(s0,ID,{steps:{[sid(41)]:{text:'Step 41',order:41}}},100,210);
  const merged=model.merge(devA,devB);
  assert.equal(St.list(row(merged)).length,41);
  // Adding a 42nd step normally is still refused.
  assert.equal(model.edit(merged,ID,{steps:{[sid(42)]:{text:'Step 42'}}},merged[ID].t,250),null);
  // Removing and restoring via restore: true keeps all 41 steps.
  const removed=model.edit(merged,ID,{removed:true},merged[ID].t,300);
  const restoreSteps=Object.fromEntries(St.list(row(merged)).map(x=>[x.id,{text:x.text,order:x.order,...(x.on?{on:true}:{})}]));
  const restored=model.edit(removed,ID,{title:'Big list',day:T,removed:false,restore:true,steps:restoreSteps},removed[ID].t,310);
  assert.ok(restored,'restore accepts valid merged checklists up to STEPS_HARD');
  assert.equal(St.list(row(restored)).length,41);
});
