import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=file=>readFileSync(new URL("../"+file,import.meta.url),"utf8");
function app(localStorage) {
  const noop=()=>{}, window={addEventListener:noop,__DECK_TEST__:true};
  const requests=[], env=vm.createContext({window,console,URL,crypto,localStorage,requestAnimationFrame:noop,setTimeout:noop,clearTimeout:noop,
    document:{addEventListener:noop,getElementById:()=>null,querySelector:()=>null},
    fetch:async file=>{requests.push(file);return {ok:true,json:async()=>JSON.parse(source(file))};}});
  const load=file=>{
    env.module={exports:{}};
    vm.runInContext(source(file),env,{filename:file});
    return env.module.exports;
  };
  for (const name of ["state","markets","learn","deck","finder","bible"]) load(name+".js");
  const notes=load("vault.js"), recall=load("recall.js");
  return {window,requests,env,model:window.AppState.vault,notes,recall};
}
const id="n-0123456789abcdef01234567", day="2026-03-07";
const input={text:"Café au lait",subject:"French",source:"Jean-Guy",tags:["Québec","drink"],
  href:"#story/le-coq-maurice",prompt:"Which drink?"};
const {model,recall,notes}=app();
const start=model.edit({},id,undefined,input,day,100);

test("Barnaby also finds earlier Finance Bot takeaways without rewriting the original source",()=>{
  const saved={...input,subject:"Markets",source:"Finance Bot",tags:[]};
  assert.ok(notes.matches(saved,app().window.BriefFinder.matcher("Barnaby")));
  assert.equal(saved.source,"Finance Bot");
});

const sequels=["system-architecture","history-and-big-ideas","biology-how-life-works"];
const additions=["markets-mental-models",...sequels.map(id=>id+"-part-2")];
const course=id=>JSON.parse(source("courses/"+id+".json"));

test("Each new lesson has terms, quiz, working note route and a bibliography in the bundled library",()=>{
  const refs=JSON.parse(source("data/lesson-sources.json"));
  const catalogue=JSON.parse(source("courses/index.json")).courses;
  assert.equal(catalogue.length,new Set(catalogue).size);
  for (const first of sequels) {
    assert.equal(catalogue[catalogue.indexOf(first)+1],first+"-part-2");
    assert.equal(course(first).color,course(first+"-part-2").color);
  }
  for (const id of additions) {
    assert.ok(catalogue.includes(id));
    const c=course(id);
    assert.equal(c.units.length,4);
    for (const u of c.units) {
      assert.deepEqual(u.lessons.map(l=>l.kind),["bite","bite","bite","bite","deep"]);
      for (const l of u.lessons) {
        const key=id+"/"+l.id, deep=l.kind==="deep";
        assert.ok(model.validLink("#learn/"+key),key);
        assert.ok(l.body.some(b=>b.type==="terms" && b.items.length>=2),key);
        assert.ok(l.quiz.length>=(deep?6:4),key);
        assert.ok(l.minutes>=(deep?15:5) && l.minutes<=(deep?25:8),key);
        assert.ok(refs[key]?.length,key);
        for (const {work,url} of refs[key]) {
          const link=new URL(url);
          assert.ok(work.trim() && link.protocol==="https:" && !link.username && !link.password,key);
        }
        assert.equal(new Set(refs[key].map(s=>s.url)).size,refs[key].length,key);
      }
    }
  }
});

test("Library, Finder, Notes and Recall distinguish the four courses, their first volumes and the five readings",async()=>{
  const {window:w,requests,recall}=app();
  const attempts={};
  await new Promise(resolve=>w.Learn.init({view:{addEventListener(){}},getStore:()=>({[day]:{_learn:attempts}}),today:()=>day,onReady:resolve}));
  const before=requests.length;
  for (const part of [1,2]) {
    const expected="#learn/history-and-big-ideas"+(part===2?"-part-2":"");
    assert.equal(w.Learn.findStudy("History & Big Ideas Part "+part)[0]?.href,expected);
  }
  for (const id of additions) {
    const c=course(id), lesson=c.units[0].lessons[0], key=id+"/"+lesson.id;
    assert.ok(w.Learn.hasLesson(id,lesson.id));
    assert.ok(w.Learn.findStudy(c.title).some(x=>x.href==="#learn/"+id));
    for (const text of [lesson.title,lesson.takeaways[0],lesson.body.find(b=>b.type==="terms").items[0][0]]) {
      assert.ok(w.Learn.findStudy(text.replaceAll("*","")).some(x=>x.href==="#learn/"+key),key);
    }
    const t=lesson.quiz.length;
    attempts[key]={s:t-1,t,m:[0],at:100};
  }
  const empty=model.merge({}), info=w.Learn.knowledge(empty);
  const cards=recall.collection(empty,info), {subjects}=recall.report(cards,info);
  assert.equal(subjects.length,JSON.parse(source("courses/index.json")).courses.length+1);
  assert.equal(subjects.find(s=>s.href==="#learn/markets").length,5);
  for (const key of Object.keys(attempts)) {
    const s=subjects.find(s=>s.href==="#learn/"+key.split("/")[0]);
    assert.deepEqual([s.done,s.length,s.due],[1,20,1]);
    const card=cards.find(c=>c.key===key+"#0");
    assert.equal(card.href,"#learn/"+key);
    assert.equal(card.subject,s.name);
  }
  assert.equal(requests.length,before);
});

