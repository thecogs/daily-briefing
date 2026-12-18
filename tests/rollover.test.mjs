// AppState.agenda.rollover / rolloverUndo / batch (architecture spec sections 6 and 8.1): the evening shutdown's
// "Move N to tomorrow" with one all-or-nothing save and one Undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,URL,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const model=sandbox.window.AppState.agenda;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const T='2026-12-16', N='2026-12-17', SD='9999-12-31';
const id=n=>'d-20261216-'+n;
let clock=100;
function add(src,n,fields){ const out=model.edit(src,id(n),{title:n,day:T,...fields},0,++clock); assert.ok(out,'add '+n); return out; }
const short=rows=>rows.map(r=>r.id.slice(11));

function sample(){
  let s={};
  s=add(s,'due',{});
  s=add(s,'late',{day:'2026-12-10'});
  s=add(s,'late-span',{day:'2026-12-08',end:'2026-12-12'});
  s=add(s,'ends-today',{day:'2026-12-14',end:T,time:'09:00'});
  s=add(s,'runs-on',{day:'2026-12-15',end:'2026-12-18'});
  s=add(s,'future',{day:'2026-12-20'});
  s=add(s,'party',{kind:'event'});
  s=add(s,'dream',{day:SD});
  s=add(s,'finished',{}); s=model.edit(s,id('finished'),{done:T},clock,++clock);
  // Four stars: one is capped (focusOverflow) in the view.
  for (const n of ['s1','s2','s3','s4']) { s=add(s,n,{}); s=model.edit(s,id(n),{star:true},clock,++clock); }
  return s;
}

test('rollover() moves overdue tasks and tasks ending today; never events, Someday, done or still-running spans',()=>{
  const s=sample();
  const edits=model.rollover(s,T);
  eq(short(edits).sort(),['due','ends-today','late','late-span','s1','s2','s3','s4']);
  for (const e of edits) {
    eq(e.patch,{day:N,end:'',star:false});
    assert.equal(e.expected.id,e.id);
  }
  assert.equal(edits.filter(e=>e.expected.focusOverflow).length,1,'the capped star is passed as the view shows it');
  eq(model.rollover(s,'bad'),[]); eq(model.rollover({},T),[]);
  eq(model.rollover(s,'9999-12-30'),[],'no tomorrow before the sentinel');
});

test('After a roll-over no row planned for tomorrow holds a star, including starred and focusOverflow rows',()=>{
  const s=sample();
  const starredBefore=Object.keys(s).filter(k=>s[k].star).length;
  assert.equal(starredBefore,4);
  const edits=model.rollover(s,T);
  const next=model.batch(s,edits,5000);
  assert.ok(next,'one batch save');
  const tomorrow=Object.keys(next).filter(k=>next[k].day===N);
  eq(tomorrow.map(k=>k.slice(11)).sort(),['due','ends-today','late','late-span','s1','s2','s3','s4']);
  for (const k of tomorrow) assert.equal(next[k].star,false,k);
  eq(model.focus(next,N).due.filter(r=>r.star),[],'and Focus shows none tomorrow');
  // A multi-day task ending today becomes a one-day task tomorrow; times stay.
  assert.equal(next[id('ends-today')].end,''); assert.equal(next[id('ends-today')].time,'09:00');
  assert.equal(next[id('runs-on')].day,'2026-12-15','still running: not moved');
  assert.equal(next[id('dream')].day,SD); assert.equal(next[id('party')].day,T);
  // Every moved row was stamped by the same batch.
  for (const k of tomorrow) assert.ok(next[k].dayAt>=5000);
});

test('rolloverUndo() reverses the whole move with one batch',()=>{
  const s=sample();
  const edits=model.rollover(s,T);
  const next=model.batch(s,edits,5000);
  const undo=model.rolloverUndo(edits,next);
  assert.equal(undo.length,edits.length);
  const back=model.batch(next,undo,6000);
  assert.ok(back);
  for (const k of Object.keys(s)) {
    if (s[k].removed) continue;
    assert.equal(back[k].day,s[k].day,k); assert.equal(back[k].end||'',s[k].end||'',k); assert.equal(back[k].star,s[k].star,k);
  }
  // It also takes the plain rows.
  eq(model.rolloverUndo(edits.map(e=>e.expected),next),undo);
  // A row changed elsewhere since: the whole Undo is refused (all or nothing).
  const changed=model.edit(next,id('due'),{title:'renamed elsewhere'},next[id('due')].t,7000);
  assert.equal(model.batch(changed,undo,8000),null);
  // A row removed since: refused too.
  const gone=model.edit(next,id('late'),{removed:true},next[id('late')].t,7000);
  assert.equal(model.batch(gone,model.rolloverUndo(edits,gone),8000),null);
  eq(model.rolloverUndo(null,next),[]);
});

