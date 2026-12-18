// The evening shutdown (shutdown.js, architecture spec sections 8 and 12.2) with the real agenda model and a
// stand-in for the shell's journal hook and Focus's sheet helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
class Element {
  constructor(tag) { this.tag=tag; this.value=''; this.dataset={}; this.childNodes=[]; this.className=''; this.parentNode=null; }
  adopt(children) { for (const c of children) if (c instanceof Element) c.parentNode=this; }
  append(...children) { this.adopt(children); this.childNodes.push(...children); }
  replaceChildren(...children) { this.adopt(children); this.childNodes=children; }
  remove() { if (this.parentNode) this.parentNode.childNodes=this.parentNode.childNodes.filter(n=>n!==this); this.parentNode=null; }
  setAttribute(name,value) { this[name]=String(value); }
  getAttribute(name) { return this[name]; }
  addEventListener(name,fn) { this['on'+name]=fn; }
  showModal() { this.open=true; }
  close() { this.open=false; const fn=this.onclose; this.onclose=null; fn?.(); }
  focus() { focused=this; }
  get classes() { return this.className.split(' ').filter(Boolean); }
  get nodes() { return [this,...this.childNodes.flatMap(n=>n.nodes||[])]; }
  matches(sel) { return sel.startsWith('.') ? this.classes.includes(sel.slice(1)) : this.tag===sel; }
  querySelector(sel) { return this.nodes.slice(1).find(n=>n.matches(sel)) || null; }
  get text() { return [this.textContent,...this.childNodes.map(n=>n.text)].filter(Boolean).join(' '); }
}
let focused=null;
const today='2026-07-02', tomorrow='2026-07-03';
const ET=hhmm=>Date.parse(today+'T'+hhmm+':00-04:00');      // July: Eastern is UTC-4

function app({rows=sample(), journalHook=true, localDay=today, lines=[], canTick=true}={}) {
  let at=ET('18:30');
  class Clock extends Date { static now(){ return at; } }
  const window={}, document={createElement:tag=>new Element(tag)};
  const env=vm.createContext({window,document,Date:Clock,Intl,console,URL,setTimeout:()=>0,clearTimeout(){}});
  vm.runInContext(read('state.js'),env);
  vm.runInContext(read('shutdown.js'),env);
  const AppState=window.AppState, model=AppState.agenda;
  let agenda={}, n=0;
  for (const row of rows) {
    const id='p-'+String(++n).padStart(24,'0');
    const {star,done,...fields}=row;
    agenda=model.edit(agenda,id,{day:today,...fields},0,100+n);
    if (star) agenda=model.edit(agenda,id,{star:true},{...agenda[id],id},200+n);
    if (done) agenda=model.edit(agenda,id,{done},{...agenda[id],id},300+n);
    assert.ok(agenda,'row '+row.title);
  }
  const data={agenda}, sets=[];
  let writer=true;
  const state={agenda:model, journal:AppState.journal, account:()=>1,
    get:key=>data[key], set(key,value){ sets.push(key); if (!writer) return undefined; data[key]=value; return value; }};
  const host=new Element('div'); host.className='fc-shutdown';
  const sheet=new Element('dialog'); sheet.className='fc-sheet';
  const error=new Element('p'); error.className='fc-error';
  const warnings=[], notes=[], calls={refresh:0, edit:0};
  function warn(message) { warnings.push(message); if (sheet.open) error.textContent=message; return false; }
  function stored(key, ok) { return ok ? true : warn('Choose Use here to save in this tab.'); }
  function openSheet(title, content, closeLabel='Cancel') {
    const h=new Element('h2'); h.textContent=title;
    const close=new Element('button'); close.textContent=closeLabel; close.onclick=()=>sheet.close();
    error.textContent='';
    sheet.replaceChildren(h,close,content,error);
    if (!sheet.open) sheet.showModal();
  }
  // The shell's journal hook (spec 8.3), over an in-memory day store.
  const days={}, saves=[];
  let refuse='', ticked=false;
  const journal={
    day:()=>localDay,
    read:()=>days[localDay]?._journal ?? null,
    canTick:()=>canTick && !ticked,
    save(text,tick) {
      saves.push([text,tick]);
      if (refuse) return refuse;
      if (text && !AppState.journal.clean({text,t:1})) return 'invalid';
      const prev=days[localDay]?._journal?.t || 0;
      days[localDay]={...days[localDay], _journal:text ? {text,t:Math.max(at,prev+1)} : null};
      if (tick && canTick && !ticked) { ticked=true; days[localDay].journal=true; }
      return 'ok';
    },
    onThisDay:()=>lines
  };
  const view=window.Shutdown.mount({host,state,journal:journalHook ? journal : undefined,active:()=>true,openSheet,sheet,
    warn,stored,notify:(m,u)=>notes.push([m,u]),refresh:()=>calls.refresh++,onEdit:()=>calls.edit++});
  const paint=()=>view.paint(data.agenda,model.eastern(at),at);
  paint();
  const inSheet=()=>sheet.nodes;
  return {model,data,sets,host,sheet,warnings,notes,calls,days,saves,view,paint,journal,
    setLocalDay(d){ localDay=d; },
    setTime(hhmm,day=today){ at=Date.parse(day+'T'+hhmm+':00-04:00'); paint(); },
    readOnly(){ writer=false; }, refuseWith(r){ refuse=r; },
    card:()=>host.querySelector('.sd-card'),
    launch:()=>host.querySelector('.sd-open'),
    button:text=>inSheet().find(n=>n.tag==='button' && n.text===text) || host.nodes.find(n=>n.tag==='button' && n.text===text),
    buttonLike:re=>inSheet().find(n=>n.tag==='button' && re.test(n.text||'')),
    boxes:()=>inSheet().filter(n=>n.tag==='input' && n.type==='checkbox' && n.parentNode?.parentNode?.classes?.includes('sd-pick')),
    form:()=>sheet.querySelector('.sd-form'),
    line:()=>sheet.querySelector('.sd-form').querySelector('input'),
    tick:()=>inSheet().find(n=>n.tag==='input' && n.name==='tick'),
    submit:()=>sheet.querySelector('.sd-form').onsubmit({preventDefault(){}}),
    error:()=>error.textContent};
}
// Overdue, due today (one with a time), a multi-day task ending today, one still running, a future task, an
// event, a Someday task, a finished task, and four stars on today (the fourth is capped: focusOverflow).
function sample() {
  return [
    {title:'Due'}, {title:'Late',day:'2026-06-28'}, {title:'Timed',time:'14:00'},
    {title:'Ends today',day:'2026-06-30',end:today}, {title:'Runs on',day:'2026-07-01',end:'2026-07-05'},
    {title:'Future',day:'2026-07-09'}, {title:'Party',kind:'event'}, {title:'Dream',day:'9999-12-31'},
    {title:'Finished',done:today},
    {title:'S1',star:true}, {title:'S2',star:true}, {title:'S3',star:true}, {title:'S4',star:true}
  ];
}

