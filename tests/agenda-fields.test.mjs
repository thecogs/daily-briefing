// AppState.agenda planner fields (kind, time, endTime, end, tags) and the focus/between selectors.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const model=sandbox.window.AppState.agenda;
// Results come from another realm: compare as plain JSON.
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const id=n=>'d-20261216-'+n;
const add=(src,n,fields,now=100)=>model.edit(src,id(n),{title:n,day:'2026-12-16',...fields},0,now);
const T='2026-12-16';

test('A row from an earlier release keeps exactly its old shape',()=>{
  const old={[id('a')]:{title:'Old',day:T,done:'',star:false,issue:'',t:5},
    [id('b')]:{title:'Older',day:T,done:T,star:true,issue:T,t:9,titleAt:3,period:'evening',periodAt:4}};
  eq(model.merge(old),{[id('a')]:{title:'Old',day:T,done:'',star:false,issue:'',t:5},
    [id('b')]:{title:'Older',day:T,done:T,star:true,issue:T,t:9,titleAt:3,doneAt:9,starAt:9,period:'evening',periodAt:4}});
  // An edit that does not touch the planner fields adds none of them.
  const next=model.edit(old,id('a'),{title:'Renamed'},5,20);
  eq(Object.keys(next[id('a')]).sort(),['day','done','issue','star','t','title','titleAt']);
});

test('valid() keeps well-formed planner fields with a clock and drops malformed ones alone',()=>{
  const row={title:'Gym',day:T,done:'',star:false,issue:'',t:50,kind:'event',time:'07:30',endTime:'08:15',end:'2026-12-17',tags:['errands','training']};
  const v=model.merge({[id('g')]:row})[id('g')];
  assert.equal(v.kind,'event'); assert.equal(v.kindAt,50);
  assert.equal(v.time,'07:30'); assert.equal(v.endTime,'08:15'); assert.equal(v.end,'2026-12-17');
  eq(v.tags,['errands','training']); assert.equal(v.tagsAt,50);
  for (const bad of [{kind:'meeting'},{time:'24:00'},{time:'7:30'},{endTime:'08:60'},{end:'2026-02-30'},
    {tags:['b','a']},{tags:['a','a']},{tags:['Calls']},{tags:['-x']},{tags:'calls'},{tags:Array.from({length:9},(_,i)=>'t'+i)},{tags:['x'.repeat(25)]}]) {
    const k=Object.keys(bad)[0];
    const r=model.merge({[id('g')]:{...row,...bad}})[id('g')];
    assert.equal(r.title,'Gym','row survives '+JSON.stringify(bad));
    assert.equal(k in r,false,'drops '+JSON.stringify(bad));
    assert.equal(k+'At' in r,false);
  }
  // A clock later than the row, or zero, falls back to the row's t.
  assert.equal(model.merge({[id('g')]:{...row,kindAt:99}})[id('g')].kindAt,50);
  // Defaults with no clock are omitted.
  const d=model.merge({[id('g')]:{...row,kind:'',time:'',endTime:'',end:'',tags:[]}})[id('g')];
  for (const k of ['kind','time','endTime','end','tags']) assert.equal(k in d,false);
});

test('edit() sets, clears and stamps planner fields; tags are sorted and deduplicated',()=>{
  let s=add({}, 'e', {kind:'event',time:'09:00',endTime:'10:00',tags:['study','calls','study']});
  const r=s[id('e')];
  eq(r.tags,['calls','study']);
  assert.equal(r.kindAt,100); assert.equal(r.timeAt,100);
  s=model.edit(s,id('e'),{tags:[]},100,150);
  eq(s[id('e')].tags,[]); assert.equal(s[id('e')].tagsAt,150);
  assert.equal(s[id('e')].kindAt,100,'untouched fields keep their clock');
  s=model.edit(s,id('e'),{time:'09:00'},150,160);
  assert.equal(s[id('e')].timeAt,100,'an unchanged value keeps its clock');
  s=model.edit(s,id('e'),{endTime:'',time:''},160,170);
  assert.equal(s[id('e')].time,''); assert.equal(s[id('e')].timeAt,170);
});

