import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');

let doc;
class Element {
  constructor(tag) {
    this.tag=tag; this.dataset={}; this.className=''; this.style={setProperty(k,v){this[k]=v;}}; this.children=[];
    this.classList={toggle:()=>{}}; this.listeners={};
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node,null); }
  prepend(node) { this.insertBefore(node,this.children[0]); }
  replaceChildren(...nodes) { for (const c of this.children) c.parent=null; this.children=[]; this.append(...nodes); }
  insertBefore(node,ref) {
    node.parent=this;
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length,0,node);
  }
  remove() { this.parent.children.splice(this.parent.children.indexOf(this),1); this.parent=null; }
  replaceWith(node) { this.parent.insertBefore(node,this); this.remove(); }
  setAttribute(k,v) { this[k]=v; }
  get nodes() { return [this,...this.children.flatMap(c=>c.nodes)]; }
  get text() { return [this.textContent,...this.children.map(c=>c.text)].filter(Boolean).join(' '); }
  get isConnected() { let n=this; while (n.parent) n=n.parent; return n===doc.root || n===doc.body; }
  matches(s) {
    if (s.startsWith('.')) return this.className.split(' ').includes(s.slice(1));
    return this.dataset.date===s.split('"')[1];
  }
  querySelectorAll(s) { return this.nodes.filter(n=>n.matches(s)); }
  querySelector(s) { return this.nodes.find(n=>n.matches(s)); }
  closest(s) { return this.matches(s) ? this : this.parent.closest(s); }
  contains(n) { return this.nodes.includes(n); }
  addEventListener(type,fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type,fn) { const l=this.listeners[type] || [], i=l.indexOf(fn); if (i>=0) l.splice(i,1); }
  dispatch(type) { for (const fn of [...(this.listeners[type] || [])]) fn({type,target:this}); }
  getBoundingClientRect() { return doc.geometry?.(this) || {top:100,bottom:280}; }
  get offsetHeight() { return 100; }
  focus(opts) { this.focused=true; this.focusOpts=opts; doc.activeElement=this; }
  // Like a real modal dialog: close returns focus to the opener when it is still
  // in the document, and the close event fires in a later task.
  showModal() { this.opener=doc.activeElement; this.open=true; }
  close() {
    if (!this.open) return;
    this.open=false;
    if (this.opener?.isConnected) this.opener.focus(); else doc.activeElement=doc.body;
    doc.tasks.push(()=>this.dispatch('close'));
  }
}
const today='2026-12-16';
function app(rows=[],width=1200) {
  const view=new Element('main'),listeners=[],calls=[],scrolls=[],frames=[],observers=[],history={pushes:0,replaces:0};
  view.clientWidth=width;
  let now=Date.parse(today+'T21:00:00Z'),tick;
  const document=Object.assign(new Element('#document'),{root:view,body:new Element('body'),tasks:[],
    getElementById(){return null;},createElement:tag=>new Element(tag)});
  document.activeElement=document.body;
  doc=document;
  const sheet=new Element('dialog');
  document.body.append(sheet);
  class ResizeObserver {
    constructor(fn) { this.fn=fn; this.targets=[]; observers.push(this); }
    observe(t) { this.targets.push(t); }
    disconnect() { this.targets=[]; }
  }
  const window=Object.assign(new Element('window'),{innerHeight:900,scrollY:0,ResizeObserver,
    scrollBy(x,y) { scrolls.push([x,y]); window.scrollY+=y; },
    requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
    cancelAnimationFrame(id) { frames[id-1]=null; },
    Focus:{
      edit:(row,contexts,after)=>{ calls.push(['edit',row,after,document.activeElement]); sheet.focus(); },
      prefill:(draft,after)=>{ calls.push(['add',draft,after,document.activeElement]); sheet.focus(); }
    }});
  class Clock extends Date { static now(){return now;} }
  const location={hash:''};
  const env=vm.createContext({window,document,Date:Clock,getComputedStyle:()=>({top:'0px'}),
    clearTimeout(){},setTimeout(fn){tick=fn;},location,currentView:'',routedHash:'',
    history:{state:null,pushState(){history.pushes++;},replaceState(s,t,url){history.replaces++;location.hash=url;}}});
  for (const file of ['state.js','monthgrid.js','month.js']) vm.runInContext(read(file),env);
  const shell=read('index.html');
  vm.runInContext(shell.slice(shell.indexOf('function routeOf('),shell.indexOf('function refreshShortcuts(')),env);
  // The shell's own setMonth, so hash updates are the real replaceState calls.
  const from=shell.indexOf('function',shell.indexOf('setMonth: function (month)'));
  vm.runInContext('var setMonth = '+shell.slice(from,shell.indexOf('\n        }',from)+10),env);
  let source={},id=0;
  const state={agenda:window.AppState.agenda,account:()=>1,get:()=>source,subscribe:fn=>listeners.push(fn)};
  function save(rowId,patch,expected=0) {
    source=state.agenda.edit(source,rowId,patch,expected,++id);
    assert.ok(source);
    for (const fn of listeners) fn('agenda');
  }
  const add=row=>save('p-'+String(id+1).padStart(24,'0'),{day:today,...row});
  rows.forEach(add);
  window.Month.init({view,state,setMonth:env.setMonth});
  function visit(url) {
    location.hash=url;
    const r=env.routeOf(url.slice(1).split('/'));
    env.currentView=r.view;
    window.Month.show(r.view==='month',r.anchor);
    return r;
  }
  visit('#month');
  const day=date=>view.querySelector('[data-date="'+date+'"]');
  const key=(date,key)=>day(date).onkeydown({key,preventDefault(){}});
  const flush=()=>{ while (document.tasks.length) document.tasks.shift()(); };
  const frame=()=>{ for (let i=0;i<frames.length;i++) { const fn=frames[i]; frames[i]=null; fn?.(); } };
  return {day,key,visit,add,save,view,calls,window,document,scrolls,frames,frame,flush,observers,history,sheet,
    source:()=>source,get hash(){return location.hash;},advance:iso=>{now=Date.parse(iso);tick();}};
}
const months=a=>a.view.querySelectorAll('.mo-month').map(s=>s.text.match(/^\w+ \d{4}/)[0]);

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

