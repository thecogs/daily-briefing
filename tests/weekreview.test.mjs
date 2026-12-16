// WeekReview.build: week ranges, completed, ahead, open loops, stats and habit summary. Pure model, no DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,setTimeout:()=>0,clearTimeout(){}};
vm.createContext(sandbox);
for (const f of ['state.js','weekreview.js']) vm.runInContext(readFileSync(new URL('../'+f,import.meta.url),'utf8'),sandbox);
const WR=sandbox.window.WeekReview;
const plain=v=>JSON.parse(JSON.stringify(v));
let n=0;
const id=()=>'d-20261216-r'+(n++);
// Rows are raw stored records; the model validates them through AppState.agenda.merge.
function src(...rows) {
  const out={};
  for (const r of rows) out[r.id||id()]={done:'',star:false,issue:'',t:10,...r,id:undefined};
  return JSON.parse(JSON.stringify(out));
}
const ids=list=>[...list].map(r=>r.title);
const DOW=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

test('exports build and the reason order',()=>{
  assert.equal(typeof WR.build,'function');
  assert.deepEqual(plain(WR.REASONS),['overdue','missed','starred','untagged']);
});

// Week of Mon 2026-12-14 .. Sun 2026-12-20, Monday start. For every weekday of today:
// review = previous week, except on Sunday (last day of the current week) when it is the current week.
const MON_TABLE=[
  ['2026-12-14','Mon','2026-12-07','2026-12-13','2026-12-14','2026-12-27',false],
  ['2026-12-15','Tue','2026-12-07','2026-12-13','2026-12-15','2026-12-27',false],
  ['2026-12-16','Wed','2026-12-07','2026-12-13','2026-12-16','2026-12-27',false],
  ['2026-12-17','Thu','2026-12-07','2026-12-13','2026-12-17','2026-12-27',false],
  ['2026-12-18','Fri','2026-12-07','2026-12-13','2026-12-18','2026-12-27',false],
  ['2026-12-19','Sat','2026-12-07','2026-12-13','2026-12-19','2026-12-27',false],
  ['2026-12-20','Sun','2026-12-14','2026-12-20','2026-12-21','2026-12-27',true],
];
for (const [today,dow,lf,lt,af,at,wrap] of MON_TABLE) {
  test(`week ranges, Monday start, today ${dow} ${today}`,()=>{
    const r=WR.build({},today);
    assert.equal(r.weekStart,1);
    assert.deepEqual(plain(r.current),{from:'2026-12-14',to:'2026-12-20'});
    assert.deepEqual(plain(r.next),{from:'2026-12-21',to:'2026-12-27'});
    assert.deepEqual(plain(r.last),{from:lf,to:lt});
    assert.deepEqual({from:r.ahead.from,to:r.ahead.to},{from:af,to:at});
    assert.equal(r.wrapUp,wrap);
    assert.equal(r.completed.days.length,7);
    assert.equal(r.completed.days[0].date,lf);
    assert.equal(r.ahead.days.length,Math.round((Date.parse(at)-Date.parse(af))/864e5)+1);
  });
}

test('every weekStart 0-6 gives a 7-day current week that contains today and starts on that weekday',()=>{
  for (let ws=0;ws<7;ws++) for (let d=0;d<14;d++) {
    const today=new Date(Date.UTC(2026,11,10+d)).toISOString().slice(0,10);
    const r=WR.build({},today,{weekStart:ws});
    assert.equal(new Date(r.current.from+'T00:00:00Z').getUTCDay(),ws);
    assert.ok(r.current.from<=today && today<=r.current.to);
    assert.equal((Date.parse(r.current.to)-Date.parse(r.current.from))/864e5,6);
    assert.equal((Date.parse(r.current.from)-Date.parse(r.last.from))/864e5,today===r.current.to?0:7);
  }
});