test("Today's routine carries a completed volume forward without granting Part 2 credit",async()=>{
  for (const first of sequels) {
    const {window:w}=app(), records={};
    const days={[day]:{_learn:records}};
    const lessons=course(first).units.flatMap(u=>u.lessons);
    for (const l of lessons.slice(0,-1)) records[first+"/"+l.id]={s:3,t:4,at:100};
    await new Promise(resolve=>w.Learn.init({view:{addEventListener(){}},getStore:()=>days,today:()=>day,onReady:resolve}));
    const last=first+"/"+lessons.at(-1).id, second="#learn/"+first+"-part-2";
    assert.equal(w.Learn.suggestNext().href,"#learn/"+last);
    records[last]={s:6,t:6,at:200};
    assert.equal(w.Learn.suggestNext().href,second+"/u1-l1");
    assert.equal(w.Learn.knowledge(model.merge({})).subjects.find(s=>s.href===second).done,0);
    records["markets-mental-models/u1-l1"]={s:4,t:4,at:300};
    assert.equal(w.Learn.suggestNext().href,"#learn/markets-mental-models/u1-l2");
  }
});

async function openReader() {
  const saved=new Map(), {window:w,env}=app({getItem:key=>saved.get(key)});
  w.Writer.setItem=(key,value)=>saved.set(key,value);
  w.scrollTo=()=>{};
  const tile={querySelectorAll:()=>[]}, list={}, panel={open:true,querySelector:()=>list};
  const view={...tile,addEventListener(){},setAttribute(){},
    querySelector:s=>s===".ln-audio"?{}:s===".ln-lesson-sources"?panel:null};
  w.Vault.lesson=()=>{};
  await new Promise(resolve=>w.Learn.init({view,todayTile:tile,account:"learner",getStore:()=>({}),today:()=>day,onReady:resolve}));
  return {w,env,tile,list,panel};
}

test("Opening Part 2 directly updates Today and the note source without marking either volume finished",async()=>{
  const {w,tile}=await openReader();
  const first="history-and-big-ideas", second=first+"-part-2", href="#learn/"+second+"/u1-l1";
  let capture;
  w.Vault.lesson=(_,ctx)=>{capture=ctx;};
  assert.ok(!tile.innerHTML.includes(href));
  w.Learn.show([second,"u1-l1"]);
  assert.equal(capture.href,href);
  w.Learn.show(null);
  assert.ok(tile.innerHTML.includes(href));
  assert.equal(w.Learn.suggestNext().href,href);
  const {subjects}=w.Learn.knowledge(model.merge({}));
  for (const id of [first,second]) assert.equal(subjects.find(s=>s.href==="#learn/"+id).done,0);
});

test("Lesson sources load on demand, retry an incomplete file, escape titles and share the result",async()=>{
  const {w,env,list,panel}=await openReader();
  const id=additions[0], data=JSON.parse(source("data/lesson-sources.json"));
  const first=id+"/u1-l1";
  data[first]=[
    {work:"Unsafe",url:"javascript:alert(1)"},
    {work:"Untrusted",url:"https://user@example.com/"},
    {work:"<b>Author</b>",url:"https://example.com/book"}
  ];
  let reads=0;
  env.fetch=async path=>{
    assert.equal(path,"data/lesson-sources.json");
    return {ok:true,json:async()=>++reads===1?{}:data};
  };
  w.Learn.show([id,"u1-l1"]);
  assert.equal(reads,0);
  await panel.ontoggle();
  assert.match(list.textContent,/unavailable/);
  await panel.ontoggle();
  assert.match(list.innerHTML,/&lt;b&gt;Author&lt;\/b&gt;/);
  assert.doesNotMatch(list.innerHTML,/Unsafe|Untrusted/);
  w.Learn.show([id,"u1-l2"]);
  await panel.ontoggle();
  assert.ok(list.innerHTML.includes(new URL(data[id+"/u1-l2"][0].url).hostname.replace(/^www\./,"")));
  assert.equal(reads,2);
});

