// MonthGrid.build / months: week rows, single-day items, multi-day segments with lanes, overflow. Pure model.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,setTimeout:()=>0,clearTimeout(){}};
vm.createContext(sandbox);
for (const f of ['state.js','monthgrid.js']) vm.runInContext(readFileSync(new URL('../'+f,import.meta.url),'utf8'),sandbox);
const MG=sandbox.window.MonthGrid;
const plain=v=>JSON.parse(JSON.stringify(v));
let n=0;
function src(...rows) {
  const out={};
  for (const r of rows) out[r.id||'d-20261216-m'+(n++)]={done:'',star:false,issue:'',t:10,...r,id:undefined};
  return JSON.parse(JSON.stringify(out));
}
const titles=list=>[...list].map(r=>r.title);
const day=(g,d)=>g.weeks.flatMap(w=>[...w.days]).find(x=>x.date===d);
const segs=(g,title)=>plain(g.weeks.flatMap((w,wi)=>[...w.segments].filter(s=>s.title===title).map(s=>({week:wi,...s}))));

test('rows of 7 from the week start; 4, 5 and 6 rows',()=>{
  const cases=[
    // year, month, weekStart, rows, first cell, last cell
    [2026,2,0,4,'2026-02-01','2026-02-28'],   // Feb 2026 starts Sunday
    [2026,2,1,5,'2026-01-26','2026-03-01'],
    [2026,8,0,6,'2026-07-26','2026-09-05'],   // Aug 2026 starts Saturday, 31 days
    [2026,12,0,5,'2026-11-29','2027-01-02'],
    [2028,2,0,5,'2028-01-30','2028-03-04'],   // leap February
    [2027,2,1,4,'2027-02-01','2027-02-28'],   // Feb 2027 starts Monday
  ];
  for (const [y,m,ws,rows,first,last] of cases) {
    const g=MG.build({},y,m,{weekStart:ws});
    assert.equal(g.weeks.length,rows,`${y}-${m}`);
    assert.equal(g.weeks[0].days[0].date,first);
    assert.equal(g.weeks.at(-1).days[6].date,last);
    for (const w of g.weeks) {
      assert.equal(w.days.length,7);
      assert.equal(new Date(w.days[0].date+'T00:00:00Z').getUTCDay(),ws);
      for (let i=1;i<7;i++) assert.equal((Date.parse(w.days[i].date)-Date.parse(w.days[i-1].date))/864e5,1,'DST-safe consecutive days');
    }
    const inMonth=g.weeks.flatMap(w=>w.days).filter(d=>d.inMonth);
    assert.equal(inMonth.length,new Date(Date.UTC(y,m,0)).getUTCDate());
    assert.equal(g.first,inMonth[0].date); assert.equal(g.last,inMonth.at(-1).date);
  }
  assert.equal(MG.build({},2026,3).weekStart,0,'default Sunday');
});

test('single-day items: all-day first, then by time; events and tasks marked; done flagged; outside days empty',()=>{
  const s=src(
    {title:'Late',day:'2026-03-10',kind:'event',time:'19:00'},
    {title:'Early task',day:'2026-03-10',time:'08:00'},
    {title:'Early event',day:'2026-03-10',kind:'event',time:'08:00'},
    {title:'AllDay task',day:'2026-03-10'},
    {title:'AllDay event',day:'2026-03-10',kind:'event'},
    {title:'Done',day:'2026-03-10',done:'2026-03-09'},
    {title:'Prev month',day:'2026-02-28'},
    {title:'Next month',day:'2026-04-01'},
  );
  const g=MG.build(s,2026,3);
  const d=day(g,'2026-03-10');
  assert.deepEqual(titles(d.items),['AllDay event','AllDay task','Done','Early event','Early task','Late']);
  assert.deepEqual(plain(d.items.map(i=>[i.event,i.allDay,i.completed])),
    [[true,true,false],[false,true,false],[false,true,true],[true,false,false],[false,false,false],[true,false,false]]);
  assert.equal(d.shown,6); assert.equal(d.more,0);
  assert.equal(day(g,'2026-02-28'),undefined,'March 2026 starts on Sunday: no leading days');
  assert.equal(day(g,'2026-04-01').items.length,0);
  assert.equal(day(g,'2026-04-01').inMonth,false);
  // Leading days hold nothing either (April 2026 starts Wednesday).
  const a=MG.build(s,2026,4);
  assert.equal(day(a,'2026-03-31').inMonth,false);
  assert.equal(day(a,'2026-03-31').items.length,0);
  assert.deepEqual(titles(day(a,'2026-04-01').items),['Next month']);
  assert.equal(g.items,6);
});

