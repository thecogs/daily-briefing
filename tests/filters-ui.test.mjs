// Exercise the shell route, Focus and the filter sheet with the real agenda and saved-filter models.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
class Element {
  constructor(tag) {
    this.tag=tag; this.value=""; this.dataset={}; this.childNodes=[]; this.className="";
  }
  append(...children) { this.childNodes.push(...children); }
  replaceChildren(...children) { this.childNodes=children; }
  setAttribute(name,value) { this[name]=value; }
  getAttribute(name) { return this[name]; }
  addEventListener(name,fn) { this['on'+name]=fn; }
  showModal() { assert.ok(!this.open); this.open=true; }
  close() { this.open=false; this.onclose?.(); }
  focus() { this.focused=true; }
  get nodes() { return [this,...this.childNodes.flatMap(node=>node.nodes||[])]; }
  querySelector(tag) { return this.nodes.find(n=>n.tag===tag); }
  get text() { return [this.textContent,...this.childNodes.map(n=>n.text)].filter(Boolean).join(" "); }
}
const today='2026-07-02';
const task={title:'Call Sam',tags:['calls','work']};
function app(rows=[task],{quick=false}={}) {
  const view=new Element('main'), window=new Element('window'), location={hash:'#focus'};
  const document={createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag),
    getElementById:id=>view.nodes.find(n=>n.id===id),addEventListener(name,fn){this[name]=fn;},
    querySelector:s=>s.startsWith('.') ? view.nodes.find(n=>n.className?.split?.(' ').includes(s.slice(1))) || null : null};
  // flip: every Date.now() alternates between two instants around the Eastern midnight, so two separate reads
  // of the clock in one action always disagree.
  let at=Date.parse(today+'T15:59:25Z'), timer, delay, sync, flip=null, nextId=1;
  const pending=new Set(), cleared=[];
  class Clock extends Date { static now(){ if (flip) { flip.push(flip.shift()); return flip[0]; } return at; } }
  const env=vm.createContext({window,document,location,crypto,URL,Date:Clock,
    setTimeout(fn,ms){ const id=nextId++; if(fn.name==='tick') {timer=fn;delay=ms;pending.add(id);} return id; },
    clearTimeout(id){ cleared.push(id); pending.delete(id); }});
  const files=['state.js','filters.js','focus.js'].concat(quick ? ['quickentry.js','quickadd.js'] : []);
  for (const file of files) vm.runInContext(read(file),env);
  const html=read('index.html');
  vm.runInContext(html.slice(html.indexOf('function routeOf('),html.indexOf('function refreshShortcuts(')),env);
  const nows=[], base=window.AppState.agenda;
  const agenda=Object.assign(Object.create(base),{filter(src,spec,now){ nows.push({...now}); return base.filter(src,spec,now); }});
  const data={agenda:{}}, state={agenda, filters:window.AppState.filters,
    account:()=>1, get:key=>data[key], set:(key,value)=>data[key]=value, isSaved:()=>true,
    subscribe:fn=>sync=fn};
  rows.forEach((row,i)=>{
    data.agenda=state.agenda.edit(data.agenda,'p-'+String(i).padStart(24,'0'),{day:today,...row},0,100+i);
    assert.ok(data.agenda);
  });
  window.Focus.init({view,state,onEdit(){}});
  if (quick) {
    window.QuickAdd.init({state,onEdit(){},details:window.Focus.prefill});
    window.QuickAdd.show('focus');
  }
  function visit(hash=location.hash) {
    location.hash=hash;
    const route=env.routeOf(hash.slice(1).split('/'));
    window.Focus.show(route.view==='focus',route.filter);
  }
  visit();
  const all=cls=>view.nodes.filter(n=>n.className.split(' ').includes(cls));
  const first=cls=>all(cls)[0];
  return {state,data,view,location,visit,all,first,document,window,nows,pending,cleared,
    flip:list=>{flip=list;},tick:()=>timer(),
    field:key=>first('ft-editor').nodes.find(n=>n.name===key),
    button:text=>view.nodes.find(n=>n.tag==='button' && (n['aria-label']||n.text)===text),
    filter:id=>all('ft-option').find(n=>n.dataset.filterId===id),
    submit:()=>first('fc-editor').onsubmit({preventDefault(){}}),
    sync:key=>sync(key),delay:()=>delay,advance:iso=>{at=Date.parse(iso);timer();}};
}

