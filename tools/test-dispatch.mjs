// Local tests with synthetic editions, a query spy, and a small DOM double.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const require = createRequire(import.meta.url);
const {validIssue,actionID,requestEdition,archivePage,readPreview,driveURL}=require('../dispatch.js');
const source = name=>readFileSync(new URL('../'+name, import.meta.url),'utf8');
const sandbox={window:{},console,setTimeout:()=>0,clearTimeout(){}};
vm.runInNewContext(source('state.js'),sandbox);
const model=sandbox.window.AppState.agenda;
const sample={
  issue_date:'2026-12-11',edition:47,published_at:'2026-12-11T08:00:00-05:00',page_url:'',
  headline:'The sample',summary:'A quiet day.',weather:'Dry',run:'1 PM',
  sections:[{id:'french',title:'French',items:[{id:'one',title:'Practice',body:'One',sources:[]},
    {id:'two',title:'Practice',body:'Two',sources:[{label:'Source',url:'https://example.org/'}]}]}],
  quiz:[{question:'Question',answer:'Answer'}]
};
function db(row,log=[]) {
  const query={
    from(table) {log.push(table);return this;},select(){return this;},
    eq(...a){log.push(a);return this;},lte(...a){log.push(['lte',...a]);return this;},
    order(){return this;},limit(n){assert.equal(n,1);return this;},
    async abortSignal(s){assert.ok(s);return {data:row?[{user_id:'owner',payload:row,issue_date:row.issue_date}]:[]};}
  };
  return query;
}
test('Reader accepts a private edition but refuses misleading page URLs, dates and unsafe sources',()=>{
  assert.ok(validIssue(sample,model));
  assert.ok(validIssue({...sample,page_url:'https://test.pages.grok.bot/'},model));
  for (const page_url of ['javascript:alert(1)','https://bad.grok.bot/','https://p.pages.grok.bot.example.org/','https://p.pages.grok.bot/?s=1','https://password@x.pages.grok.bot/']) assert.equal(validIssue({...sample,page_url},model),false);
  const malformed=structuredClone(sample);malformed.sections[0].items[1].sources[0].url='javascript:alert(1)';
  assert.equal(validIssue(malformed,model),false);
  assert.equal(validIssue({...sample,issue_date:'2026-12-12'},model),false);
});
test('Retain independent story IDs when two items have the same title',()=>{
  const a=actionID(sample.issue_date,'s-one'), b=actionID(sample.issue_date,'s-two');
  assert.notEqual(a,b);
  const task={day:sample.issue_date,title:'Practice'};
  const items=model.edit(model.edit({},a,task,0,100),b,task,0,101);
  assert.equal(model.groups(items,task.day).today.length,2);
  const broken=structuredClone(sample);broken.sections[0].items[1].id='one';assert.equal(validIssue(broken,model),false);
});
test('Latest checks owner, caps date, accepts an earlier issue and never treats an archive miss as a hit',async()=>{
  const log=[], signal=new AbortController().signal, date='2026-12-12';
  const read=(x,d,exact)=>requestEdition(db(x,log),'owner',d,exact,signal,model);
  assert.equal(await read(sample,date,false),sample);
  assert.deepEqual(log,['dispatch_editions',['user_id','owner'],['lte','issue_date',date]]);
  assert.equal(await read(null,date,true),null);
  await assert.rejects(()=>requestEdition(db(sample),'someone-else',date,false,signal,model));
  await assert.rejects(()=>read(sample,date,true));await assert.rejects(()=>read(sample,'2026-12-10',false));
});
// Exercise the actual event callbacks without launching a browser.
class El {
  constructor(tag){this.tag=tag;this.dataset={};this.childNodes=[];this.events={};this.value='';this.textContent='';}
  append(...a){this.childNodes.push(...a);}
  replaceChildren(...a){this.childNodes=a;}
  setAttribute(k,v){this[k]=v;}
  addEventListener(k,f){this.events[k]=f;}
  removeEventListener(k){delete this.events[k];}
  remove(){this.replaceChildren();}
  focus(){this.focused=true;}
  get tree(){return [this,...this.childNodes.flatMap(x=>x.tree||[])];}
  querySelectorAll(k){return this.tree.filter(x=>k==='[data-dp-task]' && x.dataset.dpTask);}
  querySelector(k){return this.tree.find(x=>x.tag===k);}
  tap(){if(!this.disabled)this.events.click();}
}
function fixture(data=sample,client=null) {
  const home=new El('section'), reader=new El('main'), d=new El('document'),w=new El('window');
  d.createElement=name=>new El(name); d.body=new El('body'); d.createTextNode=s=>s;
  w.scrollTo=()=>{};w.window=w;
  const env={window:w,document:d,location:{hash:''},crypto,URL,AbortController,console,setTimeout,clearTimeout,setInterval,clearInterval};
  vm.runInNewContext(source('dispatch.js'),env);
  let records={},owner='a',blocked=false,listener;
  const state={agenda:{...model,eastern:at=>at ? model.eastern(at) : sample.issue_date},account:()=>owner,get:()=>records,set:(k,v)=>{if(blocked)return undefined;records=v;listener(k);return v;},
    isSaved:()=>true,subscribe:f=>{listener=f;return ()=>{};}};
  const desk=w.DispatchDesk;desk.init({state,account:'a',home,reader,sample:data,sampleDate:client?undefined:sample.issue_date,
    client,today:()=>desk.show(null)});
  return {desk,home,reader,location:env.location,read:()=>records,detach:()=>{owner='b';},block:()=>{blocked=true;}};
}
const byText=(el,s)=>el.tree.find(x=>x.textContent===s);
const byClass=(el,s)=>el.tree.find(x=>x.className===s);
const ready=()=>new Promise(r=>setImmediate(r));
test('Plan run, complete it, read the issue and add a story once, then clear account data',async()=>{
  const f=fixture();
  try {
    await ready();
    byText(f.home,'+ Plan run').tap();assert.equal(Object.keys(f.read()).length,1);
    byClass(f.home,'dp-check').tap();
    assert.equal(model.groups(f.read(),sample.issue_date).done.length,1);
    await f.desk.show('');assert.ok(byText(f.reader,'Pop quiz'));assert.ok(byText(f.reader,'✓ Completed'));
    byText(f.reader,'+ Add to today').tap();
    const used=byText(f.reader,'✓ On your list');assert.equal(used.disabled,true);used.tap();
    await f.desk.refresh();
    assert.equal(Object.keys(f.read()).length,2);assert.equal(model.groups(f.read(),sample.issue_date).done.length,1);
    f.detach(); f.desk.clear(); assert.equal(f.reader.tree.length,1);assert.ok(f.home.hidden);
  } finally {f.desk.clear();}
});
test('Typed task survives a refused write and an account mismatch',async()=>{
  const f=fixture();
  try {
    await ready();const add=byClass(f.home,'dp-form dp-capture'), field=add.querySelector('input');
    field.value='Keep my draft';f.block();add.onsubmit({preventDefault(){}});assert.equal(field.value,'Keep my draft');
    assert.equal(Object.keys(f.read()).length,0);f.detach();byText(f.home,'+ Plan run').tap();assert.equal(Object.keys(f.read()).length,0);
  } finally {f.desk.clear();}
});
test('Create a task, postpone, bring it back, edit and remove it',async()=>{
  const f=fixture();
  try {
    await ready();const form=byClass(f.home,'dp-form dp-capture');form.querySelector('input').value='Errand';
    form.onsubmit({preventDefault(){}});byText(f.home,'→').tap();assert.ok(byText(f.home,'Later  1'));
    byText(f.home,'Later  1').tap();byText(f.home,'Today').tap();byText(f.home,'Today  1').tap();byText(f.home,'Errand').tap();
    const edit=byClass(f.home,'dp-form dp-editor');edit.querySelector('input').value='Shopping';edit.onsubmit({preventDefault(){}});
    byText(f.home,'Shopping').tap();byText(f.home,'Remove').tap();assert.ok(byText(f.home,'Today  0'));
  } finally {f.desk.clear();}
});
test('App shell caches the new code, routes deep links, and retains its existing launch tabs',()=>{
  const html=source('index.html');
  for(const [,script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(script);
  assert.match(html,/<script defer src="dispatch.js">/);
  assert.match(html,/id="view-dispatch"/);
  assert.match(html,/if \(p === "dispatch"\)/);
  assert.match(html,/var TABS = \["today", "focus", "dispatch", "learn", "bible", "history"\]/);
  assert.match(html,/id="tabDispatch"/);
  assert.match(source('sw.js'),/var CORE = \[[^\]]*"dispatch\.js"/);
  assert.ok(!source('dispatch.js').includes('.innerHTML'));
});

const files={...sample,drive_file_id:'Original_0001',attachments:[{label:'Map',drive_file_id:'Map_file-0002'}]};
test('Drive originals hint the signed-in account without granting Drive access',()=>{
  const url = new URL(driveURL(files.drive_file_id,'reader+one@example.org'));
  assert.equal(url.origin,'https://drive.google.com');
  assert.equal(url.searchParams.get('authuser'),'reader+one@example.org');
  assert.equal(url.searchParams.get('id'),files.drive_file_id);
  assert.equal(driveURL(files.drive_file_id,'broken'),'https://drive.google.com/open?id=Original_0001');
  assert.equal(driveURL('invalid?authuser=other','reader@example.org'),'');
  assert.match(source('index.html'),/prompt: "select_account"/);
});
test('Drive links have fixed destinations and unique IDs. Attachment records are closed.',async()=>{
  assert.equal(driveURL('a?auth=bad'),'');
  for (const id of [null,2,'short','A'.repeat(129),'Original_0001?token=x','https://example.org/path']) {
    assert.equal(validIssue({...sample,drive_file_id:id},model),false);
    assert.equal(validIssue({...sample,attachments:[{label:'Map',drive_file_id:id}]},model),false);
  }
  const first=files.attachments[0];
  for (const attachments of [[first,first],[{...first,drive_file_id:files.drive_file_id}],
    [{...first,label:' '}],[{...first,label:'<img>'}],[{...first,unexpected:true}],null,
    Array.from({length:9},(_,i)=>({...first,drive_file_id:'Some_file_'+i}))]) {
    assert.equal(validIssue({...files,attachments},model),false);
  }
  const f=fixture(files);
  try {
    await ready(); await f.desk.show('');
    assert.ok(byText(f.reader,'Originals and attachments'));
    for (const [label,id] of [['Map ↗',first.drive_file_id],['Original in Drive ↗',files.drive_file_id]]) {
      const a=byText(f.reader,label);
      assert.equal(a.href,'https://drive.google.com/open?id='+id);
      assert.equal(a.rel,'noopener noreferrer');assert.equal(a.referrerPolicy,'no-referrer');
    }
  } finally {f.desk.clear();}
});
const issues=Array.from({length:12},(_,i)=>{
  const issue_date=model.shift(sample.issue_date,-i);
  const payload={...sample,headline:'Issue '+i,summary:'Weather '+i,issue_date,
    published_at:issue_date+'T08:00:00-05:00'};
  if(i===10) payload.sections=[{id:'field',title:'News',items:[{id:'a',title:'Project',body:'Un café au lait',sources:[]}]}];
  return {user_id:'a',issue_date,payload};
});
function archiveDB(respond=rows=>({data:rows})){
  const log=[];
  return {log,from(table){
    assert.equal(table,'dispatch_editions');
    let end,before,limit;
    return {
      select(){return this;},eq(k,v){assert.equal(k,'user_id');assert.equal(v,'a');return this;},
      lte(k,d){assert.equal(k,'issue_date');end=d;return this;},lt(k,d){assert.equal(k,'issue_date');before=d;return this;},
      order(k,opt){assert.equal(k,'issue_date');assert.equal(opt.ascending,false);return this;},
      limit(n){limit=n;return this;},
      async abortSignal(signal){
        assert.ok(signal);log.push({end,before,limit,signal});
        const rows=issues.filter(row=>row.issue_date<=end && (!before || row.issue_date<before)).slice(0,limit);
        return limit===1 ? {data:rows} : respond(rows);
      }
    };
  }};
}
test('Archive bounds reads, rejects an account mismatch, and refuses non-descending or malformed rows',async()=>{
  const load=rows=>archivePage(archiveDB(()=>({data:rows})),'a',sample.issue_date,'',new AbortController().signal,model);
  for(const rows of [[{...issues[0],user_id:'other'}],[issues[1],issues[0]],
    [issues[0],issues[0]],[{...issues[0],payload:sample,issue_date:'2025-12-01'}],issues]) {
    await assert.rejects(()=>load(rows));
  }
});
test('Archive search covers loaded article bodies, restores query and focus, and pages by date',async()=>{
  const client=archiveDB(),f=fixture(null,()=>client);
  try {
    await ready();await f.desk.show('archive');
    assert.equal(client.log.at(-1).limit,11);
    const search=byClass(f.reader,'dp-search');
    search.value='cafe';search.oninput();assert.ok(!byClass(f.reader,'dp-result'));
    byText(f.reader,'Load older editions').tap();await ready();
    assert.equal(client.log.at(-1).before,issues[9].issue_date);
    const match=byClass(f.reader,'dp-result');
    assert.equal(match.href,'#dispatch/'+issues[10].issue_date);match.tap();
    await f.desk.show('');await f.desk.show('archive');
    assert.equal(byClass(f.reader,'dp-search').value,'cafe');
    assert.ok(byClass(f.reader,'dp-result').focused);
    assert.equal(f.location.hash,'');
  } finally {f.desk.clear();}
});
test('A late archive response cannot replace a different route or disclose the previous account’s search results',async()=>{
  for(const changeAccount of [false,true]){
    let finish;
    const client=archiveDB(rows=>new Promise(resolve=>{finish=()=>resolve({data:rows});}));
    const f=fixture(null,()=>client);
    try {
      await ready();const pending=f.desk.show('archive');
      const signal=client.log.at(-1).signal;
      if(changeAccount) f.detach();else {await f.desk.show(null);assert.ok(signal.aborted);}
      finish();await pending;assert.ok(!byClass(f.reader,'dp-result'));
    } finally {f.desk.clear();}
  }
});
test('Archive offers retry and recovery for failed reads and a blank archive',async()=>{
  let calls=0;
  const client=archiveDB(rows=>++calls===1 ? {error:'offline'} : {data:calls===2?[]:rows});
  const f=fixture(null,()=>client);
  try {
    await ready();await f.desk.show('archive');
    byText(f.reader,'Retry').tap();await ready();
    assert.match(byClass(f.reader,'dp-summary').textContent,/No editions saved/);
    byText(f.reader,'Refresh archive').tap();await ready();
    assert.ok(byClass(f.reader,'dp-result'));
  } finally {f.desk.clear();}
});
test('Local file preview accepts valid files, never changes the agenda, and clears on close',async()=>{
  const file={name:'dispatch.json',size:1000,text:async()=>JSON.stringify(files)};
  for (const changes of [{name:'note.html'},{size:262145},{text:async()=>'{bad'},{text:async()=>JSON.stringify({...files,attachments:[{}]})}]) {
    await assert.rejects(()=>readPreview({...file,...changes},model));
  }
  const f=fixture(null,()=>null);
  try {
    await ready();
    const pick=f.home.tree.find(x=>x.type==='file');pick.files=[file];await pick.onchange();
    assert.equal(f.location.hash,'#dispatch/preview');await f.desk.show('preview');
    assert.ok(byText(f.reader,'Map ↗'));assert.ok(!byText(f.reader,'+ Plan run'));
    assert.ok(!byText(f.reader,'+ Add to today'));assert.deepEqual(f.read(),{});
    byText(f.reader,'Close preview').tap();await f.desk.show('preview');
    assert.ok(!byText(f.reader,'Map ↗'));
  } finally {f.desk.clear();}
});
test('A file that finishes loading after the account changes never opens', async()=>{
  const f=fixture(null,()=>null);
  try {
    await ready();const pick=f.home.tree.find(x=>x.type==='file');
    pick.files=[{name:'dispatch.json',size:1000,text:async()=>JSON.stringify(files)}];
    const pending=pick.onchange();f.detach();await pending;assert.equal(f.location.hash,'');
  } finally {f.desk.clear();}
});
test('Another capture, a tab change and a Dispatch action preserve an open task draft',async()=>{
  const f=fixture();
  try {
    await ready();const form=byClass(f.home,'dp-form dp-capture'),capture=form.querySelector('input');
    capture.value='Task';form.onsubmit({preventDefault(){}});
    byText(f.home,'Task').tap();
    const draft=byClass(f.home,'dp-form dp-editor').querySelector('input');draft.value='Draft in progress';
    capture.value='Another task';form.onsubmit({preventDefault(){}});
    byText(f.home,'Later  0').tap();byText(f.home,'+ Plan run').tap();
    assert.equal(byClass(f.home,'dp-form dp-editor').querySelector('input').value,'Draft in progress');
    assert.equal(capture.value,'Another task');assert.equal(Object.keys(f.read()).length,1);
  } finally {f.desk.clear();}
});
test('Opening an edition retrieved earlier in this tab still works after disconnect and sign-out clears it',async()=>{
  const client=archiveDB();let connected=true;
  const f=fixture(null,()=>connected?client:null);
  try {
    await ready();await f.desk.show('archive');connected=false;
    await f.desk.show(issues[2].issue_date);
    assert.ok(byText(f.reader,'Issue 2'));assert.match(byClass(f.reader,'dp-warning').textContent,/earlier in this tab/);
    f.desk.clear();assert.equal(f.reader.tree.length,1);assert.ok(f.home.hidden);
  } finally {f.desk.clear();}
});
test('Global Finder searches only loaded Dispatch data and returns the exact story without a query or request',async()=>{
  const client=archiveDB(),f=fixture(null,()=>client);
  try {
    await ready();await f.desk.show('archive');
    const match=text=>text.normalize("NFD").replace(/\p{M}/gu,"").includes("cafe");
    assert.equal(f.desk.findEditions(match).length,0);
    byText(f.reader,'Load older editions').tap();await ready();
    const before=client.log.length, results=f.desk.findEditions(match);
    assert.equal(results.length,1);
    assert.equal(results[0].href,'#dispatch/'+issues[10].issue_date+'/a');
    assert.equal(f.location.hash,'');
    assert.equal(client.log.length,before);
    f.detach();
    assert.equal(f.desk.findEditions(match).length,0);
  } finally { f.desk.clear(); }
});