test('The Evening shutdown button is always there; the card appears only from 17:00 Eastern with work left',()=>{
  const a=app();
  assert.ok(a.launch(),'button present');
  assert.equal(a.launch().dataset.focusWrite,undefined,'opening is never fenced');
  for (const t of ['06:00','12:00','16:59']) {
    a.setTime(t);
    assert.equal(a.card().hidden,true,t);
    assert.ok(a.launch());
  }
  a.setTime('17:00');
  assert.equal(a.card().hidden,false);
  assert.match(a.card().text,/Evening shutdown/);
  assert.match(a.card().text,/8 tasks still open today · no line for today yet\./);
  a.setTime('23:59');
  assert.equal(a.card().hidden,false);
  // The habit-store day may differ from the Eastern day; the threshold always follows the Eastern clock.
  a.setTime('00:30',tomorrow);
  assert.equal(a.card().hidden,true,'after midnight the evening is over');
});

test('The card needs unfinished tasks or a missing line; without the journal hook only tasks count',()=>{
  const empty=app({rows:[{title:'Finished',done:today},{title:'Future',day:'2026-07-09'}]});
  assert.equal(empty.card().hidden,false);
  assert.match(empty.card().text,/No line for today yet\./);
  empty.view.open();
  empty.line().value='Quiet, good day.';
  assert.equal(empty.submit(),true);
  empty.paint();
  assert.equal(empty.card().hidden,true,'no tasks and a line: nothing to prompt');

  const tasksOnly=app({rows:[{title:'Due'}],journalHook:false});
  assert.equal(tasksOnly.card().hidden,false);
  assert.match(tasksOnly.card().text,/1 task still open today\./);
  assert.doesNotMatch(tasksOnly.card().text,/line/);
  const none=app({rows:[],journalHook:false});
  assert.equal(none.card().hidden,true);
  none.view.open();
  assert.equal(none.sheet.querySelector('.sd-form'),null,'no reflection part without the hook');
  assert.match(none.sheet.text,/Nothing left to move/);
});

