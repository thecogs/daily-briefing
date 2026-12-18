// AppState.agenda Someday (spec section 4), deadlines (section 5), notes and noteParts (sections 1 and 6), and the
// new filter keys (section 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,URL,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const model=sandbox.window.AppState.agenda;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const T='2026-12-16', SD='9999-12-31';
const id=n=>'d-20261216-'+n;
let clock=100;
// n is the id suffix and, unless fields give one, the title.
function add(src,n,fields){ const out=model.edit(src,id(n),{title:n,day:T,...fields},0,++clock); assert.ok(out,'add '+n); return out; }
const names=rows=>rows.map(r=>r.title);
const run=(src,spec,today=T,time='10:00')=>names(model.filter(src,spec,{today,time}));

// ------------------------------------------------------------------ Someday
test('The sentinel day is the whole Someday marker; events are never Someday',()=>{
  assert.equal(model.SOMEDAY,SD); assert.equal(model.NOTE_MAX,2000); assert.equal(model.DEADLINE_SOON,3);
  assert.equal(model.isSomeday({day:SD}),true);
  assert.equal(model.isSomeday({day:SD,kind:'event'}),false);
  assert.equal(model.isSomeday({day:T}),false);
  assert.equal(model.isSomeday(null),false);
  // An old release keeps the row: the day is a valid date, nothing else is needed.
  const r={[id('x')]:{title:'Learn piano',day:SD,done:'',star:false,issue:'',t:5}};
  eq(model.merge(r),r);
});

test('Filing under Someday clears span, times and star at the edit stamp; a rule must be cleared first',()=>{
  let s=add({},'trip',{end:'2026-12-18',time:'09:00',endTime:'10:00',star:true,deadline:'2026-12-20',tags:['errands']});
  const k=id('trip');
  s=model.edit(s,k,{day:SD},s[k].t,500);
  const r=s[k];
  assert.equal(r.day,SD); assert.equal(r.dayAt,500);
  for (const f of ['end','time','endTime']) { assert.equal(r[f],'',f); assert.equal(r[f+'At'],500); }
  assert.equal(r.star,false); assert.equal(r.starAt,500);
  assert.equal(r.deadline,'2026-12-20','a deadline is allowed');
  eq(r.tags,['errands']);
  // A new Someday row with a time: the time is cleared too (nothing is shifted past 9999).
  const n=add({},'new',{day:SD,time:'08:00',end:SD});
  assert.equal('time' in n[id('new')],false); assert.equal('end' in n[id('new')],false);
  // Out of Someday again: no shift arithmetic on the sentinel.
  const out=model.edit(s,k,{day:'2026-12-20'},500,600);
  assert.equal(out[k].day,'2026-12-20'); assert.equal(out[k].end,'');
  // An end a merge left on a Someday row is cleared on the way out, so the move is not refused.
  const odd={[k]:{...s[k],end:'2027-01-01',endAt:550,t:550}};
  const moved=model.edit(odd,k,{day:'2027-03-01'},550,600);
  assert.ok(moved); assert.equal(moved[k].end,''); assert.equal(moved[k].endAt,600);
  // Events never go to Someday.
  const ev=add({},'party',{kind:'event'});
  assert.equal(model.edit(ev,id('party'),{day:SD},ev[id('party')].t,700),null);
  assert.equal(model.edit({},id('e2'),{title:'e2',day:SD,kind:'event'},0,700),null);
  // A repeating task: refused until the rule is cleared.
  const rec=model.rule({unit:'day'},T,id('rep'));
  const rp=model.edit({},id('rep'),{title:'rep',day:T,rec},0,800);
  assert.equal(model.edit(rp,id('rep'),{day:SD},800,900),null);
  assert.equal(model.edit(rp,id('rep'),{day:SD,rec:null},800,900)[id('rep')].rec,null);
});

test('groups(): someday list by title then id, out of later; done Someday rows are ordinary done rows',()=>{
  let s={};
  s=add(s,'b-later',{day:'2026-12-20'});
  s=add(s,'z1',{title:'Zebra',day:SD}); s=add(s,'a1',{title:'apple',day:SD}); s=add(s,'a2',{title:'Apple',day:SD});
  s=add(s,'a0',{title:'Apple',day:SD});                                   // same title: by id
  s=add(s,'today',{});
  s=add(s,'gone-someday',{day:SD}); s=model.edit(s,id('gone-someday'),{done:T},clock,++clock);
  const g=model.groups(s,T);
  eq(names(g.someday),['Apple','Apple','Zebra','apple'],'plain code-unit order');
  eq(g.someday.slice(0,2).map(r=>r.id),[id('a0'),id('a2')]);
  eq(names(g.later),['b-later']);
  eq(names(g.today),['today']);
  assert.ok(names(g.done).includes('gone-someday'));
});

