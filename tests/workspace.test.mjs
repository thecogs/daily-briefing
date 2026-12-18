// Exercise the real first-paint script, before any resize listener can correct it.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html",import.meta.url),"utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function boot(width, design, navigation, expectedRiviera = !design || design === "riviera") {
  const flags = new Set();
  const root = {
    dataset:{},
    toggleAttribute(name,on) { if (on) flags.add(name); else flags.delete(name); },
    setAttribute(name) { flags.add(name); }
  };
  const saved = {"daily-briefing-design":design,"daily-briefing-navigation":navigation};
  vm.runInNewContext(script,{
    document:{documentElement:root,querySelectorAll:()=>[]},
    localStorage:{getItem:key=>saved[key]??null},
    window:{matchMedia:()=>({matches:false})},
    matchMedia(query) { return {matches:width>=Number(query.match(/(\d+)rem/)[1])*16}; }
  });
  assert.equal(flags.has("data-riviera"),expectedRiviera);
  return [flags.has("data-workspace"),root.dataset.design,root.dataset.navigation];
}

test("Workspace starts with the tablet sidebar, including the narrow rail at 1024",()=>{
  assert.deepEqual(boot(1023,"workspace"),[true,"almanac","top"]);
  assert.deepEqual(boot(1024,"workspace"),[true,"almanac","side"]);
  assert.deepEqual(boot(1100,"workspace"),[true,"almanac","side"]);
});

test("Riviera defaults to top navigation and shares Workspace planner controls",()=>{
  assert.deepEqual(boot(390),[true,"almanac","top"]);
  assert.deepEqual(boot(1440),[true,"almanac","top"]);
  assert.deepEqual(boot(1440,"riviera","side"),[true,"almanac","side"]);
  assert.deepEqual(boot(1440,"unknown",null,true),[true,"almanac","top"]);
});

test("First paint respects the saved design and navigation overrides",()=>{
  assert.deepEqual(boot(1100,"almanac"),[false,"almanac","top"]);
  assert.deepEqual(boot(1280,"almanac"),[false,"almanac","side"]);
  assert.deepEqual(boot(1100,"desk"),[false,"desk","top"]);
  assert.deepEqual(boot(1280,"workspace","top"),[true,"almanac","top"]);
  assert.deepEqual(boot(1100,"almanac","side"),[false,"almanac","side"]);
});

// Shell wiring for the planner release (architecture spec section 13).
const scripts = Array.from(html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g),m=>m[0]);
const srcIndex = name => scripts.findIndex(tag=>tag.includes('src="'+name+'"'));

test("planner-ui.js and shutdown.js load deferred before focus.js; streak.js and the new styles load too",()=>{
  for (const name of ["planner-ui.js","shutdown.js","streak.js","focus.js"]) {
    assert.ok(srcIndex(name) !== -1, name);
    assert.match(scripts[srcIndex(name)], /\bdefer\b/, name + " is deferred");
  }
  assert.ok(srcIndex("planner-ui.js") < srcIndex("focus.js"));
  assert.ok(srcIndex("shutdown.js") < srcIndex("focus.js"));
  for (const css of ["planner.css","shutdown.css","history.css"]) assert.match(html, new RegExp('<link rel="stylesheet" href="' + css.replace(".","\\.") + '">'));
});

