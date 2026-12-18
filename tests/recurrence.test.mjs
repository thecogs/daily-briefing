// AppState.agenda recurring tasks (architecture spec section 2): the rule object, derived ids, nextDay, the
// successor row, advance / retract / detach inside edit(), heal(), skip, and offline multi-device races.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,URL,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const model=sandbox.window.AppState.agenda;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const T='2026-12-16';                                  // a Wednesday
const ID='d-20261216-gym';
const ID_RE=/^(?:p-[a-f0-9]{24}|d-\d{8}-[a-z0-9-]{1,52})$/;

// The spec's reference implementation of the id hash, written independently here.
function fnvRef(str,h){ for (let i=0;i<str.length;i++){ h^=str.charCodeAt(i); h=Math.imul(h,16777619)>>>0; } return ('0000000'+(h>>>0).toString(16)).slice(-8); }

// A repeating task added through edit(), as the editor would (rec from rule()).
function repeating(spec,{id=ID,day=T,now=100,fields={}}={}){
  const rec=model.rule(spec,day,id);
  assert.ok(rec,'rule '+JSON.stringify(spec));
  const out=model.edit({},id,{title:'Gym',day,rec,...fields},0,now);
  assert.ok(out,'add');
  return out;
}
const row=(src,id)=>({id,...src[id]});

// ------------------------------------------------------------------ the rule object
test('recOK cleans a rule into key order and refuses any bad known key',()=>{
  const s=model.seriesOf(ID);
  eq(model.recOK({g:5,every:2,unit:'week',at:T,n:0,s,days:[1,3],until:'2027-06-01',extra:1}),
    {s,n:0,at:T,unit:'week',every:2,days:[1,3],until:'2027-06-01',g:5});
  assert.deepEqual(Object.keys(model.recOK({g:5,every:2,unit:'week',at:T,n:0,s})),['s','n','at','unit','every','g']);
  const base={s,n:0,at:T,unit:'day',every:1};
  assert.ok(model.recOK(base));
  assert.ok(model.recOK({...base,unit:'month',dom:31}));
  assert.ok(model.recOK({...base,unit:'year',dom:29,month:2}));
  assert.ok(model.recOK({...base,unit:'month',after:true}),'after needs no anchor');
  assert.ok(model.recOK({...base,n:model.REC_N_MAX}));
  for (const bad of [null,undefined,1,'x',[],
    {...base,s:'ABCDEF0123456789'},{...base,s:'abc'},{...base,n:-1},{...base,n:1.5},{...base,n:model.REC_N_MAX+1},
    {...base,at:'2026-02-30'},{...base,at:'9999-12-31'},{...base,unit:'hour'},{...base,every:0},{...base,every:1000},{...base,every:'1'},
    {...base,days:[1]},                                   // days only with week
    {...base,unit:'week',days:[]},{...base,unit:'week',days:[3,1]},{...base,unit:'week',days:[1,1]},{...base,unit:'week',days:[7]},
    {...base,unit:'week',days:[0,1,2,3,4,5,6,0]},{...base,unit:'week',days:'1'},
    {...base,unit:'month'},                               // dom required
    {...base,unit:'month',dom:32},{...base,unit:'month',dom:0},{...base,dom:5},
    {...base,unit:'year',dom:1},                          // month required
    {...base,unit:'year',dom:1,month:13},{...base,unit:'month',dom:1,month:2},
    {...base,after:false},{...base,after:'yes'},{...base,unit:'week',after:true,days:[1]},{...base,unit:'month',after:true,dom:3},
    {...base,until:'2026-13-01'},{...base,until:null},{...base,g:0},{...base,g:2**51+1},{...base,g:1.5}])
    assert.equal(model.recOK(bad),null,JSON.stringify(bad));
  const getter={...base}; Object.defineProperty(getter,'every',{enumerable:true,get(){throw new Error('boom');}});
  assert.equal(model.recOK(getter),null,'never throws');
});

test('valid() keeps a rule with its clock, drops a bad rule alone, and keeps an explicit stop (rec null)',()=>{
  const s=model.seriesOf(ID), rec={s,n:0,at:T,unit:'day',every:1};
  const base={title:'Gym',day:T,done:'',star:false,issue:'',t:50};
  const v=model.merge({[ID]:{...base,rec}})[ID];
  eq(v.rec,rec); assert.equal(v.recAt,50);
  const bad=model.merge({[ID]:{...base,rec:{...rec,unit:'fortnight'},recAt:40}})[ID];
  assert.equal(bad.title,'Gym'); assert.equal('rec' in bad,false); assert.equal('recAt' in bad,false);
  const stopped=model.merge({[ID]:{...base,rec:null,recAt:40}})[ID];
  assert.equal(stopped.rec,null); assert.equal(stopped.recAt,40);
  const none=model.merge({[ID]:{...base,rec:null}})[ID];
  assert.equal('rec' in none,false,'the default without a clock is omitted');
  // The newer stop beats an older rule in a merge, whichever way round.
  const a={[ID]:{...base,rec,recAt:30}}, b={[ID]:{...base,rec:null,recAt:40}};
  eq(model.merge(a,b),model.merge(b,a)); assert.equal(model.merge(a,b)[ID].rec,null);
});

test('Ids: seriesOf follows the spec hash, occId gives a p- id the existing idRE accepts',()=>{
  for (const id of [ID,'p-0123456789abcdef01234567','d-20261231-x']) {
    assert.equal(model.seriesOf(id),fnvRef(id,0x811c9dc5)+fnvRef(id,0x9e3779b9));
    assert.match(model.seriesOf(id),/^[a-f0-9]{16}$/);
  }
  assert.equal(model.seriesOf(ID),model.seriesOf(ID),'derived, never random');
  assert.notEqual(model.seriesOf(ID),model.seriesOf(ID+'x'));
  const s=model.seriesOf(ID);
  assert.equal(model.occId(s,1),'p-'+s+'00000001');
  assert.equal(model.occId(s,255),'p-'+s+'000000ff');
  assert.equal(model.occId(s,0xffffffff),'p-'+s+'ffffffff');
  for (const n of [1,2,1000,0xffffffff]) assert.match(model.occId(s,n),ID_RE);
  for (const [bs,bn] of [[s,0],[s,-1],[s,1.5],[s,2**32],['xyz',1],[null,1]]) assert.equal(model.occId(bs,bn),'');
});

// ------------------------------------------------------------------ nextDay
test('nextDay: day and week intervals keep their phase and never land in the past',()=>{
  const s=model.seriesOf(ID), r=(o)=>({s,n:0,at:T,unit:'day',every:1,...o});
  assert.equal(model.nextDay(r(),T),'2026-12-17');
  assert.equal(model.nextDay(r(),'2026-12-18'),'2026-12-19','every day done two days late gives the day after');
  assert.equal(model.nextDay(r({every:3}),T),'2026-12-19');
  assert.equal(model.nextDay(r({every:3}),'2026-12-20'),'2026-12-22','phase kept: 16, 19, 22');
  assert.equal(model.nextDay(r({every:3,at:'2026-12-20'}),'2026-12-16'),'2026-12-23','done early: counted from at');
  assert.equal(model.nextDay(r({unit:'week',every:2}),T),'2026-12-30');
  assert.equal(model.nextDay(r({unit:'week'}),'2026-12-24'),'2026-12-30','weekly on its weekday');
  // Weekday lists (weeks start Monday).
  assert.equal(model.nextDay(r({unit:'week',days:[1],at:'2026-12-14'}),T),'2026-12-21','every Mon done on Wednesday gives next Monday');
  assert.equal(model.nextDay(r({unit:'week',days:[2,4],at:'2026-12-15'}),'2026-12-15'),'2026-12-17');
  assert.equal(model.nextDay(r({unit:'week',days:[2,4],at:'2026-12-15'}),'2026-12-17'),'2026-12-22');
  assert.equal(model.nextDay(r({unit:'week',days:[1,5],every:2,at:'2026-12-14'}),'2026-12-14'),'2026-12-18');
  assert.equal(model.nextDay(r({unit:'week',days:[1,5],every:2,at:'2026-12-14'}),'2026-12-18'),'2026-12-28','skips the off week');
  assert.equal(model.nextDay(r({unit:'week',days:[0],at:'2026-12-20'}),'2026-12-20'),'2026-12-27','Sunday ends the Monday week');
  assert.equal(model.nextDay(r({unit:'week',days:[0,6],at:'2026-12-19'}),'2026-12-19'),'2026-12-20');
  assert.equal(model.nextDay(r({unit:'week',days:[1,2,3,4,5],at:'2026-12-18'}),'2026-12-18'),'2026-12-21','weekdays: Friday to Monday');
  // A weekday list whose at is mid-week does not reach back before at.
  assert.equal(model.nextDay(r({unit:'week',days:[1,3],at:T}),'2026-12-10'),'2026-12-21');
});

test('nextDay: month and year rules clamp to the month and keep their anchor',()=>{
  const s=model.seriesOf(ID), r=(o)=>({s,n:0,unit:'month',every:1,...o});
  assert.equal(model.nextDay(r({at:'2026-01-31',dom:31}),'2026-01-31'),'2026-02-28');
  assert.equal(model.nextDay(r({at:'2026-02-28',dom:31}),'2026-02-28'),'2026-03-31','the anchor dom survives a short month');
  assert.equal(model.nextDay(r({at:'2028-01-31',dom:31}),'2028-01-31'),'2028-02-29');
  assert.equal(model.nextDay(r({at:'2026-01-15',dom:15,every:3}),'2026-06-01'),'2026-07-15','quarterly phase Jan, Apr, Jul');
  assert.equal(model.nextDay(r({at:'2026-01-15',dom:15}),'2026-02-20'),'2026-03-15','done late in the next month');
  assert.equal(model.nextDay(r({at:'2026-01-15',dom:15}),'2026-02-14'),'2026-02-15');
  assert.equal(model.nextDay(r({at:'2026-12-15',dom:15}),'2026-12-15'),'2027-01-15','across the year');
  const y=(o)=>({s,n:0,unit:'year',every:1,month:2,dom:29,...o});
  assert.equal(model.nextDay(y({at:'2028-02-29'}),'2028-02-29'),'2029-02-28','Feb 29 reads Feb 28 in a common year');
  assert.equal(model.nextDay(y({at:'2029-02-28'}),'2029-02-28'),'2030-02-28');
  assert.equal(model.nextDay(y({at:'2031-02-28'}),'2031-02-28'),'2032-02-29');
  assert.equal(model.nextDay(y({at:'2028-02-29',every:4}),'2030-01-01'),'2032-02-29');
  assert.equal(model.nextDay(y({at:'2026-03-01',month:3,dom:1}),'2027-03-02'),'2028-03-01','done after this year\'s date');
});

test('nextDay: after counts from the completion day; until and the year 9999 end the series',()=>{
  const s=model.seriesOf(ID), r=(o)=>({s,n:0,at:T,every:1,after:true,...o});
  assert.equal(model.nextDay(r({unit:'day',every:3}),'2026-12-20'),'2026-12-23');
  assert.equal(model.nextDay(r({unit:'week',every:2}),'2026-12-20'),'2027-01-03');
  assert.equal(model.nextDay(r({unit:'month'}),'2026-01-31'),'2026-02-28');
  assert.equal(model.nextDay(r({unit:'month',every:13}),'2026-01-31'),'2027-02-28');
  assert.equal(model.nextDay(r({unit:'year'}),'2028-02-29'),'2029-02-28');
  const d={s,n:0,at:T,unit:'day',every:1};
  assert.equal(model.nextDay({...d,until:'2026-12-17'},T),'2026-12-17','until is inclusive');
  assert.equal(model.nextDay({...d,until:'2026-12-16'},T),null);
  assert.equal(model.nextDay({...d,at:'9999-12-29'},'9999-12-29'),'9999-12-30');
  assert.equal(model.nextDay({...d,at:'9999-12-30'},'9999-12-30'),null,'never the Someday sentinel');
  assert.equal(model.nextDay({s,n:0,at:'9998-06-01',unit:'year',every:5,month:6,dom:1},'9998-06-01'),null,'past year 9999');
  assert.equal(model.nextDay({s,n:0,at:'9999-06-01',unit:'month',every:999,dom:1},'9999-06-01'),null);
  for (const [rec,ref] of [[null,T],[d,'bad'],[d,'9999-12-31'],[{...d,unit:'x'},T]]) assert.equal(model.nextDay(rec,ref),null);
});

test('nextDay is O(1) and matches a brute-force enumeration of rule dates',()=>{
  const s=model.seriesOf(ID);
  const t0=Date.now();
  assert.equal(model.nextDay({s,n:0,at:'1900-01-01',unit:'day',every:1},'2200-12-30'),'2200-12-31');
  assert.equal(model.nextDay({s,n:0,at:'1900-01-01',unit:'week',every:1,days:[0,3]},'2200-12-30'),'2200-12-31');
  for (let i=0;i<20000;i++) model.nextDay({s,n:0,at:'1900-01-01',unit:'month',every:1,dom:31},'2200-12-30');
  assert.ok(Date.now()-t0<2000,'no loop over the years');
  // Brute force: list rule dates from at onwards, day by day, and take the first after max(at, ref).
  const DAY=86400000, num=d=>Date.parse(d+'T00:00:00Z')/DAY, str=n=>new Date(n*DAY).toISOString().slice(0,10);
  const dim=(y,m)=>new Date(Date.UTC(y,m,0)).getUTCDate();
  function brute(rec,ref){
    const lo=Math.max(num(rec.at),num(ref)), at=num(rec.at);
    if (rec.after) {
      if (rec.unit==='day'||rec.unit==='week') return str(num(ref)+rec.every*(rec.unit==='week'?7:1));
      const [y,m,d]=ref.split('-').map(Number), k=(y*12+m-1)+rec.every*(rec.unit==='year'?12:1), yy=Math.floor(k/12), mm=k%12+1;
      return `${String(yy).padStart(4,'0')}-${String(mm).padStart(2,'0')}-${String(Math.min(d,dim(yy,mm))).padStart(2,'0')}`;
    }
    for (let z=at;z<=lo+800*31;z++){
      const ds=str(z), [y,m,d]=ds.split('-').map(Number), wd=new Date(z*DAY).getUTCDay();
      if (z<=lo) continue;
      let hit=false;
      if (rec.unit==='day') hit=(z-at)%rec.every===0;
      else if (rec.unit==='week' && !rec.days) hit=(z-at)%(7*rec.every)===0;
      else if (rec.unit==='week') { const w0=at-((new Date(at*DAY).getUTCDay()+6)%7); hit=rec.days.includes(wd) && Math.floor((z-w0)/7)%rec.every===0; }
      else if (rec.unit==='month') { const [ay,am]=rec.at.split('-').map(Number), k=(y*12+m)-(ay*12+am); hit=k>0 && k%rec.every===0 && d===Math.min(rec.dom,dim(y,m)); }
      else { const ay=+rec.at.slice(0,4), k=y-ay; hit=k>0 && k%rec.every===0 && m===rec.month && d===Math.min(rec.dom,dim(y,m)); }
      if (hit) return ds;
    }
    return 'none';
  }
  let seed=11; const rnd=n=>{ seed=(seed*1103515245+12345)%2147483648; return seed%n; };
  const units=['day','week','month','year'];
  for (let i=0;i<1500;i++){
    const at=str(num('2020-01-01')+rnd(3000)), unit=units[rnd(4)], every=1+rnd(unit==='year'?3:5);
    const rec={s,n:0,at,unit,every};
    if (rnd(5)===0) rec.after=true;
    else if (unit==='week' && rnd(2)) { const ds=[...new Set(Array.from({length:1+rnd(4)},()=>rnd(7)))].sort((a,b)=>a-b); rec.days=ds; }
    else if (unit==='month') rec.dom=1+rnd(31);
    else if (unit==='year') { rec.month=1+rnd(12); rec.dom=1+rnd(31); }
    const ref=str(num(at)+rnd(900)-200);
    assert.equal(model.nextDay(rec,ref),brute(rec,ref),JSON.stringify({rec,ref}));
  }
});