test('edit() refuses invalid planner patches',()=>{
  const base=add({}, 'x', {});
  const task=base[id('x')].t;
  const refuse=(patch,src=base,t=task)=>assert.equal(model.edit(src,id('x'),patch,t,200),null,JSON.stringify(patch));
  refuse({kind:'meeting'}); refuse({kind:null}); refuse({time:'25:00'}); refuse({time:930});
  refuse({endTime:'10:00'});                                   // endTime without time
  refuse({time:'10:00',endTime:'09:00'});                      // ends before it starts on one day
  refuse({time:'10:00',endTime:'10:00'});
  refuse({end:'2026-12-15'});                                  // last day before first
  refuse({end:'tomorrow'});
  refuse({tags:['ok','Bad']}); refuse({tags:'calls'}); refuse({tags:Array.from({length:9},(_,i)=>'t'+i)});
  const ev=add({}, 'x', {kind:'event'});
  refuse({done:T},ev,ev[id('x')].t);                           // events are not completed
  const done=model.edit(base,id('x'),{done:T},task,150);
  refuse({kind:'event'},done,150);
  // Over midnight is fine on a multi-day item.
  assert.ok(model.edit(base,id('x'),{time:'22:00',endTime:'02:00',end:'2026-12-17'},task,200));
});

test('Rules between fields only block the fields a patch touches',()=>{
  // Two devices: one adds an end time, the other clears the start time. The merge combines them.
  const base=add({}, 'm', {time:'09:00'});
  const a=model.edit(base,id('m'),{endTime:'10:00'},100,110);
  const b=model.edit(base,id('m'),{time:''},100,120);
  const both=model.merge(a,b);
  assert.equal(both[id('m')].endTime,'10:00'); assert.equal(both[id('m')].time,'');
  assert.ok(model.edit(both,id('m'),{title:'Still editable'},120,130),'an unrelated edit still works');
  assert.ok(model.edit(both,id('m'),{done:T},120,130),'completion still works');
  // A whole-form save that leaves time as it is does not trip the rule; changing time must resolve it.
  assert.ok(model.edit(both,id('m'),{time:''},120,130),'an unchanged field is not a change');
  assert.equal(model.edit(both,id('m'),{time:'11:00'},120,130),null,'a patch changing the conflict must resolve it');
  assert.ok(model.edit(both,id('m'),{time:'',endTime:''},120,130));
});

test('Moving a multi-day item keeps its length unless end is given',()=>{
  const s=add({}, 'trip', {kind:'event',end:'2026-12-18'});
  const moved=model.edit(s,id('trip'),{day:'2026-12-30'},100,110)[id('trip')];
  assert.equal(moved.day,'2026-12-30'); assert.equal(moved.end,'2027-01-01'); assert.equal(moved.endAt,110);
  const set=model.edit(s,id('trip'),{day:'2026-12-20',end:'2026-12-20'},100,110)[id('trip')];
  assert.equal(set.end,'2026-12-20');
  assert.equal(model.edit(s,id('trip'),{day:'2026-12-20',end:'2026-12-19'},100,110),null);
});

test('Merge laws hold for the planner fields',()=>{
  const k=id('law');
  const base=add({}, 'law', {});
  const states=[base,
    model.edit(base,k,{kind:'event',time:'09:00'},100,110),
    model.edit(base,k,{tags:['calls']},100,120),
    model.edit(base,k,{tags:['errands','study']},100,120),       // same clock, different value
    model.edit(base,k,{end:'2026-12-20',time:'08:00'},100,130),
    model.edit(base,k,{removed:true},100,140),
    model.edit(model.edit(base,k,{tags:['calls']},100,120),k,{tags:[]},120,150)];
  for (const a of states) {
    eq(model.merge(a,a),model.merge(a));
    eq(model.merge(model.merge(a)),model.merge(a));
    for (const b of states) {
      eq(model.merge(a,b),model.merge(b,a));
      for (const c of states) eq(model.merge(a,model.merge(b,c)),model.merge(model.merge(a,b),c));
    }
  }
  const m=model.merge(states[1],states[2])[k];
  assert.equal(m.kind,'event'); eq(m.tags,['calls']);
  eq(model.merge(states[2],states[6])[k].tags,[],'a later clear wins');
});