test('multi-day spans: segments per week, clipped at month edges, with edge flags',()=>{
  const s=src(
    {title:'Trip',day:'2026-03-05',end:'2026-03-17',kind:'event'},  // Thu..Tue: 3 weeks (Sunday start)
    {title:'Winter',day:'2026-02-20',end:'2026-03-03'},              // from previous month
    {title:'Spring',day:'2026-03-30',end:'2026-04-02'},              // into next month
    {title:'Two',day:'2026-03-07',end:'2026-03-08',kind:'event'},    // Sat..Sun: crosses one week edge
  );
  const g=MG.build(s,2026,3);
  // March 2026 starts Sunday; rows: 1-7, 8-14, 15-21, 22-28, 29-Apr 4.
  assert.deepEqual(segs(g,'Trip').map(x=>[x.week,x.startCol,x.span,x.startsBefore,x.continuesAfter]),
    [[0,4,3,false,true],[1,0,7,true,true],[2,0,3,true,false]]);
  assert.deepEqual(segs(g,'Winter').map(x=>[x.week,x.startCol,x.span,x.startsBefore,x.continuesAfter]),
    [[0,0,3,true,false]]);
  assert.deepEqual(segs(g,'Spring').map(x=>[x.week,x.startCol,x.span,x.startsBefore,x.continuesAfter]),
    [[4,1,2,false,true]]);
  assert.deepEqual(segs(g,'Two').map(x=>[x.week,x.startCol,x.span,x.startsBefore,x.continuesAfter]),
    [[0,6,1,false,true],[1,0,1,true,false]]);
  const t=segs(g,'Trip')[0];
  assert.equal(t.event,true); assert.equal(t.first,'2026-03-05'); assert.equal(t.last,'2026-03-17');
  assert.equal(t.from,'2026-03-05'); assert.equal(t.to,'2026-03-07');
  // Multi-day items are not repeated as single-day items.
  for (const w of g.weeks) for (const d of w.days) assert.ok(!titles(d.items).some(x=>['Trip','Winter','Spring','Two'].includes(x)));
});

test('spans across years and a long span covering the whole month',()=>{
  const s=src({title:'Holidays',day:'2026-12-24',end:'2027-01-03',kind:'event'},{title:'Year',day:'2026-01-01',end:'2027-12-31'});
  const dec=MG.build(s,2026,12), jan=MG.build(s,2027,1);
  assert.deepEqual(segs(dec,'Holidays').map(x=>[x.from,x.to,x.continuesAfter]),[['2026-12-24','2026-12-26',true],['2026-12-27','2026-12-31',true]]);
  assert.deepEqual(segs(jan,'Holidays').map(x=>[x.from,x.to,x.startsBefore]),[['2027-01-01','2027-01-02',true],['2027-01-03','2027-01-03',true]]);
  // A span longer than 400 days is still shown (the month range is what is queried).
  const y=segs(dec,'Year');
  assert.equal(y.length,dec.weeks.length);
  assert.ok(y.every(x=>x.startsBefore));
  assert.equal(y.at(-1).continuesAfter,true);
});

test('lane packing: overlapping and nested spans, lowest free lane, deterministic',()=>{
  const s=src(
    {title:'A',day:'2026-03-02',end:'2026-03-06'},   // Mon..Fri, week 1-7 (cols 1..5)
    {title:'B',day:'2026-03-03',end:'2026-03-04'},   // nested in A
    {title:'C',day:'2026-03-05',end:'2026-03-07'},   // overlaps A, not B
    {title:'D',day:'2026-03-01',end:'2026-03-02'},   // starts first
    {title:'E',day:'2026-03-01',end:'2026-03-07'},   // same start as D, longer: placed first
  );
  const g=MG.build(s,2026,3);
  const lane=Object.fromEntries([...g.weeks[0].segments].map(x=>[x.title,x.lane]));
  assert.deepEqual(lane,{E:0,D:1,A:2,B:1,C:1});
  assert.equal(g.weeks[0].lanes,3);
  // Same input in another key order gives the same lanes.
  const keys=Object.keys(s).reverse(), r={}; for (const k of keys) r[k]=s[k];
  const lane2=Object.fromEntries([...MG.build(r,2026,3).weeks[0].segments].map(x=>[x.title,x.lane]));
  assert.deepEqual(lane2,lane);
});