// ------------------------------------------------------------------ rule() and repeatSpec()
test('rule() builds a full rec from an editor spec, and repeatSpec() reverses it',()=>{
  const s=model.seriesOf(ID);
  eq(model.rule({unit:'day'},T,ID),{s,n:0,at:T,unit:'day',every:1});
  eq(model.rule({unit:'week',every:2,days:[4,1,1]},T,ID),{s,n:0,at:T,unit:'week',every:2,days:[1,4]});
  eq(model.rule({unit:'week',days:[]},T,ID),{s,n:0,at:T,unit:'week',every:1},'an empty weekday list is the weekday of at');
  eq(model.rule({unit:'month',every:3},'2026-01-31',ID),{s,n:0,at:'2026-01-31',unit:'month',every:3,dom:31});
  eq(model.rule({unit:'year'},'2028-02-29',ID),{s,n:0,at:'2028-02-29',unit:'year',every:1,dom:29,month:2});
  eq(model.rule({unit:'month',after:true,until:'2027-01-01'},T,ID),{s,n:0,at:T,unit:'month',every:1,after:true,until:'2027-01-01'});
  eq(model.rule({unit:'day',after:false},T,ID),{s,n:0,at:T,unit:'day',every:1});
  // From an existing rule: the series, sequence and generation stamp carry over; the anchor moves to day.
  const prev={s:'0123456789abcdef',n:4,at:'2026-12-01',unit:'day',every:1,g:77};
  eq(model.rule({unit:'week',every:1},T,'p-whatever',prev),{s:'0123456789abcdef',n:4,at:T,unit:'week',every:1,g:77});
  for (const [spec,day,id] of [[null,T,ID],[{unit:'hour'},T,ID],[{unit:'day',every:0},T,ID],[{unit:'day',every:1000},T,ID],
    [{unit:'day',days:[1]},T,ID],[{unit:'week',after:true,days:[1]},T,ID],[{unit:'week',days:[8]},T,ID],[{unit:'week',days:'mon'},T,ID],
    [{unit:'day',until:'2026-12-15'},T,ID],[{unit:'day',until:'soon'},T,ID],[{unit:'day',after:'x'},T,ID],
    [{unit:'day'},'9999-12-31',ID],[{unit:'day'},'bad',ID],[{unit:'day'},T,'not-an-id']])
    assert.equal(model.rule(spec,day,id),null,JSON.stringify([spec,day,id]));
  eq(model.rule({unit:'day',until:T},T,ID).until,T,'until on the first day is allowed');
  for (const spec of [{unit:'day',every:1},{unit:'week',every:2,days:[1,3]},{unit:'month',every:1,after:true,until:'2027-01-01'},{unit:'year',every:1}])
    eq(model.repeatSpec(model.rule(spec,T,ID)),spec);
  assert.equal(model.repeatSpec({unit:'day'}),null);
});

// ------------------------------------------------------------------ advance
test('Completing an occurrence creates the next one at the derived id, copying content with fresh clocks',()=>{
  const s=model.seriesOf(ID);
  let src=repeating({unit:'week',days:[3]},{fields:{period:'evening',time:'18:00',endTime:'19:00',tags:['training'],note:'Legs\nand core',
    deadline:'2026-12-18',star:true,issue:'2026-12-01',end:'2026-12-17',
    steps:{s00000001:{text:'Warm up'},s00000002:{text:'Squats'},s00000003:{text:'Gone'}}}});
  src=model.edit(src,ID,{steps:{s00000001:{on:true},s00000003:{del:true}},title:'Gym session'},100,150);
  const done=model.edit(src,ID,{done:T,star:false},150,200);
  const S=model.occId(s,1), next=done[S];
  assert.ok(next,'successor exists at '+S);
  eq(next,{title:'Gym session',titleAt:150,day:'2026-12-23',done:'',star:false,issue:'',t:200,genDayAt:200,
    period:'evening',periodAt:100,time:'18:00',timeAt:100,endTime:'19:00',endTimeAt:100,end:'2026-12-24',endAt:100,
    tags:['training'],tagsAt:100,note:'Legs\nand core',noteAt:100,deadline:'2026-12-25',deadlineAt:100,dlAuto:100,
    rec:{s,n:1,at:'2026-12-23',unit:'week',every:1,days:[3],g:200},recAt:200,
    steps:{s00000001:{text:'Warm up',order:0,t:100},s00000002:{text:'Squats',order:1,t:100}},
    gc:{title:150,period:100,time:100,endTime:100,tags:100,end:100}});
  assert.equal(next.titleAt,150,'inherits P.titleAt (< g) so offline parent renames win while direct edits on S still beat it');
  assert.equal(next.rec.g,next.t,'pristine');
  // The closed row itself is unchanged apart from the completion.
  assert.equal(done[ID].done,T); assert.equal(done[ID].rec.n,0);
  // A successor is an ordinary row: it completes into the next one in turn.
  const third=model.edit(done,S,{done:'2026-12-23'},200,300);
  assert.equal(third[model.occId(s,2)].day,'2026-12-30');
  assert.equal(third[model.occId(s,2)].rec.n,2);
});

test('Moving an occurrence does not shift the series; changing the rule re-anchors it',()=>{
  const s=model.seriesOf(ID);
  let src=repeating({unit:'week'});
  src=model.edit(src,ID,{day:'2026-12-18'},100,110);                       // a one-off move to Friday
  assert.equal(src[ID].rec.at,T);
  src=model.edit(src,ID,{done:'2026-12-18'},110,120);
  assert.equal(src[model.occId(s,1)].day,'2026-12-23','still on Wednesdays');
  // Re-anchoring with rule(spec, day, id, prev).
  let b=repeating({unit:'week'});
  b=model.edit(b,ID,{day:'2026-12-18',rec:model.rule({unit:'week'},'2026-12-18',ID,b[ID].rec)},100,110);
  eq(b[ID].rec,{s,n:0,at:'2026-12-18',unit:'week',every:1});
  b=model.edit(b,ID,{done:'2026-12-18'},110,120);
  assert.equal(b[model.occId(s,1)].day,'2026-12-25');
});

test('Stop repeating, until and the sequence limit end the series',()=>{
  let a=repeating({unit:'day'});
  a=model.edit(a,ID,{rec:null},100,110);
  assert.equal(a[ID].rec,null); assert.equal(a[ID].recAt,110);
  const done=model.edit(a,ID,{done:T},110,120);
  assert.equal(Object.keys(done).length,1,'nothing follows a stopped series');
  const u=repeating({unit:'day',until:T});
  assert.equal(Object.keys(model.edit(u,ID,{done:T},100,110)).length,1,'until reached');
  const s=model.seriesOf(ID);
  const last={[ID]:{title:'Max',day:T,done:'',star:false,issue:'',t:10,rec:{s,n:model.REC_N_MAX,at:T,unit:'day',every:1},recAt:10}};
  assert.equal(Object.keys(model.edit(last,ID,{done:T},10,20)).length,1,'n + 1 would not fit');
});

test('Recurring events and Someday rules are refused; quick add may pass rec: undefined',()=>{
  const rec=model.rule({unit:'day'},T,ID);
  assert.equal(model.edit({},ID,{title:'Party',day:T,kind:'event',rec},0,100),null,'a rule on an event');
  const r=repeating({unit:'day'});
  assert.equal(model.edit(r,ID,{kind:'event'},100,110),null,'turning a repeating task into an event');
  assert.ok(model.edit(r,ID,{kind:'event',rec:null},100,110),'allowed once the rule is cleared');
  assert.equal(model.edit(r,ID,{day:model.SOMEDAY},100,110),null,'a Someday row holds no rule');
  assert.ok(model.edit(r,ID,{day:model.SOMEDAY,rec:null},100,110));
  assert.equal(model.edit({},ID,{title:'X',day:model.SOMEDAY,rec},0,100),null);
  assert.equal(model.edit(r,ID,{rec:{unit:'day'}},100,110),null,'a malformed rule refuses the edit');
  const q=model.edit({},ID,{title:'Plain',day:T,rec:undefined,deadline:'',note:undefined},0,100);
  assert.ok(q,'undefined new keys are ignored'); assert.equal('rec' in q[ID],false);
  // A merge can still leave a rule on an event: readers ignore it and completing is impossible anyway.
  const odd=model.merge({[ID]:{title:'Odd',day:T,done:'',star:false,issue:'',t:5,kind:'event',kindAt:5,rec,recAt:5}});
  assert.equal(odd[ID].kind,'event'); assert.equal(model.heal(odd),null);
});

// ------------------------------------------------------------------ skip
test('Skip closes an occurrence and schedules the next; Undo reopens it and retracts the successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'},{fields:{star:true}});
  const skipped=model.edit(src,ID,{done:T,skip:true,star:false},100,200);
  assert.equal(skipped[ID].skip,true); assert.equal(skipped[ID].skipAt,200);
  assert.equal(model.skipped(row(skipped,ID)),true);
  assert.equal(model.skipped(row(src,ID)),false);
  assert.equal(model.skipped({done:T}),false); assert.equal(model.skipped(null),false);
  assert.ok(skipped[S],'next occurrence scheduled'); assert.equal(skipped[S].day,'2026-12-17');
  const undo=model.edit(skipped,ID,{done:'',skip:false,star:true},200,300);
  assert.equal(undo[ID].done,''); assert.equal(undo[ID].skip,false); assert.equal(undo[ID].star,true);
  assert.equal(undo[S].retract,1,'the pristine successor is retracted with counter retract=1 and rday');
  assert.equal(undo[S].day,undefined); assert.equal(undo[S].rday,'2026-12-17');
  assert.equal(model.isLive(undo[S]),false);
  assert.equal(model.groups(undo,T).later.length,0,'retracted successor is hidden from views');
  // skip needs done.
  assert.equal(model.edit(src,ID,{skip:true},100,200),null);
  assert.equal(model.edit(src,ID,{skip:'yes',done:T},100,200),null);
  // Reopening without saying skip clears it (a skipped row reopened is ordinary again).
  const reopened=model.edit(skipped,ID,{done:''},200,300);
  assert.equal(reopened[ID].skip,false); assert.equal(reopened[ID].skipAt,300);
  // Re-closing as complete without saying skip makes it an ordinary completion.
  const recomplete=model.edit(model.edit(skipped,ID,{done:''},200,250),ID,{done:T},250,260);
  assert.equal(recomplete[ID].skip,false); assert.equal(model.skipped(row(recomplete,ID)),false);
});

// ------------------------------------------------------------------ retract
test('Reopening removes a pristine successor, keeps an edited one, and completing again restores it',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T},100,200);
  const reopened=model.edit(done,ID,{done:''},200,210);
  assert.equal(reopened[S].retract,1); assert.equal(reopened[S].day,undefined); assert.equal(reopened[S].rday,'2026-12-17');
  assert.equal(model.isLive(reopened[S]),false);
  assert.equal(model.groups(reopened,T).later.length,0);
  // Clock behind: the retract counter still hides the pristine successor.
  const slow=model.edit(done,ID,{done:''},200,50);
  assert.equal(slow[S].retract,1); assert.equal(model.isLive(slow[S]),false);
  // An edited successor stays.
  const edited=model.edit(done,S,{title:'Renamed next'},200,220);
  const kept=model.edit(edited,ID,{done:''},200,230);
  assert.equal(kept[S].title,'Renamed next');
  assert.equal(model.isLive(kept[S]),true);
  // Completing again brings the retracted successor back past its retract counter (via rev, keeping restoredAt absent).
  const again=model.edit(reopened,ID,{done:T},210,240);
  assert.equal(model.isLive(again[S]),true); assert.equal(again[S].t,240);
  assert.equal(again[S].rev,2); assert.equal(again[S].retract,1); assert.equal(again[S].restoredAt,undefined);
  assert.equal(again[S].day,'2026-12-17'); assert.equal(again[S].rday,undefined);
  assert.equal(again[S].rec.g,240); assert.equal(model.groups(again,T).later.length,1);
  // Restored after a tombstone stamped in the future (clock skew): the restore outranks it.
  const skew={...reopened,[S]:{removed:true,t:5000}};
  const back=model.edit(skew,ID,{done:T},210,240);
  assert.equal(back[S].t,5001); assert.equal(back[S].restoredAt,5001);
  eq(model.merge(skew,back)[S],back[S]);
});

