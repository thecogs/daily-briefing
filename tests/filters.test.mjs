// AppState.agenda.filter / validSpec / tagCounts (contexts and smart filters) and AppState.filters (saved filters).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const sandbox={window:{},console,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(readFileSync(new URL('../state.js',import.meta.url),'utf8'),sandbox);
const AS=sandbox.window.AppState, model=AS.agenda, F=AS.filters;
const plain=v=>JSON.parse(JSON.stringify(v));
const eq=(a,b,msg)=>assert.deepStrictEqual(plain(a),plain(b),msg);
const T='2026-12-16', Y='2026-12-15', N='2026-12-17';
const id=n=>'d-20261216-'+n;
let clock=100;
// Adds one item through edit(), so every row is exactly what the app would store.
function add(src,n,fields){ const out=model.edit(src,id(n),{title:n,day:T,...fields},0,++clock); assert.ok(out,'add '+n); return out; }
const ids=rows=>rows.map(r=>r.id.slice(11));
const run=(src,spec,time='10:00',today=T)=>ids(model.filter(src,spec,{today,time}));

// A small agenda covering every dimension.
let S={};
S=add(S,'call-mom',{tags:['calls']});
S=add(S,'buy-milk',{tags:['errands'],period:'evening'});
S=add(S,'call-bank',{tags:['calls','errands'],day:Y});
S=add(S,'read',{tags:['study'],time:'14:00'});
S=add(S,'gym',{tags:['training'],period:'morning',day:'2026-12-20'});
S=add(S,'plain',{});
S=add(S,'meeting',{kind:'event',time:'09:00',endTime:'10:00',tags:['calls']});
S=add(S,'trip',{kind:'event',day:Y,end:N});
S=add(S,'old-ev',{kind:'event',day:'2026-12-10'});
S=add(S,'span',{day:'2026-12-14',end:'2026-12-18',period:'daytime',tags:['study']});
S=add(S,'old-span',{day:'2026-12-10',end:'2026-12-12',tags:['errands']});
S=add(S,'starred',{star:true});
S=model.edit(S,id('done-one'),{title:'done-one',day:Y,tags:['calls']},0,++clock);
S=model.edit(S,id('done-one'),{done:T},clock,++clock);
S=model.edit(S,id('done-old'),{title:'done-old',day:'2026-12-01'},0,++clock);
S=model.edit(S,id('done-old'),{done:'2026-12-02'},clock,++clock);
S=model.edit(S,id('gone'),{title:'gone',day:T,tags:['calls']},0,++clock);
S=model.edit(S,id('gone'),{removed:true},clock,++clock);

test('The empty spec shows everything open, in focus() order by bucket',()=>{
  const rows=model.filter(S,{},{today:T,time:'10:00'});
  eq(rows.map(r=>r.bucket),['event','event','due','due','due','due','due','due','overdue','overdue','later']);
  const f=model.focus(S,T);
  eq(ids(rows.filter(r=>r.bucket==='event')),ids(f.events));
  eq(ids(rows.filter(r=>r.bucket==='due')),ids(f.due));
  eq(ids(rows.filter(r=>r.bucket==='overdue')),ids(f.overdue));
  assert.equal(rows[0].allDay,true); assert.equal(rows[0].continues,true);           // trip
  for (const r of rows) { assert.ok(r.last); assert.ok(r.id); }
  assert.ok(!ids(rows).includes('gone'),'removed rows never appear');
  assert.ok(!ids(rows).includes('old-ev'),'an event that is over is not open');
});

test('Tag dimensions: any, all, none, untagged',()=>{
  eq(run(S,{any:['calls']}).sort(),['call-bank','call-mom','meeting']);
  eq(run(S,{any:['calls','study']}).sort(),['call-bank','call-mom','meeting','read','span']);
  eq(run(S,{all:['calls','errands']}),['call-bank']);
  eq(run(S,{all:['errands'],none:['calls']}).sort(),['buy-milk','old-span']);
  eq(run(S,{untagged:true}).sort(),['plain','starred','trip']);
  eq(run(S,{any:['nope']}),[]);
  eq(run(S,{any:['calls'],status:'all'}).sort(),['call-bank','call-mom','done-one','meeting']);
});