test('property: random spans never share a lane and column; lanes equal the peak overlap',()=>{
  let seed=11; const rnd=k=>{seed=(seed*1103515245+12345)%2147483648; return seed%k;};
  for (let round=0;round<60;round++) {
    const rows=[];
    for (let i=0;i<30;i++) {
      const day=new Date(Date.UTC(2026,4,rnd(45)-5)).toISOString().slice(0,10);
      const end=new Date(Date.parse(day)+(1+rnd(12))*864e5).toISOString().slice(0,10);
      rows.push({title:'s'+i,day,end,kind:rnd(2)?'event':''});
    }
    const g=MG.build(src(...rows),2026,5,{weekStart:rnd(7)});
    for (const w of g.weeks) {
      const used=new Set(); const per=Array(7).fill(0);
      let max=0;
      for (const sg of w.segments) {
        assert.ok(sg.span>=1 && sg.startCol>=0 && sg.startCol+sg.span<=7);
        assert.equal(w.days[sg.startCol].date,sg.from);
        assert.equal(w.days[sg.startCol+sg.span-1].date,sg.to);
        for (let c=sg.startCol;c<sg.startCol+sg.span;c++) {
          const k=sg.lane+':'+c; assert.ok(!used.has(k),'overlap '+k); used.add(k);
          per[c]++; max=Math.max(max,per[c]);
        }
      }
      assert.equal(w.lanes,max);
      for (let c=0;c<7;c++) assert.equal(w.days[c].bars,per[c]);
    }
  }
});

test('maxPerDay: bars hide whole segments past the limit, more counts them on every day they cover',()=>{
  const s=src(
    {title:'L0',day:'2026-03-02',end:'2026-03-06'},
    {title:'L1',day:'2026-03-03',end:'2026-03-05'},
    {title:'L2',day:'2026-03-04',end:'2026-03-05'},
    {title:'x1',day:'2026-03-04'},{title:'x2',day:'2026-03-04',time:'09:00'},
    {title:'y1',day:'2026-03-01'},{title:'y2',day:'2026-03-01'},{title:'y3',day:'2026-03-01'},
  );
  const g=MG.build(s,2026,3,{maxPerDay:2});
  const w=g.weeks[0];
  assert.equal(w.lanes,3); assert.equal(w.visibleLanes,2);
  const hid=Object.fromEntries([...w.segments].map(x=>[x.title,x.hidden]));
  assert.deepEqual(hid,{L0:false,L1:false,L2:true});
  // Single items get what is left after the week's visible lanes, the same on every day of the row.
  const d4=day(g,'2026-03-04'), d1=day(g,'2026-03-01'), d5=day(g,'2026-03-05'), d6=day(g,'2026-03-06');
  assert.equal(d4.shown,0); assert.equal(d4.more,3);   // x1, x2 and hidden L2
  assert.equal(d5.more,1);                              // L2
  assert.equal(d6.more,0);
  assert.equal(d1.shown,0); assert.equal(d1.more,3);
  // A week without bars shows maxPerDay single items.
  const g2=MG.build(src({title:'a',day:'2026-03-11'},{title:'b',day:'2026-03-11'},{title:'c',day:'2026-03-11'}),2026,3,{maxPerDay:2});
  assert.equal(day(g2,'2026-03-11').shown,2); assert.equal(day(g2,'2026-03-11').more,1);
  // maxPerDay 0 shows counts only.
  const g3=MG.build(s,2026,3,{maxPerDay:0});
  assert.ok([...g3.weeks[0].segments].every(x=>x.hidden));
  assert.equal(day(g3,'2026-03-04').more,5);
  // No limit: nothing hidden.
  const g4=MG.build(s,2026,3);
  assert.ok([...g4.weeks[0].segments].every(x=>!x.hidden));
  assert.equal(day(g4,'2026-03-04').shown,2); assert.equal(day(g4,'2026-03-04').more,0);
});

test('today is marked only when in the grid',()=>{
  const g=MG.build({},2026,12,{today:'2026-12-16'});
  assert.deepEqual(plain(g.weeks.flatMap(w=>w.days).filter(d=>d.today).map(d=>d.date)),['2026-12-16']);
  assert.equal(g.hasToday,true);
  const out=MG.build({},2026,11,{today:'2026-12-16'});
  assert.equal(out.weeks.flatMap(w=>w.days).filter(d=>d.today).length,0);
  assert.equal(out.hasToday,false);
  // An outside day that is today is still marked (it is in the grid), but hasToday reads the month only.
  const lead=MG.build({},2027,1,{today:'2026-12-28'});
  assert.equal(lead.weeks[0].days.find(d=>d.date==='2026-12-28').today,true);
  assert.equal(lead.hasToday,false);
});

