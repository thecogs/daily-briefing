// Exercise the real form, parser and agenda in a small tab-local DOM.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

class Element {
  constructor(tag) {
    this.tag = tag;
    this.dataset = {};
    this.children = [];
    this.value = "";
  }
  append(...children) {
    for (const child of children) {
      if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(n=>n!==child);
      child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(k,v) { this[k] = v; }
  addEventListener(event,fn) { this["on"+event] = fn; }
  querySelector(tag) { return this.nodes.find(n=>n.tag===tag); }
  getClientRects() { return [{}]; }
  focus() { this.focused = true; }
  get nodes() { return [this,...this.children.flatMap(n=>n.nodes)]; }
  get text() { return [this.textContent,...this.children.map(n=>n.text)].filter(Boolean).join(" "); }
}

// Evaluates simple selector lists (tag, [attr], .class, :not(.class)) so the
// real selector string in quickadd.js is what decides, not a canned answer.
function matches(node,selector) {
  return selector.split(",").some(part=>{
    let rest = part.trim(), not = [];
    rest = rest.replace(/:not\(([^)]*)\)/g,(_,inner)=>{ not.push(inner); return ""; });
    const tag = rest.match(/^[a-z]+/)?.[0];
    const attrs = [...rest.matchAll(/\[([a-z-]+)\]/g)].map(m=>m[1]);
    const classes = [...rest.matchAll(/\.([\w-]+)/g)].map(m=>m[1]);
    const cls = (node.className || "").split(" ");
    return (!tag || node.tag===tag) && attrs.every(a=>node[a]) && classes.every(c=>cls.includes(c)) &&
      !not.some(n=>matches(node,n));
  });
}

function app({noFocus=false}={}) {
  const focus = new Element("div"), desk = new Element("details"), window = {}, overlays = [];
  const document = {
    createElement:tag=>new Element(tag),
    querySelector:s=>({".fc-quick":noFocus ? null : focus,".dp-quick":desk})[s] || overlays.find(n=>matches(n,s)) || null,
    addEventListener(event,fn) { this[event] = fn; }
  };
  const env = vm.createContext({document,window,crypto,setTimeout(){}});
  for (const file of ["state.js","quickentry.js","quickadd.js"]) {
    vm.runInContext(readFileSync(new URL("../"+file,import.meta.url),"utf8"),env);
  }
  const a = {desk,focus,window,document,overlays,day:"2026-12-16",data:{},changes:0};
  const state = a.state = {
    agenda:{...window.AppState.agenda,eastern:()=>a.day},
    account:()=>1, get:()=>a.data,
    set(k,next) { assert.equal(k,"agenda"); a.last = a.data; return a.data = next; },
    isSaved:()=>true, revert(k) { assert.equal(k,"agenda"); a.data = a.last; }
  };
  a.view = window.QuickAdd;
  a.view.init({state,onEdit:()=>a.changes++,details:(row,added)=>{a.draft = row; a.added = added;}});
  a.view.show(noFocus ? "today" : "focus");
  a.form = (noFocus ? desk : focus).children[0];
  a.all = cls=>a.form.nodes.filter(n=>n.className==="qa-"+cls);
  a.first = cls=>a.all(cls)[0];
  a.input = a.first("input");
  a.type = text=>{ a.input.value = text; a.input.oninput(); };
  a.summary = ()=>a.first("summary").text;
  a.submit = ()=>a.form.onsubmit({preventDefault(){}});
  a.rows = ()=>Object.values(a.data);
  a.notes = ()=>a.all("note").map(n=>n.text);
  return a;
}

test("Preview labels exact phrases and treats markup as text",()=>{
  const a = app();
  a.type("<b>run</b> Thursday noon");
  assert.equal(a.first("summary").text,"<b>run</b> Event · Thu, Dec 17 · 12:00 PM");
  assert.deepEqual(a.all("match").map(n=>n.text),["Thursday","noon"]);
  assert.equal(a.form.nodes.some(n=>n.tag==="b"),false);
  assert.equal(a.first("summary")["aria-live"],"polite");
  assert.ok("quickWrite" in a.first("add").dataset);
});

test("Both alternatives survive more typing and follow the draft to My day",()=>{
  const a = app();
  a.type("Call next Friday at 7");
  assert.deepEqual(a.all("switch").map(n=>n.text),["Use Fri, Dec 18","Use 7:00 AM"]);
  a.first("switch").onclick();
  a.all("switch")[1].onclick();
  a.type("Call next Friday at 7 #work");
  a.view.show("learn");
  assert.ok(a.view.busy());
  a.view.show("today");
  assert.equal(a.desk.open,true);
  assert.equal(a.desk.children[0],a.form);
  assert.match(a.first("summary").text,/Fri, Dec 18 · 7:00 AM · #work/);
  a.submit();
  assert.equal(a.rows()[0].day,"2026-12-18");
  assert.equal(a.rows()[0].time,"07:00");
  assert.ok(!a.view.busy());
});

test("A phrase can be title text and a second date then wins",()=>{
  const a = app();
  a.type("Plan tomorrow Friday noon");
  assert.match(a.first("choices").text,/second date/);
  a.first("match").onclick();
  a.type("🗒 Plan tomorrow Friday noon");
  assert.equal(a.first("summary").text,"🗒 Plan tomorrow Event · Fri, Dec 18 · 12:00 PM");
  a.first("reset").onclick();
  assert.equal(a.first("summary").text,"🗒 Plan Friday Event · Thu, Dec 17 · 12:00 PM");
  a.type("Run Thursday noon");
  a.all("match")[1].onclick();
  a.submit();
  assert.equal(a.rows()[0].title,"Run noon");
  assert.ok(!a.rows()[0].kind);
});

test("Task periods, sorted tags, event times and inclusive ends reach the agenda",()=>{
  const a = app();
  a.type("Study tomorrow morning #work @calls");
  assert.match(a.first("summary").text,/Task · Thu, Dec 17 · Morning · #calls #work/);
  a.submit();
  a.type("French lesson tomorrow 7pm");
  a.submit();
  a.type("Support Friday 10pm-2am #work");
  a.submit();
  const [task,event,shift] = a.rows();
  assert.equal(task.period,"morning");
  assert.deepEqual([...task.tags],["calls","work"]);
  assert.ok(!task.kind);
  assert.equal(event.title,"French lesson");
  assert.equal(event.kind,"event");
  assert.equal(event.time,"19:00");
  assert.equal(event.day,"2026-12-17");
  assert.equal(shift.end,"2026-12-19");
  assert.equal(shift.endTime,"02:00");
  assert.equal(shift.time,"22:00");
  assert.equal(a.changes,3);
  assert.equal(a.input.value,"");
  assert.ok(a.input.focused);
  assert.equal(a.first("status")["aria-live"],"polite");
  assert.match(a.first("status").text,/Added “Support”/);
  assert.ok(Object.keys(a.data).every(id=>/^p-[a-f0-9]{24}$/.test(id)));
});

test("Enter refuses missing and oversized titles, then respects a new Eastern day",()=>{
  const a = app();
  for (const text of ["","   ","tomorrow at 7","a".repeat(181),"a".repeat(181)+" tomorrow 3pm"]) {
    a.type(text);
    a.submit();
    assert.match(a.first("error").text,text.length>180 ? /^Shorten the title to 180 characters\.$/ : /title/);
    assert.equal(a.input.value,text);
    assert.equal(a.rows().length,0);
  }
  a.type("Run tomorrow");
  a.day = "2026-12-17";
  a.submit();
  assert.equal(a.rows()[0].day,"2026-12-18");
});

test("Refused writes and local storage errors keep a retryable draft",()=>{
  const a = app(), set = a.state.set;
  a.type("run Thursday noon");
  a.state.set = ()=>undefined;
  a.submit();
  assert.match(a.first("error").text,/Use here/);
  assert.equal(a.input.value,"run Thursday noon");
  a.state.set = set;
  a.state.isSaved = ()=>false;
  a.submit();
  assert.match(a.first("error").text,/Free space/);
  assert.equal(a.rows().length,0);
  assert.equal(a.input.value,"run Thursday noon");
  assert.equal(a.changes,0);
  a.state.isSaved = ()=>true;
  a.submit();
  assert.equal(a.rows()[0].time,"12:00");
});

test("Undo removes just the saved row and refuses to erase a later edit",()=>{
  const a = app();
  a.type("Read");
  a.submit();
  a.type("Walk");
  a.submit();
  a.type("Next draft");
  assert.ok("quickWrite" in a.first("undo").dataset);
  a.first("undo").onclick();
  assert.equal(a.rows()[1].removed,true);
  assert.equal(a.input.value,"Next draft");
  a.submit();
  const id = Object.keys(a.data)[2];
  a.data = a.state.agenda.edit(a.data,id,{title:"Changed"},a.data[id].t,Date.now());
  a.first("undo").onclick();
  assert.match(a.first("error").text,/changed/);
  assert.equal(a.data[id].title,"Changed");
  assert.equal(a.rows()[0].title,"Read");
});

test("Edit details gets the chosen date, time and tags without saving first",()=>{
  const a = app();
  a.type("Visit Friday midnight #family");
  a.first("switch").onclick();
  a.first("edit").onclick();
  assert.equal(a.draft.time,"00:00");
  assert.equal(a.draft.day,"2026-12-18");
  assert.deepEqual([...a.draft.tags],["family"]);
  assert.equal(a.rows().length,0);
  assert.ok(a.input.value);
  a.added({...a.draft,title:"Edited visit"});
  assert.equal(a.input.value,"");
  assert.match(a.first("status").text,/Edited visit/);
});

test("Q opens quick entry from the desk but never intercepts typing or Finder",()=>{
  const a = app();
  a.view.show("today");
  let intercepted = 0;
  const event = {key:"q",target:{closest:()=>false},preventDefault:()=>intercepted++};
  a.document.keydown({...event,key:"k",metaKey:true});
  a.document.keydown({...event,target:{closest:()=>true}});
  a.document.keydown({...event,isComposing:true});
  assert.equal(intercepted,0);
  a.document.keydown(event);
  assert.equal(intercepted,1);
  assert.ok(a.desk.open && a.input.focused);
});

test("A fraction becomes a date by its own span, with the real parser",()=>{
  const a = app();
  // Two identical fractions: only the chosen one moves.
  a.type("add 1/2 cup and 1/2 tsp");
  assert.deepEqual(a.all("switch").map(n=>n.text),["Use Sat, Jan 2, 2027","Use Sat, Jan 2, 2027"]);
  a.all("switch")[1].onclick();
  assert.equal(a.summary(),"add 1/2 cup and tsp Task · Sat, Jan 2, 2027");
  assert.deepEqual(a.all("switch").map(n=>n.text),["Use Sat, Jan 2, 2027","Keep in title"]);
  a.all("switch")[1].onclick();
  assert.equal(a.summary(),"add 1/2 cup and 1/2 tsp Task · Wed, Dec 16");
  // A fraction inside a longer number is never touched.
  a.type("page 11/2 add 1/2 cup");
  assert.deepEqual(a.all("switch").map(n=>n.text),["Use Tue, Nov 2, 2027","Use Sat, Jan 2, 2027"]);
  a.all("switch")[1].onclick();
  assert.equal(a.summary(),"page 11/2 add cup Task · Sat, Jan 2, 2027");
  // Brackets go with it.
  a.type("add (1/2) cup");
  a.first("switch").onclick();
  assert.equal(a.summary(),"add cup Task · Sat, Jan 2, 2027");
  // The chosen date wins; the other range returns to the title, unshifted.
  a.type("trip 1/2 Fri-Sun");
  assert.match(a.summary(),/Fri, Dec 18 – Sun, Dec 20/);
  a.first("switch").onclick();
  assert.equal(a.summary(),"trip Fri-Sun Task · Sat, Jan 2, 2027");
  assert.match(a.first("choices").text,/second date/);
  a.submit();
  assert.deepEqual([a.rows()[0].title,a.rows()[0].day,a.rows()[0].end || ""],["trip Fri-Sun","2027-01-02",""]);
  // Editing the chosen pair away drops the choice.
  a.type("add 1/2 cup");
  a.first("switch").onclick();
  a.type("add 1/3 cup");
  assert.equal(a.summary(),"add 1/3 cup Task · Wed, Dec 16");
  a.type("add 1/2 cup");
  assert.equal(a.summary(),"add 1/2 cup Task · Wed, Dec 16");
});

test("Keep in title leaves neighbours parsed as if the word were still there",()=>{
  const a = app();
  a.type("tomorrow 1/2 cup");
  assert.equal(a.summary(),"1/2 cup Task · Thu, Dec 17");
  a.first("match").onclick();
  assert.equal(a.summary(),"tomorrow 1/2 cup Task · Wed, Dec 16");
  assert.match(a.first("choices").text,/“1\/2” stays in the title/);
  a.type("Tomorrow Sat");
  a.first("match").onclick();
  assert.equal(a.summary(),"Tomorrow Task · Sat, Dec 19");
  a.first("reset").onclick();
  assert.equal(a.summary(),"Sat Task · Thu, Dec 17");
  a.type("fix constructor bug tomorrow 3pm #constructor");
  assert.equal(a.summary(),"fix constructor bug Event · Thu, Dec 17 · 3:00 PM · #constructor");
});

test("Composing or a held Enter never submits or flashes an error",()=>{
  const a = app();
  let prevented = 0;
  const enter = extra=>a.input.onkeydown({key:"Enter",preventDefault:()=>prevented++,...extra});
  a.type("Run tomorrow");
  a.input.oncompositionstart();
  enter({});
  a.submit();
  assert.equal(a.rows().length,0);
  assert.equal(a.first("error").text,"");
  a.input.oncompositionend();
  enter({isComposing:true});
  assert.equal(prevented,2);
  a.submit();
  assert.equal(a.rows().length,1);
  enter({repeat:true});
  assert.equal(prevented,3);
  enter({});
  assert.equal(prevented,3);
  assert.match(a.first("status").text,/Added “Run”/);
  assert.equal(a.first("error").text,"");
});

test("Q is blocked by any open dialog except a collapsed Finder frame",()=>{
  const a = app();
  a.view.show("today");
  let intercepted = 0;
  const event = {key:"q",target:{closest:()=>false},preventDefault:()=>intercepted++};
  const dialog = new Element("dialog"), frame = new Element("dialog");
  frame.className = "xw-frame";
  a.overlays.push(dialog,frame);
  frame.open = true;
  a.document.keydown(event);
  assert.equal(intercepted,1);
  frame.className = "xw-frame is-expanded";
  a.document.keydown(event);
  assert.equal(intercepted,1);
  frame.className = "xw-frame";
  dialog.open = true;
  a.document.keydown(event);
  assert.equal(intercepted,1);
  dialog.open = false;
  a.document.keydown({...event,repeat:true});
  assert.equal(intercepted,1);
  a.document.keydown(event);
  assert.equal(intercepted,2);
});

test("Workspace exposes empty quick entry immediately and shares its draft with Focus",()=>{
  const a = app();
  a.document.documentElement = {hasAttribute:key=>key==="data-workspace"};
  a.view.show("today");
  assert.equal(a.desk.open,true);
  assert.equal(a.input.placeholder,"Add a task or event…");
  a.type("Lunch today noon");
  a.view.show("focus");
  assert.equal(a.input.value,"Lunch today noon");
  a.view.show("today");
  a.submit();
  assert.equal(a.rows().length,1);
  assert.equal(a.rows()[0].kind,"event");
  assert.equal(a.rows()[0].time,"12:00");
});

test("A repeat previews its rule and saves as rec on the row's own series",()=>{
  const a = app(), model = a.state.agenda;
  a.type("Gym every mon, wed #fit");
  assert.equal(a.summary(),"Gym Task · Wed, Dec 16 · Every Mon, Wed · #fit");
  assert.deepEqual(a.all("match").map(n=>n.text),["every mon, wed","#fit"]);
  a.submit();
  const [id] = Object.keys(a.data), row = a.data[id];
  assert.equal(row.title,"Gym");
  assert.ok(!("repeat" in row) && !("someday" in row) && !("matches" in row) && !("ambiguous" in row));
  assert.equal(JSON.stringify(row.rec),JSON.stringify(model.rule({unit:"week",every:1,days:[1,3]},"2026-12-16",id)));
  assert.equal(row.rec.s,model.seriesOf(id));
  assert.equal(row.rec.n,0);
  assert.equal(row.rec.at,"2026-12-16");
  assert.match(a.first("status").text,/Added “Gym” · Task · Wed, Dec 16 · Every Mon, Wed · #fit/);
  // Completing it creates the next occurrence under the id derived from this series.
  a.data = model.edit(a.data,id,{done:"2026-12-16",star:false},row.t,Date.now());
  const next = a.data[model.occId(model.seriesOf(id),1)];
  assert.equal(next.day,"2026-12-21");
  assert.equal(next.title,"Gym");
});

test("Repeat forms, the first date and until reach the preview and the rule",()=>{
  const a = app();
  a.type("Gym every mon");
  assert.equal(a.summary(),"Gym Task · Mon, Dec 21 · Every Mon");
  assert.deepEqual(a.notes(),["“every mon” First on Mon, Dec 21."]);
  assert.equal(a.all("switch").length,0);
  a.type("Water plants every! 3 days until Jan 31");
  assert.equal(a.summary(),"Water plants Task · Wed, Dec 16 · Every 3 days after completion until Jan 31, 2027");
  assert.deepEqual(a.notes(),["“until Jan 31” Repeat end: using the next year with this date."]);
  a.submit();
  const water = a.rows()[0];
  assert.deepEqual([water.rec.unit,water.rec.every,water.rec.after,water.rec.until],["day",3,true,"2027-01-31"]);
  a.type("Stretch every weekday");
  assert.match(a.summary(),/· Every weekday$/);
  a.type("Run every 2 weeks");
  assert.match(a.summary(),/· Every 2 weeks$/);
  a.type("Pay rent every month");
  assert.match(a.summary(),/· Every month$/);
  a.type("Run every morning at 7am");
  assert.equal(a.summary(),"Run Task · Wed, Dec 16 · 7:00 AM · Every day");
  assert.deepEqual(a.notes(),["“at 7am” Repeats and deadlines are for tasks, so this is a task starting at this time."]);
  a.submit();
  const run = a.rows()[1];
  assert.ok(!run.kind);
  assert.equal(run.time,"07:00");
  assert.equal(run.rec.unit,"day");
});

test("A deadline shows in the summary, saves as a field and never offers a switch",()=>{
  const a = app();
  a.type("Report Friday {Thursday}");
  assert.equal(a.summary(),"Report Task · Fri, Dec 18 · Deadline Thu, Dec 17");
  assert.deepEqual(a.notes(),["“{Thursday}” The deadline, Thu, Dec 17, comes before the planned day."]);
  assert.equal(a.all("switch").length,0);
  a.submit();
  assert.deepEqual([a.rows()[0].day,a.rows()[0].deadline],["2026-12-18","2026-12-17"]);
  assert.ok(!a.rows()[0].rec);
  a.type("Pay {yesterday}");
  assert.equal(a.summary(),"Pay Task · Wed, Dec 16 · Deadline Tue, Dec 15 (passed)");
  assert.deepEqual(a.notes(),["“{yesterday}” Deadline: this date has passed.",
    "“{yesterday}” The deadline, Tue, Dec 15, comes before the planned day."]);
  a.type("Pay {may 5}");
  assert.match(a.notes()[0],/^“\{may 5\}” Deadline: reading this as a date\.$/);
  a.type("Plain task");
  a.submit();
  assert.ok(!("deadline" in a.rows()[1]));
});

test("Switching the day rechecks the deadline and the repeat's end",()=>{
  const a = app();
  a.type("Plan Wednesday {Thursday}");
  assert.deepEqual(a.notes(),["“Wednesday” means Wed, Dec 16. Use Wed, Dec 23"]);
  a.first("switch").onclick();
  assert.equal(a.summary(),"Plan Task · Wed, Dec 23 · Deadline Thu, Dec 17");
  assert.match(a.notes()[1],/The deadline, Thu, Dec 17, comes before the planned day\./);
  a.type("Gym Wednesday every day until Dec 20");
  assert.match(a.summary(),/Every day until Dec 20$/);
  a.first("switch").onclick();
  assert.equal(a.summary(),"Gym Task · Wed, Dec 23 · Every day");
  assert.match(a.notes()[1],/The repeat would end before it starts, so it has no end date\./);
  a.submit();
  const row = a.rows()[0];
  assert.equal(row.day,"2026-12-23");
  assert.equal(row.rec.at,"2026-12-23");
  assert.ok(!row.rec.until);
});

test("Deadline and repeat notes never switch the day, even if one carried an alternative",()=>{
  const a = app(), parse = a.window.QuickEntry.parse;
  a.window.QuickEntry.parse = (text,opts)=>{
    const row = parse(text,opts);
    for (const n of row.ambiguous) if (n.field) n.alternative = "2027-03-03";
    return row;
  };
  a.type("Pay {may 5} every month until Jun 1");
  assert.equal(a.all("switch").length,0);
  assert.equal(a.rows().length,0);
  a.submit();
  assert.equal(a.rows()[0].day,"2026-12-16");
  assert.equal(a.rows()[0].deadline,"2027-05-05");
  assert.equal(a.rows()[0].rec.until,"2027-06-01");
});

test("Durations set the end time, past midnight included",()=>{
  const a = app();
  a.type("Call 3pm for 90 min");
  assert.equal(a.summary(),"Call Event · Wed, Dec 16 · 3:00 PM – 4:30 PM");
  assert.deepEqual(a.all("match").map(n=>n.text),["3pm","for 90 min"]);
  a.submit();
  a.type("Support 11pm for 2 hours");
  assert.equal(a.summary(),"Support Event · Wed, Dec 16 · 11:00 PM – Thu, Dec 17 · 1:00 AM");
  a.submit();
  a.type("Call 3pm-4pm for 1 hour");
  assert.equal(a.summary(),"Call for 1 hour Event · Wed, Dec 16 · 3:00 PM – 4:00 PM");
  assert.deepEqual(a.notes(),["“for 1 hour” Keeping the second time in the title."]);
  a.type("Study for 2 hours");
  assert.equal(a.summary(),"Study for 2 hours Task · Wed, Dec 16");
  const [call,late] = a.rows();
  assert.deepEqual([call.time,call.endTime,call.kind],["15:00","16:30","event"]);
  assert.deepEqual([late.end,late.time,late.endTime],["2026-12-17","23:00","01:00"]);
});

test("Someday reads as Someday, saves as the sentinel day and never as a field",()=>{
  const a = app(), model = a.state.agenda;
  a.type("Read Dune someday #books");
  assert.equal(a.summary(),"Read Dune Task · Someday · #books");
  assert.doesNotMatch(a.form.text,/9999/);
  a.submit();
  const row = a.rows()[0];
  assert.equal(row.day,model.SOMEDAY);
  assert.ok(model.isSomeday(row));
  assert.ok(!("someday" in row) && !row.rec && !row.time);
  assert.match(a.first("status").text,/Added “Read Dune” · Task · Someday · #books/);
  a.type("someday tomorrow");
  assert.equal(a.summary(),"someday Task · Thu, Dec 17");
  assert.deepEqual(a.notes(),["“someday” The date wins, so “someday” stays in the title."]);
});

test("PlannerUI labels are used when present and ignored when they fail",()=>{
  const a = app();
  a.window.PlannerUI = {dayLabel:()=>"Some day soon",repeatLabel:rule=>"Each "+rule.unit};
  a.type("Read someday");
  assert.equal(a.summary(),"Read Task · Some day soon");
  a.type("Run every day");
  assert.equal(a.summary(),"Run Task · Wed, Dec 16 · Each day");
  a.window.PlannerUI = {dayLabel(){ throw new Error("x"); },repeatLabel:()=>""};
  a.type("Read someday");
  assert.equal(a.summary(),"Read Task · Someday");
  a.type("Run every day");
  assert.equal(a.summary(),"Run Task · Wed, Dec 16 · Every day");
});

test("The other new notes have plain-English copy",()=>{
  const a = app();
  const cases = {
    "Report {Feb 30}":"“{Feb 30}” This deadline looks wrong. It stays in the title. Put one date in braces, like {Friday}.",
    "x {Fri} {Sat}":"“{Sat}” Only one deadline fits. Keeping the second in the title.",
    "every! mon":"“every! mon” This repeat isn’t recognised. It stays in the title. Try “every 2 weeks” or “every Mon, Thu”; “every!” only goes with days, weeks, months or years.",
    "Gym every day every week":"“every week” Only one repeat fits. Keeping the second in the title."
  };
  for (const [text,note] of Object.entries(cases)) {
    a.type(text);
    assert.deepEqual(a.notes(),[note],text);
    assert.doesNotMatch(a.notes()[0],/Check the schedule shown/);
  }
});

test("A repeat the model refuses keeps the draft and saves nothing",()=>{
  const a = app();
  a.state.agenda.rule = ()=>null;
  a.type("Gym every mon");
  a.submit();
  assert.match(a.first("error").text,/Check the repeat/);
  assert.equal(a.rows().length,0);
  assert.equal(a.input.value,"Gym every mon");
});

test("Undo removes a saved repeating, Someday or deadline task, and only while unchanged",()=>{
  const a = app(), model = a.state.agenda;
  for (const text of ["Gym every mon","Read Dune someday","Report {Friday}"]) {
    a.type(text);
    a.submit();
    const id = Object.keys(a.data).at(-1);
    a.first("undo").onclick();
    assert.equal(a.data[id].removed,true,text);
    assert.match(a.first("status").text,/Addition undone/);
  }
  assert.equal(a.rows().filter(r=>!r.removed).length,0);
  // Completed since it was added: the row changed, so Undo refuses and the next occurrence stays.
  a.type("Water plants every 3 days");
  a.submit();
  const id = Object.keys(a.data).at(-1);
  a.data = model.edit(a.data,id,{done:"2026-12-16",star:false},a.data[id].t,Date.now());
  a.first("undo").onclick();
  assert.match(a.first("error").text,/changed/);
  assert.equal(a.data[id].done,"2026-12-16");
  assert.ok(!a.data[model.occId(model.seriesOf(id),1)].removed);
});

test("Edit details forwards the deadline, repeat and Someday without the parser's notes",()=>{
  const a = app();
  a.type("Gym every mon {Jan 8}");
  a.first("edit").onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(a.draft)),{title:"Gym",day:"2026-12-21",end:"",time:"",endTime:"",kind:"",
    tags:[],period:"",deadline:"2027-01-08",repeat:{unit:"week",every:1,days:[1]},someday:false});
  a.type("Read Dune someday");
  a.first("edit").onclick();
  assert.equal(a.draft.someday,true);
  assert.equal(a.draft.day,"9999-12-31");
  assert.equal(a.draft.repeat,null);
  assert.equal(a.rows().length,0);
});

test("QuickAdd.focus mounts the form in Focus and focuses it",()=>{
  const a = app();
  a.type("Draft kept");
  a.view.show("today");
  assert.equal(a.desk.children[0],a.form);
  a.input.focused = false;
  assert.equal(a.view.focus(),true);
  assert.equal(a.focus.children[0],a.form);
  assert.ok(a.input.focused);
  assert.equal(a.input.value,"Draft kept");
  // No Focus host, or another account signed in: nothing to focus.
  const b = app({noFocus:true});
  assert.equal(b.view.focus(),false);
  const c = app();
  c.state.account = ()=>2;
  c.input.focused = false;
  assert.equal(c.view.focus(),false);
  assert.ok(!c.input.focused);
});

test("QuickAdd.focus is false before init or without the parser",()=>{
  const env = vm.createContext({document:{addEventListener(){},querySelector:()=>null},window:{},crypto});
  vm.runInContext(readFileSync(new URL("../quickadd.js",import.meta.url),"utf8"),env);
  assert.equal(env.window.QuickAdd.focus(),false);
  env.window.QuickAdd.init({state:{agenda:{},account:()=>1}});
  assert.equal(env.window.QuickAdd.focus(),false);
});

test("Regression: switching midnight to 12:00 AM keeps a parsed duration on the same day",()=>{
  const a = app();
  a.type("Pump every mon at midnight for 45 min");
  const sw = a.all("switch").find(b=>/12:00 AM/.test(b.text));
  assert.ok(sw,"offers Use 12:00 AM switch");
  sw.onclick();
  a.submit();
  const row = a.rows()[0];
  assert.equal(row.day,"2026-12-21");
  assert.equal(row.time,"00:00");
  assert.equal(row.endTime,"00:45");
  assert.ok(!row.end || row.end==="","45-minute task starting at 00:00 ends same day, not next day");
});
