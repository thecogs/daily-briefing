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