test('Kind and status',()=>{
  eq(run(S,{kind:'event'}),['trip','meeting']);
  eq(run(S,{kind:'event',status:'all'}),['trip','meeting','old-ev']);
  assert.ok(!run(S,{kind:'task'}).some(x=>['trip','meeting'].includes(x)));
  eq(run(S,{status:'done'}),['done-one','done-old']);
  eq(run(S,{status:'done',kind:'event'}),[]);
  eq(run(S,{status:'all'}).length,14,'every live item; removed ones never');
});

test('Starred only respects the three-star cap',()=>{
  eq(run(S,{star:true}),['starred']);
  let s={};
  for (const n of ['a','b','c','d']) s=add(s,n,{star:true});
  const r=model.filter(s,{star:true},{today:T,time:'10:00'});
  eq(ids(r).sort(),['b','c','d']);
  // The capped one is still there unfiltered, flagged so edit() can take it back.
  const a=model.filter(s,{},{today:T,time:'10:00'}).find(x=>x.id===id('a'));
  assert.equal(a.star,false); assert.equal(a.focusOverflow,true);
  assert.ok(model.edit(s,id('a'),{title:'A'},a,999),'a filtered row works as expected');
});

test('When: overdue, today, due, week, any',()=>{
  eq(run(S,{when:'overdue'}),['old-span','call-bank']);
  eq(run(S,{when:'today'}).sort(),['buy-milk','call-mom','meeting','plain','read','span','starred','trip']);
  eq(run(S,{when:'due',kind:'task'}).sort(),['buy-milk','call-bank','call-mom','old-span','plain','read','span','starred']);
  eq(run(S,{when:'week'}).includes('gym'),true);
  eq(run(S,{when:'week'}).includes('old-span'),false,'week is today onward');
  eq(run(S,{when:'week'},'10:00','2026-12-13').includes('gym'),false,'2026-12-20 is the 8th day from the 13th');
  eq(run(S,{when:'week'},'10:00','2026-12-14').includes('gym'),true,'and the 7th from the 14th');
  // Done tasks are placed by their completion day.
  eq(run(S,{status:'done',when:'today'}),['done-one']);
  eq(run(S,{status:'done',when:'overdue'}),[]);
  eq(run(S,{status:'done',when:'any'}),['done-one','done-old']);
});

test('Periods; anytime means no period',()=>{
  eq(run(S,{periods:['evening']}),['buy-milk']);
  eq(run(S,{periods:['morning','daytime']}).sort(),['gym','span']);
  assert.ok(run(S,{periods:['anytime']}).includes('plain'));
  assert.ok(!run(S,{periods:['anytime']}).includes('buy-milk'));
});

test('Can do now: open tasks whose day, time and period have come; never events',()=>{
  // 10:00 morning: read waits for 14:00, buy-milk for the evening, span for daytime, gym for the 20th.
  eq(run(S,{now:true},'10:00').sort(),['call-bank','call-mom','old-span','plain','starred']);
  eq(run(S,{now:true},'11:59').includes('span'),false);
  eq(run(S,{now:true},'12:00').includes('span'),true,'daytime starts at DAYTIME_START');
  eq(run(S,{now:true},'13:59').includes('read'),false);
  eq(run(S,{now:true},'14:00').includes('read'),true,'a start time equal to now has arrived');
  eq(run(S,{now:true},'16:59').includes('buy-milk'),false);
  eq(run(S,{now:true},'17:00').includes('buy-milk'),true,'evening starts at EVENING_START');
  eq(run(S,{now:true},'23:59').includes('span'),true,'an earlier period stays doable');
  assert.ok(!run(S,{now:true},'23:59').some(x=>['meeting','trip'].includes(x)));
  assert.equal(model.DAYTIME_START,'12:00'); assert.equal(model.EVENING_START,'17:00');
  eq(['00:00','11:59','12:00','16:59','17:00','23:59','bad'].map(model.periodAt),['morning','morning','daytime','daytime','evening','evening','']);
  // now needs a valid time.
  eq(model.filter(S,{now:true},{today:T}),[]);
  eq(model.filter(S,{now:true},{today:T,time:'25:00'}),[]);
});