test("The streak dialog is fenced: data-streak-write, .sk-form and the flashing .sk-lease",()=>{
  const controls = html.match(/var WRITE_CONTROLS = \[([\s\S]*?)\]\.join/)[1];
  assert.match(controls, /"\[data-streak-write\]"/);
  const forms = html.match(/var WRITE_FORMS = "([^"]*)"/)[1].split(",").map(s=>s.trim());
  assert.ok(forms.includes(".sk-form") && forms.includes(".fc-editor"));
  assert.match(html, /\.fc-lease\.is-flash, \.sk-lease\.is-flash \{ animation: readonly-flash/);
  assert.match(html, /prefers-reduced-motion: reduce\) \{ \.fc-lease\.is-flash, \.sk-lease\.is-flash \{ animation: none;/);
  assert.match(html.match(/function readOnlyNotes\(\) \{([\s\S]*?)\n  \}/)[1], /querySelector\("\.sk-lease"\)/);
  // The Pause buttons only open the dialog, so they stay usable in a read-only tab.
  for (const id of ["streakPauseBtn","historyPauseBtn"]) {
    const tag = html.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>'))[0];
    assert.doesNotMatch(tag, /data-[a-z-]*write/);
  }
});

test("#focus/add routes to Focus, opens quick entry and leaves #focus behind",()=>{
  const fn = html.match(/function routeOf\(parts\) \{[\s\S]*?\n  \}/)[0];
  const callModule = (mod,name,args) => mod && typeof mod[name] === "function" ? mod[name](...(args||[])) : undefined;
  const routeOf = vm.runInNewContext("(" + fn + ")", {callModule, window:{Filters:{route:()=>"calls"}}});
  assert.deepEqual({...routeOf(["focus","add"])}, {view:"focus",tab:"focus",filter:"",add:true});
  assert.equal(routeOf(["focus","calls"]).add, undefined);
  assert.equal(routeOf(["focus","add","x"]).add, undefined);
  const open = html.match(/function openQuickAdd\(\) \{[\s\S]*?\n  \}/)[0];
  function run(QuickAdd, modulesLoaded) {
    const calls = [], ctx = {callModule, modulesLoaded, routedHash:"#focus/add",
      window:{QuickAdd, Focus:{prefill:d=>calls.push(["prefill",d])}},
      AppState:{agenda:{eastern:()=>"2026-12-18"}},
      history:{replaceState:(s,t,h)=>calls.push(["replace",h])}};
    vm.runInNewContext(open + "\nopenQuickAdd();", ctx);
    return {calls:JSON.parse(JSON.stringify(calls)), hash:ctx.routedHash};
  }
  assert.deepEqual(run({focus:()=>true}, true), {calls:[["replace","#focus"]], hash:"#focus"});
  assert.deepEqual(run(undefined, true), {calls:[["prefill",{day:"2026-12-18",period:"",tags:[]}],["replace","#focus"]], hash:"#focus"});
  // Before the modules load the address stays, so whenModules' route(true) opens it.
  assert.deepEqual(run(undefined, false), {calls:[], hash:"#focus/add"});
  assert.match(html, /if \(r\.add\) openQuickAdd\(\);/);
  assert.match(html, /modulesLoaded = true;\n    if \(currentView\) route\(true\);/);
});

test("Focus gets the journal hook; heal runs only in the writer tab; History gets journal and paused",()=>{
  assert.match(html, /journal: journalHook\n/);
  for (const name of ["day","read","canTick","save","onThisDay"]) assert.match(html, new RegExp("\\n    " + name + ": function \\("));
  const heal = html.match(/function healAgenda\(\) \{[\s\S]*?\n  \}/)[0];
  let sets = 0, refreshed = 0;
  const ctx = (writer) => ({healing:false, console,
    callModule:()=>{ refreshed++; },
    window:{AppState:{}, Writer:{}, Focus:{}, DispatchDesk:{}},
    Writer:{isWriter:()=>writer},
    AppState:{canWrite:()=>writer, get:()=>({}), set:()=>{ sets++; return {}; }, agenda:{heal:()=>({"p-1":{}})}}});
  for (const writer of [false, true]) {
    const c = ctx(writer);
    c.window.AppState = c.AppState; c.window.Writer = c.Writer;
    vm.runInNewContext(heal + "\nhealAgenda();", c);
  }
  assert.equal(sets, 1);
  assert.equal(refreshed, 2);
  assert.match(html, /journal: function \(k\) \{ return window\.AppState && AppState\.journal && store\[k\] \? AppState\.journal\.clean\(store\[k\]\._journal\) : null; \}/);
  assert.match(html, /paused: function \(k\) \{ return pausedOn\(cleanStreak, k\); \}/);
});