// ------------------------------------------------------------------ detach and series edits
test('This one only: the series continues from the unedited row and this row becomes an ordinary task',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const src=repeating({unit:'week'},{fields:{note:'Usual plan'}});
  const one=model.edit(src,ID,{title:'Gym with Sam',day:'2026-12-17',note:'Different',only:true},100,150);
  assert.ok(one);
  assert.equal(one[ID].rec,null); assert.equal(one[ID].recAt,150);
  assert.equal(one[ID].title,'Gym with Sam'); assert.equal(one[ID].day,'2026-12-17');
  assert.equal(one[S].title,'Gym','the series keeps the unedited content');
  assert.equal(one[S].note,'Usual plan');
  assert.equal(one[S].day,'2026-12-23','D = nextDay(rec, row.day) of the unedited row');
  assert.equal(one[S].t,150); assert.equal(one[S].rec.g,150);
  // Completing the detached row creates nothing more.
  const fin=model.edit(one,ID,{done:'2026-12-17'},150,160);
  assert.equal(Object.keys(fin).length,2);
  // A live successor is never overwritten, while a prior retract tombstone IS restored so the series continues.
  const tomb={...src,[S]:{removed:true,t:120}};
  const restored=model.edit(tomb,ID,{title:'X',only:true},100,150);
  assert.equal(restored[S].removed,undefined);
  assert.equal(restored[S].restoredAt,150);
  assert.equal(restored[S].day,'2026-12-23');
  // only on a row without a rule, a completed occurrence or a removed row is an ordinary edit.
  const plainRow=model.edit({},ID,{title:'Plain',day:T},0,100);
  eq(Object.keys(model.edit(plainRow,ID,{title:'P2',only:true},100,110)),[ID]);
  // An after rule counts the next occurrence from this row's day.
  const af=repeating({unit:'day',every:2,after:true});
  const afOne=model.edit(af,ID,{day:'2026-12-20',only:true},100,110);
  assert.equal(afOne[S].day,'2026-12-18');
});

test('Remove this and all future: a tombstone newer than the completion ends the series for heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T},100,200);
  const removed=model.edit(done,S,{removed:true},200,300);
  eq(removed[S],{removed:true,t:300});
  assert.equal(model.heal(removed),null,'the user ended the series after this completion');
});

// ------------------------------------------------------------------ heal
test('heal() fills in a missing successor exactly as advance would, and is idempotent',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const src=repeating({unit:'month'},{fields:{tags:['bills'],steps:{s0000000a:{text:'Pay'}}}});
  const viaEdit=model.edit(src,ID,{done:T},100,200);
  // A device that only merged the completion (an old release or the other device) has no successor.
  const merged={...viaEdit}; delete merged[S];
  const healed=model.heal(merged);
  assert.ok(healed);
  eq(healed,viaEdit,'identical to the row advance wrote');
  assert.equal(model.heal(healed),null,'idempotent');
  assert.equal(model.heal(viaEdit),null);
  // Two devices healing the same data write identical rows (it reads no clock).
  eq(model.heal(JSON.parse(JSON.stringify(merged))),healed);
  // Explicit deletion tombstones are NEVER resurrected by automatic heal(); retract tombstones revive cleanly.
  const older={...merged,[S]:{removed:true,t:150}};
  assert.equal(model.heal(older),null,'explicit removal tombstone is never resurrected by heal');
  assert.equal(model.heal({...merged,[S]:{removed:true,t:200}}),null,'a tombstone at or after the completion stays removed');
  const olderRetract={...merged,[S]:{...viaEdit[S],retract:1,rday:viaEdit[S].day,day:undefined}};
  const revived=model.heal(olderRetract);
  assert.ok(revived); assert.equal(model.isLive(revived[S]),true); assert.equal(revived[S].t,201); assert.equal(revived[S].rev,2); assert.equal(revived[S].restoredAt,undefined);
  assert.equal(model.heal(revived),null);
  // Nothing to do: null. Garbage in: null, never a throw.
  assert.equal(model.heal({}),null); assert.equal(model.heal(src),null);
  for (const bad of [null,undefined,5,'x',{[ID]:{title:'bad'}}]) assert.equal(model.heal(bad),null);
});

test('heal() handles chains in id order and skips events, open rows and rows without a rule',()=>{
  const s=model.seriesOf(ID);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T},100,200);
  src=model.edit(src,model.occId(s,1),{done:'2026-12-17'},200,300);
  const both={...src}; delete both[model.occId(s,1)]; delete both[model.occId(s,2)];
  // Occurrence 1 is gone (the device lost it), but occurrence 0 is done: heal recreates 1 (open). Occurrence 2
  // only follows once 1 is completed again.
  const h=model.heal(both);
  assert.ok(h[model.occId(s,1)]); assert.equal(h[model.occId(s,1)].done,'');
  assert.equal(h[model.occId(s,2)],undefined);
  // Only 2 missing: recreated from 1's completion.
  const only2={...src}; delete only2[model.occId(s,2)];
  eq(model.heal(only2),src);
});

// ------------------------------------------------------------------ offline races
test('Two devices complete the same occurrence offline on different days: one successor, the winner\'s day',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'week',days:[1,4]},{day:'2026-12-14'});      // Mon and Thu, first Mon 14th
  const laptop=model.edit(base,ID,{done:'2026-12-14'},100,200);          // done Monday: next Thu 17th
  const phone=model.edit(base,ID,{done:'2026-12-18'},100,300);           // done Friday (later stamp): next Mon 21st
  assert.equal(laptop[S].day,'2026-12-17'); assert.equal(phone[S].day,'2026-12-21');
  const m1=model.merge(laptop,phone), m2=model.merge(phone,laptop);
  eq(m1,m2,'commutative');
  assert.equal(m1[ID].done,'2026-12-18');
  assert.equal(m1[S].day,'2026-12-21','the next day follows the completion that won');
  eq(m1[S].rec,phone[S].rec); assert.equal(m1[S].rec.g,m1[S].t,'still pristine');
  assert.equal(model.heal(m1),null,'nothing left to heal');
  assert.equal(Object.keys(m1).length,2,'exactly one successor');
  // Equal stamps on both devices: the merge picks the same row everywhere.
  const a=model.edit(base,ID,{done:'2026-12-14'},100,500), b=model.edit(base,ID,{done:'2026-12-18'},100,500);
  eq(model.merge(a,b),model.merge(b,a));
  assert.equal(model.merge(a,b)[S].day,model.merge(a,b)[ID].done==='2026-12-14'?'2026-12-17':'2026-12-21');
});

test('A completion merged from an old release is healed identically on two devices; a retract beats a heal',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  // An old release completes it: it knows nothing of rec (it drops the field and its clock) or successors.
  const strip=r=>{ const o={...r}; for (const f of ['rec','note','deadline','skip','steps']) { delete o[f]; delete o[f+'At']; } return o; };
  const old={[ID]:{...strip(base[ID]),done:T,doneAt:200,t:200}};
  const merged=model.merge(base,old);
  eq(merged[ID].rec,base[ID].rec,'a copy without the field cannot erase it');
  const h1=model.heal(merged), h2=model.heal(model.merge(old,base));
  eq(h1,h2); assert.equal(h1[S].t,200);
  // Device A advanced and then undid (retract); device B healed the completion only. The undo wins.
  const advanced=model.edit(base,ID,{done:T},100,200);
  const undone=model.edit(advanced,ID,{done:''},200,250);
  const all=model.merge(undone,h1);
  assert.equal(all[S].retract,1); assert.equal(model.isLive(all[S]),false); assert.equal(model.groups(all,T).later.length,0); assert.equal(all[ID].done,'');
  assert.equal(model.heal(all),null);
});

test('Merge laws hold across recurrence states, successors and tombstones',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const done=model.edit(base,ID,{done:T},100,200);
  const states=[base,done,
    model.edit(done,ID,{done:''},200,210),
    model.edit(done,S,{title:'Edited next'},200,220),
    model.edit(base,ID,{done:'2026-12-18'},100,200),
    model.edit(base,ID,{done:T,skip:true},100,230),
    model.edit(base,ID,{rec:null},100,240),
    model.edit(base,ID,{title:'Solo',only:true},100,250),
    model.edit(done,S,{removed:true},200,260),
    model.heal({...done,[S]:{removed:true,t:150}})];
  for (const a of states) {
    eq(model.merge(a,a),model.merge(a)); eq(model.merge(model.merge(a)),model.merge(a));
    for (const b of states) {
      eq(model.merge(a,b),model.merge(b,a));
      for (const c of states) eq(model.merge(a,model.merge(b,c)),model.merge(model.merge(a,b),c));
    }
  }
});

test('A task turned non-repeating and given a repeat again later starts a fresh series from its own id',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=model.edit(repeating({unit:'day'}),ID,{done:T},100,200);
  src=model.edit(src,S,{rec:null},200,210);                                // occurrence 1 stops repeating
  const again=model.rule({unit:'week'},src[S].day,S,src[S].rec);
  assert.equal(again.s,model.seriesOf(S)); assert.equal(again.n,0);
  src=model.edit(src,S,{rec:again},210,220);
  src=model.edit(src,S,{done:'2026-12-17'},220,230);
  assert.ok(src[model.occId(model.seriesOf(S),1)],'the new series continues under its own ids');
  assert.equal(src[model.occId(s,2)],undefined);
});

test('Regression: offline Undo on parent never erases edits device B made to the successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T},100,1000);
  // Device A undoes completion offline at t=1500; Device B edits successor offline (even with an earlier clock!).
  const devA=model.edit(done,ID,{done:''},1000,1500);
  const devBNewer=model.edit(done,S,{note:'B note newer'},1000,1600);
  const devBOlder=model.edit(done,S,{note:'B note older'},1000,1050);
  for (const devB of [devBNewer, devBOlder]) {
    const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
    eq(m1,m2,'commutative');
    assert.equal(m1[S].removed,undefined,'B edit survives A retract');
    assert.equal(m1[S].note,devB[S].note);
    assert.equal(model.heal(m1),null);
  }
});

test('Regression: Skip -> Undo -> Edit "This one only" keeps the recurring series alive',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T,skip:true,star:false},100,200);
  src=model.edit(src,ID,{done:'',skip:false},200,300);
  assert.equal(src[S].retract,1,'retract hid pristine successor');
  assert.equal(model.isLive(src[S]),false);
  assert.equal(model.groups(src,T).later.length,0);
  const solo=model.edit(src,ID,{title:'Solo tweak',only:true},300,400);
  assert.equal(solo[ID].rec,null);
  assert.equal(model.isLive(solo[S]),true,'successor regenerated');
  assert.equal(model.groups(solo,T).later.length,1);
  assert.equal(solo[S].day,'2026-12-17');
  assert.equal(solo[S].rec.n,1);
});

test('Regression: concurrent first edits on a generated successor merge field-by-field and step-by-step',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const src=repeating({unit:'day'},{fields:{steps:{s0000000a:{text:'Step A'},s0000000b:{text:'Step B'}}}});
  const done=model.edit(src,ID,{done:T},100,200);
  // Device A ticks step A at 500; Device B ticks step B at 600 -> both ticks survive.
  const devA=model.edit(done,S,{steps:{s0000000a:{on:true}}},200,500);
  const devB=model.edit(done,S,{steps:{s0000000b:{on:true}}},200,600);
  const mergedSteps=model.merge(devA,devB);
  eq(mergedSteps,model.merge(devB,devA));
  eq(model.steps.progress(mergedSteps[S]),{done:2,total:2});
  // Device A adds a note at 500; Device B completes S at 600 -> both survive.
  const devNote=model.edit(done,S,{note:'Bring bag'},200,500);
  const devComp=model.edit(done,S,{done:'2026-12-17'},200,600);
  const mergedComp=model.merge(devNote,devComp);
  eq(mergedComp,model.merge(devComp,devNote));
  assert.equal(mergedComp[S].note,'Bring bag');
  assert.equal(mergedComp[S].done,'2026-12-17');
  // Device A completes S at 500 (generating S2); Device B renames S at 600 -> both survive (not two open occurrences).
  const devDoneEarly=model.edit(done,S,{done:'2026-12-17'},200,500);
  const devRenameLate=model.edit(done,S,{title:'Gym renamed'},200,600);
  const mergedBoth=model.merge(devDoneEarly,devRenameLate);
  eq(mergedBoth,model.merge(devRenameLate,devDoneEarly));
  assert.equal(mergedBoth[S].done,'2026-12-17');
  assert.equal(mergedBoth[S].title,'Gym renamed');
});

test('Regression: explicit deletion of a generated successor always beats a stale offline edit',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T},100,200);
  const deleted=model.edit(done,S,{removed:true},200,250);
  const editedLater=model.edit(done,S,{note:'Stale offline edit'},200,300);
  const m1=model.merge(deleted,editedLater), m2=model.merge(editedLater,deleted);
  eq(m1,m2);
  assert.equal(m1[S].removed,true,'intentional deletion wins over offline edit on pristine copy');
  // Even at the exact same millisecond as generation (now=200), delete >= 203 beats claim 202.
  const fastDel=model.edit(done,S,{removed:true},200,200);
  const fastEdit=model.edit(done,S,{note:'Fast edit'},200,500);
  assert.equal(model.merge(fastDel,fastEdit)[S].removed,true);
});

test('Regression: an older skip never overrides a newer normal completion on merge',()=>{
  const src=repeating({unit:'day'});
  const skippedAt200=model.edit(src,ID,{done:T,skip:true,star:false},100,200);
  const completedAt400=model.edit(src,ID,{done:T,star:false},100,400);
  const m1=model.merge(skippedAt200,completedAt400);
  eq(m1,model.merge(completedAt400,skippedAt200));
  assert.equal(m1[ID].done,T);
  assert.equal(m1[ID].doneAt,400);
  assert.equal(model.skipped(row(m1,ID)),false,'newer ordinary completion wins over older skip');
  // Conversely, a newer skip beats an older normal completion.
  const completedAt200=model.edit(src,ID,{done:T,star:false},100,200);
  const skippedAt400=model.edit(src,ID,{done:T,skip:true,star:false},100,400);
  const m2=model.merge(completedAt200,skippedAt400);
  assert.equal(model.skipped(row(m2,ID)),true,'newer skip wins over older completion');
});

test('Regression: two devices completing parent at different stamps (200 vs 300) still merge subsequent successor edits field-by-field',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{fields:{steps:{s0000000a:{text:'Step A'},s0000000b:{text:'Step B'}}}});
  // Device A completes parent at 200, then adds a note and ticks step A at 500.
  let devA=model.edit(base,ID,{done:T},100,200);
  devA=model.edit(devA,S,{note:'A note',steps:{s0000000a:{on:true}}},200,500);
  // Device B completes parent independently at 300, then renames S at 400.
  let devB=model.edit(base,ID,{done:T},100,300);
  devB=model.edit(devB,S,{title:'B renamed'},300,400);
  const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
  eq(m1,m2,'commutative');
  assert.equal(m1[S].note,'A note','note at 500 survives');
  assert.equal(m1[S].title,'B renamed','rename at 400 survives');
  eq(model.steps.progress(m1[S]),{done:1,total:2},'step tick survives');
  // Same race where A completes S at 500 and B renames S at 400: completion survives (no two open occurrences).
  let devAComp=model.edit(base,ID,{done:T},100,200);
  devAComp=model.edit(devAComp,S,{done:'2026-12-17'},200,500);
  const mc=model.merge(devAComp,devB);
  eq(mc,model.merge(devB,devAComp));
  assert.equal(mc[S].done,'2026-12-17');
  assert.equal(mc[S].title,'B renamed');
});