test('focus(), between() and filter() keep open Someday rows out unless asked',()=>{
  let s={};
  s=add(s,'dream',{day:SD,tags:['study']});
  s=add(s,'dream-deadline',{day:SD,deadline:'2026-12-18'});
  s=add(s,'normal',{});
  s=add(s,'finished-dream',{day:SD}); s=model.edit(s,id('finished-dream'),{done:T},clock,++clock);
  // A merge left an event on the sentinel day: it is not Someday, so it shows as an event far in the future.
  s=model.merge(s,{[id('far-ev')]:{title:'far-ev',day:SD,done:'',star:false,issue:'',t:5,kind:'event',kindAt:5}});
  const f=model.focus(s,T);
  eq(names(f.due),['normal']); eq(f.overdue,[]);
  eq(names(f.deadlines),['dream-deadline'],'a Someday row with a deadline shows in deadlines');
  eq(names(f.done),['finished-dream']);
  eq(names(model.between(s,'9999-12-01','9999-12-31')),['far-ev','finished-dream'],'open Someday rows never');
  eq(names(model.between(s,T,T)),['normal'],'a done Someday row stays on its sentinel day');
  // filter: only with someday: true, bucket someday, by title then id.
  eq(run(s,{}),['normal','far-ev'],'an event on the sentinel day is an ordinary later event');
  eq(run(s,{status:'all'}).includes('dream'),false);
  eq(run(s,{any:['study']}),[]);
  eq(run(s,{someday:true}),['dream','dream-deadline']);
  eq(model.filter(s,{someday:true},{today:T,time:'10:00'}).map(r=>r.bucket),['someday','someday']);
  eq(run(s,{someday:true,any:['study']}),['dream']);
  eq(run(s,{someday:true,status:'done'}),[],'a completed Someday task is an ordinary done row');
  eq(run(s,{status:'done'}),['finished-dream']);
  eq(run(s,{someday:true,when:'week'}),[]);
  eq(run(s,{someday:true,now:true}),[]);
  eq(run(s,{status:'all',kind:'event'}),['far-ev']);
  // The built-in someday filter.
  const b=sandbox.window.AppState.filters.BUILTINS.find(x=>x.id==='someday');
  eq(run(s,b.spec),['dream','dream-deadline']);
  // tagCounts still counts open Someday tasks (they are open items).
  eq(model.tagCounts(s,T),[{tag:'study',count:1}]);
});

test('One device files a task under Someday while another reschedules it: the newer move wins',()=>{
  const s=add({},'swing',{});
  const k=id('swing'), t0=s[k].t;
  const a=model.edit(s,k,{day:SD},t0,1000), b=model.edit(s,k,{day:'2026-12-25'},t0,1100);
  eq(model.merge(a,b),model.merge(b,a));
  assert.equal(model.merge(a,b)[k].day,'2026-12-25');
  const c=model.edit(s,k,{day:SD},t0,1200);
  assert.equal(model.merge(b,c)[k].day,SD);
});