test('Times read 12:00a at midnight, 12:00p at noon and 11:59p before midnight',()=>{
  const a=app([{title:'Midnight',time:'00:00'},{title:'Noon',time:'12:00'},{title:'Late',time:'23:59'}]);
  const text=a.view.querySelectorAll('.mo-single').map(b=>b.text);
  assert.deepEqual(text,['12:00a Midnight','12:00p Noon','11:59p Late']);
});

test('Scrolling either way keeps seven months, compensates for months added above and replaces the hash',()=>{
  const a=app();
  // Each month section is 1000px tall below a 100px sticky header.
  a.document.geometry=n=>{
    if (n.className==='mo-head') return {top:0,bottom:100};
    if (n.className.split(' ').includes('mo-month')) {
      const top=100+n.parent.children.indexOf(n)*1000-a.window.scrollY;
      return {top,bottom:top+1000};
    }
  };
  const scroll=y=>{ a.window.scrollY=y; a.window.dispatch('scroll'); a.window.dispatch('scroll'); a.frame(); };
  assert.deepEqual(months(a),['October 2026','November 2026','December 2026','January 2027','February 2027','March 2027','April 2027']);
  const replaces=a.history.replaces;
  scroll(3000); // January reaches the header
  assert.equal(a.hash,'#month/2027-01');
  assert.deepEqual(months(a),['November 2026','December 2026','January 2027','February 2027','March 2027','April 2027','May 2027']);
  assert.deepEqual(a.scrolls.at(-1),[0,-1000]); // October removed above
  scroll(1000); // back up to December
  assert.equal(a.hash,'#month/2026-12');
  assert.deepEqual(months(a),['October 2026','November 2026','December 2026','January 2027','February 2027','March 2027','April 2027']);
  assert.deepEqual(a.scrolls.at(-1),[0,1000]); // October added above
  assert.equal(a.history.replaces,replaces+2);
  assert.equal(a.history.pushes,0);
  assert.equal(a.frames.filter(Boolean).length,0);
});

test('Listeners and the resize observer exist only while Month is shown',()=>{
  const a=app();
  const count=()=>[(a.window.listeners.scroll || []).length,(a.document.listeners.visibilitychange || []).length,
    a.observers.reduce((n,o)=>n+o.targets.length,0)];
  assert.deepEqual(count(),[1,1,1]);
  a.visit('#month/2027-03');
  a.visit('#month');
  assert.deepEqual(count(),[1,1,1]);
  a.window.dispatch('scroll');
  a.observers[0].fn();
  assert.equal(a.frames.filter(Boolean).length,2);
  a.visit('#focus');
  assert.deepEqual(count(),[0,0,0]);
  assert.equal(a.frames.filter(Boolean).length,0);
  a.visit('#month');
  assert.deepEqual(count(),[1,1,1]);
  a.window.dispatch('scroll');
  assert.equal(a.frames.filter(Boolean).length,1);
});

