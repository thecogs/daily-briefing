// AppState.streak (architecture spec section 9: the streak pause) and AppState.journal (section 8.2: the reflection
// line's reader).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,URL,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const AS=sandbox.window.AppState, S=AS.streak, J=AS.journal;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const DAY=86400000;
const add=(d,n)=>new Date(Date.parse(d+'T12:00:00Z')+n*DAY).toISOString().slice(0,10);

test('clean keeps valid day entries only, sorted, and bounds hostile data at HARD keeping the latest dates',()=>{
  assert.equal(S.HARD,800); assert.equal(S.SPAN,62); assert.equal(S.LIMIT,366); assert.equal(S.STEPS,20000);
  eq(S.clean({paused:{'2026-12-02':[1,5],'2026-12-01':[0,4],'1970-01-01':[1,5],'2026-02-30':[1,5],'bad':[1,5],
    '2026-12-03':[2,5],'2026-12-04':[1,0],'2026-12-05':[1,1.5],'2026-12-06':[1,2**51+1],'2026-12-07':'1','2026-12-08':[true,5]}}),
    {paused:{'2026-12-01':[0,4],'2026-12-02':[1,5]}});
  eq(Object.keys(S.clean({paused:{'2026-12-02':[1,5],'2026-12-01':[0,4]}}).paused),['2026-12-01','2026-12-02']);
  for (const v of [null,undefined,5,'x',[],{},{paused:null},{paused:[]}]) eq(S.clean(v),{paused:{}});
  eq(S.clean(JSON.parse('{"paused":{"__proto__":[1,5],"constructor":[1,5],"2026-12-01":[1,5]}}')),{paused:{'2026-12-01':[1,5]}});
  const big={}; for (let i=0;i<900;i++) big[add('2024-01-01',i)]=[1,10];
  const c=S.clean({paused:big}).paused;
  assert.equal(Object.keys(c).length,800);
  assert.ok(c[add('2024-01-01',899)],'latest kept'); assert.ok(!c['2024-01-01'],'earliest dropped');
});

test('merge: newest stamp per day, off wins a tie; commutative, associative and idempotent, above HARD too',()=>{
  eq(S.merge({paused:{'2026-12-01':[1,5]}},{paused:{'2026-12-01':[0,6]}}),{paused:{'2026-12-01':[0,6]}});
  eq(S.merge({paused:{'2026-12-01':[1,7]}},{paused:{'2026-12-01':[0,6]}}),{paused:{'2026-12-01':[1,7]}});
  eq(S.merge({paused:{'2026-12-01':[1,6]}},{paused:{'2026-12-01':[0,6]}}),{paused:{'2026-12-01':[0,6]}});
  eq(S.merge({paused:{'2026-12-01':[0,6]}},{paused:{'2026-12-01':[1,6]}}),{paused:{'2026-12-01':[0,6]}});
  assert.equal(AS._merges.streak,S.merge,'registered for the "streak" key');
  let seed=5; const rnd=n=>{ seed=(seed*1103515245+12345)%2147483648; return seed%n; };
  const copy=()=>{ const p={}; for (let i=rnd(6);i>0;i--) p[add('2026-12-01',rnd(5))]=[rnd(2),1+rnd(3)]; if (rnd(4)===0) p.bad=[1,1]; return {paused:p}; };
  const s=v=>JSON.stringify(plain(v));
  for (let i=0;i<500;i++) {
    const a=copy(), b=copy(), c=copy();
    assert.equal(s(S.merge(a,b)),s(S.merge(b,a)));
    assert.equal(s(S.merge(S.merge(a,b),c)),s(S.merge(a,S.merge(b,c))));
    assert.equal(s(S.merge(a,a)),s(S.clean(a)));
  }
  const span=(from,n,t)=>{ const p={}; for (let i=0;i<n;i++) p[add(from,i)]=[1,t]; return {paused:p}; };
  const a=span('2023-01-01',850,1), b=span('2024-01-01',850,2), c=span('2022-06-01',850,3);
  assert.equal(s(S.merge(a,b)),s(S.merge(b,a)));
  assert.equal(s(S.merge(S.merge(a,b),c)),s(S.merge(a,S.merge(b,c))));
  assert.equal(Object.keys(S.merge(a,b).paused).length,800);
});