test('Can do now across the Eastern midnight',()=>{
  let s={};
  s=add(s,'tonight',{period:'evening'});
  s=add(s,'late',{time:'23:30'});
  s=add(s,'tomorrow',{day:N});
  s=add(s,'tomorrow-9',{day:N,time:'09:00'});
  s=add(s,'multi',{end:N,period:'evening'});
  eq(run(s,{now:true},'23:59',T).sort(),['late','multi','tonight']);
  // Midnight: the caller's today moves to the 17th.
  eq(run(s,{now:true},'00:00',N).sort(),['late','tomorrow','tonight'],
    'yesterday\'s evening task is overdue and doable; the multi-day one waits for this evening; a time on an earlier day has passed');
  eq(run(s,{now:true},'09:00',N).includes('tomorrow-9'),true);
  eq(run(s,{now:true},'17:00',N).includes('multi'),true);
  eq(run(s,{now:true},'00:00','2026-12-18').includes('multi'),true,'past its end it is overdue and doable');
});

test('Multi-day items through their end',()=>{
  eq(run(S,{when:'today'},'10:00','2026-12-18').includes('span'),true);
  eq(run(S,{when:'overdue'},'10:00','2026-12-19').includes('span'),true);
  eq(run(S,{when:'today'},'10:00','2026-12-13').includes('span'),false);
  eq(run(S,{when:'week'},'10:00','2026-12-13').includes('span'),true);
});

test('validSpec cleans, drops unknown keys and refuses bad values without throwing',()=>{
  eq(model.validSpec({}),{});
  eq(model.validSpec({any:['study','calls','study'],kind:'all',status:'open',when:'any',star:false,periods:['evening','morning'],future:1}),
    {any:['calls','study'],periods:['morning','evening']});
  eq(model.validSpec({none:[],any:null,now:true}),{now:true});
  const hostile=[null,undefined,1,'x',[],[{}],{any:'calls'},{any:['Calls']},{any:Array.from({length:9},(_,i)=>'t'+i)},
    {all:[1]},{kind:'tasks'},{status:'closed'},{when:'tomorrow'},{when:1},{periods:'morning'},{periods:['night']},
    {periods:Array(20).fill('morning')},{star:'yes'},{now:1},{untagged:'true'},{kind:{toString(){throw new Error('x');}}}];
  for (const h of hostile) assert.equal(model.validSpec(h),null,JSON.stringify(h)+'');
  const proto=JSON.parse('{"__proto__":{"now":true},"constructor":{"x":1},"any":["calls"]}');
  eq(model.validSpec(proto),{any:['calls']});
  const getter={}; Object.defineProperty(getter,'any',{enumerable:true,get(){throw new Error('boom');}});
  assert.equal(model.validSpec(getter),null);
  // filter() on a bad spec, src or now is [] or the plain result, never a throw.
  eq(model.filter(S,{kind:'nope'},{today:T,time:'10:00'}),[]);
  eq(model.filter(S,{},{today:'2026-02-30'}),[]);
  eq(model.filter(S,{},null),[]);
  eq(model.filter(null,{},{today:T}),[]);
  eq(model.filter({[id('x')]:{title:'bad'}},{},{today:T}),[]);
});

test('tagCounts counts live open items, by count then name',()=>{
  eq(model.tagCounts(S,T),[{tag:'calls',count:3},{tag:'errands',count:3},{tag:'study',count:2},{tag:'training',count:1}]);
  eq(model.tagCounts(S,'2026-12-19').find(x=>x.tag==='calls'),{tag:'calls',count:2},'the meeting is over');
  eq(model.tagCounts(S,'bad'),[]);
  eq(model.tagCounts({},T),[]);
});