test('An open day keeps focus through unrelated changes and re-renders its own changes in place',()=>{
  const a=app([{title:'Keep'},{title:'Other'}]);
  a.day(today).focus();
  a.day(today).onclick();
  const dialog=a.view.querySelector('.mo-dialog');
  const add=dialog.querySelector('.mo-add');
  add.focus();
  a.add({title:'Elsewhere',day:'2026-12-20'});
  assert.equal(dialog.querySelector('.mo-add'),add);
  assert.equal(a.document.activeElement,add);
  const keep=dialog.querySelectorAll('.mo-detail').find(b=>b.text.includes('Keep'));
  keep.focus();
  // A browser NodeList is iterable but has no Array.prototype.find.
  const query=dialog.querySelectorAll.bind(dialog);
  dialog.querySelectorAll=s=>new Set(query(s));
  a.add({title:'Arrival'});
  assert.match(dialog.text,/Arrival/);
  assert.notEqual(dialog.querySelector('.mo-detail'),keep);
  assert.match(a.document.activeElement.text,/^Keep/);
  // The focused item is deleted elsewhere: focus moves to Add.
  const row=a.calls.length;
  const kept=Object.keys(a.source()).find(k=>a.source()[k].title==='Keep');
  a.save(kept,{removed:true},{...a.source()[kept],id:kept});
  assert.doesNotMatch(dialog.text,/Keep/);
  assert.equal(a.document.activeElement,dialog.querySelector('.mo-add'));
  assert.equal(a.calls.length,row);
});

test('Closing the day returns focus to its cell even after the month was redrawn',()=>{
  const a=app();
  a.day(today).focus();
  a.day(today).onclick();
  const old=a.day(today);
  a.add({title:'Same month',day:'2026-12-02'});
  assert.notEqual(a.day(today),old);
  a.view.querySelector('.mo-close').onclick();
  a.flush();
  assert.equal(a.document.activeElement,a.day(today));
  assert.equal(a.day(today).focusOpts.preventScroll,true);
});

test('The Focus editor gets a live return target, and a save returns focus to the day',()=>{
  const a=app([{title:'Call',time:'09:15',day:'2026-12-10'},{title:'Trip',day:'2026-12-21',end:'2026-12-23'}]);
  // From a single-day item on the grid.
  const single=a.view.querySelector('.mo-single');
  single.focus();
  single.onclick();
  let [,row,after,opener]=a.calls.at(-1);
  assert.equal(opener,a.day('2026-12-10')); // Cancel returns to the roving cell
  a.save(row.id,{title:'Call the dentist'},row);
  a.document.activeElement=a.document.body; // the sheet closes onto a removed invoker
  after({...row,title:'Call the dentist'});
  assert.equal(a.document.activeElement,a.day('2026-12-10'));
  assert.equal(a.day('2026-12-10').tabIndex,0);
  // From a bar.
  a.document.activeElement=a.document.body;
  a.view.querySelector('.mo-bar').onclick();
  [,row,after,opener]=a.calls.at(-1);
  assert.equal(opener,a.day('2026-12-21'));
  a.save(row.id,{title:'Long trip'},row);
  a.document.activeElement=a.document.body;
  after(row);
  assert.equal(a.document.activeElement,a.day('2026-12-21'));
  // From the day list's Add item, after the month was redrawn under the dialog.
  a.day('2026-12-25').focus();
  a.day('2026-12-25').onclick();
  a.add({title:'Unrelated',day:'2026-12-03'});
  a.view.querySelector('.mo-add').onclick();
  a.flush();
  [,,after,opener]=a.calls.at(-1);
  assert.equal(opener,a.day('2026-12-25')); // so Cancel lands on the cell
  assert.equal(a.document.activeElement,a.sheet); // the dialog's close did not steal focus
  a.add({title:'Christmas',day:'2026-12-25'});
  a.document.activeElement=a.document.body;
  after({});
  assert.equal(a.document.activeElement,a.day('2026-12-25'));
});

test('Home, End and paging stop at the first and last valid days',()=>{
  const a=app();
  a.visit('#month/2200-12');
  a.key('2200-12-29','End');
  assert.ok(a.day('2200-12-31').focused);
  assert.equal(a.day('2200-12-31').tabIndex,0);
  a.key('2200-12-31','PageDown');
  assert.equal(a.day('2200-12-31').tabIndex,0);
  a.key('2200-12-31','Home');
  assert.equal(a.day('2200-12-29').tabIndex,0);
  a.visit('#month/1900-01');
  a.key('1900-01-01','Home');
  assert.equal(a.day('1900-01-01').tabIndex,0);
  a.key('1900-01-01','PageUp');
  assert.equal(a.day('1900-01-01').tabIndex,0);
  a.key('1900-01-01','End');
  assert.equal(a.day('1900-01-07').tabIndex,0);
});