test('set pauses and resumes a range, stamping only the days it changes',()=>{
  let v=S.set({},'2026-12-01','2026-12-03',true,1000);
  eq(v,{paused:{'2026-12-01':[1,1000],'2026-12-02':[1,1000],'2026-12-03':[1,1000]}});
  v=S.set(v,'2026-12-02','2026-12-04',true,900);                      // slow clock
  eq(v.paused['2026-12-02'],[1,1000],'unchanged day keeps its stamp');
  eq(v.paused['2026-12-04'],[1,900]);
  v=S.set(v,'2026-12-02','2026-12-02',false,900);
  eq(v.paused['2026-12-02'],[0,1001],'at least one past the previous stamp');
  const again=S.set(v,'2026-12-05','2026-12-06',false,2000);
  eq(again,v,'resuming days that were never paused changes nothing');
  assert.equal(S.isPaused(v,'2026-12-01'),true); assert.equal(S.isPaused(v,'2026-12-02'),false);
  assert.equal(S.isPaused(v,'2026-12-09'),false); assert.equal(S.isPaused(null,'2026-12-01'),false);
  assert.equal(S.isPaused({paused:{'2026-12-01':[1,'x']}},'2026-12-01'),false);
  // Refusals.
  for (const [f,t] of [['bad','2026-12-01'],['2026-12-01','2026-02-30'],['2026-12-05','2026-12-01'],['1970-01-01','1970-01-02']])
    assert.equal(S.set({},f,t,true,1),null,f+'..'+t);
  assert.ok(S.set({},'2026-01-01',add('2026-01-01',61),true,1),'62 days is the longest span');
  assert.equal(S.set({},'2026-01-01',add('2026-01-01',62),true,1),null);
  let full={};
  for (let i=0;i<366;i+=61) full=S.set(full,add('2025-01-01',i),add('2025-01-01',Math.min(i+60,365)),true,5) || full;
  assert.equal(Object.keys(full.paused).length,366);
  assert.equal(S.set(full,'2027-01-01','2027-01-01',true,5),null,'more than LIMIT paused days');
  assert.ok(S.set(full,'2025-01-01','2025-01-01',false,5),'resuming is always allowed');
  assert.equal(S.set({paused:{'2026-12-01':[0,2**51]}},'2026-12-01','2026-12-01',true,5),null,'stamp past 2^51');
});

test('ranges lists the paused runs in date order',()=>{
  let v=S.set({},'2026-12-30','2027-01-02',true,10);
  v=S.set(v,'2026-12-10','2026-12-11',true,10);
  v=S.set(v,'2026-12-31','2026-12-31',false,20);
  eq(S.ranges(v),[{from:'2026-12-10',to:'2026-12-11',days:2},{from:'2026-12-30',to:'2026-12-30',days:1},{from:'2027-01-01',to:'2027-01-02',days:2}]);
  eq(S.ranges({}),[]);
  eq(S.ranges(S.set({},'2028-02-28','2028-03-01',true,1)),[{from:'2028-02-28',to:'2028-03-01',days:3}],'leap day');
});