test("Pasted controls in note metadata become spaces without changing the body or relaxing link validation",()=>{
  const field=value=>({value});
  const form={body:field("Two\tcolumns\nSecond line"),subject:field("\tFrench\tusage"),
    tags:field("#Quebec\tFrench, Quebec French, #\twords"),source:field("A\x1fbook"),
    href:field(input.href),card:{checked:true},prompt:field("Which\t\texpression?")};
  const values=notes.noteFields(form);
  const note=model.edit(start,id,start.notes[id],values,day,110).notes[id];
  assert.equal(note.text,form.body.value);
  assert.equal(note.subject,"French usage");
  assert.deepEqual([...note.tags],["Quebec French","words"]);
  assert.equal(note.source,"A book");
  assert.equal(note.prompt,"Which expression?");
  form.href.value="https://example.org/a\tb";
  assert.equal(model.validLink(notes.noteFields(form).href),false);
});

test("Both Québec lessons teach la fin de semaine while the deck keeps the first card in either order",()=>{
  const deck=app().window.__deckCore;
  deck.setContent([],JSON.parse(source("courses/french-b1-b2.json")));
  const finished=lesson=>({_learn:{["french-b1-b2/"+lesson]:{s:4,t:4}}});
  const cards=days=>deck.deriveDeck(days,deck.normalize({})).list.filter(c=>c.fr==="la fin de semaine");
  for (const [first,second] of [["u5-l1","u5-l3"],["u5-l3","u5-l1"]]) {
    const days={"2026-03-06":finished(first)};
    const before=cards(days);
    assert.equal(before.length,1);
    days[day]=finished(second);
    assert.deepEqual(Array.from(cards(days),c=>c.id),[before[0].id]);
  }
});

test("Vault merges per field, rejects stale forms and preserves deletions in any arrival order",()=>{
  const change=(patch,t)=>model.edit(start,id,start.notes[id],{...input,...patch},day,t);
  const a=change({text:"Different"},110), b=change({tags:["Changed"]},120);
  const sameTime=change({text:"Equal clock"},110);
  const removed=model.edit(start,id,start.notes[id],null,day,105);
  assert.equal(model.merge(a,b).notes[id].text,"Different");
  assert.equal(model.merge(a,b).notes[id].tags[0],"Changed");
  assert.equal(model.edit(a,id,sameTime.notes[id],input,day,500),null);
  assert.equal(model.merge(b,removed).notes[id].removed,true);
  const states=[start,a,b,sameTime,removed];
  for (const x of states) for (const y of states) {
    assert.deepEqual(model.merge(x,x),x);
    assert.deepEqual(model.merge(x,y),model.merge(y,x));
    for (const z of states) assert.deepEqual(model.merge(model.merge(x,y),z),model.merge(x,model.merge(y,z)));
  }
});

test("Invalid days, oversized notes, unsafe links and prototype keys cannot become live notes",()=>{
  for (const href of ["javascript:alert(1)","//other","https://user@example.org","#today/hidden","#learn/<img>/id","data:text/plain,x"])
    assert.equal(model.validLink(href),false);
  assert.ok(model.validLink("https://example.org/book"));
  assert.ok(model.validLink("#bible/psalms/22/3"));
  assert.ok(model.validLink("#learn/cases/gates/"+day));
  assert.equal(model.validLink("#learn/cases/gates/2026-02-30"),false);
  const bad=JSON.parse('{"__proto__":{},"constructor":{},"prototype":{}}');
  bad[id]={...start.notes[id],href:"javascript:alert(1)"};
  const result=model.merge({notes:bad,reviews:bad});
  assert.deepEqual(Object.keys(result.notes),[id]);
  assert.equal(result.notes[id].href,"");
  assert.equal(model.edit({},id,undefined,input,"2026-02-30",100),null);
  assert.equal(model.edit({},id,undefined,{...input,text:"x".repeat(4001)},day,100),null);
});