// A PlannerUI stand-in: badges appends one .pl-badges node with words, as the real module does.
function plannerStub(a,{fail=false}={}) {
  const seen=[];
  a.window.PlannerUI={
    badges(parent,row,today) {
      if (fail) throw new Error('broken');
      seen.push([row.id,row.title,today]);
      const node=a.document.createElement('span');
      node.className='pl-badges';
      node.textContent=row.deadline ? 'Due '+row.deadline : 'No deadline';
      parent.append(node);
    },
    dayLabel(row) {
      if (fail) throw new Error('broken');
      return row.day==='9999-12-31' ? 'Someday' : 'Day '+row.day;
    }
  };
  return seen;
}
const someday='9999-12-31';

test('A day with deadlines shows a flag with its count, in words in the day label',()=>{
  const a=app([{title:'Essay',deadline:'2026-12-18'},{title:'Taxes',day:someday,deadline:'2026-12-18'},
    {title:'Form',day:'2026-12-20',deadline:'2026-12-22'},{title:'Plain'}]);
  const flag=a.day('2026-12-18').querySelector('.mo-flag');
  assert.equal(flag.textContent,'⚑ 2');
  assert.equal(flag['aria-hidden'],'true');
  assert.equal(flag.title,'2 deadlines');
  assert.equal(a.day('2026-12-18')['aria-label'],'Friday, December 18, 2026, 0 items, 2 deadlines');
  assert.equal(a.day('2026-12-22')['aria-label'],'Tuesday, December 22, 2026, 0 items, 1 deadline');
  assert.equal(a.day('2026-12-22').querySelector('.mo-flag').textContent,'⚑ 1');
  // Deadlines are not items, and a day without one has no flag.
  assert.equal(a.day(today)['aria-label'],'Wednesday, December 16, 2026, 2 items');
  assert.equal(a.day(today).querySelector('.mo-flag'),undefined);
  // The Someday task is never drawn on a day.
  assert.doesNotMatch(a.view.querySelector('.mo-stack').text,/Taxes/);
});

test('The day dialog lists deadlines in their own section, with badges, and opens the shared editor',()=>{
  const a=app([{title:'Zebra report',day:'2026-12-20',deadline:'2026-12-18'},{title:'Apple form',day:someday,deadline:'2026-12-18'},
    {title:'Lunch',day:'2026-12-18',time:'12:30'}]);
  const seen=plannerStub(a);
  a.day('2026-12-18').focus();
  a.day('2026-12-18').onclick();
  const dialog=a.view.querySelector('.mo-dialog');
  assert.equal(dialog.querySelector('.mo-section').text,'Deadlines');
  const section=dialog.querySelector('.mo-deadlines');
  assert.equal(section['aria-labelledby'],'mo-day-deadlines');
  const flags=section.querySelectorAll('.mo-detail');
  assert.deepEqual(flags.map(b=>b.children[0].textContent),['Apple form','Zebra report']);
  assert.deepEqual(flags.map(b=>b.children[1].textContent),['Deadline · Planned Someday','Deadline · Planned Day 2026-12-20']);
  assert.ok(flags.every(b=>b.dataset.list==='deadline' && b.matches('.mo-due')));
  // Detail rows are named by their content, so the badge words are part of the name.
  assert.ok(flags.every(b=>b['aria-label']===undefined));
  assert.equal(flags[0].querySelector('.pl-badges').textContent,'Due 2026-12-18');
  // Badges on the scheduled item and on both deadlines, with the Eastern today.
  assert.deepEqual(seen.map(s=>s[1]).sort(),['Apple form','Lunch','Zebra report']);
  assert.ok(seen.every(s=>s[2]===today));
  // The scheduled item stays in the main list, outside the section.
  assert.ok(dialog.querySelector('.mo-list').text.includes('Lunch'));
  assert.ok(!section.text.includes('Lunch'));
  // Opening a deadline hands the full row to the Focus editor; Month writes nothing.
  const before=JSON.stringify(a.source());
  flags[1].onclick();
  const [kind,row,,opener]=a.calls.at(-1);
  assert.equal(kind,'edit');
  assert.equal(row.title,'Zebra report');
  assert.equal(row.deadline,'2026-12-18');
  assert.ok(a.window.AppState.agenda.edit(a.source(),row.id,{title:'Zebra'},row,1e6),'the row is a valid expected copy');
  assert.equal(opener,a.day('2026-12-18'));
  assert.equal(dialog.open,false);
  assert.equal(JSON.stringify(a.source()),before);
});