test('batch() is all or nothing, bounded, and never throws',()=>{
  const s=sample();
  const edits=model.rollover(s,T);
  const stale=edits.slice(); stale[3]={...stale[3],expected:{...stale[3].expected,t:1}};
  assert.equal(model.batch(s,stale,5000),null,'one stale row refuses the batch');
  assert.equal(model.batch(s,[...edits,{id:'bad id',patch:{},expected:0}],5000),null);
  assert.equal(model.batch(s,[...edits,'x'],5000),null);
  assert.equal(model.batch(s,'x',5000),null);
  assert.equal(model.batch(s,Array.from({length:201},()=>edits[0]),5000),null,'at most 200');
  assert.equal(model.BATCH_MAX,200);
  eq(model.batch(s,[],5000),model.merge(s),'nothing to do: the merged map');
  // The same row twice: the second edit sees the first, so its stale expected refuses.
  assert.equal(model.batch(s,[edits[0],edits[0]],5000),null);
  // The input is not changed.
  const before=JSON.stringify(s); model.batch(s,edits,5000); assert.equal(JSON.stringify(s),before);
});

test('A repeating occurrence rolled over only moves its day; the series keeps its dates',()=>{
  const k=id('rep');
  let s=model.edit({},k,{title:'Water plants',day:'2026-12-14',rec:model.rule({unit:'week'},'2026-12-14',k)},0,100);
  const edits=model.rollover(s,T);
  eq(edits.map(e=>e.id),[k]);
  s=model.batch(s,edits,5000);
  assert.equal(s[k].day,N); assert.equal(s[k].rec.at,'2026-12-14');
  s=model.edit(s,k,{done:N},s[k].t,6000);
  const next=s[model.occId(model.seriesOf(k),1)];
  assert.equal(next.day,'2026-12-21','next Monday, not a week after the move');
});

test('Undo of a roll-over that closed nothing leaves recurring successors alone',()=>{
  const k=id('rep2');
  let s=model.edit({},k,{title:'Bins',day:'2026-12-15',rec:model.rule({unit:'day'},'2026-12-15',k)},0,100);
  const edits=model.rollover(s,T);
  const next=model.batch(s,edits,5000);
  assert.equal(Object.keys(next).length,1,'moving is not closing: no successor');
  const back=model.batch(next,model.rolloverUndo(edits,next),6000);
  assert.equal(back[k].day,'2026-12-15'); assert.equal(Object.keys(back).length,1);
});

test('Regression: overnight task (23:00-01:00) rolls over cleanly without breaking the shutdown batch',()=>{
  const k=id('ov'), other=id('ot');
  let s=model.edit({},k,{title:'Night deploy',day:'2026-12-15',end:T,time:'23:00',endTime:'01:00',star:true},0,100);
  s=model.edit(s,other,{title:'Normal task',day:T},0,101);
  const edits=model.rollover(s,T);
  assert.equal(edits.length,2);
  const next=model.batch(s,edits,5000);
  assert.ok(next,'batch succeeds with overnight task');
  assert.equal(next[k].day,N);
  assert.equal(next[k].end,'2026-12-18','overnight end shifts to day after tomorrow');
  assert.equal(next[k].star,false);
  assert.equal(next[other].day,N);
  const back=model.batch(next,model.rolloverUndo(edits,next),6000);
  assert.ok(back);
  assert.equal(back[k].day,'2026-12-15');
  assert.equal(back[k].end,T);
  assert.equal(back[k].star,true);
});

test('Regression: merge-produced row with endTime <= time and no end rolls over and undoes cleanly',()=>{
  const k=id('badov');
  // Only a merge can produce endTime <= time without an end date.
  const s=model.merge({[k]:{title:'Odd merged',day:T,done:'',star:false,issue:'',t:100,time:'23:00',timeAt:100,endTime:'01:00',endTimeAt:100}});
  const edits=model.rollover(s,T);
  const next=model.batch(s,edits,5000);
  assert.ok(next,'rollover accepts odd merged row');
  assert.equal(next[k].day,N);
  assert.equal(next[k].end,undefined,'does not invent an end that Undo cannot clear');
  const back=model.batch(next,model.rolloverUndo(edits,next),6000);
  assert.ok(back,'rolloverUndo succeeds for the whole batch');
  assert.equal(back[k].day,T);
});