test('year ends, leap February and DST weeks stay whole days',()=>{
  const cases=[
    // today, weekStart, current.from, current.to
    ['2027-01-01',1,'2026-12-28','2027-01-03'],
    ['2026-12-31',0,'2026-12-27','2027-01-02'],
    ['2028-02-29',1,'2028-02-28','2028-03-05'],
    ['2028-03-01',0,'2028-02-27','2028-03-04'],
    ['2026-03-08',1,'2026-03-02','2026-03-08'],     // US DST starts Sunday 8 March 2026
    ['2026-11-01',0,'2026-11-01','2026-11-07'],     // US DST ends Sunday 1 November 2026
    ['2026-03-29',1,'2026-03-23','2026-03-29'],     // EU DST start
  ];
  for (const [today,ws,from,to] of cases) {
    const r=WR.build({},today,{weekStart:ws});
    assert.deepEqual(plain(r.current),{from,to},today);
    assert.deepEqual(plain(r.completed.days.map(d=>d.date)).length,7);
    const dates=r.ahead.days.map(d=>d.date);
    for (let i=1;i<dates.length;i++) assert.equal((Date.parse(dates[i])-Date.parse(dates[i-1]))/864e5,1);
  }
  // Year-end review on Sunday 2027-01-03 covers the week across the new year.
  const r=WR.build({},'2027-01-03');
  assert.deepEqual(plain(r.last),{from:'2026-12-28',to:'2027-01-03'});
});

test('invalid today or hostile options never throw',()=>{
  for (const t of [undefined,null,'','2026-02-30','tomorrow',20261216,{},'2026-12-16T00:00','9999-12-31']) assert.equal(WR.build({},t),null);
  for (const o of [null,7,'x',{weekStart:9},{weekStart:-1},{weekStart:'1'},{weekStart:1.5},{days:'x'},{days:[1]},{agenda:{}}])
    assert.ok(WR.build({},'2026-12-16',o));
  assert.equal(WR.build({},'2026-12-16',{weekStart:9}).weekStart,1);
  for (const s of [null,undefined,42,'x',[],{__proto__:{x:1}},{'d-20261216-x':null},{'d-20261216-x':{title:'<b>',day:'nope',t:1}},
    {'bad id':{title:'a',day:'2026-12-10',t:1,done:'',star:false,issue:''}}]) {
    const r=WR.build(s,'2026-12-16');
    assert.equal(r.completed.tasks,0); assert.equal(r.openLoops.length,0); assert.equal(r.stats.due,0);
  }
});

const T='2026-12-16';   // Wednesday: review 2026-12-07..13, ahead 2026-12-16..27

test('completed: tasks by done date, events that took place, boundary days included',()=>{
  const s=src(
    {title:'MonDone',day:'2026-12-01',done:'2026-12-07'},          // planned earlier, done on first day
    {title:'SunDone',day:'2026-12-13',done:'2026-12-13'},          // last day
    {title:'TooEarly',day:'2026-12-06',done:'2026-12-06'},
    {title:'TooLate',day:'2026-12-13',done:'2026-12-14'},
    {title:'Gig',day:'2026-12-10',kind:'event',time:'20:00'},
    {title:'Retreat',day:'2026-12-05',end:'2026-12-08',kind:'event'}, // starts before the week
    {title:'Trip',day:'2026-12-13',end:'2026-12-15',kind:'event'},    // runs past it
    {title:'Party',day:'2026-12-14',kind:'event'},
    {title:'Open',day:'2026-12-09'},
  );
  const r=WR.build(s,T);
  assert.equal(r.completed.tasks,2);
  assert.equal(r.completed.events,3);
  const by=Object.fromEntries(r.completed.days.map(d=>[d.date,d]));
  assert.deepEqual(ids(by['2026-12-07'].tasks),['MonDone']);
  assert.deepEqual(ids(by['2026-12-07'].events),['Retreat']);
  assert.equal(by['2026-12-07'].events[0].startsBefore,true);
  assert.deepEqual(ids(by['2026-12-13'].tasks),['SunDone']);
  assert.deepEqual(ids(by['2026-12-13'].events),['Trip']);
  assert.equal(by['2026-12-13'].events[0].endsAfter,true);
  assert.deepEqual(ids(by['2026-12-10'].events),['Gig']);
  assert.equal(by['2026-12-10'].count,1);
  assert.equal(by['2026-12-13'].count,2);
});