test('Regression: offline deletion of an open repeating task racing a concurrent completion removes the successor too',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const deletedA=model.edit(base,ID,{removed:true},100,300);
  const completedB=model.edit(base,ID,{done:T},100,200);
  const merged=model.merge(deletedA,completedB);
  eq(merged,model.merge(completedB,deletedA));
  assert.equal(merged[ID].removed,true);
  assert.equal(merged[S].removed,true,'no zombie successor left alive');
  assert.equal(model.groups(merged,T).later.length,0);
  assert.equal(model.heal(merged),null);
});

test('Regression: generated successor at later stamp never overwrites genuine offline edits to note, step text, or repeat rule',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{fields:{note:'Original note',steps:{s0000000a:{text:'Old step'}}}});
  // Device A completes at 200 and edits inherited note, step text, and repeat rule at 250.
  let devA=model.edit(base,ID,{done:T},100,200);
  const newRule=model.rule({unit:'week',every:2},'2026-12-17',S,devA[S].rec);
  devA=model.edit(devA,S,{note:'Edited note',steps:{s0000000a:{text:'New step'}},rec:newRule},200,250);
  // Device B completes independently at 300 (generating a fresh copy at g=300).
  const devB=model.edit(base,ID,{done:T},100,300);
  const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
  eq(m1,m2,'commutative');
  assert.equal(m1[S].note,'Edited note','genuine note edit at 250 beats generated copy at 300');
  assert.equal(model.steps.list(m1[S])[0].text,'New step','genuine step rename at 250 beats generated copy at 300');
  assert.equal(m1[S].rec.unit,'week','genuine repeat rule edit at 250 beats generated copy at 300');
  assert.equal(m1[S].rec.every,2);
});

test('Regression: heal() never resurrects an explicitly deleted successor even when another device completed parent later',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  let devA=model.edit(base,ID,{done:T},100,200);
  devA=model.edit(devA,S,{removed:true},200,250);
  const devB=model.edit(base,ID,{done:T},100,300);
  const merged=model.merge(devA,devB);
  assert.equal(merged[S].removed,true,'explicit deletion survived merge');
  assert.equal(model.heal(merged),null,'heal never resurrects an explicitly deleted task');
});

test('Regression: regenerating over a retracted successor does not revive cleared note, time, tags, or deleted steps',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'},{fields:{note:'Bring towel',time:'09:00',tags:['gym'],steps:{s0000000a:{text:'Pack'}}}});
  const firstDone=model.edit(src,ID,{done:T},100,200);
  const oldSuccessorCopy=firstDone[S];
  let cur=model.edit(firstDone,ID,{done:''},200,220);
  // Clear note, time, tags, and delete step on parent, then complete again.
  cur=model.edit(cur,ID,{note:'',time:'',tags:[],steps:{s0000000a:{del:true}}},220,250);
  const secondDone=model.edit(cur,ID,{done:T},250,300);
  // Merging with the earlier copy of S must not bring back the cleared fields or deleted step.
  const merged=model.merge(secondDone,{[S]:oldSuccessorCopy});
  assert.equal(merged[S].note,'');
  assert.equal(merged[S].time,'');
  eq(merged[S].tags,[]);
  eq(model.steps.list(merged[S]),[]);
  // Editing a retracted (void) row directly is refused.
  assert.equal(model.edit(firstDone ? model.edit(firstDone,ID,{done:''},200,220) : {},S,{done:'2026-12-17'},220,230),null);
});

test('Regression: moving a generated successor to Someday offline survives another device completing parent later',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  let devA=model.edit(base,ID,{done:T},100,200);
  devA=model.edit(devA,S,{day:model.SOMEDAY,rec:null,star:false},200,250);
  const devB=model.edit(base,ID,{done:T},100,300);
  const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
  eq(m1,m2,'commutative');
  assert.equal(m1[S].day,model.SOMEDAY,'user Someday move at 250 beats generated day at 300');
  assert.equal(m1[S].rec,null,'user rec: null at 250 beats generated rec at 300');
  assert.equal(model.heal(m1),null);
});

test('Regression: clearing note/time and deleting a step before offline completion beats earlier completion on merge and heal',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{fields:{note:'Old note',time:'09:00',steps:{s0000000a:{text:'Pack'}}}});
  const devA=model.edit(base,ID,{done:T},100,200);
  let devB=model.edit(base,ID,{note:'',time:'',steps:{s0000000a:{del:true}}},100,240);
  devB=model.edit(devB,ID,{done:T},240,300);
  assert.equal(devB[S].steps,undefined,'clean successor drops deleted step tombstones per spec 2.4');
  const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
  eq(m1,m2,'commutative');
  assert.equal(m1[S].note,'','cleared note stays cleared');
  assert.equal(m1[S].time,'','cleared time stays cleared');
  const h1=model.heal(m1), h2=model.heal(m2);
  assert.ok(h1 && h2,'heal reconciles deleted parent step onto untouched successor');
  eq(h1,h2);
  eq(model.steps.list(h1[S]),[],'deleted step stays deleted');
  assert.equal(model.heal(h1),null,'idempotent');
});

test('Regression: re-adding a repeat to a detached first occurrence picks a free series id and advances normally',()=>{
  const s=model.seriesOf(ID), gymNext=model.occId(s,1);
  let src=repeating({unit:'day'});
  // Detach Gym -> Bike ("This one only"): Gym continues at gymNext, Bike keeps ID with rec: null.
  src=model.edit(src,ID,{title:'Bike',only:true},100,150);
  assert.ok(src[gymNext] && src[gymNext].title==='Gym');
  assert.equal(src[ID].rec,null);
  // Make Bike weekly: must NOT reuse s (which collides with gymNext).
  src=model.edit(src,ID,{rec:model.rule({unit:'week'},T,ID)},150,200);
  const bikeS=src[ID].rec.s;
  assert.notEqual(bikeS,s,'detached row gets a non-colliding series id');
  src=model.edit(src,ID,{done:T},200,250);
  const bikeNext=model.occId(bikeS,1);
  assert.ok(src[bikeNext] && src[bikeNext].title==='Bike' && src[bikeNext].day==='2026-12-23','Bike weekly successor created');
  assert.equal(src[gymNext].title,'Gym','original Gym series untouched');
});

test('Regression: offline parent rename before completion beats an earlier un-renamed completion on the successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'}); // title: 'Gym'
  const devA=model.edit(base,ID,{done:T},100,200);
  let devB=model.edit(base,ID,{title:'Bike'},100,240);
  devB=model.edit(devB,ID,{done:T},240,300);
  const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
  eq(m1,m2);
  assert.equal(m1[ID].title,'Bike');
  assert.equal(m1[S].title,'Bike','successor inherits Bike rather than losing to alphabetical Gym');
  // Also holds after Undo -> rename -> re-complete merged with stale retracted copy ("Water ferns" vs "Water plants").
  let u=model.edit(repeating({unit:'day'},{fields:{title:'Water plants'}}),ID,{done:T},100,200);
  const staleCopy=u[S];
  u=model.edit(u,ID,{done:''},200,220);
  u=model.edit(u,ID,{title:'Water ferns'},220,250);
  u=model.edit(u,ID,{done:T},250,300);
  assert.equal(model.merge(u,{[S]:staleCopy})[S].title,'Water ferns');
});

test('Regression: heal() retracts an untouched successor left behind when a later completion passes until',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day',until:'2026-12-17'}); // day: 2026-12-16, until: 2026-12-17
  const devA=model.edit(base,ID,{done:'2026-12-16'},100,200); // generates S for 2026-12-17
  const devB=model.edit(base,ID,{done:'2026-12-17'},100,300); // nextDay is null (past until)
  assert.ok(devA[S]); assert.equal(devB[S],undefined);
  const merged=model.merge(devA,devB);
  const healed=model.heal(merged);
  assert.ok(healed,'heal retracts the phantom Dec 17 occurrence');
  assert.equal(model.isLive(healed[S]),false);
  assert.equal(model.groups(healed,'2026-12-16').later.length,0);
  assert.equal(model.heal(healed),null,'idempotent');
});

test('Regression: Undo of Remove on a skipped or completed first occurrence keeps its series id and creates no duplicate',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T,skip:true,star:false},100,200);
  const before=src[ID];
  assert.ok(model.isLive(src[S]));
  src=model.edit(src,ID,{removed:true},200,250);
  // Undo (restore with original rule and skip state)
  src=model.edit(src,ID,{restore:true,title:before.title,day:before.day,done:before.done,skip:true,star:false,rec:before.rec},250,300);
  assert.equal(src[ID].rec.s,s,'restored row keeps its original series id');
  assert.equal(model.heal(src),null,'heal creates no duplicate successor');
  assert.equal(model.groups(src,T).later.length,1,'exactly one upcoming occurrence');
});

test('Regression: offline repeat rule change or stop propagates in heal() to untouched successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  // Case A: device A completes daily at 200; device B changes rule to monthly at 250 (and at 150).
  for (const editStamp of [150,250]) {
    const devA=model.edit(base,ID,{done:T},100,200);
    const devB=model.edit(base,ID,{rec:model.rule({unit:'month'},T,ID,base[ID].rec)},100,editStamp);
    const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
    eq(m1,m2);
    const h1=model.heal(m1), h2=model.heal(m2);
    assert.ok(h1 && h2,'heal updates untouched successor to monthly');
    eq(h1,h2);
    assert.equal(h1[S].rec.unit,'month');
    assert.equal(h1[S].day,'2027-01-16');
    assert.equal(model.heal(h1),null,'idempotent');
  }
  // Case B: device A completes daily at 200; device B stops repeating (rec: null) at 150 or 250.
  for (const editStamp of [150,250]) {
    const devA=model.edit(base,ID,{done:T},100,200);
    const devB=model.edit(base,ID,{rec:null},100,editStamp);
    const m1=model.merge(devA,devB), m2=model.merge(devB,devA);
    eq(m1,m2);
    const h1=model.heal(m1), h2=model.heal(m2);
    assert.ok(h1 && h2,'heal retracts untouched successor when parent stopped repeating');
    eq(h1,h2);
    assert.equal(model.isLive(h1[S]),false);
    assert.equal(model.groups(h1,T).later.length,0);
    assert.equal(model.heal(h1),null,'idempotent');
  }
  // Control: "This one only" detach + later completion MUST NOT retract the detached series successor.
  let det=model.edit(base,ID,{title:'Solo',only:true},100,200);
  det=model.edit(det,ID,{done:T},200,250);
  assert.equal(model.heal(det),null,'detached series stays alive after detached occurrence completes');
  assert.equal(model.isLive(det[S]),true);
});

test('Regression: completing a recurring task after deleting 40 steps produces an empty successor that accepts new steps',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'});
  const add40={}, del40={};
  for (let i=0;i<40;i++) {
    const sid='s'+i.toString(16).padStart(8,'0');
    add40[sid]={text:'Step '+i};
    del40[sid]={del:true};
  }
  src=model.edit(src,ID,{steps:add40},100,150);
  src=model.edit(src,ID,{steps:del40},150,200);
  src=model.edit(src,ID,{done:T},200,250);
  assert.equal(src[S].steps,undefined,'successor inherits zero deleted step tombstones');
  const withNew=model.edit(src,S,{steps:{sdeadbeef:{text:'Fresh step'}}},250,300);
  assert.ok(withNew,'successor accepts new steps normally');
  eq(model.steps.list(withNew[S]).map(x=>x.text),['Fresh step']);
});

test('Regression: regenerating a previously tombstoned-and-restored successor preserves restoredAt and satisfies merge(out, before) === out',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'});
  // 1. Tick task -> creates S.
  src=model.edit(src,ID,{done:T,star:false},100,200);
  // 2. Explicitly remove S -> tombstone.
  src=model.edit(src,S,{removed:true},200,250);
  // 3. Untick, then tick again -> S restored with restoredAt.
  src=model.edit(src,ID,{done:'',star:false},200,300);
  const afterRestore=model.edit(src,ID,{done:T,star:false},300,350);
  assert.equal(afterRestore[S].restoredAt,350);
  // 4. Untick (retracts S with retract=1 inside explicit life restoredAt=350) -> tick again (revives S with rev=2, keeping restoredAt=350).
  const retracted=model.edit(afterRestore,ID,{done:'',star:false},350,400);
  assert.equal(retracted[S].retract,1); assert.equal(retracted[S].restoredAt,350); assert.equal(retracted[S].day,undefined);
  assert.equal(model.isLive(retracted[S]),false);
  const final=model.edit(retracted,ID,{done:T,star:false},400,450);
  assert.equal(final[S].restoredAt,350,'explicit life preserved in restoredAt');
  assert.equal(final[S].rev,2,'regenerated successor advances past retract counter via rev');
  assert.equal(model.isLive(final[S]),true);
  // Strict monotonicity against every prior state: merging with retracted or afterRestore never reverts final.
  eq(model.merge(final,retracted),final,'merge(final, retracted) === final');
  eq(model.merge(retracted,final),final,'merge(retracted, final) === final');
  eq(model.merge(final,afterRestore),final,'merge(final, afterRestore) === final');
  assert.equal(model.heal(final),null,'heal settles immediately with zero ping-pong');
  // Also verify heal() path when revoking and re-completing offline.
  const offlineDone=model.merge(retracted,{[ID]:{...retracted[ID],done:T,doneAt:460,t:460}});
  const healed=model.heal(offlineDone);
  assert.ok(healed);
  assert.equal(healed[S].restoredAt,350,'heal keeps explicit life in restoredAt');
  assert.equal(healed[S].rev,2,'heal advances past retract counter via rev');
  eq(model.merge(healed,offlineDone),healed,'merge(healed, before) === healed');
  assert.equal(model.heal(healed),null);
});