// ------------------------------------------------------------------ deadlines
test('deadline is a clocked field: tasks only, never the sentinel; a merge can still combine it with an event',()=>{
  let s=add({},'report',{deadline:'2026-12-18'});
  const k=id('report');
  assert.equal(s[k].deadline,'2026-12-18'); assert.equal(s[k].deadlineAt,s[k].t);
  s=model.edit(s,k,{deadline:''},s[k].t,900);
  assert.equal(s[k].deadline,''); assert.equal(s[k].deadlineAt,900);
  for (const bad of [SD,'2026-02-30','soon',5,null]) assert.equal(model.edit(s,k,{deadline:bad},900,950),null,String(bad));
  assert.ok(model.edit(s,k,{deadline:'2026-12-01'},900,950),'a deadline before the planned day is allowed');
  // Events hold none.
  assert.equal(model.edit({},id('ev'),{title:'ev',day:T,kind:'event',deadline:'2026-12-18'},0,1),null);
  const withDl=add({},'dl',{deadline:'2026-12-18'});
  assert.equal(model.edit(withDl,id('dl'),{kind:'event'},withDl[id('dl')].t,2000),null,'clear the deadline first');
  assert.ok(model.edit(withDl,id('dl'),{kind:'event',deadline:''},withDl[id('dl')].t,2000));
  // Merged event with a deadline: tolerated and ignored.
  const base=add({},'m',{});
  const k2=id('m'), t0=base[k2].t;
  const merged=model.merge(model.edit(base,k2,{deadline:'2026-12-17'},t0,3000),model.edit(base,k2,{kind:'event'},t0,3100));
  assert.equal(merged[k2].kind,'event'); assert.equal(merged[k2].deadline,'2026-12-17');
  assert.equal(model.deadlineState({id:k2,...merged[k2]},T),'');
  eq(model.focus(merged,T).deadlines,[]);
  eq(model.deadlinesBetween(merged,T,'2026-12-31'),[]);
  assert.ok(model.edit(merged,k2,{title:'renamed'},merged[k2].t,3200),'an unrelated edit still works');
  // A copy from an old release (which drops the field and its clock) cannot erase it.
  const kd=id('dl'), old={[kd]:{...withDl[kd],title:'Renamed on old tab',titleAt:9000,t:9000}};
  delete old[kd].deadline; delete old[kd].deadlineAt;
  const m2=model.merge(withDl,old)[kd];
  assert.equal(m2.title,'Renamed on old tab'); assert.equal(m2.deadline,'2026-12-18');
  eq(model.merge(old,withDl),model.merge(withDl,old));
});

test('deadlineState: late, today, soon (up to 3 days), later; nothing for none, events or done',()=>{
  const r=d=>({title:'x',day:T,done:'',deadline:d});
  eq(['2026-12-15','2026-12-16','2026-12-17','2026-12-19','2026-12-20','2027-01-01'].map(d=>model.deadlineState(r(d),T)),
    ['late','today','soon','soon','later','later']);
  assert.equal(model.deadlineState({...r('2026-12-15'),done:T},T),'');
  assert.equal(model.deadlineState({...r('2026-12-15'),kind:'event'},T),'');
  assert.equal(model.deadlineState({title:'x',day:T},T),'');
  assert.equal(model.deadlineState(r('2026-12-15'),'bad'),'');
  assert.equal(model.deadlineState(null,T),'');
  assert.equal(model.deadlineState(r('9999-12-30'),'9999-12-29'),'soon','no broken dates near year 9999');
});

test('focus().deadlines lists open tasks not already due or overdue, by deadline; stray stars come back capped',()=>{
  let s={};
  s=add(s,'due-today',{deadline:'2026-12-17'});                         // in due: badge only
  s=add(s,'overdue',{day:'2026-12-10',deadline:'2026-12-12'});          // in overdue: badge only
  s=add(s,'next-week',{day:'2026-12-23',deadline:'2026-12-19'});        // +3: soon
  s=add(s,'tomorrow-late',{day:'2026-12-20',deadline:'2026-12-15'});    // late, planned later
  s=add(s,'too-far',{day:'2026-12-23',deadline:'2026-12-20'});          // +4
  s=add(s,'someday',{day:SD,deadline:'2026-12-17'});
  s=add(s,'done-one',{day:'2026-12-20',deadline:'2026-12-16'}); s=model.edit(s,id('done-one'),{done:T},clock,++clock);
  s=add(s,'evening',{day:'2026-12-18',deadline:'2026-12-17',period:'evening'});
  s=add(s,'morning',{day:'2026-12-18',deadline:'2026-12-17',period:'morning'});
  // A merge left a star on a future task.
  s=add(s,'starred-future',{star:true}); s=model.edit(s,id('starred-future'),{day:'2026-12-18',deadline:'2026-12-17'},clock,++clock);
  assert.equal(s[id('starred-future')].star,true);
  const f=model.focus(s,T);
  // By deadline, then as due: period (morning, evening, none), then planned day (Someday last).
  eq(names(f.deadlines),['tomorrow-late','morning','evening','starred-future','someday','next-week']);
  const sf=f.deadlines.find(r=>r.title==='starred-future');
  assert.equal(sf.star,false); assert.equal(sf.focusOverflow,true);
  assert.ok(model.edit(s,sf.id,{title:'renamed'},sf,++clock),'the row works as expected');
  eq(names(f.due),['due-today']); eq(names(f.overdue),['overdue']);
});