// ------------------------------------------------------------------ saved filters
const fid=n=>'f-'+n.toString(16).padStart(12,'0');

test('Built-in filters: defined in code, valid, hideable and movable but never deleted or rewritten',()=>{
  eq(F.BUILTINS.map(b=>b.id),['do-now','overdue','calls','errands','study','training','deadlines','someday'],'new built-ins are appended');
  eq(F.BUILTINS.find(b=>b.id==='deadlines'),{id:'deadlines',name:'Deadlines',spec:{kind:'task',deadline:'week'}});
  eq(F.BUILTINS.find(b=>b.id==='someday'),{id:'someday',name:'Someday',spec:{someday:true}});
  assert.ok(!F.BUILTINS.some(b=>b.id==='add'),'#focus/add is a route, never a filter');
  for (const b of F.BUILTINS) assert.ok(model.validSpec(b.spec),b.id);
  const list=F.list({});
  eq(list.map(x=>x.id),F.BUILTINS.map(b=>b.id));
  assert.ok(list.every(x=>x.builtin && !x.hidden));
  let it=F.edit({},{calls:{hidden:true}},500);
  eq(it,{calls:{hidden:true,t:500}});
  assert.equal(F.list(it).find(x=>x.id==='calls').hidden,true);
  it=F.edit(it,{calls:{hidden:false}},400);
  eq(it.calls,{t:501},'stamp is at least one past the previous');
  for (const p of [{del:true},{name:'X'},{spec:{now:false}}]) assert.equal(F.edit({},{calls:p},500),null,JSON.stringify(p));
  assert.equal(F.edit({},{'nope':{hidden:true}},500),null);
  // A built-in item with stray fields is cleaned to the ones it takes.
  eq(F.clean({items:{'do-now':{name:'X',spec:{},del:true,hidden:true,t:5}}}),{items:{'do-now':{hidden:true,t:5}}});
});

test('Saved filters: create, rename, change spec, hide, delete as a tombstone, undo',()=>{
  const a=fid(1);
  let it=F.edit({},{[a]:{name:'  Phone time ',spec:{any:['calls','errands'],future:{x:1},kind:'all'}}},1000);
  eq(it[a],{name:'Phone time',spec:{any:['calls','errands'],future:{x:1}},t:1000},'unknown spec keys are kept as stored');
  eq(F.list(it).find(x=>x.id===a).spec,{any:['calls','errands']},'list() hands out the validSpec form');
  eq(F.list(it).map(x=>x.id).at(-1),a,'a saved filter without order goes after the built-ins');
  it=F.edit(it,{[a]:{name:'Calls'}},1000); assert.equal(it[a].t,1001);
  it=F.edit(it,{[a]:{spec:{now:true}}},1002); eq(it[a].spec,{now:true});
  it=F.edit(it,{[a]:{del:true}},1003);
  eq(it[a],{name:'Calls',spec:{now:true},del:true,t:1003});
  assert.ok(!F.list(it).some(x=>x.id===a));
  it=F.edit(it,{[a]:{del:false}},1004);
  assert.ok(F.list(it).some(x=>x.id===a));
  // Refusals: nothing changes.
  for (const p of [{name:''},{name:'x'.repeat(41)},{name:'a\nb'},{name:5},{spec:{kind:'x'}},{spec:'now'},{spec:{any:['x'.repeat(30)]}}])
    assert.equal(F.edit(it,{[a]:p},2000),null,JSON.stringify(p));
  assert.equal(F.edit({},{[fid(2)]:{name:'No spec'}},2000),null);
  assert.equal(F.edit({},{[fid(2)]:{spec:{}}},2000),null);
  assert.equal(F.edit({},{'f-XYZ':{name:'Bad id',spec:{}}},2000),null);
  assert.equal(F.edit({},{[fid(3)]:{name:'Big',spec:{x:'y'.repeat(2000)}}},2000),null,'spec over 1000 characters');
  assert.equal(F.edit(it,{[a]:{name:'Late'}},Math.pow(2,51)+5),null,'stamp past 2^51');
  // The input map is not changed.
  const before=JSON.stringify(it); F.edit(it,{[a]:{name:'Other'}},3000); assert.equal(JSON.stringify(it),before);
});