test('Regression: heal() propagates offline parent title, note, deadline, and checklist edits onto untouched successors',()=>{
  const s=model.seriesOf(ID), S1=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'day'},{fields:{title:'Water plants',note:'Tap water',deadline:'2026-12-18',steps:{s00000001:{text:'Ferns'}}}});
  // Device A edits title, note, deadline, and checklist offline at 250.
  const devA=model.edit(base,ID,{title:'Water ferns',note:'Rainwater',deadline:'2026-12-20',steps:{s00000001:{text:'Boston ferns'},s00000002:{text:'Orchids'}}},100,250);
  // Device B completes the original occurrence at 200.
  const devB=model.edit(base,ID,{done:T,star:false},100,200);
  for (const merged of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const healed=model.heal(merged);
    assert.ok(healed,'heal reconciles offline parent edits onto untouched successor');
    assert.equal(healed[S1].title,'Water ferns');
    assert.equal(healed[S1].note,'Rainwater');
    assert.equal(healed[S1].deadline,'2026-12-21');
    eq(model.steps.list(healed[S1]).map(x=>x.text),['Boston ferns','Orchids']);
    eq(model.merge(healed,merged),healed,'strict monotonicity: merge(healed, merged) === healed');
    assert.equal(model.heal(healed),null,'heal is idempotent');
    // Completing S1 carries all edits onto S2 as well.
    const next=model.edit(healed,S1,{done:'2026-12-17',star:false},healed[S1].t,400);
    assert.equal(next[S2].title,'Water ferns');
    assert.equal(next[S2].note,'Rainwater');
    assert.equal(next[S2].deadline,'2026-12-22');
    eq(model.steps.list(next[S2]).map(x=>x.text),['Boston ferns','Orchids']);
  }
});

test('Regression: old-release round-trip (stripping unknown fields) never causes a heal() loop on undo + re-complete',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let cur=repeating({unit:'day'});
  cur=model.edit(cur,ID,{done:'2026-12-16',star:false},100,200);
  // Simulate acc9f52 stripping unknown fields (rec, recAt, genDayAt, editAt) on an unmoved generated row (dayAt absent).
  const oldRelease={
    [ID]:{title:cur[ID].title,day:cur[ID].day,done:cur[ID].done,doneAt:cur[ID].doneAt,star:false,issue:'',t:cur[ID].t},
    [S]:{title:cur[S].title,day:cur[S].day,done:'',star:false,issue:'',t:cur[S].t}
  };
  let synced=model.merge(cur,oldRelease);
  assert.equal(model.heal(synced),null);
  // Undo on the 18th, then complete again on the 18th -> next occurrence must be Dec 19 and survive server sync.
  synced=model.edit(synced,ID,{done:'',star:false},synced[ID].t,300);
  synced=model.edit(synced,ID,{done:'2026-12-18',star:false},synced[ID].t,400);
  assert.equal(synced[S].day,'2026-12-19');
  const mergedWithOld=model.merge(synced,oldRelease);
  assert.equal(mergedWithOld[S].day,'2026-12-19','regenerated day beats stripped old-release copy');
  eq(mergedWithOld,synced,'strict monotonicity against stripped server copy');
  assert.equal(model.heal(mergedWithOld),null,'zero heal ping-pong');
  // Hostile genDayAt alongside dayAt is dropped by valid() so merge(a,a) === merge(a).
  const hostile={[ID]:{title:'H',day:T,dayAt:100,genDayAt:50,done:'',star:false,issue:'',t:100}};
  eq(model.merge(hostile,hostile),model.merge(hostile));
});

test('Regression: undo + concurrent rename + intermediate heal converges to one open task in every merge order',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const doneA=model.edit(base,ID,{done:T,star:false},100,200);
  const undoA=model.edit(doneA,ID,{done:'',star:false},200,250);
  const renB=model.edit(base,ID,{title:'Gym updated'},100,300);
  // Order 1: merge completion + rename, heal(), then merge undo, then heal().
  let o1=model.merge(doneA,renB);
  o1=model.heal(o1)||o1;
  o1=model.merge(o1,undoA);
  o1=model.heal(o1)||o1;
  // Order 2: merge undo + rename directly.
  let o2=model.merge(undoA,renB);
  o2=model.heal(o2)||o2;
  assert.equal(model.isLive(o1[ID]),true);
  assert.equal(o1[ID].done,'');
  assert.equal(model.isLive(o1[S]),false,'pristine successor retracted when parent is open');
  assert.equal(model.isLive(o2[S]),false);
  assert.equal(model.heal(o1),null);
  assert.equal(model.heal(o2),null);
});

test('Regression: stopping then restarting a series offline with intermediate heal() still schedules the next occurrence',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const devA=model.edit(base,ID,{done:T,star:false},100,200);
  const devB1=model.edit(base,ID,{rec:null},100,250);
  const devB2=model.edit(devB1,ID,{rec:model.rule({unit:'week'},T,ID)},250,300);
  // Intermediate merge + heal after stop, then merge restart + heal.
  let mid=model.merge(devA,devB1);
  mid=model.heal(mid)||mid;
  assert.equal(model.isLive(mid[S]),false,'stopped series retracts successor');
  let fin=model.merge(mid,devB2);
  fin=model.heal(fin)||fin;
  assert.equal(model.isLive(fin[S]),true,'restarted weekly series schedules next week');
  assert.equal(fin[S].rec.unit,'week');
  assert.equal(fin[S].day,'2026-12-23');
  assert.equal(model.heal(fin),null);
});

test('Regression: removing an open series while another offline device completed 2+ occurrences ends the whole series',()=>{
  const s=model.seriesOf(ID), S1=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'day'});
  let devA=model.edit(base,ID,{done:T,star:false},100,200);
  devA=model.edit(devA,S1,{done:'2026-12-17',star:false},200,250);
  assert.ok(model.isLive(devA[S2]));
  const devB=model.edit(base,ID,{removed:true},100,300);
  let merged=model.merge(devA,devB);
  merged=model.heal(merged)||merged;
  assert.equal(merged[ID].removed,true);
  assert.equal(merged[S1].removed,true);
  assert.equal(merged[S2].removed,true,'occurrence 2 is tombstoned too');
  assert.equal(model.groups(merged,T).later.length,0);
  assert.equal(model.heal(merged),null);
  // Control: removing a COMPLETED occurrence from Done does NOT kill future occurrences.
  let doneDel=model.edit(devA,S1,{removed:true},250,350);
  assert.equal(model.heal(doneDel),null);
  assert.equal(model.isLive(doneDel[S2]),true,'Delete from Done leaves occurrence 2 alive');
});

test('Regression: complete -> undo -> re-complete + rename with intermediate heals revives successor and settles in one pass',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const c1=model.edit(base,ID,{done:T,star:false},100,200);
  const u1=model.edit(c1,ID,{done:'',star:false},200,250);
  const c2=model.edit(u1,ID,{done:T,star:false},250,300);
  const ren=model.edit(base,ID,{title:'Gym renamed'},100,400);
  // Intermediate path: merge(c1, ren) -> heal -> merge(u1) -> heal -> merge(c2) -> heal.
  let m=model.merge(c1,ren);
  m=model.heal(m)||m;
  m=model.merge(m,u1);
  m=model.heal(m)||m;
  assert.equal(model.isLive(m[S]),false);
  m=model.merge(m,c2);
  m=model.heal(m)||m;
  assert.equal(model.isLive(m[S]),true,'re-completed series revives its successor');
  assert.equal(m[S].title,'Gym renamed');
  assert.equal(m[S].day,'2026-12-17');
  assert.equal(model.heal(m),null,'idempotent');
  // Single-pass tombstone promotion on a 3-occurrence chain (occ 1 t=112 end, occ 2 t=124 plain, occ 3 t=112 end).
  const S1=model.occId(s,1), S2=model.occId(s,2), S3=model.occId(s,3);
  const chain={[S1]:{removed:true,t:112,end:true},[S2]:{removed:true,t:124},[S3]:{removed:true,t:112,end:true}};
  const h=model.heal(chain);
  assert.ok(h);
  assert.equal(h[S2].end,true); assert.equal(h[S2].t,124);
  assert.equal(h[S3].t,124,'promoted in one single pass');
  assert.equal(model.heal(h),null,'strictly idempotent in one pass');
});

test('Regression: multiple detaches on one task preserve every earlier detached series after reload/heal',()=>{
  const s0=model.seriesOf(ID), S0=model.occId(s0,1);
  let src=repeating({unit:'day'});
  // Detach 1: rename -> Bike ("This one only"); daily series continues at S0.
  src=model.edit(src,ID,{title:'Bike',only:true},100,150);
  assert.ok(model.isLive(src[S0]) && src[S0].det===true);
  // Make Bike weekly -> picks s1, then detach again ("This one only"); weekly continues at S1.
  src=model.edit(src,ID,{rec:model.rule({unit:'week'},T,ID)},150,200);
  const s1=src[ID].rec.s, S1=model.occId(s1,1);
  src=model.edit(src,ID,{title:'Swim',only:true},200,250);
  assert.ok(model.isLive(src[S1]) && src[S1].det===true);
  // Make Swim monthly, stop repeating, and complete Swim.
  src=model.edit(src,ID,{rec:model.rule({unit:'month'},T,ID)},250,300);
  src=model.edit(src,ID,{rec:null},300,350);
  src=model.edit(src,ID,{done:T,star:false},350,400);
  assert.equal(model.heal(src),null,'heal leaves both detached series untouched');
  assert.equal(model.isLive(src[S0]),true,'original daily series survives');
  assert.equal(model.isLive(src[S1]),true,'second weekly series survives');
});

test('Regression: stopping repetition ("All upcoming") clears repeat on an edited tomorrow occurrence while keeping its note',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T,star:false},100,200);
  src=model.edit(src,S,{note:'Bring towel'},200,250);
  src=model.edit(src,ID,{done:'',star:false},200,300);
  assert.ok(model.isLive(src[S]) && src[S].note==='Bring towel');
  // Choose "Doesn't repeat" with "All upcoming" on today's occurrence.
  src=model.edit(src,ID,{rec:null},300,350);
  assert.equal(src[ID].rec,null);
  assert.equal(model.isLive(src[S]),true,'edited tomorrow occurrence stays alive');
  assert.equal(src[S].note,'Bring towel','note is preserved');
  assert.equal(src[S].rec,null,'tomorrow occurrence no longer repeats');
  assert.equal(model.heal(src),null);
  const doneS=model.edit(src,S,{done:'2026-12-17',star:false},src[S].t,400);
  assert.equal(doneS[S2],undefined,'completing tomorrow creates no further occurrences');
});

test('Regression: merge-produced Someday + rec row never advances or heals into a dated successor',()=>{
  const base=model.edit({},ID,{title:'Learn cello',day:T},0,100);
  const devA=model.edit(base,ID,{rec:model.rule({unit:'day'},T,ID)},100,200);
  const devB=model.edit(base,ID,{day:model.SOMEDAY,star:false},100,300);
  const merged=model.merge(devA,devB);
  assert.equal(model.isSomeday(merged[ID]),true);
  assert.ok(merged[ID].rec);
  const done=model.edit(merged,ID,{done:T,star:false},merged[ID].t,400);
  assert.ok(done);
  assert.equal(Object.keys(done).length,1,'completing a Someday row creates no successor');
  assert.equal(model.heal(done),null,'heal creates no successor for a Someday row');
  // Also test corrupt duplicate (s, n) claimant hardening: heal() never loops.
  const dupB='p-222222222222222222222222';
  const r=model.rule({unit:'day'},T,ID);
  let dup=model.edit({},ID,{title:'A',day:T,rec:r},0,100);
  dup=model.edit(dup,dupB,{title:'B',day:T,rec:r},0,100);
  dup=model.edit(dup,dupB,{done:T,star:false},100,200);
  assert.equal(model.heal(dup),null,'duplicate (s, n) claimants settle immediately without looping');
});

test('Regression: offline parent rule change and step deletion reconcile onto an edited successor while preserving its note',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day',every:10,after:true},{fields:{steps:{s00000001:{text:'Filter'},s00000002:{text:'Wipe'}}}});
  // Device A completes and edits the successor's note offline.
  let devA=model.edit(base,ID,{done:T,star:false},100,200);
  devA=model.edit(devA,S,{note:'Bring gloves'},200,250);
  // Device B changes parent to monthly and deletes step 1 offline.
  const devB=model.edit(base,ID,{rec:model.rule({unit:'month'},T,ID,base[ID].rec),steps:{s00000001:{del:true}}},100,220);
  for (const merged of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const healed=model.heal(merged);
    assert.ok(healed);
    assert.equal(healed[S].note,'Bring gloves','explicit successor note edit preserved');
    assert.equal(healed[S].rec.unit,'month','parent monthly rule reconciled onto successor');
    assert.equal(healed[S].day,'2027-01-16','successor day follows monthly rule since user never moved day');
    eq(model.steps.list(healed[S]).map(x=>x.text),['Wipe'],'deleted parent step removed');
    eq(model.merge(healed,merged),healed,'strict monotonicity');
    assert.equal(model.heal(healed),null,'single-call fixpoint');
  }
});

test('Regression: removing a reopened open repeating task preserves an edited tomorrow occurrence while ending its repeat',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T,star:false},100,200);
  src=model.edit(src,S,{note:'Keep this note'},200,250);
  src=model.edit(src,ID,{done:'',star:false},200,300);
  // Remove the reopened open task (e.g. from Desk -> "Task removed. It will not repeat.")
  src=model.edit(src,ID,{removed:true},300,350);
  assert.equal(src[ID].removed,true);
  assert.equal(model.isLive(src[S]),true,'edited tomorrow occurrence survives');
  assert.equal(src[S].note,'Keep this note','note preserved');
  assert.equal(src[S].rec,null,'inherited repeat ended');
  assert.equal(model.heal(src),null);
  const doneS=model.edit(src,S,{done:'2026-12-17',star:false},src[S].t,400);
  assert.equal(doneS[S2],undefined,'completing tomorrow generates no further occurrences');
});

