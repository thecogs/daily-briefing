#!/usr/bin/env node
// Builds data/poems.json: the poems shown when the live PoetryDB fetch fails.
// The text is copied from poetrydb.org exactly as served; nothing is typed by hand or generated.
// Usage: node tools/build-poems.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WANT = [
  ["William Blake", "The Tyger"],
  ["Percy Bysshe Shelley", "Ozymandias"],
  ["Christina Rossetti", "Remember"],
  ["John Keats", "When I have Fears that I may cease to be"],
  ["Walt Whitman", "A Noiseless Patient Spider"],
  ["Emily Dickinson", "Hope is the thing with feathers"],
  ["Christina Rossetti", "Up-Hill"],
];
const out = [];
for (const [author, title] of WANT) {
  const r = await fetch(`https://poetrydb.org/author,title/${encodeURIComponent(author)};${encodeURIComponent(title)}`);
  const j = await r.json();
  const p = Array.isArray(j) ? j.find((x) => x.author === author) : null;
  if (!p || !p.lines || !p.lines.length) { console.error(`not found: ${author}, ${title}`); continue; }
  out.push({ title: p.title, author: p.author, body: p.lines.join("\n") });
  console.log(`ok ${p.author}: ${p.title} (${p.lines.length} lines)`);
}
if (out.length < 3) { console.error("too few poems; nothing written"); process.exit(1); }
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "data", "poems.json"), JSON.stringify(out, null, 1) + "\n");