test('Order and move',()=>{
  let it=F.edit({},{[fid(1)]:{name:'One',spec:{},order:-1}},10);
  eq(F.list(it)[0].id,fid(1));
  const list=F.list(it), moves=F.move(list,0,1);
  it=F.edit(it,moves,20);
  eq(F.list(it).slice(0,2).map(x=>x.id),['do-now',fid(1)]);
});

test('The cap: canAdd refuses a new filter at LIMIT items, tombstones included; HARD bounds hostile data',()=>{
  assert.equal(F.LIMIT,60); assert.equal(F.HARD,300);
  let it={};
  for (let i=0;i<F.LIMIT;i++) it[fid(i)]={name:'n'+i,spec:{},del:i%2===0,t:1};
  it=F.clean({items:it}).items;
  assert.equal(Object.keys(it).length,F.LIMIT);
  assert.equal(F.canAdd(it,fid(999)),false);
  assert.equal(F.canAdd(it,fid(3)),true,'an existing item may be saved');
  assert.equal(F.canAdd(it,'calls'),true,'a built-in may always be saved');
  const huge={};
  for (let i=0;i<F.HARD+50;i++) huge[fid(i)]={name:'n',spec:{},t:1};
  huge.calls={hidden:true,t:1};
  const c=F.clean({items:huge}).items;
  assert.equal(Object.keys(c).length,F.HARD);
  assert.ok(c.calls,'built-ins are kept'); assert.ok(c[fid(0)]); assert.ok(!c[fid(F.HARD)]);
});

test('Prototype keys are never accepted and lookups use null-prototype maps',()=>{
  const evil=JSON.parse('{"items":{"__proto__":{"name":"x","spec":{},"t":5},"constructor":{"name":"x","spec":{},"t":5},"prototype":{"t":1},"f-000000000001":{"name":"ok","spec":{"__proto__":{"now":true},"any":["calls"]},"t":3}}}');
  const c=F.clean(evil);
  eq(Object.keys(c.items),['f-000000000001']);
  eq(c.items['f-000000000001'].spec,{any:['calls']});
  assert.equal(Object.getPrototypeOf(c.items['f-000000000001'].spec).now,undefined);
  eq(F.merge(evil,evil),c);
  assert.equal(F.edit({},JSON.parse('{"__proto__":{"hidden":true}}'),5) && Object.keys(F.edit({},JSON.parse('{"__proto__":{"hidden":true}}'),5)).length,0);
  assert.equal(({}).now,undefined); assert.equal(({}).hidden,undefined);
  assert.equal(F.newId(()=>[0,1,2,250,255,16]),'f-000102faff10');
  assert.match(F.newId(),F.ID_RE);
});

test('The filters merge is registered and is commutative, associative and idempotent on random inputs',()=>{
  // AppState uses it: the key is registered (the tests reach it through the public helper).
  assert.equal(typeof F.merge,'function');
  let seed=7; const rnd=n=>{ seed=(seed*1103515245+12345)%2147483648; return seed%n; };
  const ids=['do-now','calls',fid(1),fid(2),fid(3),'__proto__','bad'];
  const specs=[{},{now:true},{any:['calls']},{kind:'x'},{when:'week',z:[1]}];
  function randomCopy(){
    const items={};
    const n=rnd(6);
    for (let i=0;i<n;i++){
      const k=ids[rnd(ids.length)], e={t:rnd(4)};
      if (rnd(2)) e.name=['A','B','',' C '][rnd(4)];
      if (rnd(2)) e.spec=specs[rnd(specs.length)];
      if (rnd(3)===0) e.del=true;
      if (rnd(3)===0) e.hidden=true;
      if (rnd(3)===0) e.order=rnd(5)-2;
      items[k]=e;
    }
    return {items};
  }
  const s=v=>JSON.stringify(plain(v));
  for (let i=0;i<400;i++){
    const a=randomCopy(), b=randomCopy(), c=randomCopy();
    assert.equal(s(F.merge(a,b)),s(F.merge(b,a)),'commutative');
    assert.equal(s(F.merge(F.merge(a,b),c)),s(F.merge(a,F.merge(b,c))),'associative');
    assert.equal(s(F.merge(a,a)),s(F.clean(a)),'idempotent');
    assert.equal(s(F.merge(F.merge(a,b),b)),s(F.merge(a,b)),'absorbs a repeat');
  }
});

