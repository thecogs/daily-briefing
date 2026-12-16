import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');

class Element {
  constructor(tag) {
    this.tag=tag; this.dataset={}; this.className=''; this.style={setProperty(k,v){this[k]=v;}}; this.children=[];
    this.classList={toggle:()=>{}};
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node,null); }
  prepend(node) { this.insertBefore(node,this.children[0]); }
  replaceChildren(...nodes) { this.children=[]; this.append(...nodes); }
  insertBefore(node,ref) {
    node.parent=this;
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length,0,node);
  }
  remove() { this.parent.children.splice(this.parent.children.indexOf(this),1); }
  replaceWith(node) { this.parent.insertBefore(node,this); this.remove(); }
  setAttribute(k,v) { this[k]=v; }
  get nodes() { return [this,...this.children.flatMap(c=>c.nodes)]; }
  get text() { return [this.textContent,...this.children.map(c=>c.text)].filter(Boolean).join(' '); }
  matches(s) {
    if (s.startsWith('.')) return this.className.split(' ').includes(s.slice(1));
    return this.dataset.date===s.split('"')[1];
  }
  querySelectorAll(s) { return this.nodes.filter(n=>n.matches(s)); }
  querySelector(s) { return this.nodes.find(n=>n.matches(s)); }
  closest(s) { return this.matches(s) ? this : this.parent.closest(s); }
  contains(n) { return this.nodes.includes(n); }
  getBoundingClientRect() { return {top:100,bottom:280}; }
  get offsetHeight() { return 100; }
  focus() { this.focused=true; }
  showModal() { this.open=true; }
  close() { this.open=false; }
}
const today='2026-12-16';
function app(rows=[],width=1200) {
  const view=new Element('main'),listeners=[],calls=[];
  view.clientWidth=width;
  let now=Date.parse(today+'T21:00:00Z'),hash,tick;
  const window={innerHeight:900,addEventListener(){},scrollBy(){},
    Focus:{edit:row=>calls.push(['edit',row]),prefill:draft=>calls.push(['add',draft])}};
  const document={getElementById(){return null;},createElement:tag=>new Element(tag),addEventListener(){}};
  class Clock extends Date { static now(){return now;} }
  const env=vm.createContext({window,document,Date:Clock,getComputedStyle:()=>({top:'0px'}),
    clearTimeout(){},setTimeout(fn){tick=fn;}});
  for (const file of ['state.js','monthgrid.js','month.js']) vm.runInContext(read(file),env);
  const shell=read('index.html');
  vm.runInContext(shell.slice(shell.indexOf('function routeOf('),shell.indexOf('function refreshShortcuts(')),env);
  let source={},id=0;
  const state={agenda:window.AppState.agenda,account:()=>1,get:()=>source,subscribe:fn=>listeners.push(fn)};
  function add(row) {
    source=state.agenda.edit(source,'p-'+String(++id).padStart(24,'0'),{day:today,...row},0,id);
    assert.ok(source);
    for (const fn of listeners) fn('agenda');
  }
  rows.forEach(add);
  window.Month.init({view,state,setMonth:m=>hash='#month/'+m});
  function visit(url) {
    hash=url;
    const r=env.routeOf(url.slice(1).split('/'));
    window.Month.show(r.view==='month',r.anchor);
    return r;
  }
  visit('#month');
  const day=date=>view.querySelector('[data-date="'+date+'"]');
  const key=(date,key)=>day(date).onkeydown({key,preventDefault(){}});
  return {day,key,visit,add,view,calls,get hash(){return hash;},advance:iso=>{now=Date.parse(iso);tick();}};
}

test('Monday comes first, times precede names and continuations share a lane across their days',()=>{
  const {view,day}=app([{title:'French <class>',kind:'event',time:'19:00'},
    {title:'Return books',done:today},{title:'Retreat',kind:'event',day:'2026-12-26',end:'2027-01-03'}]);
  assert.equal(view.querySelector('.mo-weekdays').text,'Mon Tue Wed Thu Fri Sat Sun');
  assert.match(view.text,/7:00p French <class>/);
  assert.equal(view.querySelector('.mo-done').text,'Return books');
  assert.equal(day(today)['aria-current'],'date');
  assert.equal(day(today)['aria-label'],'Wednesday, December 16, 2026, 2 items');
  const bars=view.querySelectorAll('.mo-bar');
  assert.deepEqual(bars.map(b=>b.style.gridColumn),['6 / span 2','1 / span 4','5 / span 3']);
  assert.deepEqual(bars.map(b=>[b.matches('.mo-before'),b.matches('.mo-after')]),[[false,true],[true,true],[true,false]]);
  for (const b of bars) {
    assert.match(b['aria-label'],/Retreat.*December 26, 2026.*January 3, 2027/);
    assert.equal(b.style.gridRow,'1');
  }
});