test('ahead: open tasks and events from today to the end of next week, all-day first then by time',()=>{
  const s=src(
    {title:'Late',day:'2026-12-17',kind:'event',time:'18:00'},
    {title:'Early',day:'2026-12-17',kind:'event',time:'07:00'},
    {title:'AllDay',day:'2026-12-17',kind:'event'},
    {title:'Task17',day:'2026-12-17'},
    {title:'Starred17',day:'2026-12-17',star:true},
    {title:'Spanning',day:'2026-12-12',end:'2026-12-18'},           // in progress: shows on today
    {title:'Edge',day:'2026-12-27'},
    {title:'Beyond',day:'2026-12-28'},
    {title:'DoneAhead',day:'2026-12-20',done:'2026-12-15'},
    {title:'Overdue',day:'2026-12-10'},
  );
  const r=WR.build(s,T);
  const by=Object.fromEntries(r.ahead.days.map(d=>[d.date,d]));
  assert.deepEqual(ids(by['2026-12-17'].events),['AllDay','Early','Late']);
  // A future task never holds a star, so a stored one does not lift it above its day's other tasks.
  assert.deepEqual(ids(by['2026-12-17'].tasks),['Task17','Starred17']);
  assert.equal(by['2026-12-17'].tasks[1].star,false);
  assert.deepEqual(ids(by[T].tasks),['Spanning']);
  assert.equal(by[T].tasks[0].startsBefore,true);
  assert.deepEqual(ids(by['2026-12-27'].tasks),['Edge']);
  assert.equal(r.ahead.tasks,4); assert.equal(r.ahead.events,3);
  const all=r.ahead.days.flatMap(d=>[...d.tasks,...d.events].map(x=>x.title));
  for (const t of ['Beyond','DoneAhead','Overdue']) assert.ok(!all.includes(t),t);
});

test('ahead on the wrap-up day starts tomorrow',()=>{
  const s=src({title:'Today',day:'2026-12-20'},{title:'Mon',day:'2026-12-21'});
  const r=WR.build(s,'2026-12-20');
  assert.equal(r.ahead.from,'2026-12-21');
  assert.deepEqual(ids(r.ahead.days[0].tasks),['Mon']);
  // A task planned for today and still open is a loop (due in the reviewed week), not ahead.
  assert.deepEqual(plain(r.openLoops.map(l=>[l.title,l.reason])),[['Today','missed']]);
});

test('open loops: one entry per task under its most important reason, others listed',()=>{
  const s=src(
    {title:'Old',day:'2026-12-01',tags:['calls']},                       // overdue 15 days
    {title:'Recent',day:'2026-12-08',end:'2026-12-14',star:true},          // overdue 2 days, missed and starred too
    {title:'Missed',day:'2026-12-12',end:'2026-12-20',tags:['study']},     // due last week, still running
    {title:'Star',day:'2026-12-16',star:true,tags:['calls']},              // starred, due today
    {title:'FutureStar',day:'2026-12-22',star:true,tags:['calls']},        // a future task holds no star
    {title:'Bare',day:'2026-12-18'},                                        // untagged (tags exist somewhere)
    {title:'Far',day:'2027-03-01'},                                         // beyond the ahead window: not untagged
    {title:'DoneOld',day:'2026-12-01',done:'2026-12-02'},
    {title:'Ev',day:'2026-12-01',kind:'event'},
  );
  const r=WR.build(s,T);
  assert.deepEqual(plain(r.openLoops.map(l=>[l.title,l.reason,l.reasons])),[
    ['Old','overdue',['overdue']],
    ['Recent','overdue',['overdue','missed','starred','untagged']],
    ['Missed','missed',['missed']],
    ['Star','starred',['starred']],
    ['Bare','untagged',['untagged']],
  ]);
  assert.equal(r.openLoops[0].daysOverdue,15);
  assert.equal(r.openLoops[1].daysOverdue,2);
  assert.equal(r.openLoops[2].daysOverdue,0);
  assert.deepEqual(plain(r.loopCounts),{overdue:2,missed:1,starred:1,untagged:1});
});