test('Newest t wins per item; a tombstone wins over an older edit and loses to an undo',()=>{
  const a=fid(9);
  const made={items:F.edit({},{[a]:{name:'X',spec:{}}},100)};
  const deleted={items:F.edit(made.items,{[a]:{del:true}},200)};
  const renamedOffline={items:F.edit(made.items,{[a]:{name:'Y'}},150)};
  assert.equal(F.merge(deleted,renamedOffline).items[a].del,true);
  const undone={items:F.edit(deleted.items,{[a]:{del:false}},300)};
  assert.equal(F.merge(deleted,undone).items[a].del,undefined);
  assert.equal(F.merge(renamedOffline,undone).items[a].name,'X');
});

test('Starred only shows tasks that can carry a star on screen: open, on or before today, inside the cap',()=>{
  let s={};
  s=add(s,'kept',{star:true});
  // One device starred it, another deferred it: a merge leaves a starred task in the future.
  s=add(s,'future',{star:true});
  s=model.edit(s,id('future'),{day:N},s[id('future')].t,++clock);
  assert.equal(s[id('future')].star,true);
  // A merge leaves a task both done and starred.
  s=add(s,'finished',{star:true});
  s=model.edit(s,id('finished'),{done:T},s[id('finished')].t,++clock);
  assert.equal(s[id('finished')].star,true);
  eq(run(s,{star:true}),['kept']);
  eq(run(s,{star:true,status:'all'}),['kept']);
  eq(run(s,{star:true,status:'done'}),[]);
  eq(run(s,{star:true,when:'week'}),['kept']);
  // Parity with focus(): the stars shown in Focus are exactly the starred-filter rows.
  const f=model.focus(s,T);
  eq(ids(f.due.concat(f.overdue).filter(r=>r.star)),run(s,{star:true}));
  // A row from the filter round-trips through edit() as expected.
  const row=model.filter(s,{star:true},{today:T,time:'10:00'})[0];
  assert.ok(model.edit(s,row.id,{star:false},row,++clock));
});

test('Hostile specs never throw: cycles, throwing getters, non-plain objects, sparse and huge arrays',()=>{
  const cyclic={any:['calls']}; cyclic.self=cyclic;
  const deep={any:['calls'],z:{}}; deep.z.back=deep;
  const getter={any:['calls']}; Object.defineProperty(getter,'boom',{enumerable:true,get(){ throw new Error('boom'); }});
  const knownGetter={}; Object.defineProperty(knownGetter,'any',{enumerable:true,get(){ throw new Error('boom'); }});
  const nan={any:['calls'],x:NaN,y:Infinity,z:[NaN]};
  for (const spec of [cyclic,deep,getter,knownGetter]) {
    assert.doesNotThrow(()=>model.validSpec(spec));
    assert.doesNotThrow(()=>model.filter(S,spec,{today:T,time:'10:00'}));
    assert.doesNotThrow(()=>F.clean({items:{[fid(1)]:{name:'x',spec,t:1}}}));
    assert.doesNotThrow(()=>F.merge({items:{[fid(1)]:{name:'x',spec,t:1}}},{items:{}}));
    assert.doesNotThrow(()=>F.edit({},{[fid(1)]:{name:'x',spec}},5));
    assert.equal(F.edit({},{[fid(1)]:{name:'x',spec}},5),null,'refused');
    eq(F.clean({items:{[fid(1)]:{name:'x',spec,t:1}}}).items,{},'dropped');
  }
  // NaN and Infinity in unknown keys become null, the same in clean and merge (and through a JSON round trip).
  const stored=F.edit({},{[fid(2)]:{name:'x',spec:nan}},5);
  assert.ok(stored);
  eq(stored[fid(2)].spec,{any:['calls'],x:null,y:null,z:[null]});
  const raw={items:{[fid(2)]:{name:'x',spec:nan,t:5}}};
  eq(F.clean(raw),F.merge(raw,raw));
  eq(F.clean(raw),F.clean(JSON.parse(JSON.stringify(raw))));
  // Only plain objects (Object.prototype or a null prototype) are specs.
  class Spec { constructor(){ this.any=['calls']; } }
  const bare=Object.create(null); bare.any=['calls'];
  for (const v of [new Date(),/x/,new Map([['any',['calls']]]),['calls'],new Spec()])
    assert.equal(model.validSpec(v),null,String(v));
  eq(model.validSpec(bare),{any:['calls']});
  // Sparse arrays and oversized arrays are refused before they are scanned.
  const sparse=['calls']; sparse[3]='study';
  assert.equal(model.validSpec({any:sparse}),null);
  assert.equal(model.validSpec({periods:[,'morning']}),null);
  const many=new Array(1e7); many.fill('calls',0,2);
  const t0=Date.now(); assert.equal(model.validSpec({any:many}),null); assert.ok(Date.now()-t0<200,'bounded');
  assert.equal(model.validSpec({periods:new Array(1e7)}),null);
});