test("Recall uses Deck intervals through both clock changes, caps at 64 days, and resets on Again",()=>{
  const {window}=app();
  let card={basis:100}, d=day;
  for (const [i,gap] of [1,2,4,8,16,32,64,64].entries()) {
    const r=recall.next(card,3,d,200+i);
    assert.equal(r.due,window.AppState.agenda.shift(d,gap));
    assert.equal(r.box,Math.min(i+1,7));
    card={basis:100,current:r,review:r};d=r.due;
  }
  const failed=recall.next(card,1,"2026-11-01",1);
  assert.equal(failed.box,1);assert.equal(failed.due,"2026-11-02");assert.equal(failed.lapses,1);
  assert.ok(failed.t>card.review.t);
  assert.equal(recall.next({basis:100},4,day).box,2);
  assert.equal(recall.next(card,2,day).box,7);
});

test("Missed questions and notes share one queue. New misses and prompt edits reset the schedule, tag changes keep it",()=>{
  const key="course/lesson#0", q={key,subject:"History",day:"2026-03-06",q:{},basis:101};
  const initial=recall.collection(start,{questions:[q]});
  assert.deepEqual(Array.from(initial,c=>c.key),[key,id]);
  const data=model.merge(start);
  data.reviews[key]=recall.next(initial[0],3,day,300);
  data.reviews[id]=recall.next(initial[1],4,day,310);
  const get=(src,basis)=>recall.collection(src,{questions:[{...q,basis,review:src.reviews[key]}]});
  assert.equal(get(data,101)[0].due,"2026-03-08");
  assert.equal(get(data,320)[0].current,null);
  const changed=model.edit(data,id,data.notes[id],{...input,tags:["Other"]},day,400);
  assert.equal(get(changed,101).find(c=>c.key===id).current.box,2);
  const reset=model.edit(data,id,data.notes[id],{...input,prompt:"New?"},day,500);
  assert.equal(get(reset,101).find(c=>c.key===id).current,null);
});

test("Dashboard separates course progress from retention, counts one first response per day and ranks weak cards",()=>{
  const info={questions:[],subjects:[{name:"French",done:4,length:25}],today:day};
  const a=model.merge(start),b=model.merge(start);
  const [card]=recall.collection(a,info);
  a.reviews[id]=recall.next(card,1,day,1000);
  b.reviews[id]=recall.next(card,3,day,1001);
  b.reviews[id].log["2026-02-26"]=[500,3];
  const joined=model.merge(a,b);
  assert.deepEqual(joined,model.merge(b,a));
  const report=recall.report(recall.collection(joined,info),info);
  assert.equal(report.subjects[0].total,2);
  assert.equal(report.subjects[0].done,4);
  assert.equal(report.recent.total,1);assert.equal(report.recent.right,0);
  assert.equal(report.previous.right,1);
  assert.equal(report.weak[0].card.key,id);
});

test("Notes search folds accents and never puts the search text in its destination. Exports omit deleted material",()=>{
  const {window}=app(), data=model.merge(start);
  const removed="n-111111111111111111111111";
  data.notes[removed]={removed:true,t:200,text:"Discarded"};
  window.AppState.get=()=>data;
  const [result]=window.Vault.find(window.BriefFinder.matcher("Quebec cafe jean-guy"));
  assert.equal(result.href,"#learn/notes/"+id);
  assert.equal(window.Vault.find(window.BriefFinder.matcher("Discarded")).length,0);
  const base="https://example.org/app/";
  const json=JSON.parse(notes.exportNotes(data,"json",base));
  assert.equal(json.length,1);assert.equal(json[0].href,base+input.href);
  const md=notes.exportNotes(data,"md",base);
  assert.match(md,/Café au lait/);assert.ok(!md.includes("Discarded"));
});

test("Finder reads the loaded catalogue, terms, takeaways and Bible aliases without a request for the query",async()=>{
  const {window:w,requests}=app();
  w.Bible.init({});
  const days={[day]:{_cases:{gates:{pick:0,gap:3,note:"Queue at the turnstile"}}}};
  await new Promise(resolve=>w.Learn.init({view:{addEventListener(){}},getStore:()=>days,today:()=>day,onReady:resolve}));
  const before=requests.length;
  assert.equal(w.Learn.findStudy("turnstile")[0].href,"#learn/cases/gates/"+day);
  const lesson=JSON.parse(source("courses/french-b1-b2.json")).units.flatMap(u=>u.lessons).find(l=>l.body.some(b=>b.type==="terms"));
  const term=lesson.body.find(b=>b.type==="terms").items[0][0];
  for(const s of [term,lesson.takeaways[0],lesson.takeaways[0].replaceAll("*",""),lesson.title]) {
    assert.ok(w.Learn.findStudy(s).some(x=>x.href==="#learn/french-b1-b2/"+lesson.id),s);
  }
  assert.equal(w.Bible.findRefs("jn 3:16")[0].href,"#bible/john/3/16");
  assert.equal(w.Bible.findRefs("ps 22")[0].href,"#bible/psalms/22");
  assert.equal(w.Bible.findRefs("ps 999").length,0);
  assert.equal(requests.length,before);
});

