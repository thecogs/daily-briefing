// riviera.js against a small fake DOM: rotation, hero content, picker, midnight and guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../riviera.js',import.meta.url),'utf8');

class Node {
  constructor(tag,doc){ this.tag=tag; this.doc=doc; this.attrs={}; this.children=[]; this.parentNode=null; this.listeners={}; this.style={}; this.className=''; this._text=''; this.hidden=false; }
  setAttribute(k,v){ this.attrs[k]=String(v); if (k==='id') this.id=String(v); }
  getAttribute(k){ return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k){ return k in this.attrs; }
  removeAttribute(k){ delete this.attrs[k]; }
  appendChild(n){ if (n.parentNode) n.parentNode.children.splice(n.parentNode.children.indexOf(n),1); n.parentNode=this; this.children.push(n); return n; }
  replaceChildren(...ns){ for (const c of this.children) c.parentNode=null; this.children=[]; ns.forEach(n=>this.appendChild(n)); }
  set textContent(v){ this.children=[]; this._text=String(v); }
  get textContent(){ return this._text+this.children.map(c=>c.textContent).join(''); }
  get all(){ return [this,...this.children.flatMap(c=>c.all)]; }
  contains(n){ return this.all.includes(n); }
  addEventListener(t,fn){ (this.listeners[t]||=[]).push(fn); }
  click(){ let n=this; const ev={target:this}; while (n) { ev.currentTarget=n; for (const fn of n.listeners.click||[]) fn.call(n,ev); n=n.parentNode; } }
  focus(){ this.doc.activeElement=this; }
  showModal(){ this.open=true; }
  close(){ this.open=false; }
  act(a){ return this.all.find(n=>n.getAttribute('data-riviera')===a); }
  byClass(c){ return this.all.filter(n=>n.className.split(' ').includes(c)); }
}
function setup({at='2026-12-17T14:00:00Z',riviera=true,hero=true,dialog=true,random=()=>0}={}) {
  let clock=Date.parse(at);
  const timers=[];
  const doc={activeElement:null,hidden:false,listeners:{},
    createElement:t=>new Node(t,doc),createElementNS:(ns,t)=>new Node(t,doc),createTextNode:t=>{const n=new Node('#text',doc);n._text=String(t);return n;},
    addEventListener(t,fn){(this.listeners[t]||=[]).push(fn);},
    getElementById(id){ return id==='rivieraHero'?heroEl:id==='rivieraGallery'?dialogEl:null; }};
  doc.documentElement=new Node('html',doc);
  if (riviera) doc.documentElement.setAttribute('data-riviera','');
  const heroEl=hero?Object.assign(new Node('section',doc),{hidden:true}):null;
  const dialogEl=dialog?new Node('dialog',doc):null;
  const win={listeners:{},addEventListener(t,fn){(this.listeners[t]||=[]).push(fn);},Learn:{subjects:()=>new Array(13).fill({})}};
  const sandbox={window:win,document:doc,Intl,Date,Math,console,
    setTimeout:(fn,ms)=>{timers.push({fn,at:clock+ms});return timers.length;},clearTimeout:id=>{if (timers[id-1]) timers[id-1].fn=null;}};
  vm.runInNewContext(source,sandbox);
  const R=win.Riviera.create({window:win,document:doc,now:()=>clock,random});
  const advance=iso=>{ clock=Date.parse(iso); for (const t of timers) if (t.fn && t.at<=clock){ const f=t.fn; t.fn=null; f(); } };
  const pics=()=>heroEl.act('photos').byClass('picture').map(n=>Number(n.className.match(/pic(\d+)/)[1]));
  return {R,Riv:win.Riviera,doc,win,hero:heroEl,dialog:dialogEl,advance,pics,timers,setClock:iso=>{clock=Date.parse(iso);}};
}
const plain=v=>JSON.parse(JSON.stringify(v));

test('on 2026-12-17 each view shows the mockup set',()=>{
  const {Riv}=setup();
  assert.deepEqual(plain(Riv.defaultSet('today','2026-12-17')),[0,1,2,3]);
  assert.deepEqual(plain(Riv.defaultSet('focus','2026-12-17')),[20,21,22,23]);
  assert.deepEqual(plain(Riv.defaultSet('month','2026-12-17')),[4,5,6,7]);
  assert.deepEqual(plain(Riv.defaultSet('learn','2026-12-17')),[16,17,18,19]);
  assert.equal(Riv.defaultSet('other','2026-12-17'),null);
  assert.equal(Riv.defaultSet('constructor','2026-12-17'),null);
  assert.equal(Riv.defaultSet('today','2026-02-30'),null);
});