test('stars: only open tasks on or before today, after the three-star cap; rows still match edit()',()=>{
  const model=sandbox.window.AppState.agenda;
  const s=src(
    {id:'d-20261216-s1',title:'S1',day:'2026-12-16',star:true,starAt:11,t:11,tags:['calls']},
    {id:'d-20261216-s2',title:'S2',day:'2026-12-15',star:true,starAt:12,t:12,tags:['calls']},
    {id:'d-20261216-s3',title:'S3',day:'2026-12-16',star:true,starAt:13,t:13,tags:['calls']},
    {id:'d-20261216-s4',title:'S4',day:'2026-12-16',star:true,starAt:14,t:14,tags:['calls']},
    {id:'d-20261216-s5',title:'S5',day:'2026-12-16',star:true,starAt:15,t:15,tags:['calls']},
    {id:'d-20261216-fut',title:'Future',day:'2026-12-22',star:true,tags:['calls']},
    {id:'d-20261216-ev',title:'Gala',day:'2026-12-18',kind:'event',star:true},
    {id:'d-20261216-dn',title:'DoneStar',day:'2026-12-09',done:'2026-12-10',star:true},
  );
  const r=WR.build(s,T);
  // Three most recently starred keep it, the other two overflow, as in Focus and filter({star:true}).
  assert.deepEqual(plain(r.openLoops.filter(l=>l.reasons.includes('starred')).map(l=>l.title)).sort(),['S3','S4','S5']);
  const filtered=model.filter(s,{star:true},{today:T,time:'12:00'}).map(x=>x.title).sort();
  assert.deepEqual(plain(filtered),['S3','S4','S5']);
  const s1=r.openLoops.find(l=>l.title==='S1');
  assert.equal(s1,undefined,'S1 lost its star and has no other reason');
  assert.equal(r.loopCounts.starred,3);
  const s2=r.openLoops.find(l=>l.title==='S2');
  assert.equal(s2.star,false); assert.deepEqual(plain(s2.reasons),['overdue']);
  const aheadRows=r.ahead.days.flatMap(d=>[...d.tasks,...d.events]);
  const fut=aheadRows.find(x=>x.title==='Future'), ev=aheadRows.find(x=>x.title==='Gala');
  assert.equal(fut.star,false); assert.equal(fut.focusOverflow,true);
  assert.equal(ev.star,false); assert.equal(ev.focusOverflow,true);
  const done=r.completed.days.flatMap(d=>d.tasks).find(x=>x.title==='DoneStar');
  assert.equal(done.star,false);
  // Every overflow row is still accepted as `expected` and carries the stored star.
  const today=r.ahead.days[0].tasks;
  const over=today.find(x=>x.title==='S1');
  assert.equal(over.focusOverflow,true);
  for (const [row,patch] of [[over,{star:false}],[fut,{day:'2026-12-23'}],[ev,{title:'Gala night'}],[done,{done:''}]]) {
    const next=model.edit(s,row.id,patch,row,99);
    assert.ok(next,row.title);
  }
  const unstarred=model.edit(s,over.id,{star:false},over,99);
  assert.equal(unstarred[over.id].star,false);
});

test('edge rows: an end before the day, a future task completed early, the lowest accepted date',()=>{
  const s=src(
    {title:'BadEnd',day:'2026-12-10',end:'2026-12-08'},                 // a merge left end before day: one day
    {title:'Early',day:'2026-12-20',done:'2026-12-09'},                  // planned ahead, finished in the reviewed week
  );
  const r=WR.build(s,T);
  const bad=r.openLoops.find(l=>l.title==='BadEnd');
  assert.equal(bad.last,'2026-12-10'); assert.equal(bad.daysOverdue,6);
  assert.deepEqual(plain(bad.reasons),['overdue','missed']);
  assert.deepEqual(ids(r.completed.days.find(d=>d.date==='2026-12-09').tasks),['Early']);
  assert.equal(r.stats.completed,1);
  assert.equal(r.stats.due,1,'Early is not due in the reviewed week');
  const ahead=r.ahead.days.flatMap(d=>d.tasks).map(x=>x.title);
  assert.ok(!ahead.includes('Early'));
  // The earliest day whose weeks all stay four-digit years is Sunday 0000-01-09 (a wrap-up day).
  const low=WR.build({},'0000-01-09');
  assert.ok(low); assert.equal(low.wrapUp,true);
  assert.deepEqual(plain(low.last),{from:'0000-01-03',to:'0000-01-09'});
  assert.equal(WR.build({},'0000-01-08'),null);
});

test('no tags anywhere: untagged is not a reason',()=>{
  const r=WR.build(src({title:'A',day:'2026-12-18'},{title:'B',day:'2026-12-10'}),T);
  assert.deepEqual(plain(r.openLoops.map(l=>[l.title,l.reasons])),[['B',['overdue','missed']]]);
  assert.equal(r.loopCounts.untagged,0);
});

test('loops are copies a caller can hand back to edit() as expected',()=>{
  const s=src({id:'d-20261216-keep',title:'Keep',day:'2026-12-10',star:true,t:40});
  const loop=WR.build(s,T).openLoops[0];
  const model=sandbox.window.AppState.agenda;
  const next=model.edit(s,'d-20261216-keep',{done:T},loop,50);
  assert.ok(next); assert.equal(next['d-20261216-keep'].done,T);
  // build did not change the source
  assert.equal(s['d-20261216-keep'].done,'');
});