test('Built-ins, counts, route selection and clearing use the shell route',()=>{
  const a=app([task,{title:'Class',kind:'event',tags:['study']},{title:'Read',day:'2026-07-01',tags:['study']}]);
  assert.deepEqual(a.all('ft-option').map(b=>b.text),['Do now 2','Overdue 1','Calls 1','Errands 0','Study 2','Training 0','Deadlines 0','Someday 0']);
  a.filter('study').onclick();
  assert.equal(a.location.hash,'#focus/study');a.visit();
  assert.equal(a.filter('study')['aria-pressed'],'true');
  assert.equal(a.first('fc-tasks'),undefined);
  assert.match(a.first('ft-results').text,/Showing: Study.*Events today.*Class.*Overdue.*Read/);
  assert.doesNotMatch(a.first('ft-results').text,/Call Sam/);
  a.button('Clear filter').onclick();a.visit();
  assert.equal(a.location.hash,'#focus');
  assert.ok(a.first('fc-tasks'));
  for (const id of ['constructor','__proto__','study/extra','f-000000000001','tag-<script>']) {
    a.visit('#focus/'+id);
    assert.equal(a.first('ft-results'),undefined);
    assert.ok(a.first('fc-tasks'));
  }
});

test('Task and event tags link to their own context and future items retain dates',()=>{
  const a=app([task,{title:'Meet',kind:'event',tags:['work']},{title:'Report',day:'2026-07-03',tags:['work']}]);
  a.button('Filter by #work').onclick();a.visit();
  assert.equal(a.location.hash,'#focus/tag-work');
  assert.match(a.first('ft-results').text,/Showing: #work.*Meet.*Call Sam.*Later.*Report.*Jul 3/);
  assert.equal(a.button('Star Report'),undefined);
  a.button('Filter by #calls').onclick();a.visit();
  assert.equal(a.location.hash,'#focus/calls');
  a.button('Finish Call Sam').onclick();
  assert.equal(a.filter('calls').text,'Calls 0');
  assert.match(a.first('ft-results').text,/No matching items/);
});

test('Suggestions, pending text, removal, validation and the eight-tag limit',()=>{
  const a=app();
  a.button('Add item').onclick();
  a.first('fc-editor').querySelector('input').value='Follow up';
  a.button('Add #work').onclick();a.button('Add #training').onclick();
  a.button('Remove #work').onclick();
  const input=a.first('ft-line').querySelector('input');
  for(const invalid of ['not!','1234567890123456789012345','a b c d e f g h']) {
    input.value=invalid;a.submit();
    assert.equal(a.first('fc-sheet').open,true);
    assert.equal(input.value,invalid);
    assert.match(a.first('fc-sheet').text,/letters|eight tags/);
    assert.equal(Object.keys(a.data.agenda).length,1);
  }
  input.value='#study, @calls';a.submit();
  assert.deepEqual([...Object.values(a.data.agenda)[1].tags],['calls','study','training']);
  a.button('Edit Follow up').onclick();
  a.button('Remove #study').onclick();a.submit();
  assert.equal(a.filter('study').text,'Study 0');
});

test('Live preview, creation, rename, reorder, hide, restore, delete and Undo',()=>{
  const a=app([task,{title:'Book',tags:['calls']}]);
  a.button('New filter').onclick();
  a.field('name').value='My calls';a.field('any').value='#calls';
  a.field('none').value='work';a.first('ft-editor').oninput();
  assert.match(a.first('ft-footer').text,/1 match /);
  a.button('Can do now').onclick();a.submit();a.visit();
  const id=a.location.hash.split('/')[1];
  assert.match(id,/^f-[a-f0-9]{12}$/);
  assert.equal(a.filter(id).text,'My calls 1');
  assert.equal(a.data.filters.items[id].spec.now,true);
  a.button('Edit filters').onclick();
  assert.ok('filterWrite' in a.button('Hide Calls').dataset);
  a.button('Hide Calls').onclick();assert.equal(a.filter('calls'),undefined);
  a.button('Show Calls').onclick();assert.ok(a.filter('calls'));
  a.button('Move My calls up').onclick();
  assert.equal(a.all('ft-option').at(-2).dataset.filterId,id);
  a.button('Edit My calls').onclick();
  assert.equal(a.field('none').value,'#work');
  a.field('name').value='Personal';a.submit();a.visit();
  assert.equal(a.filter(id).text,'Personal 1');
  a.button('Edit filters').onclick();a.button('Delete Personal').onclick();
  assert.equal(a.data.filters.items[id].del,true);assert.ok(a.first('fc-tasks'));
  a.button('Undo').onclick();assert.equal(a.filter(id).text,'Personal 1');
});

test('Invalid rules, blocked writes and local storage errors leave a retryable draft',()=>{
  const a=app();
  a.button('New filter').onclick();
  const name=a.field('name'),any=a.field('any'),set=a.state.set;
  name.value='Work';any.value='&';a.submit();
  assert.match(a.first('ft-footer').text,/letters/);
  assert.equal(a.data.filters,undefined);
  any.value='work';a.state.set=()=>undefined;a.submit();
  assert.match(a.first('fc-sheet').text,/Use here/);
  a.state.set=set;a.state.isSaved=()=>false;
  a.state.revert=k=>{assert.equal(k,'filters');delete a.data[k];};
  a.submit();assert.match(a.first('fc-sheet').text,/Free some space/);
  assert.equal(a.first('fc-sheet').open,true);
  assert.equal(a.field('name').value,'Work');assert.equal(a.field('any').value,'work');
  a.state.isSaved=()=>true;a.submit();a.visit();
  assert.match(a.first('ft-results').text,/Showing: Work/);
});

test('Do now follows Eastern minute boundaries, visibility and rollover without touching drafts',()=>{
  const a=app([{title:'Lunch',period:'daytime'},{title:'Leave',time:'12:01'}]);
  a.visit('#focus/do-now');
  assert.equal(a.delay(),35000);
  assert.match(a.first('ft-results').text,/Nothing you can do right now/);
  a.button('New filter').onclick();a.field('name').value='Still typing';a.button('Can do now').onclick();
  a.advance(today+'T16:00:00Z');
  assert.equal(a.filter('do-now').text,'Do now 1');
  assert.match(a.first('ft-results').text,/Lunch/);
  assert.match(a.first('ft-footer').text,/1 match /);
  a.document.hidden=true;a.advance(today+'T16:01:00Z');
  assert.equal(a.filter('do-now').text,'Do now 1');
  a.document.hidden=false;a.document.visibilitychange();
  assert.equal(a.filter('do-now').text,'Do now 2');
  a.advance('2026-07-03T04:00:00Z');
  assert.match(a.first('ft-results').text,/Overdue/);
  assert.equal(a.field('name').value,'Still typing');
  assert.equal(a.delay(),60000);
});

test('A filter edited on another device does not overwrite or discard the draft',()=>{
  const a=app();
  a.button('New filter').onclick();a.field('name').value='Calls';a.submit();a.visit();
  const id=a.location.hash.split('/')[1];
  a.button('Edit filters').onclick();a.button('Edit Calls').onclick();a.field('name').value='Local';
  a.data.filters.items=a.state.filters.edit(a.data.filters.items,{[id]:{name:'Remote'}},1);
  a.sync('filters');a.submit();
  assert.match(a.first('fc-sheet').text,/changed/);
  assert.equal(a.field('name').value,'Local');assert.equal(a.filter(id).text,'Remote 1');
});

test('Pressing the active filter clears it, for built-ins, saved filters and tag routes',()=>{
  const a=app([task,{title:'Meet',kind:'event',tags:['work']}]);
  a.filter('calls').onclick();a.visit();
  assert.equal(a.location.hash,'#focus/calls');
  assert.equal(a.filter('calls')['aria-pressed'],'true');
  a.filter('calls').onclick();a.visit();
  assert.equal(a.location.hash,'#focus');
  assert.equal(a.filter('calls')['aria-pressed'],'false');
  assert.ok(a.first('fc-tasks'));
  // A saved filter.
  const id='f-00000000000a';
  a.data.filters={items:a.state.filters.edit({},{[id]:{name:'Mine',spec:{any:['work']}}},5)};
  a.sync('filters');
  a.filter(id).onclick();a.visit();
  assert.equal(a.location.hash,'#focus/'+id);
  a.filter(id).onclick();a.visit();
  assert.equal(a.location.hash,'#focus');
  // A tag route: its row chips show it is on and press it off.
  a.visit('#focus/tag-work');
  const chip=()=>a.all('ft-tag').find(b=>b['aria-label']==='Filter by #work');
  assert.equal(chip()['aria-pressed'],'true');
  chip().onclick();a.visit();
  assert.equal(a.location.hash,'#focus');
  assert.equal(chip()['aria-pressed'],'false');
  chip().onclick();
  assert.equal(a.location.hash,'#focus/tag-work');
  // Clear filter still works.
  a.visit('#focus/study');a.button('Clear filter').onclick();
  assert.equal(a.location.hash,'#focus');
});

test('Today and time come from one reading of the clock, even across the Eastern midnight',()=>{
  const a=app([{title:'Late',time:'23:30'},{title:'Early',period:'morning'}]);
  const ok=n=>(n.today==='2026-07-02' && n.time==='23:59') || (n.today==='2026-07-03' && n.time==='00:00');
  a.flip([Date.parse('2026-07-03T04:00:00.000Z'),Date.parse('2026-07-03T03:59:59.999Z')]);
  a.nows.length=0;
  a.visit('#focus/do-now');
  a.button('New filter').onclick();a.field('name').value='Now';a.button('Can do now').onclick();
  a.tick();a.tick();
  assert.ok(a.nows.length>=10,'filter() was called');
  for (const n of a.nows) assert.ok(ok(n),JSON.stringify(n));
});

test('The filter editor marks every bad tag field and shows the first error',()=>{
  const a=app();
  a.button('New filter').onclick();
  const form=a.first('ft-editor');
  a.field('none').value='&';form.oninput();
  assert.equal(a.field('none')['aria-invalid'],'true');
  a.field('any').value='%';a.field('none').value='ok';form.oninput();
  assert.equal(a.field('any')['aria-invalid'],'true');
  assert.equal(a.field('none')['aria-invalid'],'false','the later field is checked too');
  assert.match(a.first('ft-footer').text,/letters/);
  a.field('all').value='a b c d e f g h i';form.oninput();
  assert.equal(a.field('all')['aria-invalid'],'true');
  assert.match(a.first('ft-footer').text,/letters/,'the first error is shown');
  a.field('any').value='';form.oninput();
  assert.match(a.first('ft-footer').text,/eight tags/);
  a.field('all').value='';form.oninput();
  assert.match(a.first('ft-footer').text,/match/);
});

test('The minute timer stops when leaving Focus and while the tab is hidden',()=>{
  const a=app();
  a.visit('#focus/do-now');
  assert.equal(a.pending.size,1);
  const first=[...a.pending][0];
  a.visit('#today');
  assert.ok(a.cleared.includes(first),'cleared on leaving');
  assert.equal(a.pending.size,0);
  a.visit('#focus');
  assert.equal(a.pending.size,1);
  const second=[...a.pending][0];
  a.document.hidden=true;a.document.visibilitychange();
  assert.ok(a.cleared.includes(second),'cleared when hidden');
  assert.equal(a.pending.size,0);
  a.document.hidden=false;a.document.visibilitychange();
  assert.equal(a.pending.size,1);
});

test('A deep link to a hidden built-in still shows its results',()=>{
  const a=app();
  a.button('Edit filters').onclick();a.button('Hide Calls').onclick();
  a.first('fc-sheet').close();
  assert.equal(a.filter('calls'),undefined);
  a.visit('#focus/calls');
  assert.match(a.first('ft-results').text,/Showing: Calls.*Call Sam/);
  assert.equal(a.filter('calls'),undefined,'still off the bar');
});

test('The saved filter limit is explained and nothing is saved',()=>{
  const a=app(), F=a.state.filters, items={};
  for (let i=0;i<F.LIMIT;i++) items['f-'+i.toString(16).padStart(12,'0')]={name:'n'+i,spec:{},t:1};
  a.data.filters=F.clean({items});
  a.button('New filter').onclick();a.field('name').value='One more';a.submit();
  assert.match(a.first('fc-sheet').text,/saved filter limit/);
  assert.equal(Object.keys(a.data.filters.items).length,F.LIMIT);
  assert.equal(a.field('name').value,'One more');
});

test('Undo of a delete is refused once another device changed the filter',()=>{
  const a=app();
  a.button('New filter').onclick();a.field('name').value='Calls';a.submit();a.visit();
  const id=a.location.hash.split('/')[1];
  a.button('Edit filters').onclick();a.button('Delete Calls').onclick();
  assert.equal(a.data.filters.items[id].del,true);
  a.data.filters={items:a.state.filters.edit(a.data.filters.items,{[id]:{name:'Remote'}},a.data.filters.items[id].t+10)};
  a.sync('filters');
  a.button('Undo').onclick();
  assert.match(a.first('fc-sheet').text,/changed on another device/);
  assert.equal(a.data.filters.items[id].del,true);
  assert.equal(a.data.filters.items[id].name,'Remote');
});

test('Rules from a newer release survive an edit in this editor',()=>{
  const a=app(), id='f-0000000000bb';
  a.data.filters={items:a.state.filters.edit({},{[id]:{name:'Future',spec:{any:['calls'],future:{x:1},soon:[true]}}},5)};
  a.sync('filters');
  a.button('Edit filters').onclick();a.button('Edit Future').onclick();
  assert.equal(a.field('any').value,'#calls');
  a.field('name').value='Renamed';a.field('any').value='#calls #work';a.submit();
  const spec=a.data.filters.items[id].spec;
  assert.equal(a.data.filters.items[id].name,'Renamed');
  assert.deepEqual(JSON.parse(JSON.stringify(spec)),{any:['calls','work'],future:{x:1},soon:[true]});
});

test('Quick entry Edit details carries its tags into the tag editor',()=>{
  const a=app([],{quick:true});
  const input=a.first('qa-input');
  input.value='Ring the bank #calls #money';input.oninput?.();
  a.first('qa-edit').onclick();
  assert.equal(a.first('fc-sheet').open,true);
  assert.ok(a.button('Remove #calls'));assert.ok(a.button('Remove #money'));
  a.submit();
  const row=Object.values(a.data.agenda)[0];
  assert.deepEqual([...row.tags],['calls','money']);
});

test('Filters.chips on desk rows link to Focus with the same routes',()=>{
  const home=new Element('section'), window=new Element('window'), location={hash:'#today'}, noop=()=>{};
  const document={body:new Element('body'),createElement:tag=>new Element(tag),createTextNode:s=>s,addEventListener(){}};
  const env=vm.createContext({window,document,location,AbortController,crypto,setTimeout:noop,clearTimeout:noop,setInterval:noop});
  for (const file of ['state.js','filters.js','dispatch.js']) vm.runInContext(read(file),env);
  let records={};
  const model=window.AppState.agenda;
  records=model.edit(records,'p-'+'0'.repeat(24),{title:'Call Sam',day:'2026-12-16',tags:['calls','work']},0,5);
  const state={agenda:{...model,eastern:()=>'2026-12-16'},filters:window.AppState.filters,account:()=>1,
    get:()=>records,set:(k,v)=>records=v,isSaved:()=>true,subscribe:noop};
  window.DispatchDesk.init({home,reader:new Element('main'),state,account:1,client:()=>null});
  const chips=home.nodes.filter(n=>n.className==='ft-tag');
  assert.deepEqual(chips.map(c=>c['aria-label']),['Filter by #calls','Filter by #work']);
  assert.ok(chips.every(c=>c['aria-pressed']==='false'));
  chips[0].onclick();assert.equal(location.hash,'#focus/calls');
  location.hash='#learn/study';
  chips[1].onclick();assert.equal(location.hash,'#focus/tag-work','another view\'s route is not mistaken for a filter');
});

test('Someday and Deadlines built-ins, and the Someday bucket heading',()=>{
  const a=app([task,{title:'Learn piano',day:'9999-12-31'},{title:'Taxes',deadline:'2026-07-01'},
    {title:'Renew passport',day:'2026-07-20',deadline:'2026-07-06'}]);
  assert.equal(a.filter('deadlines').text,'Deadlines 2');
  assert.equal(a.filter('someday').text,'Someday 1');
  // Without someday:true a Someday task never matches: not in Do now, not in the plain day.
  assert.doesNotMatch(a.first('fc-tasks').text,/Learn piano/);
  a.filter('someday').onclick();a.visit();
  assert.equal(a.location.hash,'#focus/someday');
  const shown=a.first('ft-results').text;
  assert.match(shown,/Showing: Someday.*Someday.*Learn piano/);
  assert.doesNotMatch(shown,/undefined|9999|Dec 31/);
  assert.equal(a.button('Star Learn piano'),undefined,'a Someday task holds no star');
  a.visit('#focus/deadlines');
  assert.match(a.first('ft-results').text,/Showing: Deadlines.*Taxes.*Renew passport/);
});

test('The filter editor saves and prefills Deadline, Checklist, Someday and Repeating',()=>{
  const id0='p-'+'0'.repeat(24);
  const a=app([{title:'Water plants',deadline:'2026-07-01'},
    {title:'Pack',steps:{s00000001:{text:'Shoes',order:1}}},{title:'Learn piano',day:'9999-12-31'}]);
  // Give the first task a daily rule through the model, as the editor would.
  const model=a.state.agenda, row=model.between(a.data.agenda,today,today).find(r=>r.id===id0);
  a.data.agenda=model.edit(a.data.agenda,id0,{rec:model.rule({unit:'day',every:1},row.day,id0)},row,500);
  assert.ok(a.data.agenda);a.sync('agenda');
  a.button('New filter').onclick();
  for (const [key,values] of [['deadline',['any','set','none','late','today','week']],['steps',['any','has','open','none']]])
    assert.deepEqual(a.field(key).childNodes.map(o=>o.value),values);
  assert.equal(a.field('deadline').value,'any');assert.equal(a.field('steps').value,'any');
  assert.equal(a.button('Someday')['aria-pressed'],'false');
  assert.equal(a.button('Repeating')['aria-pressed'],'false');
  a.field('name').value='Late repeats';a.field('deadline').value='late';
  a.button('Repeating').onclick();
  assert.match(a.first('ft-footer').text,/1 match /);
  a.submit();a.visit();
  const id=a.location.hash.split('/')[1];
  assert.deepEqual(JSON.parse(JSON.stringify(a.data.filters.items[id].spec)),{deadline:'late',repeat:true});
  assert.match(a.first('ft-results').text,/Water plants/);
  a.button('Edit filters').onclick();a.button('Edit Late repeats').onclick();
  assert.equal(a.field('deadline').value,'late');
  assert.equal(a.button('Repeating')['aria-pressed'],'true');
  // Swap to a checklist rule and a Someday rule, one at a time.
  a.field('deadline').value='any';a.button('Repeating').onclick();a.field('steps').value='open';
  a.first('ft-editor').oninput();
  assert.match(a.first('ft-footer').text,/1 match /);
  a.submit();a.visit();
  assert.deepEqual(JSON.parse(JSON.stringify(a.data.filters.items[id].spec)),{steps:'open'});
  assert.match(a.first('ft-results').text,/Pack/);
  a.button('Edit filters').onclick();a.button('Edit Late repeats').onclick();
  assert.equal(a.field('steps').value,'open');
  a.field('steps').value='any';a.button('Someday').onclick();a.submit();a.visit();
  assert.deepEqual(JSON.parse(JSON.stringify(a.data.filters.items[id].spec)),{someday:true});
  assert.match(a.first('ft-results').text,/Someday.*Learn piano/);
});