test('Regression: merge-produced overnight task with end < day rolls over and undoes without blocking the batch',()=>{
  const k=id('ovbad'), other=id('norm');
  let base=model.edit({},k,{title:'Overnight',day:'2026-12-10',end:'2026-12-11',time:'23:00',endTime:'01:00'},0,100);
  base=model.edit(base,other,{title:'Normal',day:T},0,101);
  // Device 1 moves day to T (Dec 16); Device 2 sets end to Dec 12 -> merge produces day: Dec 16, end: Dec 12.
  const dev1=model.edit(base,k,{day:T},100,200);
  const dev2=model.edit(base,k,{end:'2026-12-12'},100,300);
  const merged=model.merge(dev1,dev2);
  assert.equal(merged[k].day,T);
  assert.equal(merged[k].end,'2026-12-12');
  const edits=model.rollover(merged,T);
  assert.equal(edits.length,2);
  const next=model.batch(merged,edits,5000);
  assert.ok(next,'batch succeeds for both tasks');
  assert.equal(next[k].day,N);
  assert.equal(next[other].day,N);
  const back=model.batch(next,model.rolloverUndo(edits,next),6000);
  assert.ok(back,'rolloverUndo succeeds for both tasks');
  assert.equal(back[k].day,T);
  assert.equal(back[other].day,T);
});

test('Regression: shutdown rollover stamps star: false so an earlier offline star never carries into tomorrow',()=>{
  const k=id('offstar');
  const base=model.edit({},k,{title:'Call Sam',day:T},0,100);
  // Device A stars the unstarred task offline at 300.
  const devA=model.edit(base,k,{star:true},100,300);
  // Device B rolls it over to tomorrow at 400 (locally star was already false).
  const edits=model.rollover(base,T);
  const devB=model.batch(base,edits,400);
  assert.equal(devB[k].starAt,400,'rollover explicitly stamps star: false');
  for (const merged of [model.merge(devA,devB),model.merge(devB,devA)]) {
    assert.equal(merged[k].day,N);
    assert.equal(merged[k].star,false,'tomorrow holds no star after merge');
    assert.equal(model.focus(merged,N).due[0].star,false);
  }
  // Even when another offline device stars the original day's task at a LATER clock (500 > 400),
  // the star remains bound to the day it was starred on and never appears in tomorrow's Focus.
  const devALate=model.edit(base,k,{star:true},100,500);
  for (const merged of [model.merge(devALate,devB),model.merge(devB,devALate)]) {
    assert.equal(merged[k].day,N);
    const tomorrowRow=model.focus(merged,N).due[0];
    assert.equal(tomorrowRow.star,false,'offline star from previous day never shows in tomorrow Focus');
    assert.equal(model.groups(merged,N).today[0].star,false,'desk also hides stale star');
    // Explicitly starring the task on tomorrow still works and shows on tomorrow.
    const restarred=model.edit(merged,k,{star:true},tomorrowRow,600);
    assert.equal(model.focus(restarred,N).due[0].star,true,'explicitly starring on tomorrow works');
  }
  // Old-release (acc9f52) offline star on yesterday's copy (lacks starDay) also never shows on tomorrow.
  const oldStar={[k]:{title:'Call Sam',day:T,done:'',star:true,starAt:500,issue:'',t:500}};
  for (const merged of [model.merge(oldStar,devB),model.merge(devB,oldStar)]) {
    assert.equal(merged[k].day,N);
    assert.equal(model.focus(merged,N).due[0].star,false,'old-release star from yesterday hidden on tomorrow Focus');
    assert.equal(model.groups(merged,N).today[0].star,false,'old-release star from yesterday hidden on tomorrow Desk');
  }
  // Old-release star made AFTER seeing the task on tomorrow (day === N) still shows on tomorrow.
  const oldTomorrowStar={[k]:{title:'Call Sam',day:N,dayAt:400,done:'',star:true,starAt:500,issue:'',t:500}};
  assert.equal(model.focus(model.merge(oldTomorrowStar,devB),N).due[0].star,true);
});

test('Regression: merge-produced end === day with endTime <= time does not block shutdown rollover or Undo',()=>{
  const k=id('eqend'), other=id('plain2');
  let base=model.edit({},k,{title:'Overnight shift',day:'2026-12-15'},0,100);
  base=model.edit(base,other,{title:'Normal task',day:T},0,100);
  // Device A moves day forward to T; Device B makes it overnight 23:00-01:00 ending on T -> merged end === day === T.
  const devA=model.edit(base,k,{day:T},100,200);
  const devB=model.edit(base,k,{time:'23:00',endTime:'01:00',end:T},100,250);
  const merged=model.merge(devA,devB);
  assert.equal(merged[k].day,T);
  assert.equal(merged[k].end,T);
  assert.equal(merged[k].time,'23:00');
  assert.equal(merged[k].endTime,'01:00');
  const edits=model.rollover(merged,T);
  assert.equal(edits.length,2);
  const next=model.batch(merged,edits,5000);
  assert.ok(next,'rollover batch succeeds despite merge-produced end === day overnight time');
  assert.equal(next[k].day,N);
  assert.equal(next[other].day,N);
  const back=model.batch(next,model.rolloverUndo(edits,next),6000);
  assert.ok(back,'rolloverUndo succeeds cleanly');
  assert.equal(back[k].day,T);
});