test('A stale client that drops unknown fields cannot erase them',()=>{
  const k=id('stale');
  const s=add({}, 'stale', {kind:'event',time:'18:00',end:'2026-12-17',tags:['family']});
  // What an earlier release's valid() keeps of the row, then edits and writes back.
  const strip=row=>{const r={...row}; for (const f of ['kind','time','endTime','end','tags']) {delete r[f]; delete r[f+'At'];} return r;};
  const stale={[k]:{...strip(s[k]),title:'Renamed on old tab',titleAt:200,t:200}};
  const merged=model.merge(s,stale)[k];
  assert.equal(merged.title,'Renamed on old tab');
  assert.equal(merged.kind,'event'); assert.equal(merged.time,'18:00'); assert.equal(merged.end,'2026-12-17');
  eq(merged.tags,['family']);
  eq(model.merge(stale,s),model.merge(s,stale));
});

test('focus() splits events, due, overdue and done for one day',()=>{
  let s={};
  s=add(s,'standup',{kind:'event',time:'09:30',endTime:'09:45'});
  s=add(s,'holiday',{kind:'event'});                                         // all-day today
  s=add(s,'conf',{kind:'event',day:'2026-12-14',end:'2026-12-17',time:'08:00'}); // continuing
  s=add(s,'early',{kind:'event',time:'07:00'});
  s=add(s,'past-ev',{kind:'event',day:'2026-12-10'});                        // never overdue
  s=add(s,'future-ev',{kind:'event',day:'2026-12-17'});
  s=add(s,'call',{time:'14:00'});
  s=add(s,'pay',{star:true});
  s=add(s,'late',{day:'2026-12-12'});
  s=add(s,'later',{day:'2026-12-15'});
  s=add(s,'window',{day:'2026-12-14',end:'2026-12-18'});                    // due through the 18th
  s=add(s,'missed-window',{day:'2026-12-10',end:'2026-12-15'});
  s=add(s,'tomorrow',{day:'2026-12-17'});
  s=add(s,'finished',{});
  s=model.edit(s,id('finished'),{done:T},100,300);
  s=add(s,'old-done',{day:'2026-12-01'});
  s=model.edit(s,id('old-done'),{done:'2026-12-02'},100,300);
  s=add(s,'gone',{});
  s=model.edit(s,id('gone'),{removed:true},100,300);
  const f=model.focus(s,T), names=l=>l.map(r=>r.title);
  eq(names(f.events),['conf','holiday','early','standup']);
  eq(f.events.map(r=>[r.allDay,r.continues]),[[true,true],[true,false],[false,false],[false,false]]);
  eq(names(f.due),['pay','call','window']);              // timed before untimed
  eq(names(f.overdue),['late','missed-window','later']);
  eq(names(f.done),['finished']);
  assert.equal(f.due.find(r=>r.title==='window').last,'2026-12-18');
  // A row from focus() works as `expected` for edit().
  const pay=f.due[0];
  assert.ok(model.edit(s,pay.id,{done:T},pay,400));
  eq(f.deadlines,[]);
  eq(model.focus(s,'not-a-date'),{events:[],due:[],overdue:[],done:[],deadlines:[]});
  eq(model.focus({},T),{events:[],due:[],overdue:[],done:[],deadlines:[]});
});

test('focus() uses the Eastern day the caller passes, not the UTC one',()=>{
  const s=add({}, 'late-night', {day:'2026-12-16'});
  // 11:30 pm Eastern on the 16th is already the 17th in UTC.
  const today=model.eastern('2026-12-17T04:30:00Z');
  assert.equal(today,'2026-12-16');
  assert.equal(model.focus(s,today).due.length,1);
  assert.equal(model.focus(s,model.eastern('2026-12-17T05:30:00Z')).overdue.length,1);
});