test('cleanTags keeps its behaviour for agenda rows',()=>{
  const cases=[[],['b','a'],['a','a','b'],['x','y','z','w','v','u','t','s'],['a','a','a','a','a','a','a','a','a','b'],
    ['A'],['ok','bad tag'],'calls',null,[1],new Array(9).fill(0).map((_,i)=>'t'+i)];
  const expected=[[],['a','b'],['a','b'],['s','t','u','v','w','x','y','z'],['a','b'],null,null,null,null,null,null];
  cases.forEach((c,i)=>eq(model.cleanTags(c),expected[i],JSON.stringify(c)));
  // The agenda edit path still accepts the same tag patches.
  let s=add({},'tagged',{tags:['b','a','a']});
  eq(s[id('tagged')].tags,['a','b']);
});

test('The filters merge keeps its laws above the HARD cap',()=>{
  const big=(from,n,t)=>{ const items={}; for (let i=from;i<from+n;i++) items[fid(i)]={name:'n'+i,spec:{},t}; return {items}; };
  const a=big(0,F.HARD+20,1), b=big(150,F.HARD,2), c=big(400,F.HARD,3);
  c.items.calls={hidden:true,t:9};
  const s=v=>JSON.stringify(plain(v));
  assert.equal(s(F.merge(a,b)),s(F.merge(b,a)),'commutative');
  assert.equal(s(F.merge(F.merge(a,b),c)),s(F.merge(a,F.merge(b,c))),'associative');
  assert.equal(s(F.merge(a,a)),s(F.clean(a)),'idempotent');
  const m=F.merge(F.merge(a,b),c);
  assert.equal(Object.keys(m.items).length,F.HARD);
  assert.ok(m.items.calls,'built-ins survive the bound');
});

test('Can do now on a multi-day task with both a start time and a period',()=>{
  let s={};
  s=add(s,'multi',{day:Y,end:N,time:'14:00',period:'evening'});
  // The start time was on its first day (Y), so today only the period gates it.
  eq(run(s,{now:true},'10:00'),[]);
  eq(run(s,{now:true},'16:59'),[]);
  eq(run(s,{now:true},'17:00'),['multi']);
  // On its start day the time gates it too.
  eq(run(s,{now:true},'17:00',Y),['multi']);
  let t=add({},'starts-today',{day:T,end:N,time:'18:00',period:'evening'});
  eq(run(t,{now:true},'17:30'),[]);
  eq(run(t,{now:true},'18:00'),['starts-today']);
  // Past its end it is overdue and always counts.
  eq(run(s,{now:true},'08:00','2026-12-18'),['multi']);
});