test('"Not today" hides the card for that Eastern day in this tab only, and stores nothing',()=>{
  const a=app();
  a.setTime('17:30');
  const before=JSON.stringify(a.data);
  a.button('Not today').onclick();
  assert.equal(a.card().hidden,true);
  assert.equal(focused,a.launch(),'focus moves to the shutdown button');
  a.setTime('21:00'); a.paint();
  assert.equal(a.card().hidden,true,'still hidden later that evening');
  assert.ok(a.launch(),'the button stays');
  assert.deepEqual(a.sets,[],'nothing written to AppState');
  assert.equal(JSON.stringify(a.data),before);
  assert.doesNotMatch(read('shutdown.js'),/localStorage|sessionStorage|indexedDB|Writer\.setItem|state\.set\(\s*["'](?!agenda)/);
  a.setTime('17:00',tomorrow);
  assert.equal(a.card().hidden,false,'the next Eastern evening it comes back');
  // A fresh mount (a reload) forgets the dismissal.
  const b=app(); b.setTime('17:30');
  assert.equal(b.card().hidden,false);
});

test('Start shutdown opens the sheet with three parts, in a read-only tab too',()=>{
  const a=app({lines:[{day:'2025-07-02',text:'Beach with the kids.'},{day:'2023-07-02',text:'Moved house.'}]});
  a.readOnly();
  a.setTime('19:00');
  a.button('Start shutdown').onclick();
  assert.equal(a.sheet.open,true);
  assert.match(a.sheet.text,/Evening shutdown.*Unfinished today.*One line about today.*On this day.*2025.*Beach with the kids\..*2023.*Moved house\./);
  // Only the two saving controls are fenced; the form is an .fc-editor (fenced on submit by the shell).
  const fenced=a.sheet.nodes.filter(n=>'focusWrite' in n.dataset).map(n=>n.text);
  assert.deepEqual(fenced,['Move 8 to tomorrow','Save line']);
  assert.ok(a.form().classes.includes('fc-editor'));
  assert.equal(a.line().maxLength,280);
  for (const box of a.boxes()) assert.equal('focusWrite' in box.dataset,false);
  // Closing returns focus to the card's button.
  a.sheet.close();
  assert.equal(focused?.text,'Start shutdown');
});

test('Move N to tomorrow: ticked by default, one batch, one save, no star tomorrow (focusOverflow too), one Undo',()=>{
  const a=app();
  const original=structuredClone(a.data.agenda);
  const capped=a.model.rollover(a.data.agenda,today).filter(e=>e.expected.focusOverflow);
  assert.equal(capped.length,1,'the sample has one capped star');
  a.view.open();
  const boxes=a.boxes();
  assert.equal(boxes.length,8);
  assert.ok(boxes.every(b=>b.checked),'every box starts ticked');
  assert.match(a.sheet.text,/Late Overdue since Jun 28/);
  assert.match(a.sheet.text,/Timed Today · 2:00 PM/);
  assert.match(a.sheet.text,/S4 Today · Starred/);
  assert.match(a.sheet.text,/lose their star/);
  // Untick one; the count follows.
  const keep=boxes.find(b=>a.data.agenda[b.value].title==='Due');
  keep.checked=false; keep.onchange();
  const move=a.buttonLike(/^Move \d+ to tomorrow$/);
  assert.equal(move.text,'Move 7 to tomorrow');
  move.onclick();
  assert.deepEqual(a.sets,['agenda'],'one AppState.set');
  assert.equal(a.calls.edit,1); assert.ok(a.calls.refresh>=1);
  const next=a.data.agenda;
  const moved=Object.keys(next).filter(k=>next[k].day===tomorrow);
  assert.deepEqual(moved.map(k=>next[k].title).sort(),['Ends today','Late','S1','S2','S3','S4','Timed']);
  // Required: no row planned for tomorrow holds a star, including starred and focusOverflow rows.
  for (const k of Object.keys(next)) if (next[k].day===tomorrow) assert.equal(next[k].star,false,next[k].title);
  assert.equal(next[capped[0].id].star,false,'the capped row too');
  assert.equal(next[capped[0].id].day,tomorrow);
  assert.equal(a.model.focus(next,tomorrow).due.filter(r=>r.star).length,0,'Focus shows no star tomorrow');
  assert.equal(next[Object.keys(next).find(k=>next[k].title==='Ends today')].end,'','one-day task tomorrow');
  for (const title of ['Due','Runs on','Party','Dream','Finished','Future']) {
    const k=Object.keys(next).find(k=>next[k].title===title);
    assert.equal(next[k].day,original[k].day,title+' stays');
  }
  // The sheet now lists what's left (the unticked task) and offers one Undo, also on the status line.
  assert.match(a.sheet.text,/Moved 7 tasks to tomorrow\. Undo/);
  assert.equal(a.boxes().length,1);
  assert.equal(a.notes.at(-1)[0],'Moved 7 tasks to tomorrow.');
  const undo=a.button('Undo');
  assert.ok('focusWrite' in undo.dataset);
  undo.onclick();
  assert.deepEqual(a.sets,['agenda','agenda'],'one more save for the Undo');
  for (const k of Object.keys(original)) {
    assert.equal(a.data.agenda[k].day,original[k].day,original[k].title);
    assert.equal(a.data.agenda[k].end||'',original[k].end||'',original[k].title);
    assert.equal(!!a.data.agenda[k].star,!!original[k].star,original[k].title);
  }
  assert.match(a.sheet.text,/Move undone\./);
  // The status line's Undo shares the same guard: it can't run twice.
  a.notes.find(n=>n[1])[1]();
  assert.equal(a.sets.length,2);
});

test('A roll-over is all or nothing: a changed task refuses the whole move',()=>{
  const a=app();
  a.view.open();
  // Another device finishes "Late" after the sheet was drawn.
  const id=Object.keys(a.data.agenda).find(k=>a.data.agenda[k].title==='Late');
  a.data.agenda=a.model.edit(a.data.agenda,id,{done:today},{...a.data.agenda[id],id},9000);
  const before=JSON.stringify(a.data.agenda);
  a.buttonLike(/^Move/).onclick();
  assert.deepEqual(a.sets,[]);
  assert.equal(JSON.stringify(a.data.agenda),before);
  assert.match(a.error(),/changed/);
  assert.equal(a.buttonLike(/^Move/).text,'Move 7 to tomorrow','the list is redrawn from the latest agenda');
  // Unticking everything disables the button.
  for (const b of a.boxes()) { b.checked=false; b.onchange(); }
  assert.equal(a.buttonLike(/^Move/).disabled,true);
});

test('Read-only tab: the move is refused, nothing changes and the warning points to Use here',()=>{
  const a=app();
  a.readOnly();
  a.view.open();
  const before=JSON.stringify(a.data.agenda);
  a.buttonLike(/^Move/).onclick();
  assert.equal(JSON.stringify(a.data.agenda),before);
  assert.equal(a.calls.edit,0);
  assert.match(a.error(),/Use here/);
  assert.equal(a.boxes().length,8,'the list stays for a retry');
});

test('Reflection line: save, edit, clear, and the Journal tick is optional and unchecked by default',()=>{
  const a=app();
  a.view.open();
  assert.equal(a.line().value,'');
  assert.equal(a.tick().checked,false,'unchecked by default');
  a.submit();
  assert.match(a.error(),/Write a line first/);
  assert.deepEqual(a.saves,[]);
  a.line().value='  Long day, good talk with Sam.  ';
  assert.equal(a.submit(),true);
  assert.deepEqual(a.saves.at(-1),['Long day, good talk with Sam.',false],'not ticked unless chosen');
  assert.equal(a.days[today]._journal.text,'Long day, good talk with Sam.');
  assert.equal(a.days[today].journal,undefined,'habit untouched');
  assert.match(a.sheet.text,/Saved\./);
  assert.ok(a.tick(),'still offered');
  // Tick it this time.
  a.line().value='Long day, good talk with Sam and Ana.';
  a.tick().checked=true;
  a.submit();
  assert.deepEqual(a.saves.at(-1),['Long day, good talk with Sam and Ana.',true]);
  assert.equal(a.days[today].journal,true);
  assert.equal(a.tick(),undefined,'tick removed once Journal is done');
  assert.match(a.sheet.text,/Journal is done for today/);
  // Reopen: the saved line is prefilled and the tick is not offered.
  a.sheet.close(); a.view.open();
  assert.equal(a.line().value,'Long day, good talk with Sam and Ana.');
  assert.equal(a.tick(),undefined);
  // Clearing removes the line.
  a.line().value='   ';
  a.submit();
  assert.deepEqual(a.saves.at(-1),['',false]);
  assert.equal(a.days[today]._journal,null);
  assert.match(a.sheet.text,/Line removed\./);
  // Too long or with control characters: refused before save.
  const n=a.saves.length;
  a.line().value='x'.repeat(281); a.submit();
  assert.match(a.error(),/280/);
  a.line().value='tab\there'; a.submit();
  assert.match(a.error(),/plain text/);
  assert.equal(a.saves.length,n);
});

test('Journal refusals keep the typed draft and the tick, and point to Use here',()=>{
  for (const reason of ['read-only','unstored']) {
    const a=app();
    a.view.open();
    a.refuseWith(reason);
    a.line().value='Draft that must survive';
    a.tick().checked=true;
    assert.equal(a.submit(),false);
    assert.equal(a.line().value,'Draft that must survive',reason);
    assert.equal(a.tick().checked,true);
    assert.match(a.error(),/Use here/,reason);
    assert.equal(a.days[today],undefined,'nothing stored');
    // Focus repainting (a sync) doesn't rebuild the sheet, so the draft stays.
    a.paint();
    assert.equal(a.line().value,'Draft that must survive');
    // Once writing works, the same draft saves.
    a.refuseWith('');
    assert.equal(a.submit(),true);
    assert.equal(a.days[today]._journal.text,'Draft that must survive');
  }
  const bad=app();
  bad.view.open();
  bad.refuseWith('invalid');
  bad.line().value='Something';
  bad.submit();
  assert.match(bad.error(),/can’t be saved/);
  assert.equal(bad.line().value,'Something');
});

test('The sheet says which date the line saves under when the device date is not the Eastern day',()=>{
  const a=app({localDay:tomorrow});
  a.view.open();
  assert.match(a.sheet.text,/Saves under Friday, July 3/);
  const same=app();
  same.view.open();
  assert.doesNotMatch(same.sheet.text,/Saves under/);
  const noTick=app({canTick:false});
  noTick.view.open();
  assert.equal(noTick.tick(),undefined,'tick shown only when canTick()');
});

test('On this day: shown only with lines, malformed entries dropped, text never parsed as markup',()=>{
  const a=app({lines:[{day:'2024-07-02',text:'<b>not bold</b>'},{day:'bad',text:'x'},{day:'2022-07-02',text:''},null]});
  a.view.open();
  const part=a.sheet.querySelector('.sd-otd');
  assert.ok(part);
  assert.equal(part.querySelector('.sd-lines').childNodes.length,1);
  assert.match(part.text,/2024 <b>not bold<\/b>/);
  const none=app();
  none.view.open();
  assert.equal(none.sheet.querySelector('.sd-otd'),null);
});

test('No innerHTML; shutdown.css uses only theme tokens defined in index.html, with no literal colours',()=>{
  const js=read('shutdown.js');
  assert.doesNotMatch(js,/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/);
  const css=read('shutdown.css'), html=read('index.html');
  assert.doesNotMatch(css,/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(white|black|red|green|blue|gray|grey)\b/i);
  const defined=new Set([...html.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map(m=>m[1]));
  for (const [,name] of css.matchAll(/var\((--[a-z0-9-]+)/gi)) {
    if (name==='--fc-gap') continue;          // Focus's own spacing token (focus.css), always with a fallback
    assert.ok(defined.has(name),name+' is a theme token');
  }
});

test('Regression: crossing midnight while the shutdown sheet is open refuses writing to the new day',()=>{
  const a=app();
  a.view.open();
  a.line().value='Yesterday reflection';
  a.tick().checked=true;
  a.setLocalDay(tomorrow);
  assert.equal(a.submit(),false);
  assert.match(a.error(),/Midnight passed/);
  assert.equal(a.line().value,'Yesterday reflection','draft preserved');
  assert.equal(a.days[tomorrow],undefined,'nothing written to the new day');
  assert.equal(a.days[today],undefined,'nothing written to the old day either');
});

test('Regression: rolling over and undoing 201+ tasks chunks past BATCH_MAX seamlessly',()=>{
  const rows=Array.from({length:205},(_,i)=>({title:'Task '+i,day:today}));
  const a=app({rows});
  a.view.open();
  const go=a.buttonLike(/^Move 205/);
  assert.ok(go,'all 205 tasks selected');
  go.onclick();
  assert.equal(a.error(),'','no stale-edit error on 205 tasks');
  const moved=Object.values(a.data.agenda).filter(r=>r.day===tomorrow);
  assert.equal(moved.length,205);
  a.button('Undo').onclick();
  assert.equal(a.error(),'');
  const back=Object.values(a.data.agenda).filter(r=>r.day===today);
  assert.equal(back.length,205,'all 205 tasks restored on Undo');
});