test('A merged span whose end is before its day counts as one day',()=>{
  const k=id('odd');
  const s={[k]:{title:'odd',day:T,done:'',star:false,issue:'',t:10,kind:'event',end:'2026-12-10',endAt:10,kindAt:10}};
  eq(model.span(model.merge(s)[k]),{first:T,last:T});
  assert.equal(model.focus(s,T).events.length,1);
  assert.equal(model.focus(s,'2026-12-12').events.length,0);
});

test('between() returns items overlapping a range, sorted by day then time',()=>{
  let s={};
  s=add(s,'before',{day:'2026-11-30'});
  s=add(s,'spans-in',{kind:'event',day:'2026-11-28',end:'2026-12-02'});
  s=add(s,'first',{day:'2026-12-01',time:'10:00'});
  s=add(s,'first-allday',{kind:'event',day:'2026-12-01'});
  s=add(s,'last',{day:'2026-12-31'});
  s=add(s,'after',{day:'2027-01-01'});
  s=add(s,'done-in',{day:'2026-12-05'});
  s=model.edit(s,id('done-in'),{done:'2026-12-05'},100,200);
  s=add(s,'removed',{day:'2026-12-05'});
  s=model.edit(s,id('removed'),{removed:true},100,200);
  eq(model.between(s,'2026-12-01','2026-12-31').map(r=>r.title),['spans-in','first-allday','first','done-in','last']);
  eq(model.between(s,'2026-12-31','2026-12-01'),[]);
  eq(model.between(s,'2026-12-01','bad'),[]);
  eq(model.between(s,'2026-01-01','2027-12-31'),[],'over 400 days');
  eq(model.between(s,'2026-11-29','2026-11-29').map(r=>r.title),['spans-in']);
});

test('groups() is unchanged by the new selectors',()=>{
  let s=add({}, 'a', {});
  s=add(s,'b',{day:'2026-12-17'});
  const g=model.groups(s,T);
  eq(g.today.map(r=>r.title),['a']); eq(g.later.map(r=>r.title),['b']); eq(g.someday,[]);
  assert.equal('last' in g.today[0],false);
});

// ---- review fixes (PR #7)

// One device stars a task while another turns it into an event; the merge keeps both.
function starredEvent(n,at=200) {
  const k=id(n);
  const base=add({},n,{},100);
  const a=model.edit(base,k,{star:true},100,at);
  const b=model.edit(base,k,{kind:'event'},100,at+10);
  const m=model.merge(a,b);
  assert.equal(m[k].kind,'event'); assert.equal(m[k].star,true);
  return m;
}

test('A merged event that is still starred never takes a focus slot',()=>{
  // The event's star is the newest, so a starAt-only cap would push a real star out.
  let s={};
  for (const n of ['a','b','c']) { s=add(s,n,{},100); s=model.edit(s,id(n),{star:true},100,150); }
  s=model.merge(s,starredEvent('ev',1000));
  const g=model.groups(s,T);
  eq(g.today.filter(r=>r.star).map(r=>r.title).sort(),['a','b','c'],'all three real stars kept');
  const ev=g.today.find(r=>r.title==='ev');
  assert.equal(ev.star,false);
  // The event row from groups() is still usable as `expected`.
  assert.ok(model.edit(s,ev.id,{title:'renamed'},ev,500));
  assert.equal(model.focus(s,T).due.filter(r=>r.star).length,3);
});

test('edit() never stars an event, and saving an event clears a stray star',()=>{
  let s=add({},'party',{kind:'event'});
  assert.equal(model.edit(s,id('party'),{star:true},100,200),null,'starring an event is refused');
  assert.equal(add({},'x',{kind:'event',star:true}),null,'a new starred event is refused');
  s=add({},'job',{});
  s=model.edit(s,id('job'),{star:true},100,200);
  const next=model.edit(s,id('job'),{kind:'event'},200,300);
  assert.equal(next[id('job')].star,false,'becoming an event clears the star');
  const m=starredEvent('ev2'), k=id('ev2');
  const healed=model.edit(m,k,{title:'ev2',kind:'event'},m[k].t,500);
  assert.equal(healed[k].star,false,'saving the event form heals the merged star');
});

