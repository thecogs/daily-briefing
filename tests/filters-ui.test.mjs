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
function app(rows=[task]) {
  const view=new Element('main'), window=new Element('window'), location={hash:'#focus'};
  const document={createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag),
    getElementById:id=>view.nodes.find(n=>n.id===id),addEventListener(name,fn){this[name]=fn;}};
  let at=Date.parse(today+'T15:59:25Z'), timer, delay, sync;
  class Clock extends Date { static now(){return at;} }
  const env=vm.createContext({window,document,location,crypto,Date:Clock,
    setTimeout(fn,ms){ if(fn.name==='tick') {timer=fn;delay=ms;} },clearTimeout(){}});
  for (const file of ['state.js','filters.js','focus.js']) vm.runInContext(read(file),env);
  const html=read('index.html');
  vm.runInContext(html.slice(html.indexOf('function routeOf('),html.indexOf('function refreshShortcuts(')),env);
  const data={agenda:{}}, state={agenda:window.AppState.agenda, filters:window.AppState.filters,
    account:()=>1, get:key=>data[key], set:(key,value)=>data[key]=value, isSaved:()=>true,
    subscribe:fn=>sync=fn};
  rows.forEach((row,i)=>{
    data.agenda=state.agenda.edit(data.agenda,'p-'+String(i).padStart(24,'0'),{day:today,...row},0,100+i);
    assert.ok(data.agenda);
  });
  window.Focus.init({view,state,onEdit(){}});
  function visit(hash=location.hash) {
    location.hash=hash;
    const route=env.routeOf(hash.slice(1).split('/'));
    window.Focus.show(route.view==='focus',route.filter);
  }
  visit();
  const all=cls=>view.nodes.filter(n=>n.className.split(' ').includes(cls));
  const first=cls=>all(cls)[0];
  return {state,data,view,location,visit,all,first,document,
    field:key=>first('ft-editor').nodes.find(n=>n.name===key),
    button:text=>view.nodes.find(n=>n.tag==='button' && (n['aria-label']||n.text)===text),
    filter:id=>all('ft-option').find(n=>n.dataset.filterId===id),
    submit:()=>first('fc-editor').onsubmit({preventDefault(){}}),
    sync:key=>sync(key),delay:()=>delay,advance:iso=>{at=Date.parse(iso);timer();}};
}

test('Built-ins, counts, route selection and clearing use the shell route',()=>{
  const a=app([task,{title:'Class',kind:'event',tags:['study']},{title:'Read',day:'2026-07-01',tags:['study']}]);
  assert.deepEqual(a.all('ft-option').map(b=>b.text),['Do now 2','Overdue 1','Calls 1','Errands 0','Study 2','Training 0']);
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