test('months(): consecutive months across a year end, bounded count',()=>{
  const list=MG.months({},2026,11,4);
  assert.deepEqual(plain(list.map(m=>[m.year,m.month])),[[2026,11],[2026,12],[2027,1],[2027,2]]);
  assert.equal(MG.months({},2026,1,500).length,MG.MAX_MONTHS);
  assert.equal(MG.MAX_MONTHS,24);
  for (const c of [0,-1,1.5,'3',null]) assert.equal(MG.months({},2026,1,c).length,0);
  assert.equal(MG.months({},2026,13,2).length,0);
});

test('hostile and empty input never throws',()=>{
  for (const [y,m] of [[2026,0],[2026,13],[2026,1.5],['2026',1],[null,null],[0,1],[10000,1],[NaN,1],[9999,12]]) {
    const g=MG.build({},y,m);
    if (y===9999) assert.ok(g===null || g.weeks.length>0);
    else assert.equal(g,null,`${y}-${m}`);
  }
  for (const o of [null,5,'x',{weekStart:7},{weekStart:-1},{maxPerDay:-1},{maxPerDay:'2'},{maxPerDay:1e9},{today:'nope'},{today:5}])
    assert.ok(MG.build({},2026,3,o));
  assert.equal(MG.build({},2026,3,{weekStart:9}).weekStart,0);
  for (const s of [null,undefined,42,'x',[],{'d-20261216-x':null},{'d-20261216-x':{title:'',day:'2026-03-02',t:1}},
    {'nope':{title:'a',day:'2026-03-02',t:1,done:'',star:false,issue:''}},
    {'d-20261216-y':{title:'<img>',day:'2026-03-02',end:'2026-03-01',t:1,done:'',star:false,issue:''}}]) {
    const g=MG.build(s,2026,3);
    assert.ok(g);
    assert.equal(g.weeks.flatMap(w=>[...w.segments]).length,0);
  }
  // A bad end (before day) reads as one day.
  const g=MG.build({'d-20261216-y':{title:'<img>',day:'2026-03-02',end:'2026-03-01',t:1,done:'',star:false,issue:''}},2026,3);
  assert.deepEqual(titles(day(g,'2026-03-02').items),['<img>']);
});

const AG=sandbox.window.AppState.agenda;

test('open Someday rows never become items or segments; their deadlines still show',()=>{
  const s=src(
    {id:'p-'+'a'.repeat(24),title:'Someday plain',day:AG.SOMEDAY},
    {id:'p-'+'b'.repeat(24),title:'Someday due',day:AG.SOMEDAY,deadline:'2026-03-10',deadlineAt:10},
    {title:'Real',day:'2026-03-10'},
  );
  assert.ok(AG.between(s,'2026-03-01','2026-03-31').every(r=>r.day!==AG.SOMEDAY),'between() leaves Someday out');
  const g=MG.build(s,2026,3);
  const all=plain(g.weeks.flatMap(w=>w.days.flatMap(d=>titles(d.items))));
  assert.deepEqual(all,['Real']);
  assert.equal(g.items,1);
  assert.equal(g.weeks.flatMap(w=>[...w.segments]).length,0);
  assert.deepEqual(titles(day(g,'2026-03-10').deadlines),['Someday due']);
  // December 9999 holds the sentinel day; the open Someday row is not there either.
  const z=MG.build(s,9999,12);
  if (z) assert.equal(z.weeks.flatMap(w=>w.days.flatMap(d=>d.items)).length,0);
});