test('focus() applies the same three-star cap as groups()',()=>{
  let s={};
  for (const [n,at] of [['w',200],['x',210],['y',220],['z',230]]) { s=add(s,n,{}); s=model.edit(s,id(n),{star:true},100,at); }
  const f=model.focus(s,T), g=model.groups(s,T);
  eq(f.due.filter(r=>r.star).map(r=>r.title).sort(),g.today.filter(r=>r.star).map(r=>r.title).sort());
  assert.equal(f.due.filter(r=>r.star).length,3);
  const w=f.due.find(r=>r.title==='w');
  assert.equal(w.focusOverflow,true);
  assert.ok(model.edit(s,w.id,{done:T,star:false},w,500),'an overflow row works as expected');
  // Overdue starred tasks share the cap too.
  s=add(s,'old',{day:'2026-12-10'}); s=model.edit(s,id('old'),{star:true},100,240);
  const f2=model.focus(s,T), g2=model.groups(s,T);
  eq([...f2.due,...f2.overdue].filter(r=>r.star).map(r=>r.title).sort(),g2.today.filter(r=>r.star).map(r=>r.title).sort());
});

test('Cross-field rules apply only to fields a whole-form save actually changes',()=>{
  // (a) An event an old client marked done can still be edited; saving it clears the stray done.
  const k=id('ev');
  const bad={[k]:{title:'ev',day:T,done:T,star:false,issue:'',t:10,kind:'event',kindAt:10,doneAt:10}};
  const form={title:'ev renamed',kind:'event',day:T,end:'',time:'',endTime:'',star:false};
  const next=model.edit(bad,k,form,10,100);
  assert.ok(next,'the Focus form save is accepted');
  assert.equal(next[k].done,''); assert.equal(next[k].title,'ev renamed');
  // A form that really sets done on an event is still refused.
  assert.equal(model.edit(model.merge({[k]:{...bad[k],done:'',doneAt:5}}),k,{done:T},10,100),null);
  // (b) A merged row with end before day, or endTime not after time, still takes a desk rename.
  const r=id('odd');
  const odd={[r]:{title:'odd',day:T,done:'',star:false,issue:'',t:10,end:'2026-12-10',endAt:10,time:'10:00',timeAt:10,endTime:'09:00',endTimeAt:10}};
  const renamed=model.edit(odd,r,{title:'renamed',day:T,period:''},10,100);
  assert.ok(renamed,'desk rename accepted'); assert.equal(renamed[r].title,'renamed');
  // Changing one of the fields involved still enforces the rule.
  assert.equal(model.edit(odd,r,{endTime:'09:30'},10,100),null);
  // Moving it treats the bad end as a one-day span (as span() does) and clears it.
  const moved=model.edit(odd,r,{day:'2026-12-17'},10,100);
  assert.ok(moved,'move accepted'); assert.equal(moved[r].end,'');
  // A new row is checked in full.
  assert.equal(add({},'new',{end:'2026-12-10'}),null);
  assert.equal(add({},'new2',{time:'10:00',endTime:'09:00'}),null);
});

test('Timed tasks come first in time order, then untimed, without locale collation',()=>{
  let s={};
  s=add(s,'none',{}); s=add(s,'late',{time:'21:00'}); s=add(s,'early',{time:'08:05'}); s=add(s,'noon',{time:'12:00'});
  eq(model.focus(s,T).due.map(r=>r.title),['early','noon','late','none']);
});

// ---- planner release 2: note, deadline, skip, rec, steps (architecture spec section 1)