test('rotation: distinct groups per day, all six sets and both phone pairs within 12 days, any 12-day window',()=>{
  const {Riv}=setup();
  const day=i=>new Date(Date.UTC(2026,11,17+i)).toISOString().slice(0,10);
  for (let i=-40;i<40;i++) {
    const groups=['today','focus','month','learn'].map(v=>Math.floor(Riv.defaultSet(v,day(i))[0]/4));
    assert.equal(new Set(groups).size,4,day(i));
  }
  for (const v of ['today','focus','month','learn']) for (let s=-30;s<30;s++) {
    const pairs=new Set();
    for (let i=s;i<s+12;i++){ const set=Riv.defaultSet(v,day(i)); pairs.add(set[0]+','+set[1]); }
    assert.equal(pairs.size,12,v+' from '+day(s));
    for (let k=0;k<24;k+=2) assert.ok(pairs.has(k+','+(k+1)),v+' pair '+k);
  }
  assert.deepEqual(plain(Riv.defaultSet('today','2026-12-23')),[2,3,0,1]);
});

test('eastern day and salutation follow New York, not UTC',()=>{
  const {Riv}=setup();
  assert.deepEqual(plain(Riv.eastern(Date.parse('2026-12-18T04:30:00Z'))),{day:'2026-12-17',hour:23});
  assert.deepEqual(plain(Riv.eastern(Date.parse('2026-12-18T05:00:00Z'))),{day:'2026-12-18',hour:0});
  assert.equal(Riv.salutation(11),'Good morning'); assert.equal(Riv.salutation(12),'Good afternoon'); assert.equal(Riv.salutation(18),'Good evening');
});

test('Today hero matches the mockup and uses only text nodes for the name',()=>{
  const {R,hero,pics}=setup();
  R.update('today','<img src=x onerror=alert(1)>');
  assert.equal(hero.hidden,false);
  assert.equal(hero.className,'hero');
  assert.equal(hero.byClass('tag')[0].textContent,'Good morning, <img src=x onerror=alert(1)>');
  assert.ok(!hero.all.some(n=>n.tag==='img'));
  const h1=hero.all.find(n=>n.tag==='h1');
  assert.equal(h1.textContent,'Thursday,December 17');
  assert.equal(h1.children[1].tag,'i');
  assert.deepEqual(pics(),[0,1,2,3]);
  const strip=hero.act('photos');
  assert.equal(strip.className,'strips');
  assert.equal(strip.getAttribute('aria-label'),'Choose Riviera scenes for Today. Sailboat, Fringed parasol, Convertible, Espresso');
  assert.equal(hero.byClass('picture')[0].style.backgroundImage,'url("riviera/0.webp")');
  assert.equal(hero.byClass('photoIcon').length,1);
  R.update('today','Ian');
  assert.equal(hero.byClass('tag')[0].textContent,'Good morning, Ian');
  R.update('today','');
  assert.equal(hero.byClass('tag')[0].textContent,'Good morning');
});

test('compact heroes for Focus, Month and Learn',()=>{
  const {R,hero,pics}=setup({at:'2026-12-17T20:00:00Z'});
  R.update('focus','Ian');
  assert.equal(hero.className,'hero compact');
  assert.equal(hero.byClass('tag')[0].textContent,'Thursday, December 17');
  assert.equal(hero.all.find(n=>n.tag==='h1').textContent,'In focus');
  assert.deepEqual(pics(),[20,21,22,23]);
  R.update('month');
  assert.equal(hero.byClass('tag')[0].textContent,'Your calendar');
  assert.equal(hero.all.find(n=>n.tag==='h1').textContent,'Month');
  R.update('learn');
  assert.equal(hero.byClass('tag')[0].textContent,'13 courses');
  assert.deepEqual(pics(),[16,17,18,19]);
});