test('deadlinesBetween: open tasks by deadline, title, id; the same 400-day bound as between()',()=>{
  let s={};
  s=add(s,'b',{deadline:'2026-12-20'}); s=add(s,'a',{deadline:'2026-12-20'}); s=add(s,'early',{deadline:'2026-12-01'});
  s=add(s,'out',{deadline:'2027-02-01'}); s=add(s,'none',{});
  s=add(s,'sd',{day:SD,deadline:'2026-12-25'});
  s=add(s,'closed',{deadline:'2026-12-21'}); s=model.edit(s,id('closed'),{done:T},clock,++clock);
  eq(names(model.deadlinesBetween(s,'2026-12-01','2026-12-31')),['early','a','b','sd']);
  eq(model.deadlinesBetween(s,'2026-12-31','2026-12-01'),[]);
  eq(model.deadlinesBetween(s,'2026-01-01','2027-12-31'),[]);
  eq(model.deadlinesBetween(s,'bad',T),[]);
});

test('Filter keys: someday, deadline, steps, repeat; validSpec cleans and refuses them',()=>{
  eq(model.validSpec({someday:true,deadline:'week',steps:'open',repeat:true}),{someday:true,deadline:'week',steps:'open',repeat:true});
  eq(model.validSpec({someday:false,deadline:'any',steps:'any',repeat:false}),{},'defaults are left out');
  for (const bad of [{someday:'yes'},{someday:1},{deadline:'soon'},{deadline:true},{steps:'all'},{steps:1},{repeat:'true'}])
    assert.equal(model.validSpec(bad),null,JSON.stringify(bad));
  let s={};
  s=add(s,'late',{deadline:'2026-12-10'});
  s=add(s,'today',{deadline:T});
  s=add(s,'week',{day:'2026-12-20',deadline:'2026-12-22'});
  s=add(s,'far',{day:'2026-12-20',deadline:'2026-12-23'});
  s=add(s,'nodl',{});
  s=add(s,'party',{kind:'event'});
  s=add(s,'done-late',{deadline:'2026-12-10'}); s=model.edit(s,id('done-late'),{done:T},clock,++clock);
  s=add(s,'checklist',{steps:{s00000001:{text:'a'},s00000002:{text:'b'}}});
  s=model.edit(s,id('checklist'),{steps:{s00000001:{on:true}}},clock,++clock);
  s=add(s,'all-ticked',{steps:{s00000001:{text:'a',on:true}}});
  s=add(s,'deleted-steps',{steps:{s00000001:{text:'a'}}}); s=model.edit(s,id('deleted-steps'),{steps:{s00000001:{del:true}}},clock,++clock);
  s=add(s,'repeats',{rec:model.rule({unit:'day'},T,id('repeats'))});
  const sorted=spec=>run(s,spec).sort();
  eq(sorted({deadline:'set'}),['far','late','today','week']);
  eq(sorted({deadline:'set',status:'all'}),['done-late','far','late','today','week']);
  eq(sorted({deadline:'none'}),['all-ticked','checklist','deleted-steps','nodl','party','repeats'],'an event has none');
  eq(sorted({deadline:'late'}),['late']);
  eq(sorted({deadline:'late',status:'all'}),['late'],'a completed task is never late');
  eq(sorted({deadline:'today'}),['today']);
  eq(sorted({deadline:'week'}),['late','today','week'],'today + 6, late ones included');
  eq(sorted({kind:'task',deadline:'week'}),sorted(sandbox.window.AppState.filters.BUILTINS.find(x=>x.id==='deadlines').spec));
  eq(sorted({steps:'has'}),['all-ticked','checklist']);
  eq(sorted({steps:'open'}),['checklist']);
  eq(sorted({steps:'none'}).includes('deleted-steps'),true);
  eq(sorted({steps:'none'}).includes('party'),true);
  eq(sorted({repeat:true}),['repeats']);
});