test('Regression: offline rule change recalculates unedited end and deadline on an edited successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19',deadline:'2026-12-20'}});
  let devA=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  devA=model.edit(devA,S,{note:'Bring charger'},200,250);
  const devB=model.edit(base,ID,{rec:model.rule({unit:'week'},'2026-12-18',ID,base[ID].rec)},100,220);
  for (const merged of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(merged);
    assert.ok(h);
    assert.equal(h[S].day,'2026-12-25');
    assert.equal(h[S].end,'2026-12-26','end shifted with nominal date');
    assert.equal(h[S].deadline,'2026-12-27','deadline shifted with nominal date');
    assert.equal(h[S].note,'Bring charger','note preserved');
    assert.equal(model.heal(h),null);
    const next=model.edit(h,S,{done:'2026-12-25',star:false},h[S].t,400);
    assert.equal(next[S2].day,'2027-01-01');
    assert.equal(next[S2].end,'2027-01-02');
    assert.equal(next[S2].deadline,'2027-01-03');
  }
});

test('Regression: offline stop at earlier clock still clears untouched inherited repeat on edited successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'day'});
  const devA=model.edit(base,ID,{rec:null},100,180);
  let devB=model.edit(base,ID,{done:T,star:false},100,200);
  devB=model.edit(devB,S,{note:'Edited note'},200,210);
  for (const merged of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(merged);
    assert.ok(h);
    assert.equal(h[ID].rec,null);
    assert.equal(h[S].note,'Edited note');
    assert.equal(h[S].rec,null,'inherited repeat cleared despite earlier stop clock');
    assert.equal(model.heal(h),null);
    const fin=model.edit(h,S,{done:'2026-12-17',star:false},h[S].t,300);
    assert.equal(fin[S2],undefined);
  }
});

test('Regression: Undo retraction omits day (rday) so older clients drop it (zero phantom tasks) and survives old-release round-trips',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T,star:false},100,200);
  const undone=model.edit(src,ID,{done:'',star:false},200,250);
  assert.equal(undone[S].retract,1,'retract counter hides pristine successor');
  assert.equal(undone[S].day,undefined,'omitting day makes acc9f52 valid() return null (zero phantom tasks)');
  assert.equal(undone[S].rday,'2026-12-17');
  assert.equal(model.isLive(undone[S]),false);
  // Simulate acc9f52 valid(): drops the row lacking day (zero phantom tasks) and keeps parent.
  const oldSeen={[ID]:{title:undone[ID].title,day:undone[ID].day,done:'',doneAt:undone[ID].doneAt,star:false,issue:'',t:undone[ID].t}};
  const back=model.merge(undone,oldSeen);
  eq(back[S],undone[S],'retracted row survives old-release round-trip without turning into an explicit delete');
  assert.equal(model.groups(back,T).later.length,0);
  // Re-completing revives cleanly and survives another old-release round-trip without losing rec.
  const recompleted=model.edit(back,ID,{done:T,star:false},back[ID].t,300);
  assert.equal(model.isLive(recompleted[S]),true);
  assert.equal(recompleted[S].rev,2);
  assert.equal(recompleted[S].restoredAt,undefined);
  const strippedRev={...oldSeen,[ID]:{...oldSeen[ID],done:T,doneAt:300,t:300},
    [S]:{title:recompleted[S].title,day:recompleted[S].day,dayAt:recompleted[S].dayAt,done:'',star:false,issue:'',t:recompleted[S].t}};
  const mergedRev=model.merge(recompleted,strippedRev);
  eq(mergedRev[S].rec,recompleted[S].rec,'revived occurrence keeps rec across old-release round-trip');
});

test('Regression: repeated Undo (reopen -> complete -> reopen) never erases offline edits on the successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{fields:{steps:{s00000001:{text:'Warm up'}}}});
  const done=model.edit(base,ID,{done:T,star:false},100,200);
  // Device A: reopen -> complete -> reopen (retract counter reaches 3).
  let devA=model.edit(done,ID,{done:'',star:false},200,250);
  devA=model.edit(devA,ID,{done:T,star:false},250,300);
  devA=model.edit(devA,ID,{done:'',star:false},300,350);
  assert.equal(devA[S].retract,3);
  assert.equal(model.isLive(devA[S]),false);
  // Device B (offline): adds a note and ticks a checklist step on tomorrow's occurrence.
  const devB=model.edit(done,S,{note:'B note',steps:{s00000001:{on:true}}},200,400);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    assert.equal(model.isLive(m[S]),true,'user-edited successor beats repeated automatic retraction');
    assert.equal(m[S].note,'B note');
    assert.equal(m[S].steps.s00000001.on,true);
    assert.equal(model.heal(m),null);
  }
});

test('Regression: old-release write-back never wipes note, deadline, checklist, or repeat rule from an edited successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T,star:false},100,200);
  const edited=model.edit(done,S,{note:'Kit',deadline:'2026-12-20',steps:{s00000001:{text:'Pack bag'}}},200,300);
  assert.equal(edited[S].restoredAt,undefined,'editing a generated occurrence never inflates restoredAt');
  // Simulate acc9f52 stripping all new fields on both parent and successor while renaming the parent.
  const oldTab={
    [ID]:{title:'Renamed',titleAt:400,day:T,done:T,doneAt:200,star:false,issue:'',t:400},
    [S]:{title:edited[S].title,day:edited[S].day,dayAt:edited[S].dayAt,done:'',star:false,issue:'',t:edited[S].t}
  };
  for (const merged of [model.merge(edited,oldTab),model.merge(oldTab,edited)]) {
    const healed=model.heal(merged)||merged;
    assert.equal(healed[S].note,'Kit','note preserved across acc9f52 write-back');
    assert.equal(healed[S].deadline,'2026-12-20','deadline preserved across acc9f52 write-back');
    eq(model.steps.list(healed[S]).map(x=>x.text),['Pack bag'],'checklist preserved across acc9f52 write-back');
    assert.equal(healed[S].rec.unit,'day','repeat rule preserved across acc9f52 write-back');
    assert.equal(healed[S].title,'Renamed','parent rename propagated onto successor');
    const next=model.edit(healed,S,{done:'2026-12-17',star:false},healed[S].t,500);
    assert.ok(next[S2] && next[S2].rec,'series continues normally');
  }
});

test('Regression: offline stop + intermediate heal followed by offline restart restores weekly repeat on an edited successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const done=model.edit(base,ID,{done:T,star:false},100,200);
  const edited=model.edit(done,S,{note:'Kit'},200,300);
  const stop=model.edit(base,ID,{rec:null},100,350);
  const restart=model.edit(stop,ID,{rec:model.rule({unit:'week'},T,ID)},350,400);
  // Fast path (merge final restart directly) and slow path (intermediate merge + heal after stop, then restart).
  const fast=model.heal(model.merge(edited,restart))||model.merge(edited,restart);
  const mid=model.heal(model.merge(edited,stop))||model.merge(edited,stop);
  assert.equal(mid[S].rec,null);
  assert.equal(mid[S].recAuto,350,'auto-cleared stop is marked rank-0 recAuto');
  const slow=model.heal(model.merge(mid,restart))||model.merge(mid,restart);
  assert.equal(fast[S].rec.unit,'week');
  assert.equal(slow[S].rec.unit,'week','restarted weekly repeat reconciles past intermediate auto-stop');
  assert.equal(slow[S].day,'2026-12-23');
  assert.equal(slow[S].note,'Kit','user note on successor preserved');
  assert.equal(slow[S].recAuto,undefined,'recAuto cleared once repeat resumes');
  assert.equal(model.heal(slow),null,'idempotent');
  for (const m of [model.merge(fast,slow),model.merge(slow,fast)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].rec.unit,'week','fast and slow devices converge to weekly repeat');
  }
  // Even if the note edit had a higher clock than the restart, restart still reconciles onto the edited successor.
  const laterNote=model.edit(done,S,{note:'Late note'},200,500);
  const midLate=model.heal(model.merge(laterNote,stop))||model.merge(laterNote,stop);
  const slowLate=model.heal(model.merge(midLate,restart))||model.merge(midLate,restart);
  assert.equal(slowLate[S].rec.unit,'week');
  assert.equal(slowLate[S].note,'Late note');
  // Control: an explicit user stop directly on S stays stopped even if parent restarts.
  const explicitStopOnS=model.edit(edited,S,{rec:null},300,360);
  assert.equal(explicitStopOnS[S].recAuto,undefined);
  const mExp=model.merge(explicitStopOnS,restart);
  assert.equal((model.heal(mExp)||mExp)[S].rec,null,'explicit user stop on successor is never overwritten by heal');
});

test('Regression: a completed occurrence merged from an old release with skewed clock is never treated as pristine',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T,star:false},100,200);
  // Old release completed S at t=150 (skewed behind rec.g=200), so S.t stays 200 and editAt is absent, but done is set.
  const oldDone={[S]:{title:'Gym',day:'2026-12-17',done:'2026-12-17',doneAt:150,star:false,issue:'',t:150}};
  const merged=model.merge(done,oldDone);
  assert.equal(merged[S].done,'2026-12-17');
  const reopened=model.edit(merged,ID,{done:'',star:false},200,250);
  assert.equal(model.isLive(reopened[S]),true,'completed successor is never retracted as pristine');
  assert.equal(reopened[S].done,'2026-12-17');
});

test('Regression: switching a second occurrence to a new weekly series offline retracts the obsolete daily successor',()=>{
  const s=model.seriesOf(ID), S1=model.occId(s,1), S2=model.occId(s,2);
  let base=repeating({unit:'day'});
  base=model.edit(base,ID,{done:T,star:false},100,200);
  const devA=model.edit(base,S1,{done:'2026-12-17',star:false},200,300);
  assert.equal(model.isLive(devA[S2]),true);
  let devB=model.edit(base,S1,{rec:null},200,350);
  devB=model.edit(devB,S1,{rec:model.rule({unit:'week'},'2026-12-17',S1)},350,400);
  const sNew=devB[S1].rec.s, W1=model.occId(sNew,1);
  assert.notEqual(sNew,s);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(m);
    assert.ok(h);
    assert.equal(model.isLive(h[S2]),false,'obsolete daily occurrence retracted');
    assert.equal(model.isLive(h[W1]),true,'new weekly occurrence scheduled');
    assert.equal(h[W1].rec.unit,'week');
    assert.equal(h[W1].day,'2026-12-24');
    assert.equal(model.heal(h),null,'single-call fixpoint');
  }
});

test('Regression: old-release completions and renames on edited or revived generated occurrences survive merge and heal',()=>{
  const s=model.seriesOf(ID), S1=model.occId(s,1), S2=model.occId(s,2);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T,star:false},100,200);
  const edited=model.edit(done,S1,{note:'Bring towel',deadline:'2026-12-20',steps:{s00000001:{text:'Pack'}}},200,300);
  const oldCompleted={
    [ID]:{title:done[ID].title,day:T,done:T,doneAt:200,star:false,issue:'',t:200},
    [S1]:{title:'Gym done on old tab',titleAt:400,day:'2026-12-17',dayAt:200,done:'2026-12-17',doneAt:400,star:false,issue:'',t:400}
  };
  for (const m of [model.merge(edited,oldCompleted),model.merge(oldCompleted,edited)]) {
    assert.equal(m[S1].done,'2026-12-17','old-release completion preserved');
    assert.equal(m[S1].title,'Gym done on old tab','old-release rename preserved');
    assert.equal(m[S1].note,'Bring towel','note preserved');
    assert.equal(m[S1].deadline,'2026-12-20','deadline preserved');
    assert.equal(m[S1].rec.unit,'day','repeat rule preserved');
    const h=model.heal(m);
    assert.ok(h && model.isLive(h[S2]),'heal schedules next occurrence after old-release completion');
    assert.equal(model.heal(h),null);
  }
  // Corrupt junk map with closed Someday row sharing seriesOf(id) alongside a live done claimant settles in 1 pass.
  const junk={
    [ID]:{title:'Someday',day:model.SOMEDAY,done:T,doneAt:200,star:false,issue:'',t:200},
    'p-222222222222222222222222':{title:'Real',day:T,done:T,doneAt:200,star:false,issue:'',t:200,rec:model.rule({unit:'day'},T,ID),recAt:100}
  };
  const hj=model.heal(junk);
  assert.ok(hj);
  assert.equal(model.heal(hj),null,'activeNext prevents Pass 1 / Pass 2 ping-pong on corrupt data');
});

test('Regression: old-release rename/time/tag edit on a generated occurrence survives concurrent Undo + re-completion',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T,star:false},100,200);
  const undo=model.edit(done,ID,{done:'',star:false},200,300);
  // Old release (acc9f52) lacks editAt, so its edit raises t > rec.g with title/time/tags clocks.
  const oldEdit={
    [ID]:{title:done[ID].title,day:T,done:T,doneAt:200,star:false,issue:'',t:200},
    [S]:{title:'Revised',titleAt:400,day:'2026-12-17',dayAt:200,done:'',star:false,issue:'',time:'12:00',timeAt:400,tags:['z'],tagsAt:400,t:400}
  };
  for (const m of [model.merge(oldEdit,undo),model.merge(undo,oldEdit)]) {
    const v=model.heal(m)||m;
    assert.equal(model.isLive(v[S]),true,'old-release edit beats automatic retraction');
    assert.equal(v[S].title,'Revised');
    assert.equal(v[S].time,'12:00');
    eq(v[S].tags,['z']);
    const reclosed=model.heal(model.edit(v,ID,{done:T,star:false},v[ID].t,500))||model.edit(v,ID,{done:T,star:false},v[ID].t,500);
    assert.equal(reclosed[S].title,'Revised','re-completing parent preserves old-release edits');
    assert.equal(reclosed[S].time,'12:00');
    eq(reclosed[S].tags,['z']);
  }
});

test('Regression: converting a repeating task to an event offline retracts its pristine successor (and clears edited repeat)',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'});
  const done=model.edit(base,ID,{done:T,star:false},100,200);
  const asEvent=model.edit(base,ID,{kind:'event',rec:null,star:false},100,300);
  for (const m of [model.merge(done,asEvent),model.merge(asEvent,done)]) {
    const h=model.heal(m);
    assert.ok(h,'heal retracts successor when parent became an event');
    assert.equal(model.isLive(h[S]),false,'pristine recurring successor retracted');
    assert.equal(model.groups(h,T).later.length,0);
    assert.equal(model.heal(h),null,'single-call fixpoint');
  }
  // If tomorrow's occurrence was already edited with a note, preserve its note while stopping its repeat.
  const editedS=model.edit(done,S,{note:'Keep note'},200,250);
  const hm=model.heal(model.merge(editedS,asEvent));
  assert.ok(hm);
  assert.equal(model.isLive(hm[S]),true);
  assert.equal(hm[S].note,'Keep note');
  assert.equal(hm[S].rec,null,'inherited repeat cleared after parent converted to event');
  assert.equal(model.heal(hm),null);
});