test('No deadline section without deadlines, and a missing or failing PlannerUI leaves the dialog working',()=>{
  const a=app([{title:'Plain'},{title:'Due',day:'2026-12-20',deadline:'2026-12-21'}]);
  a.day(today).onclick();
  const dialog=a.view.querySelector('.mo-dialog');
  assert.equal(dialog.querySelector('.mo-section'),undefined);
  assert.equal(dialog.querySelector('.pl-badges'),undefined);
  assert.match(dialog.text,/Plain/);
  dialog.querySelector('.mo-close').onclick();
  a.flush();
  plannerStub(a,{fail:true});
  a.day('2026-12-21').onclick();
  assert.match(dialog.querySelector('.mo-deadlines').text,/Due/);
  assert.match(dialog.querySelector('.mo-deadlines').querySelector('.mo-detail').children[1].textContent,/Planned Sunday, December 20, 2026/);
  assert.match(dialog.text,/Nothing scheduled/);
});

test('An open day redraws when only its deadlines change, keeping focus on the same entry',()=>{
  const a=app([{title:'Both',deadline:today},{title:'Elsewhere',day:'2026-12-28',deadline:'2026-12-29'}]);
  a.day(today).onclick();
  const dialog=a.view.querySelector('.mo-dialog');
  // The same task is listed twice: planned today and due today.
  const both=dialog.querySelectorAll('.mo-detail').filter(b=>b.text.includes('Both'));
  assert.equal(both.length,2);
  const due=both.find(b=>b.dataset.list==='deadline');
  due.focus();
  // A Someday task gains a deadline today: between() is unchanged, only the deadlines are.
  a.add({title:'Later',day:someday});
  const id=Object.keys(a.source()).find(k=>a.source()[k].title==='Later');
  assert.equal(dialog.querySelector('.mo-deadlines').querySelectorAll('.mo-detail').length,1);
  a.save(id,{deadline:today},{...a.source()[id],id});
  assert.match(dialog.querySelector('.mo-deadlines').text,/Later/);
  assert.notEqual(a.document.activeElement,due,'redrawn');
  assert.equal(a.document.activeElement.dataset.list,'deadline');
  assert.match(a.document.activeElement.text,/^Both/);
  // The grid flag follows the change too.
  assert.equal(a.day(today).querySelector('.mo-flag').textContent,'⚑ 2');
  // A deadline change on another day leaves the open day alone.
  const kept=a.document.activeElement;
  const other=Object.keys(a.source()).find(k=>a.source()[k].title==='Elsewhere');
  a.save(other,{deadline:'2026-12-30'},{...a.source()[other],id:other});
  assert.equal(a.document.activeElement,kept);
  assert.equal(a.day('2026-12-30').querySelector('.mo-flag').textContent,'⚑ 1');
  assert.equal(a.day('2026-12-29').querySelector('.mo-flag'),undefined);
  // The focused deadline is cleared: its entry goes and focus moves to Add item.
  const b=Object.keys(a.source()).find(k=>a.source()[k].title==='Both');
  a.save(b,{deadline:''},{...a.source()[b],id:b});
  assert.equal(dialog.querySelector('.mo-deadlines').querySelectorAll('.mo-detail').length,1);
  assert.equal(a.document.activeElement,dialog.querySelector('.mo-add'));
  assert.equal(a.calls.length,0,'Month never opened the editor or wrote on its own');
});

test('A Someday deadline in another month redraws only that month',()=>{
  const a=app([{title:'Later',day:someday}]);
  const dec=a.day(today), feb=a.day('2027-02-01');
  const id=Object.keys(a.source())[0];
  a.save(id,{deadline:'2027-01-05'},{...a.source()[id],id});
  assert.equal(a.day('2027-01-05').querySelector('.mo-flag').textContent,'⚑ 1');
  assert.equal(a.day(today),dec,'December was not redrawn');
  assert.equal(a.day('2027-02-01'),feb,'February was not redrawn');
});

test('Regression: skipped occurrence is labeled Skipped task, not Completed task, in Month cell and dialog',()=>{
  const a=app([{title:'Stretch',day:today,done:today,skip:true}]);
  const cellBtn=a.view.querySelector('.mo-single');
  assert.match(cellBtn['aria-label'],/^Skipped task · Stretch$/);
  a.day(today).onclick();
  const detail=a.view.querySelector('.mo-dialog').querySelector('.mo-detail');
  assert.equal(detail.children[1].textContent,'Skipped task');
  assert.doesNotMatch(detail.text,/Completed task/);
});