test('compute: an unfinished today never breaks it; paused days neither break nor count; done paused days count',()=>{
  const run=(doneDays,pausedDays,today,floor='2026-01-01')=>S.compute({today,floor,done:d=>doneDays.includes(d),paused:d=>pausedDays.includes(d)});
  assert.equal(run(['2026-12-14','2026-12-15'],[],'2026-12-16'),2,'today not done yet');
  assert.equal(run(['2026-12-14','2026-12-15','2026-12-16'],[],'2026-12-16'),3);
  assert.equal(run(['2026-12-12','2026-12-15'],['2026-12-13','2026-12-14'],'2026-12-16'),2,'bridged by a pause');
  assert.equal(run(['2026-12-12','2026-12-13','2026-12-15'],['2026-12-13','2026-12-14'],'2026-12-16'),3,'a done paused day counts');
  assert.equal(run(['2026-12-12','2026-12-15'],['2026-12-14'],'2026-12-16'),1,'an unpaused gap breaks it');
  assert.equal(run([],['2026-12-15'],'2026-12-16'),0);
  assert.equal(run(['2026-12-15','2026-12-16'],['2026-12-16'],'2026-12-16'),2);
  // floor: the earliest recorded day ends the count.
  assert.equal(run(['2026-12-13','2026-12-14','2026-12-15'],[],'2026-12-16','2026-12-14'),2);
  // Civil days across the DST change and a year boundary.
  const all=d=>true;
  assert.equal(S.compute({today:'2027-01-02',floor:'2026-10-30',done:all}),65);
  assert.equal(S.compute({today:'2026-03-10',floor:'2026-03-07',done:all}),4);
  // Bounded: at most STEPS days, even with no floor and an endless streak.
  let calls=0;
  assert.equal(S.compute({today:'2026-12-16',done:()=>{ calls++; return true; }}),20000);
  assert.ok(calls<=20001);
  // Never throws; bad input gives 0; a throwing callback ends the count there.
  for (const o of [null,{},{today:'bad',done:all},{today:'2026-12-16'},{today:'2026-12-16',done:5}]) assert.equal(S.compute(o),0);
  let n=0;
  // Call 1 asks whether today is done; calls 2 and 3 count today and yesterday; call 4 throws.
  assert.equal(S.compute({today:'2026-12-16',floor:'2026-01-01',done:()=>{ if (++n>3) throw new Error('x'); return true; }}),2);
  // Typical use: the paused callback reads a cleaned value through isPaused.
  const v=S.clean(S.set({},'2026-12-13','2026-12-14',true,5));
  assert.equal(S.compute({today:'2026-12-16',floor:'2026-01-01',done:d=>['2026-12-12','2026-12-15'].includes(d),paused:d=>S.isPaused(v,d)}),2);
});

test('journal.clean: one trimmed line of 1 to 280 characters with a whole-number stamp; anything else is no entry',()=>{
  assert.equal(J.MAX,280);
  eq(J.clean({text:'  A good day. ',t:5}),{text:'A good day.',t:5});
  eq(J.clean({text:'x'.repeat(280),t:1}),{text:'x'.repeat(280),t:1});
  eq(J.clean({text:'ok',t:5,extra:1}),{text:'ok',t:5});
  eq(J.clean({text:'trailing newline\n',t:5}),{text:'trailing newline',t:5});
  for (const v of [null,undefined,'text',[],{},{text:'',t:5},{text:'   ',t:5},{text:'x'.repeat(281),t:5},{text:'two\nlines',t:5},
    {text:'tab\there',t:5},{text:'sep\u2028x',t:5},{text:'c1\u0085',t:5},{text:'ok'},{text:'ok',t:0},{text:'ok',t:1.5},{text:'ok',t:'5'},
    {text:'ok',t:2**51+1},{text:5,t:5}])
    assert.equal(J.clean(v),null,JSON.stringify(v));
  const g={t:5}; Object.defineProperty(g,'text',{enumerable:true,get(){throw new Error('boom');}});
  assert.equal(J.clean(g),null);
});

test('Regression: merged streak pauses over 366 days can still be resumed while new pauses stay capped',()=>{
  const mk=(startYear)=>{
    let v={paused:{}}, t=10;
    for (let m=0;m<6;m++) {
      const from=new Date(Date.UTC(startYear,0,1+m*61)).toISOString().slice(0,10);
      const to=new Date(Date.UTC(startYear,0,61+m*61)).toISOString().slice(0,10);
      v=S.set(v,from,to,true,t+=10);
      assert.ok(v);
    }
    return v;
  };
  const a=mk(2024), b=mk(2026);
  const merged=S.merge(a,b);
  assert.equal(Object.values(merged.paused).filter(e=>e[0]===1).length,732);
  // Adding another pause is still refused past LIMIT.
  assert.equal(S.set(merged,'2027-05-01','2027-05-02',true,999),null);
  // Resuming any range succeeds even when the remaining paused count is still > 366.
  const resumed=S.set(merged,'2024-01-01','2024-03-01',false,999);
  assert.ok(resumed,'resuming works even above 366 total paused days');
  assert.equal(Object.values(resumed.paused).filter(e=>e[0]===1).length,671);
});