test("Canadian French wins over France French, including underscore tags. Narration keeps its local-only rule",()=>{
  const {window:w}=app();
  const voices=[{lang:"fr-BE",localService:true},{lang:"fr-FR",localService:true},{lang:"fr_CA",localService:false}];
  w.speechSynthesis={getVoices:()=>voices};
  assert.equal(w.Learn.voiceFor("fr-FR").lang,"fr_CA");
  assert.equal(w.Learn.voiceFor("fr-CA",true).lang,"fr-FR");
  voices.pop();
  assert.equal(w.Learn.voiceFor("fr-CA").lang,"fr-FR");
});

test("Cold story and lesson misses share Recall with old drills and are not reimported on reload", async()=>{
  const {window:w,recall}=app();
  const story=JSON.parse(source("data/french-stories.json")).at(-1);
  const lesson="system-architecture/u1-l1", key=lesson+"#0";
  const days={
    "2026-03-04":{_learn:{[lesson]:{s:2,t:4,m:[0,1],at:100}}},
    "2026-03-05":{_review:{cleared:[lesson+"#1"]}},
    "2026-03-06":{_story:{id:story.id,s:4,t:5,m:[2],at:200}}
  };
  await new Promise(resolve=>w.Learn.init({view:{addEventListener(){}},getStore:()=>days,today:()=>day,onReady:resolve}));
  const data=model.merge({});
  function queue(){return recall.collection(data,w.Learn.knowledge(data));}
  assert.deepEqual(Array.from(queue(),c=>c.key),[key]);
  w.Learn.stories([story]);
  const initial=queue();
  assert.deepEqual(Array.from(initial,c=>c.key),[key,"story/"+story.id+"#2"]);
  assert.equal(initial[1].href,"#story/"+story.id);
  for (const card of initial) data.reviews[card.key]=recall.next(card,3,day,500);
  assert.ok(queue().every(c=>c.due>day));
  days[day]={_learn:{[lesson]:{s:3,t:4,m:[0],at:600}}};
  assert.equal(queue()[0].key,key);
  assert.equal(queue()[0].current,null);
  days[day]._learn[lesson].m=[];
  assert.ok(queue().every(c=>c.due>day));
  delete days["2026-03-06"]._story.m;
  delete data.reviews["story/"+story.id+"#2"];
  assert.deepEqual(Array.from(queue(),c=>c.key),[key]);
});

test("The first grade sticks on a retry, the history window rolls, and deleting the note keeps streak dates",()=>{
  const data=model.merge(start);
  const [card]=recall.collection(data,{questions:[]});
  const r=recall.next(card,1,day,110);
  const retry=recall.next({...card,current:r,review:r},3,day,120);
  assert.equal(retry.log[day][1],1);
  for(let i=1;i<=35;i++) {
    const d=appShift(day,i);
    retry.log[d]=[120+i,3];data.activity.push(d);
  }
  function appShift(d,i){return new Date(Date.parse(d+"T00:00:00Z")+i*86400000).toISOString().slice(0,10);}
  data.reviews[id]=retry;
  const clean=model.merge(data,{activity:[day,day,"2026-02-30","1970-01-01"]});
  assert.equal(clean.activity.length,36);
  assert.equal(Object.keys(clean.reviews[id].log).length,28);
  const gone=model.edit(clean,id,clean.notes[id],null,day,150);
  assert.equal(gone.reviews[id],undefined);
  assert.deepEqual(gone.activity,clean.activity);
});

test("A stale or refused grade can't advance the current question",async()=>{
  const {window:w,recall}=app();
  const local=model.merge(start);
  let writes=0;
  w.AppState.get=()=>local;
  w.AppState.set=()=>{writes++;return undefined;};
  w.AppState.canWrite=()=>true;
  await new Promise(resolve=>w.Learn.init({view:{addEventListener(){}},getStore:()=>({}),today:()=>day,onReady:resolve}));
  const [card]=recall.collection(local,{questions:[]});
  assert.match(w.Recall.grade(card,3),/Not saved/);
  local.notes[id].text="Changed on another device";
  assert.match(w.Recall.grade(card,3),/changed on another device/);
  assert.equal(writes,1);
  assert.deepEqual(Object.keys(local.reviews),[]);
});