test('New optional fields: omitted at their default without a clock, kept with one, malformed ones dropped alone',()=>{
  const k=id('n2'), rec={s:'0123456789abcdef',n:0,at:T,unit:'day',every:1};
  const row={title:'New',day:T,done:'',star:false,issue:'',t:60};
  const d=model.merge({[k]:{...row,note:'',deadline:'',skip:false,rec:null}})[k];
  for (const f of ['note','deadline','skip','rec','steps']) assert.equal(f in d,false,f);
  const kept=model.merge({[k]:{...row,note:'',noteAt:30,deadline:'',deadlineAt:31,skip:false,skipAt:32,rec:null,recAt:33}})[k];
  eq([kept.note,kept.noteAt,kept.deadline,kept.deadlineAt,kept.skip,kept.skipAt,kept.rec,kept.recAt],['',30,'',31,false,32,null,33]);
  const full=model.merge({[k]:{...row,done:T,note:'n',deadline:'2026-12-20',skip:true,rec,steps:{s00000001:{text:'a',order:0,t:60}}}})[k];
  eq([full.noteAt,full.deadlineAt,full.skipAt,full.recAt],[60,60,60,60],'a non-default value always carries a clock');
  for (const bad of [{note:5},{note:'a\u0001'},{deadline:'9999-12-31'},{deadline:'x'},{skip:'yes'},{skip:1},{rec:{...rec,every:0}},{rec:'daily'}]) {
    const f=Object.keys(bad)[0], r=model.merge({[k]:{...row,...bad,[f+'At']:50}})[k];
    assert.equal(r.title,'New'); assert.equal(f in r,false,JSON.stringify(bad)); assert.equal(f+'At' in r,false);
  }
});

test('A stale client that drops the new fields cannot erase them',()=>{
  const k=id('stale2');
  let s=add({},'stale2',{note:'Keep me',deadline:'2026-12-20',rec:model.rule({unit:'week'},T,k),steps:{s00000001:{text:'Step'}}});
  s=model.edit(s,k,{done:T,skip:true},s[k].t,300);
  const strip=r=>{ const o={...r}; for (const f of ['note','deadline','skip','rec','steps','kind','time','endTime','end','tags']) { delete o[f]; delete o[f+'At']; } return o; };
  const stale={[k]:{...strip(s[k]),title:'Renamed on old tab',titleAt:400,t:400}};
  const m=model.merge(s,stale);
  eq(model.merge(stale,s),m);
  assert.equal(m[k].title,'Renamed on old tab');
  assert.equal(m[k].note,'Keep me'); assert.equal(m[k].deadline,'2026-12-20'); assert.equal(m[k].skip,true);
  eq(m[k].rec,s[k].rec); eq(m[k].steps,s[k].steps);
});

test('New rules between fields apply only where the patch touches them',()=>{
  const k=id('rules2'), base=add({},'rules2',{});
  const t0=base[k].t;
  // A merge left a deadline and a checklist on an event: unrelated edits still work, changing them does not.
  const a=model.edit(base,k,{deadline:'2026-12-20',steps:{s00000001:{text:'x'}}},t0,200);
  const b=model.edit(base,k,{kind:'event'},t0,210);
  const m=model.merge(a,b);
  assert.equal(m[k].kind,'event'); assert.equal(m[k].deadline,'2026-12-20');
  assert.ok(model.edit(m,k,{title:'renamed'},m[k].t,300));
  assert.ok(model.edit(m,k,{deadline:'2026-12-20',kind:'event',title:'form save'},m[k].t,300),'an unchanged value is not a change');
  assert.equal(model.edit(m,k,{deadline:'2026-12-21'},m[k].t,300),null);
  assert.ok(model.edit(m,k,{deadline:''},m[k].t,300),'clearing resolves it');
  assert.equal(model.edit(m,k,{steps:{s00000001:{on:true}}},m[k].t,300),null);
  // skip needs done; a new row is checked in full.
  assert.equal(model.edit({},id('sk'),{title:'sk',day:T,skip:true},0,1),null);
  assert.ok(model.edit({},id('sk'),{title:'sk',day:T,skip:true,done:T},0,1));
});