// ------------------------------------------------------------------ notes
test('note: whole-value field up to NOTE_MAX, newlines allowed, other control characters refused',()=>{
  const k=id('n');
  let s=add({},'n',{note:'Line one\nLine two'});
  assert.equal(s[k].note,'Line one\nLine two'); assert.equal(s[k].noteAt,s[k].t);
  assert.ok(model.edit(s,k,{note:'x'.repeat(2000)},s[k].t,5000));
  for (const bad of ['x'.repeat(2001),'tab\there','bell\u0007','del\u007f','c1\u0085',5,null])
    assert.equal(model.edit(s,k,{note:bad},s[k].t,5000),null,JSON.stringify(bad));
  // Malformed in storage: dropped with its clock, the row stays.
  const m=model.merge({[k]:{title:'n',day:T,done:'',star:false,issue:'',t:9,note:'a\u0000b',noteAt:9}})[k];
  assert.equal('note' in m,false); assert.equal('noteAt' in m,false);
  // Newest wins, no text merge.
  const t0=s[k].t;
  const a=model.edit(s,k,{note:'Phone'},t0,6000), b=model.edit(s,k,{note:'Laptop'},t0,6100);
  assert.equal(model.merge(a,b)[k].note,'Laptop'); eq(model.merge(a,b),model.merge(b,a));
  // Clearing it.
  const cleared=model.edit(s,k,{note:''},t0,7000);
  assert.equal(cleared[k].note,''); assert.equal(cleared[k].noteAt,7000);
});

test('noteParts: strict https links only, trimmed, bounded; everything else stays text',()=>{
  eq(model.noteParts('plain'),[{text:'plain'}]);
  eq(model.noteParts(''),[]); eq(model.noteParts(null),[]); eq(model.noteParts(5),[]);
  eq(model.noteParts('See https://example.com/a?b=1#c, then call.'),
    [{text:'See '},{text:'https://example.com/a?b=1#c',href:'https://example.com/a?b=1#c'},{text:', then call.'}]);
  eq(model.noteParts('(https://example.com/x).'),[{text:'('},{text:'https://example.com/x',href:'https://example.com/x'},{text:').'}]);
  eq(model.noteParts('https://example.com'),[{text:'https://example.com',href:'https://example.com/'}]);
  eq(model.noteParts('a https://x.org/<b> c'),[{text:'a '},{text:'https://x.org/',href:'https://x.org/'},{text:'<b> c'}]);
  for (const t of ['http://example.com','javascript:alert(1)','https://user:pw@example.com/','https://user@example.com',
    'ftp://example.com','data:text/html,x','https://','https://.','https://[bad'])
    assert.ok(model.noteParts(t).every(p=>!p.href),t);
  eq(model.noteParts('x https://user:pw@example.com/ y'),[{text:'x https://user:pw@example.com/ y'}],'adjacent text is merged');
  const long='https://example.com/'+'a'.repeat(2030);
  assert.ok(model.noteParts(long).every(p=>!p.href),'over 2048 characters');
  assert.ok(model.noteParts('https://example.com/'+'a'.repeat(2020)).some(p=>p.href));
  const many=Array.from({length:25},(_,i)=>'https://e.com/'+i).join(' ');
  const parts=model.noteParts(many);
  assert.equal(parts.filter(p=>p.href).length,20,'at most 20 links');
  assert.equal(parts.map(p=>p.text).join(''),many,'the text is kept whole');
  eq(model.noteParts('line\nhttps://a.com\nnext').map(p=>p.text),['line\n','https://a.com','\nnext']);
  eq(model.noteParts('go https://exa mple.com').map(p=>p.text),['go ','https://exa',' mple.com'],'whitespace ends a link');
});

test('Regression: Someday rows refuse star: true and drop a merge-left star when moved to Today',()=>{
  const k=id('sdstar');
  const sd=model.edit({},k,{title:'Someday idea',day:SD},0,100);
  assert.equal(model.edit(sd,k,{star:true},100,200),null,'starring a Someday row is refused');
  const created=model.edit({},k,{title:'Bad',day:SD,star:true},0,100);
  assert.equal(created[k].star,false,'creating a Someday row clears any star automatically');
  // Offline merge: Device A stars task on T, Device B moves it to Someday at an earlier clock.
  const base=model.edit({},k,{title:'Idea',day:T},0,100);
  const devA=model.edit(base,k,{star:true},100,300);
  const devB=model.edit(base,k,{day:SD,star:false},100,200);
  const merged=model.merge(devA,devB);
  assert.equal(merged[k].day,SD);
  assert.equal(merged[k].star,true);
  // Moving the Someday row to Today without asking to star it clears the merge-left star.
  const moved=model.edit(merged,k,{day:T},merged[k].t,400);
  assert.ok(moved);
  assert.equal(moved[k].day,T);
  assert.equal(moved[k].star,false,'merge-left star cleared when moving out of Someday');
});