test('Regression: a day move made after stopping repeat on a generated occurrence still beats an earlier move',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T,star:false},100,200);
  // Device A moves S's day at t=250.
  const devA=model.edit(done,S,{day:'2026-12-20'},200,250);
  // Device B stops repeat on S at t=260, then moves S's day at t=300.
  let devB=model.edit(done,S,{rec:null},200,260);
  devB=model.edit(devB,S,{day:'2026-12-22'},260,300);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    assert.equal(m[S].day,'2026-12-22','newer day move after stopping repeat wins');
  }
});

test('Regression: removing and restoring a completed parent never overwrites edits on tomorrow\'s occurrence on heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'},{fields:{note:'Original note',steps:{s00000001:{text:'Original step'}}}});
  src=model.edit(src,ID,{done:T,star:false},100,200);
  src=model.edit(src,S,{note:'Tomorrow note',steps:{s00000001:{text:'Tomorrow step'}}},200,250);
  const removed=model.edit(src,ID,{removed:true},200,300);
  const restored=model.edit(removed,ID,{title:'Gym',day:T,done:T,star:false,note:'Original note',rec:src[ID].rec,
    steps:{s00000001:{text:'Original step',order:0}},removed:false,restore:true},300,350);
  assert.equal(restored[ID].restoredAt,350);
  assert.equal(model.heal(restored),null,'heal leaves tomorrow\'s edits alone after parent restore');
  assert.equal(restored[S].note,'Tomorrow note');
  eq(model.steps.list(restored[S]).map(x=>x.text),['Tomorrow step']);
});

test('Regression: old-release reschedule back from Someday beats an earlier Someday move on a generated occurrence',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const done=model.edit(repeating({unit:'day'}),ID,{done:T,star:false},100,200);
  const toSomeday=model.edit(done,S,{day:model.SOMEDAY,rec:null,star:false},200,300);
  // Old release (acc9f52) moves S back from Someday to T at t=400 (stamps dayAt=400).
  const oldMove={
    [ID]:{title:done[ID].title,day:T,done:T,doneAt:200,star:false,issue:'',t:200},
    [S]:{title:done[S].title,day:T,dayAt:400,done:'',star:false,issue:'',t:400}
  };
  for (const m of [model.merge(toSomeday,oldMove),model.merge(oldMove,toSomeday)]) {
    assert.equal(m[S].day,T,'newer old-release reschedule from Someday wins');
    assert.equal(m[S].dayAt,400);
  }
});

test('Regression: detaching onto an already-live edited successor marks it detached so restarting weekly keeps the daily series',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'});
  src=model.edit(src,ID,{done:T,star:false},100,200);
  src=model.edit(src,S,{note:'Bring towel'},200,250);
  src=model.edit(src,ID,{done:'',star:false},200,300);
  // Choose "This one only" on P while edited S is already live.
  src=model.edit(src,ID,{title:'Gym solo',only:true},300,350);
  assert.equal(src[S].det,true,'existing live successor marked detached');
  assert.equal(src[S].note,'Bring towel');
  // Now give P a weekly repeat and run heal(): S must keep its daily repeat!
  src=model.edit(src,ID,{rec:model.rule({unit:'week'},T,ID)},350,400);
  assert.equal(model.heal(src),null,'heal leaves detached daily series running');
  assert.equal(src[S].rec.unit,'day');
  assert.equal(src[S].note,'Bring towel');
});

test('Regression: offline overnight span edit (23:00-01:00 + end) reconciles end date onto an edited successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'day'});
  let devA=model.edit(base,ID,{done:T,star:false},100,200);
  devA=model.edit(devA,S,{note:'Check logs'},200,250);
  // Device B changes original to overnight 23:00-01:00 spanning Dec 16 -> Dec 17.
  const devB=model.edit(base,ID,{time:'23:00',endTime:'01:00',end:'2026-12-17'},100,220);
  for (const merged of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(merged);
    assert.ok(h);
    assert.equal(h[S].day,'2026-12-17');
    assert.equal(h[S].end,'2026-12-18','overnight end date carried onto edited successor');
    assert.equal(h[S].time,'23:00');
    assert.equal(h[S].endTime,'01:00');
    assert.equal(h[S].note,'Check logs');
    assert.equal(model.heal(h),null);
    // Title-only edit on S is accepted (schedule is valid) and completing S carries the overnight span to S2.
    const renamed=model.edit(h,S,{title:'Night watch'},h[S].t,300);
    assert.ok(renamed,'title-only edit accepted on valid overnight successor');
    const fin=model.edit(renamed,S,{done:'2026-12-17',star:false},renamed[S].t,350);
    assert.equal(fin[S2].day,'2026-12-18');
    assert.equal(fin[S2].end,'2026-12-19');
  }
});

test('Regression: old-release field edits (title, time, tags) on a successor survive Undo + re-complete + heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let base=repeating({unit:'day'});
  base=model.edit(base,ID,{done:T,star:false},100,200);
  // Old release (acc9f52, which lacks editAt and strips rec) edits title, time and tags on S at 300.
  const oldEdit={
    [ID]:{title:base[ID].title,day:T,done:T,doneAt:200,star:false,issue:'',t:200},
    [S]:{title:'Bike',titleAt:300,day:base[S].day,done:'',star:false,issue:'',time:'09:30',timeAt:300,tags:['sport'],tagsAt:300,t:300}
  };
  let cur=model.edit(base,ID,{done:'',star:false},200,400);
  cur=model.edit(cur,ID,{done:T,star:false},400,500);
  for (const m of [model.merge(oldEdit,cur),model.merge(cur,oldEdit)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].title,'Bike','old-release rename preserved');
    assert.equal(h[S].time,'09:30','old-release time preserved');
    eq(h[S].tags,['sport'],'old-release tags preserved');
    assert.equal(model.heal(h),null,'heal settles');
  }
});

test('Regression: explicit deadline survives multiple rule changes, while inherited deadline still shifts',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'},{fields:{deadline:T}});
  src=model.edit(src,ID,{done:T,star:false},100,200);
  // User explicitly overrides deadline on S to March 1.
  src=model.edit(src,S,{deadline:'2027-03-01'},200,300);
  // daily -> weekly
  src=model.edit(src,ID,{done:'',star:false},200,400);
  src=model.edit(src,ID,{rec:model.rule({unit:'week',days:[3]},T,ID,src[ID].rec)},400,500);
  src=model.edit(src,ID,{done:T,star:false},500,600);
  src=model.heal(src)||src;
  assert.equal(src[S].deadline,'2027-03-01','explicit deadline kept after daily->weekly');
  // weekly -> monthly
  src=model.edit(src,ID,{done:'',star:false},600,700);
  src=model.edit(src,ID,{rec:model.rule({unit:'month'},T,ID,src[ID].rec)},700,800);
  src=model.edit(src,ID,{done:T,star:false},800,900);
  src=model.heal(src)||src;
  assert.equal(src[S].deadline,'2027-03-01','explicit deadline kept after weekly->monthly');
  assert.equal(src[S].day,'2027-01-16');

  // Inherited (unedited) deadline still shifts across daily -> weekly -> every 7 days (same D) -> monthly.
  const ID2='d-20261216-pay', s2=model.seriesOf(ID2), S2=model.occId(s2,1);
  let src2=repeating({unit:'day'},{id:ID2,fields:{deadline:'2026-12-17'}});
  src2=model.edit(src2,ID2,{done:T,star:false},100,200);
  src2=model.edit(src2,S2,{note:'check bank'},200,300);
  src2=model.edit(src2,ID2,{done:'',star:false},200,400);
  src2=model.edit(src2,ID2,{rec:model.rule({unit:'week',days:[3]},T,ID2,src2[ID2].rec)},400,500);
  src2=model.edit(src2,ID2,{done:T,star:false},500,600);
  src2=model.heal(src2)||src2;
  assert.equal(src2[S2].deadline,'2026-12-24');
  src2=model.edit(src2,ID2,{done:'',star:false},600,700);
  src2=model.edit(src2,ID2,{rec:model.rule({unit:'day',every:7},T,ID2,src2[ID2].rec)},700,800);
  src2=model.edit(src2,ID2,{done:T,star:false},800,900);
  src2=model.heal(src2)||src2;
  assert.equal(src2[S2].deadline,'2026-12-24');
  src2=model.edit(src2,ID2,{done:'',star:false},900,1000);
  src2=model.edit(src2,ID2,{rec:model.rule({unit:'month'},T,ID2,src2[ID2].rec)},1000,1100);
  src2=model.edit(src2,ID2,{done:T,star:false},1100,1200);
  src2=model.heal(src2)||src2;
  assert.equal(src2[S2].deadline,'2027-01-17','inherited deadline still shifts across same-D intermediate rule');
  assert.equal(src2[S2].note,'check bank');
});

test('Regression: re-anchoring a monthly rule (Jan 31 -> Jan 30) updates Feb 28 dom to 30 on pristine and edited successors',()=>{
  const s=model.seriesOf(ID), S1=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'month'},{day:'2026-01-31'});
  const devA=model.edit(base,ID,{done:'2026-01-31',star:false},100,200);
  const devAEd=model.edit(devA,S1,{note:'wire'},200,250);
  const r30=model.rule({unit:'month'},'2026-01-30',ID,base[ID].rec);
  const devB=model.edit(base,ID,{day:'2026-01-30',rec:r30},100,300);
  for (const sideA of [devA,devAEd]) {
    for (const m of [model.merge(sideA,devB),model.merge(devB,sideA)]) {
      const h=model.heal(m)||m;
      assert.equal(h[S1].rec.dom,30);
      const next=model.edit(h,S1,{done:'2026-02-28',star:false},h[S1].t,400);
      assert.equal(next[S2].day,'2026-03-30');
    }
  }
});

test('Regression: hostile SOMEDAY+star merge triples stay associative',()=>{
  const a={[ID]:{title:'A',day:model.SOMEDAY,dayAt:110,star:true,starAt:120,t:130}};
  const b={[ID]:{title:'A',day:'2026-12-18',dayAt:120,star:true,starAt:120,t:130}};
  const c={[ID]:{title:'A',day:'2026-12-16',dayAt:100,star:true,starAt:120,starDay:'2026-12-17',t:130}};
  eq(model.merge(model.merge(a,b),c),model.merge(a,model.merge(b,c)));
  eq(model.merge(a,b),model.merge(b,a));
  eq(model.merge(model.merge(a,b),model.merge(a,b)),model.merge(a,b));
});

test('Regression: AppState.onSave fires on local AppState.set without firing subscribe',async()=>{
  const store=new Map();
  const sb={
    window:{},console,URL,setTimeout:()=>0,clearTimeout(){},
    localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
    document:{hidden:false,addEventListener(){}},addEventListener(){},removeEventListener(){}
  };
  sb.window=sb;
  vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sb);
  const app=sb.window.AppState;
  await app.connect(null,'local');
  const saved=[], sub=[];
  const off=app.onSave(k=>saved.push(k));
  app.subscribe(k=>sub.push(k));
  assert.notEqual(app.set('agenda',{}),undefined);
  eq(saved,['agenda']);
  eq(sub,[]);
  off();
  app.set('agenda',{});
  eq(saved,['agenda']);
});

test('Regression: offline monthly->daily switch with concurrent note edit repairs inherited end and deadline on heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1), S2=model.occId(s,2);
  const base=repeating({unit:'month'},{day:'2026-12-18',fields:{note:'hello',end:'2026-12-19',deadline:'2026-12-20'}});
  let devA=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  devA=model.edit(devA,S,{note:'Edited child'},200,250);
  let devB=model.edit(base,ID,{rec:model.rule({unit:'day'},'2026-12-18',ID,base[ID].rec)},100,300);
  devB=model.edit(devB,ID,{done:'2026-12-18',star:false},300,400);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].day,'2026-12-19');
    assert.equal(h[S].end,'2026-12-20','repaired inherited end matches daily schedule');
    assert.equal(h[S].deadline,'2026-12-21','repaired inherited deadline matches daily schedule');
    assert.equal(h[S].note,'Edited child','child note preserved');
    assert.equal(model.heal(h),null,'heal settles');
    const next=model.edit(h,S,{done:'2026-12-19',star:false},h[S].t,500);
    assert.equal(next[S2].day,'2026-12-20');
    assert.equal(next[S2].end,'2026-12-21');
    assert.equal(next[S2].deadline,'2026-12-22');
  }
});

test('Regression: old-release rename/period edit on a successor stays live across repeated parent reopen+complete+reopen',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{day:'2026-12-18'});
  const done1=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  // Old release (acc9f52) edits title and period on S at 250 (no editAt, strips rec/gc).
  const oldEdit={
    [ID]:{title:done1[ID].title,day:'2026-12-18',done:'2026-12-18',doneAt:200,star:false,issue:'',t:200},
    [S]:{title:'Revised',titleAt:250,day:'2026-12-19',done:'',star:false,issue:'',period:'morning',periodAt:250,t:250}
  };
  // Current device reopens (300), completes (400), and reopens again (500), advancing retract=3, rev=2, rec.g=400.
  let cur=model.edit(done1,ID,{done:'',star:false},200,300);
  cur=model.edit(cur,ID,{done:'2026-12-18',star:false},300,400);
  cur=model.edit(cur,ID,{done:'',star:false},400,500);
  for (const m of [model.merge(cur,oldEdit),model.merge(oldEdit,cur)]) {
    const h=model.heal(m)||m;
    assert.equal(model.isLive(h[S]),true,'old-release edit stays live, not retracted');
    assert.equal(h[S].title,'Revised');
    assert.equal(h[S].period,'morning');
    const reclosed=model.edit(h,ID,{done:'2026-12-18',star:false},h[ID].t,600);
    const fin=model.heal(reclosed)||reclosed;
    assert.equal(fin[S].title,'Revised','rename survives parent re-completion');
    assert.equal(fin[S].period,'morning','period survives parent re-completion');
  }
});

test('Regression: Undo + re-complete on a later day + offline weekly rule updates inherited end and deadline on heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19',deadline:'2026-12-20'}});
  // Device A completes on Dec 18, Undoes, then completes on Dec 19 (successor bumps endAt/deadlineAt to 101).
  let devA=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  devA=model.edit(devA,ID,{done:'',star:false},200,300);
  devA=model.edit(devA,ID,{done:'2026-12-19',star:false},300,400);
  // Device B switches the original task to weekly offline.
  const devB=model.edit(base,ID,{rec:model.rule({unit:'week',days:[5]},'2026-12-18',ID,base[ID].rec)},100,350);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].day,'2026-12-25');
    assert.equal(h[S].end,'2026-12-26','inherited end updates with weekly schedule');
    assert.equal(h[S].deadline,'2026-12-27','inherited deadline updates with weekly schedule');
    assert.equal(model.heal(h),null,'heal settles');
  }
});