test('deadlines: on their in-month day, by title then id; events, done and outside days excluded',()=>{
  const s=src(
    {id:'p-'+'2'.repeat(24),title:'Beta',day:'2026-03-02',deadline:'2026-03-12',deadlineAt:10},
    {id:'p-'+'1'.repeat(24),title:'Beta',day:'2026-03-20',deadline:'2026-03-12',deadlineAt:10},
    {title:'Alpha',day:'2026-02-10',deadline:'2026-03-12',deadlineAt:10},
    {title:'Done',day:'2026-03-02',deadline:'2026-03-12',deadlineAt:10,done:'2026-03-03',doneAt:10},
    {title:'Event',day:'2026-03-02',kind:'event',kindAt:10,deadline:'2026-03-12',deadlineAt:10},
    {title:'Before',day:'2026-03-02',deadline:'2026-02-28',deadlineAt:10},
    {title:'After',day:'2026-03-02',deadline:'2026-04-01',deadlineAt:10},
  );
  const g=MG.build(s,2026,3);
  const d=day(g,'2026-03-12');
  assert.deepEqual(plain(d.deadlines.map(r=>[r.title,r.id])),
    [['Alpha',d.deadlines[0].id],['Beta','p-'+'1'.repeat(24)],['Beta','p-'+'2'.repeat(24)]]);
  // Each deadline is an Item: the row copy plus the view flags.
  assert.equal(d.deadlines[0].event,false); assert.equal(d.deadlines[0].completed,false);
  assert.equal(d.deadlines[0].deadline,'2026-03-12');
  // Only that day holds them; April 1 is a trailing cell of March and stays empty.
  for (const w of g.weeks) for (const x of w.days) if (x.date!=='2026-03-12') assert.equal(x.deadlines.length,0,x.date);
  assert.equal(day(g,'2026-04-01').inMonth,false);
  assert.deepEqual(titles(day(MG.build(s,2026,4),'2026-04-01').deadlines),['After']);
  assert.deepEqual(titles(day(MG.build(s,2026,2),'2026-02-28').deadlines),['Before']);
});

test('deadlines take no lane and never count toward items, shown or more',()=>{
  const rows=[
    {title:'L0',day:'2026-03-02',end:'2026-03-06'},{title:'L1',day:'2026-03-03',end:'2026-03-05'},
    {title:'x1',day:'2026-03-04'},{title:'x2',day:'2026-03-04'},
  ];
  // Planned Someday, so the only difference between the two grids is the six deadlines on the 4th.
  const flagged=[...Array(6)].map((_,i)=>({title:'D'+i,day:AG.SOMEDAY,deadline:'2026-03-04',deadlineAt:10}));
  for (const max of [undefined,0,1,2,3]) {
    const a=MG.build(src(...rows),2026,3,{maxPerDay:max}), b=MG.build(src(...rows,...flagged),2026,3,{maxPerDay:max});
    const strip=g=>plain(g.weeks.map(w=>({lanes:w.lanes,visible:w.visibleLanes,segs:[...w.segments].map(x=>[x.title,x.lane,x.hidden]),
      days:w.days.map(x=>[x.date,x.bars,x.shown,x.more,titles(x.items)])})));
    assert.deepEqual(strip(b),strip(a),'maxPerDay '+max);
    assert.equal(day(b,'2026-03-04').deadlines.length,6);
    assert.equal(b.items,a.items);
  }
});

test('a deadline row is a copy that agenda.edit() accepts as expected',()=>{
  const id='p-'+'c'.repeat(24);
  const s=src({id,title:'Report',day:'2026-03-20',deadline:'2026-03-12',deadlineAt:10,star:true,starAt:10});
  const g=MG.build(s,2026,3);
  const row=day(g,'2026-03-12').deadlines[0];
  assert.equal(row.id,id);
  const next=AG.edit(s,id,{title:'Report v2'},row,50);
  assert.ok(next,'edit accepts the deadline row');
  assert.equal(next[id].title,'Report v2');
  row.title='mutated';
  assert.equal(s[id].title,'Report','the row is a copy');
  // The planned item and the deadline are separate copies of the same row.
  const item=day(g,'2026-03-20').items[0];
  assert.notEqual(item,row);
  assert.ok(AG.edit(s,id,{title:'x'},item,50));
});

test('deadlines survive hostile input and a missing deadlinesBetween',()=>{
  for (const dl of ['2026-02-30','x',5,null,'9999-12-31'])
    assert.ok(MG.build(src({title:'Bad',day:'2026-03-02',deadline:dl,deadlineAt:10}),2026,3)
      .weeks.every(w=>w.days.every(d=>d.deadlines.every(r=>r.deadline>='2026-03-01'&&r.deadline<='2026-03-31'))));
  const keep=AG.deadlinesBetween;
  try {
    delete AG.deadlinesBetween;
    const g=MG.build(src({title:'A',day:'2026-03-02',deadline:'2026-03-05',deadlineAt:10}),2026,3);
    assert.ok(g);
    assert.equal(day(g,'2026-03-05').deadlines.length,0);
  } finally { AG.deadlinesBetween=keep; }
});