test('stats: denominator is tasks whose span overlaps the reviewed week; per-tag counts',()=>{
  const s=src(
    {title:'a',day:'2026-12-07',done:'2026-12-07',tags:['calls']},       // due, done in week
    {title:'b',day:'2026-12-10',done:'2026-12-15',tags:['calls','study']},// due, done late: not counted done
    {title:'c',day:'2026-12-05',end:'2026-12-08',done:'2026-12-08'},// due (span overlaps), done in week
    {title:'d',day:'2026-12-13'},                                         // due, open
    {title:'e',day:'2026-12-01',done:'2026-12-09'},                       // completed in week, but its span ended before it
    {title:'f',day:'2026-12-09',kind:'event'},                            // events are not tasks
    {title:'g',day:'2026-12-05',end:'2026-12-08',done:'2026-12-06'},     // done before the week began: not due in it
  );
  const st=WR.build(s,T).stats;
  assert.equal(st.due,4);
  assert.equal(st.doneOfDue,2);
  assert.equal(st.rate,0.5);
  assert.equal(st.completed,3);
  assert.equal(st.events,1);
  assert.equal(st.untagged,2);
  assert.deepEqual(plain(st.byTag),{calls:{due:2,done:1,completed:1},study:{due:1,done:0,completed:0}});
  assert.deepEqual(Object.keys(st.byTag),['calls','study']);
  assert.equal(WR.build({},T).stats.rate,null);
});

test('habits: summary only when days are passed, folded per day with a week total',()=>{
  assert.equal(WR.build({},T).habits,null);
  const days={'2026-12-07':{done:3,planned:4},'2026-12-08':{done:9,planned:4},'2026-12-09':{done:-1,planned:4},
    '2026-12-13':{done:2,planned:2},'2026-12-14':{done:5,planned:5},'__proto__':{done:1,planned:1}};
  const h=WR.build({},T,{days}).habits;
  assert.equal(h.days.length,7);
  assert.deepEqual(plain(h.days[0]),{date:'2026-12-07',done:3,planned:4});
  assert.deepEqual(plain(h.days[1]),{date:'2026-12-08',done:4,planned:4},'done is capped at planned');
  assert.deepEqual(plain(h.days[2]),{date:'2026-12-09',done:null,planned:null},'malformed day reads as missing');
  assert.deepEqual(plain(h.total),{done:9,planned:10,days:3,rate:0.9});
  const none=WR.build({},T,{days:{}}).habits;
  assert.deepEqual(plain(none.total),{done:0,planned:0,days:0,rate:null});
});

test('property: every completed and ahead entry sits in its range and appears once',()=>{
  let seed=7; const rnd=k=>{seed=(seed*1103515245+12345)%2147483648; return seed%k;};
  for (let round=0;round<30;round++) {
    const rows=[];
    for (let i=0;i<40;i++) {
      const day=new Date(Date.UTC(2026,11,1+rnd(40))).toISOString().slice(0,10);
      const len=rnd(4)===0?rnd(10):0;
      const end=len?new Date(Date.parse(day)+len*864e5).toISOString().slice(0,10):'';
      const ev=rnd(3)===0;
      const done=!ev&&rnd(2)?new Date(Date.UTC(2026,11,1+rnd(40))).toISOString().slice(0,10):'';
      rows.push({title:'x'+i,day,end,kind:ev?'event':'',done,star:!ev&&rnd(5)===0,tags:rnd(3)?[]:['t'+rnd(3)]});
    }
    const today=new Date(Date.UTC(2026,11,5+rnd(25))).toISOString().slice(0,10);
    const r=WR.build(src(...rows),today,{weekStart:rnd(7)});
    const seen=new Set();
    for (const d of r.completed.days) for (const x of [...d.tasks,...d.events]) {
      assert.ok(!seen.has(x.id)); seen.add(x.id);
      assert.ok(r.last.from<=d.date && d.date<=r.last.to);
    }
    const ahead=new Set();
    for (const d of r.ahead.days) for (const x of [...d.tasks,...d.events]) {
      assert.ok(!ahead.has(x.id)); ahead.add(x.id);
      assert.ok(x.day<=d.date && d.date<=x.last);
    }
    const loops=new Set(r.openLoops.map(l=>l.id));
    assert.equal(loops.size,r.openLoops.length);
    for (const l of r.openLoops) assert.equal(l.reason,l.reasons[0]);
  }
});
