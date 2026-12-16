import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=file=>readFileSync(new URL("../"+file,import.meta.url),"utf8");
const js=source("learn.js"), css=source("learn.css"), svg=source("fuji.svg");
const rules=selector=>[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([,sel])=>sel.split(",").some(s=>s.trim()===selector)).map(([,,body])=>body);

test("The Fuji banner is decorative and rendered only on the Learn home",()=>{
  const banner=js.match(/const BANNER = ([\s\S]*?);\n/);
  assert.ok(banner,"BANNER constant");
  assert.match(banner[1],/class="ln-banner" aria-hidden="true"/);
  assert.match(banner[1],/class="ln-seal"/);
  assert.doesNotMatch(banner[1],/<img|alt=|<a |<button/,"no image, link or control inside the decoration");
  const uses=[...js.matchAll(/\bBANNER\b/g)].length;
  assert.equal(uses,2,"declared once and used once");
  const home=js.slice(js.indexOf("function homeHTML()"),js.indexOf("function linkMarketLesson()"));
  assert.match(home,/'<div class="ln-page ln-library">' \+ BANNER \+ '<header class="cb-heading">/);
});

test("Only the workspace style shows the banner, so a style switch needs no re-render",()=>{
  assert.ok(rules(".ln-banner").some(b=>/display:\s*none/.test(b)),"hidden by default");
  for (const [,sel,body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/\.ln-banner\b/.test(sel) && /display:\s*block/.test(body)) assert.match(sel,/:root\[data-workspace\]/,sel.trim());
    if (/\.ln-(banner|seal)\b|\.cb-heading/.test(sel) && sel.includes("data-workspace")) assert.doesNotMatch(sel,/\[data-workspace=/,"any workspace value");
  }
  const editorial=rules(":root[data-workspace] #pageRoot .ln-library .page-title");
  assert.equal(editorial.length,1,"editorial title is scoped to the workspace Learn home");
});

test("Light uses fuji.svg and dark uses its #night view",()=>{
  assert.ok(rules(":root[data-workspace] .ln-banner").some(b=>/url\("fuji\.svg"\)/.test(b)));
  assert.ok(rules(':root[data-workspace][data-appearance="dark"] .ln-banner').some(b=>/url\("fuji\.svg#night"\)/.test(b)));
  assert.match(svg,/<svg[^>]*\bid="night"/);
  assert.match(svg,/svg:target\s*\{/);
});