test('hidden and picker closed for other views or without data-riviera',()=>{
  const s=setup();
  s.R.update('today','Ian');
  s.hero.act('photos').click();
  assert.equal(s.dialog.open,true);
  s.R.update('other','Ian');
  assert.equal(s.hero.hidden,true); assert.equal(s.dialog.open,false); assert.equal(s.hero.children.length,0);
  s.R.update('today','Ian');
  assert.equal(s.hero.hidden,false);
  s.doc.documentElement.removeAttribute('data-riviera');
  s.R.update('today','Ian');
  assert.equal(s.hero.hidden,true);
  s.R.update('bogus');
  assert.equal(s.hero.hidden,true);
});

test('missing DOM is a no-op',()=>{
  const a=setup({hero:false,dialog:false});
  assert.doesNotThrow(()=>a.R.update('today','Ian'));
  const b=setup({dialog:false});
  b.R.update('today','Ian');
  assert.doesNotThrow(()=>b.hero.act('photos').click());
});

test('picker: pick, shuffle and reset last for the view until Eastern midnight',()=>{
  const s=setup({at:'2026-12-18T03:00:00Z',random:()=>0.99});
  s.R.update('today','Ian');
  s.hero.act('photos').click();
  assert.equal(s.dialog.open,true);
  assert.equal(s.dialog.byClass('setName').length,6);
  assert.equal(s.dialog.act('pick:0').getAttribute('aria-pressed'),'true');
  s.dialog.act('pick:9').click();
  assert.equal(s.dialog.open,false);
  assert.deepEqual(s.pics(),[9,10,11,8]);
  assert.equal(s.doc.activeElement,s.hero.act('photos'));
  s.R.update('focus'); assert.deepEqual(s.pics(),[20,21,22,23]);
  s.R.update('today','Ian'); assert.deepEqual(s.pics(),[9,10,11,8]);
  s.hero.act('photos').click();
  assert.equal(s.dialog.act('pick:9').getAttribute('aria-pressed'),'true');
  s.dialog.act('shuffle').click();
  assert.deepEqual(s.pics(),[23,22,21,20]);
  s.hero.act('photos').click();
  assert.ok(!s.dialog.all.some(n=>n.getAttribute('aria-pressed')==='true'));
  s.dialog.act('reset').click();
  assert.deepEqual(s.pics(),[0,1,2,3]);
  s.hero.act('photos').click(); s.dialog.act('pick:13').click();
  assert.deepEqual(s.pics(),[13,14,15,12]);
  s.advance('2026-12-18T05:00:30Z');
  assert.deepEqual(s.pics(),[4,5,6,7],'override dropped and next day shown at midnight');
  assert.equal(s.hero.byClass('tag')[0].textContent,'Good morning, Ian');
});

test('an open picker keeps keyboard focus as the daily set changes',()=>{
  const s=setup({at:'2026-12-18T04:59:00Z'});
  s.R.update('today','Ian');
  s.hero.act('photos').click();
  s.dialog.act('pick:9').focus();
  s.advance('2026-12-18T05:00:30Z');
  assert.equal(s.doc.activeElement,s.dialog.act('pick:9'));
  assert.equal(s.dialog.act('pick:4').getAttribute('aria-pressed'),'true');
});

test('deterministic across instances (reload)',()=>{
  const a=setup({at:'2027-03-05T15:00:00Z'}), b=setup({at:'2027-03-05T22:00:00Z'});
  a.R.update('month'); b.R.update('month');
  assert.deepEqual(a.pics(),b.pics());
});

test('greeting changes on the hour; hidden tab pauses and resumes on visibility',()=>{
  const s=setup({at:'2026-12-17T16:58:00Z'});
  s.R.update('today','Ian');
  assert.match(s.hero.byClass('tag')[0].textContent,/^Good morning/);
  s.advance('2026-12-17T17:00:10Z');
  assert.match(s.hero.byClass('tag')[0].textContent,/^Good afternoon/);
  s.doc.hidden=true;
  s.advance('2026-12-17T17:01:10Z');
  const pending=s.timers.filter(t=>t.fn).length;
  assert.equal(pending,0);
  s.setClock('2026-12-18T06:00:00Z');
  s.doc.hidden=false;
  for (const fn of s.doc.listeners.visibilitychange) fn();
  assert.equal(s.hero.all.find(n=>n.tag==='h1').textContent,'Friday,December 18');
  assert.deepEqual(s.pics(),[4,5,6,7]);
});

test('makes no writes: no storage, AppState or network in the source',()=>{
  const code=source.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
  assert.doesNotMatch(code,/localStorage|sessionStorage|indexedDB|AppState|Writer|fetch\(|innerHTML|insertAdjacentHTML/);
});