test('Regression: extending end on a starred task updates starDay/starAt so merge with prior copy absorbs it',()=>{
  const before=model.edit({},ID,{title:'Trip',day:'2026-12-16',star:true},0,100);
  const after=model.edit(before,ID,{end:'2026-12-18'},100,200);
  eq(model.merge(before,after),after,'merge(before, after) absorbs extending end on a starred task');
  eq(model.merge(after,before),after,'merge(after, before) absorbs extending end on a starred task');
});

test('Regression: removing and restoring a completed parent never resets edited successor end/deadline on heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19',deadline:'2026-12-20'}});
  src=model.edit(src,ID,{done:'2026-12-18',star:false},100,200);
  src=model.edit(src,S,{end:'2026-12-26',deadline:'2026-12-27'},200,250);
  const removed=model.edit(src,ID,{removed:true},200,300);
  const restored=model.edit(removed,ID,{title:'Gym',day:'2026-12-18',done:'2026-12-18',star:false,
    end:'2026-12-19',deadline:'2026-12-20',rec:src[ID].rec,removed:false,restore:true},300,350);
  assert.equal(model.heal(restored),null,'heal leaves edited successor end/deadline alone after parent restore');
  assert.equal(restored[S].end,'2026-12-26');
  assert.equal(restored[S].deadline,'2026-12-27');
});

test('Regression: removing and restoring a renamed successor never reverts its title to the parent on heal()',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let src=repeating({unit:'day'},{day:'2026-12-18'});
  src=model.edit(src,ID,{title:'Parent renamed'},100,150);
  src=model.edit(src,ID,{done:'2026-12-18',star:false},150,200);
  src=model.edit(src,S,{title:'Child renamed'},200,250);
  const removed=model.edit(src,S,{removed:true},250,300);
  const restored=model.edit(removed,S,{title:'Child renamed',day:'2026-12-19',done:'',star:false,
    rec:src[S].rec,removed:false,restore:true},300,350);
  assert.equal(model.heal(restored),null,'heal respects restoredAt on restored successor');
  assert.equal(restored[S].title,'Child renamed');
});

test('Regression: offline complete+Undo never retracts a detached "This one only" successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{day:'2026-12-18'});
  // Device A completes (or skips) and Undoes -> S has retract: 1.
  let devA=model.edit(base,ID,{done:'2026-12-18',skip:true,star:false},100,200);
  devA=model.edit(devA,ID,{done:'',star:false},200,300);
  // Device B edits "This one only" -> S has det: true and carries on the series.
  const devB=model.edit(base,ID,{title:'Gym solo',only:true},100,250);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(m)||m;
    assert.equal(model.isLive(h[S]),true,'detached successor stays live across offline Undo');
    assert.equal(h[S].det,true);
    assert.equal(h[S].day,'2026-12-19');
    assert.equal(h[S].rec.unit,'day');
    assert.equal(model.heal(h),null);
  }
});

test('Regression: healing an offline weekly rule before syncing never overwrites another device\'s explicit deadline or end',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let base=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19',deadline:'2026-12-20',
    steps:{s00000001:{text:'Warm up'}}}});
  base=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  // Device A ticks a step on S at 250, switches P to weekly at 300, and heals BEFORE syncing.
  let devA=model.edit(base,S,{steps:{s00000001:{on:true}}},200,250);
  devA=model.edit(devA,ID,{rec:model.rule({unit:'week',days:[5]},'2026-12-18',ID,devA[ID].rec)},200,300);
  devA=model.heal(devA)||devA;
  assert.equal(devA[S].day,'2026-12-25');
  assert.equal(devA[S].deadline,'2026-12-27');
  // Device B explicitly sets S's deadline to April 1 at 260 (earlier than A's 300 heal stamp).
  const devB=model.edit(base,S,{deadline:'2027-04-01'},200,260);
  for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].day,'2026-12-25');
    assert.equal(h[S].deadline,'2027-04-01','explicit April 1 deadline beats heal-before-sync shift');
    assert.equal(h[S].end,'2026-12-26','unedited inherited end still shifts to weekly');
    assert.equal(model.heal(h),null);
  }
  // Same race for an explicit end edit on B (Dec 30) while A heals weekly before syncing.
  const devBEnd=model.edit(base,S,{end:'2026-12-30'},200,260);
  for (const m of [model.merge(devA,devBEnd),model.merge(devBEnd,devA)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].day,'2026-12-25');
    assert.equal(h[S].end,'2026-12-30','explicit Dec 30 end beats heal-before-sync shift');
    assert.equal(model.heal(h),null);
  }
});

test('Regression: parent deadline/end edits and acc9f52 multi-day round-trips settle in one heal with zero ping-pong',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  // 1. Successor deadline/end edited at 300, then parent deadline/end edited at 400 -> merge(heal(r), r) settles in 1 heal.
  for (const field of ['deadline','end']) {
    const base=repeating({unit:'day'},{day:'2026-12-18',fields:{[field]:'2026-12-19'}});
    const done=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
    const child=model.edit(done,S,{[field]:'2026-12-31'},200,300);
    const parent=model.edit(base,ID,{[field]:'2026-12-23'},100,400);
    let remote=model.merge(model.merge(done,child),parent);
    const local=model.heal(remote);
    assert.ok(local,'heal reconciles newer parent '+field);
    remote=model.merge(local,remote);
    assert.equal(remote[S][field],'2026-12-24','newer parent '+field+' sticks after merge with older remote');
    assert.equal(model.heal(remote),null,'zero ping-pong on '+field);
  }
  // 2. Generated multi-day successor round-tripped through acc9f52 + offline daily->weekly rule change settles cleanly.
  const base=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19'}});
  const done=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  // acc9f52 strips rec/gc/dlAuto while preserving end and endAt=100.
  const oldCopy={
    [ID]:{title:'Gym',day:'2026-12-18',done:'2026-12-18',doneAt:200,star:false,issue:'',end:'2026-12-19',endAt:100,t:200},
    [S]:{title:'Gym',day:'2026-12-19',done:'',star:false,issue:'',end:'2026-12-20',endAt:100,t:200}
  };
  const weekly=model.edit(base,ID,{rec:model.rule({unit:'week',days:[5]},'2026-12-18',ID,base[ID].rec)},100,500);
  let remote=model.merge(model.merge(done,oldCopy),weekly);
  const local=model.heal(remote);
  assert.ok(local);
  remote=model.merge(local,remote);
  assert.equal(remote[S].day,'2026-12-25');
  assert.equal(remote[S].end,'2026-12-26','weekly end sticks after acc9f52 round-trip');
  assert.equal(model.heal(remote),null,'zero ping-pong after acc9f52 multi-day round-trip');
});

test('Regression: removing and restoring an open repeating task then completing on acc9f52 heals the successor',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{day:'2026-12-18'});
  // Remove open P at 200 -> writes { removed: true, t: 200, end: true } on S.
  const removed=model.edit(base,ID,{removed:true},100,200);
  assert.equal(removed[S].removed,true);
  assert.equal(removed[S].end,true);
  // Restore P at 250 -> P.restoredAt = 250 > 200.
  const restored=model.edit(removed,ID,{title:'Gym',day:'2026-12-18',done:'',star:false,
    rec:base[ID].rec,removed:false,restore:true},200,250);
  // Old release (acc9f52) completes P at 300 without creating S.
  const oldDone={[ID]:{title:'Gym',day:'2026-12-18',done:'2026-12-18',doneAt:300,star:false,issue:'',restoredAt:250,t:300}};
  for (const m of [model.merge(restored,oldDone),model.merge(oldDone,restored)]) {
    const h=model.heal(m);
    assert.ok(h,'heal revives successor past superseded series-end tombstone');
    assert.equal(model.isLive(h[S]),true);
    assert.equal(h[S].day,'2026-12-19');
    assert.equal(h[S].rec.unit,'day');
    assert.equal(model.heal(h),null);
  }
});

test('Regression: moving a successor while another device adds an overnight span to the parent converges on the moved span',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const base=repeating({unit:'day'},{day:'2026-12-18',fields:{time:'09:00'}});
  const close=(src,t)=>model.edit(src,ID,{done:'2026-12-18',star:false},src[ID].t,t);
  const extend=(src,t)=>model.edit(src,ID,{end:'2026-12-19',endTime:'06:00'},src[ID].t,t);
  const join=(x,y)=>{const m=model.merge(x,y);return model.heal(m)||m;};
  const A=model.edit(close(base,200),S,{day:'2026-12-21',star:false},200,210);
  const B=close(extend(base,220),230);
  const C=close(base,220), D=extend(base,230);
  for (const out of [join(A,B),join(B,A),join(join(A,C),D),join(A,join(C,D))]) {
    assert.equal(out[S].day,'2026-12-21');
    assert.equal(out[S].end,'2026-12-22','overnight span follows moved successor day across all sync orders');
    assert.equal(out[S].endTime,'06:00');
    assert.equal(model.heal(out),null,'heal settles');
  }
});

test('Regression: clearing a successor end after stopping repeat and acc9f52 reschedules both stick on merge',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  let base=repeating({unit:'day'},{day:'2026-12-18'});
  base=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
  // Set successor end date, stop repeating, then clear end date.
  const withEnd=model.edit(base,S,{end:'2026-12-22'},200,250);
  const stopped=model.edit(withEnd,S,{rec:null},250,300);
  const cleared=model.edit(stopped,S,{end:''},300,350);
  for (const m of [model.merge(withEnd,cleared),model.merge(cleared,withEnd)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].end,'','cleared end sticks after stopping repeat');
    assert.equal(model.heal(h),null);
  }
  // Old-release (acc9f52) reschedule of withEnd to Dec 25 (moving end to Dec 28 at 400) wins cleanly.
  const oldMove={
    [ID]:{title:'Gym',day:'2026-12-18',done:'2026-12-18',doneAt:200,star:false,issue:'',t:200},
    [S]:{title:'Gym',day:'2026-12-25',dayAt:400,done:'',star:false,issue:'',end:'2026-12-28',endAt:400,t:400}
  };
  for (const m of [model.merge(withEnd,oldMove),model.merge(oldMove,withEnd)]) {
    const h=model.heal(m)||m;
    assert.equal(h[S].day,'2026-12-25');
    assert.equal(h[S].end,'2026-12-28','acc9f52 rescheduled end beats earlier explicit end');
    assert.equal(model.heal(h),null);
  }
});

test('Regression: offline stop-repeat or Someday move followed by Remove ends a concurrently completed series',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  for (const stopPatch of [{rec:null},{day:model.SOMEDAY,rec:null,star:false}]) {
    const base=repeating({unit:'day'},{day:'2026-12-18'});
    const devA=model.edit(base,ID,{done:'2026-12-18',star:false},100,200);
    let devB=model.edit(base,ID,stopPatch,100,250);
    devB=model.edit(devB,ID,{removed:true},250,300);
    for (const m of [model.merge(devA,devB),model.merge(devB,devA)]) {
      const h=model.heal(m)||m;
      assert.equal(model.isLive(h[ID]),false,'parent removed');
      assert.equal(model.isLive(h[S]),false,'concurrent successor ended by stop/Someday + remove');
      assert.equal(model.heal(h),null);
    }
  }
});

test('Regression: forged rows whose id occurrence number disagrees with rec.n settle immediately in heal()',()=>{
  const s=model.seriesOf(ID);
  const id2=model.occId(s,2), id3=model.occId(s,3);
  const forged={
    [id3]:{title:'A',day:'2026-12-18',done:'2026-12-18',doneAt:100,star:false,issue:'',t:100,
      rec:{s,n:1,at:'2026-12-18',unit:'day',every:1,g:100},recAt:100},
    [id2]:{title:'B',day:'2026-12-19',done:'2026-12-19',doneAt:100,star:false,issue:'',t:100,
      rec:{s,n:2,at:'2026-12-19',unit:'day',every:1,g:100},recAt:100}
  };
  const h=model.heal(forged)||forged;
  assert.equal(model.heal(h),null,'forged mismatched-n rows settle in one heal without looping');
});

test('Regression: editing, stopping, or detaching a successor rule anchors its schedule against an earlier intermediate heal',()=>{
  const s=model.seriesOf(ID), S=model.occId(s,1);
  const h=x=>model.heal(x)||x;
  for (const satT of [400,220]) {
    const start=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19',deadline:'2026-12-20'}});
    const complete=model.edit(start,ID,{done:'2026-12-18',star:false},100,200);
    const fri=model.edit(start,ID,{rec:model.rule({unit:'week',days:[5]},'2026-12-18',ID,start[ID].rec)},100,250);
    const sat=model.edit(complete,S,{rec:model.rule({unit:'day',every:2,until:'2026-12-21'},'2026-12-19',S,complete[S].rec)},200,satT);
    const direct=h(model.merge(fri,sat));
    const via=h(model.merge(h(model.merge(fri,complete)),sat));
    const rejoin=h(model.merge(direct,via));
    for (const st of [direct,via,rejoin]) {
      assert.equal(st[S].day,'2026-12-19');
      assert.equal(st[S].end,'2026-12-20');
      assert.equal(st[S].deadline,'2026-12-21');
      assert.equal(st[S].rec.every,2);
      assert.equal(st[S].rec.until,'2026-12-21');
      assert.equal(model.heal(st),null);
    }
  }
  for (const patch of [{rec:null},{title:'Special',only:true}]) {
    const start=repeating({unit:'day'},{day:'2026-12-18',fields:{end:'2026-12-19',deadline:'2026-12-20'}});
    const complete=model.edit(start,ID,{done:'2026-12-18',star:false},100,200);
    const fri=model.edit(start,ID,{rec:model.rule({unit:'week',days:[5]},'2026-12-18',ID,start[ID].rec)},100,250);
    const sat=model.edit(complete,S,patch,200,220);
    const via=h(model.merge(h(model.merge(fri,complete)),sat));
    assert.equal(via[S].day,'2026-12-19');
    assert.equal(via[S].end,'2026-12-20');
    assert.equal(via[S].deadline,'2026-12-21');
    assert.equal(via[S].rec,null);
    assert.equal(model.heal(via),null);
  }
});