test('Overflow includes hidden bars, and all entries lead to the shared editor',()=>{
  const a=app([...Array.from({length:4},(_,i)=>({title:'Trip '+i,end:'2026-12-17'})),{title:'French',time:'14:00'}],960);
  const more=a.view.querySelector('.mo-more');
  assert.equal(more.text,'+2 more');
  more.onclick();
  const sheet=a.view.querySelector('.mo-dialog');
  assert.ok(sheet.open);
  assert.equal(sheet.querySelectorAll('.mo-detail').length,5);
  sheet.querySelectorAll('.mo-detail').find(b=>b.text.includes('Trip 3')).onclick();
  assert.equal(a.calls[0][0],'edit');
  assert.equal(a.calls[0][1].title,'Trip 3');
  assert.equal(sheet.open,false);
  a.day('2026-12-25').onclick();
  assert.match(sheet.text,/Nothing scheduled/);
  sheet.querySelector('.mo-add').onclick();
  assert.equal(a.calls[1][0],'add');
  assert.equal(a.calls[1][1].day,'2026-12-25');
});

test('Phone lists full titles beside numbered spans, and tapping a single opens it',()=>{
  const a=app([{title:'Mountain weekend',day:'2026-12-13',end:'2026-12-14'},{title:'Call',time:'07:00'}],366);
  assert.equal(a.view.querySelector('.mo-bar').text,'1');
  assert.equal(a.view.querySelector('.mo-span').text,'1 Mountain weekend');
  assert.equal(a.view.querySelector('.mo-stamp').text,'Wed 16');
  a.view.querySelector('.mo-single').onclick();
  assert.equal(a.calls[0][1].title,'Call');
});

test('Routes validate whole months, bound paging and preserve the six compact tabs',()=>{
  const a=app();
  for (const bad of ['2026-13','2025-00','2020-1','constructor','2026-09/extra','1899-12','2201-01']) {
    assert.equal(a.visit('#month/'+bad).anchor,'');
    assert.equal(a.hash,'#month/2026-12');
  }
  assert.equal(a.visit('#month/2028-02').tab,'focus');
  assert.equal(a.hash,'#month/2028-02');
  assert.ok(a.day('2028-02-29'));
  a.visit('#month/1900-01');
  assert.ok(a.view.querySelector('.mo-step').disabled);
  a.visit('#month/2200-12');
  assert.ok(a.view.querySelectorAll('.mo-step')[1].disabled);
  assert.equal(a.visit('#learn/month').view,'learn');
  for (const asset of ['monthgrid.js','month.js','month.css']) {
    assert.ok(read('index.html').includes('"'+asset+'"'));
    assert.ok(read('sw.js').includes('"'+asset+'"'));
  }
  assert.match(read('finder.js'),/"Month","#month"/);
});

test('Sync and Eastern rollover preserve unrelated sections and refresh an open day',()=>{
  const a=app(),next=a.day('2027-01-01');
  a.day(today).onclick();
  a.add({title:'New arrival'});
  assert.match(a.view.querySelector('.mo-list').text,/New arrival/);
  assert.equal(a.day('2027-01-01'),next);
  a.advance('2026-12-17T05:00:01Z');
  assert.equal(a.day('2026-12-17')['aria-current'],'date');
  assert.equal(a.day(today)['aria-current'],undefined);
});

test('Roving keyboard focus crosses weeks, years and shorter months without growing the stack',()=>{
  const a=app();
  function move(from,key,to) {
    a.key(from,key);
    assert.equal(a.day(to).tabIndex,0);
    assert.ok(a.day(to).focused);
    assert.equal(a.view.querySelectorAll('.mo-day').filter(b=>b.tabIndex===0).length,1);
  }
  move(today,'Home','2026-12-14');
  move('2026-12-14','End','2026-12-20');
  move('2026-12-20','ArrowDown','2026-12-27');
  move('2026-12-31','ArrowRight','2027-01-01');
  move('2027-01-31','PageDown','2027-02-28');
  move('2027-02-28','PageUp','2027-01-28');
  for (let i=0;i<18;i++) a.view.querySelectorAll('.mo-step')[1].onclick();
  assert.ok(a.view.querySelectorAll('.mo-month').length<=7);
  a.view.querySelector('.mo-today').onclick();
  assert.equal(a.day(today).tabIndex,0);
});
