#!/usr/bin/env node
// Builds data/verses.json by copying verse text, word for word, out of the
// Douay-Rheims Bible (Challoner revision) in data/bible/, which tools/build-bible.mjs
// copies from Project Gutenberg ebook #1581.
// No verse text is typed by hand or generated: only data/verse-refs.txt is curated.
// Usage: node tools/build-verses.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Read the Bible from data/bible/ (built by tools/build-bible.mjs from ebook 1581).
const bible = new Map(); // "Book C:V" -> text
const index = JSON.parse(readFileSync(join(root, "data", "bible", "index.json"), "utf8"));
for (const b of index.books) {
  const book = JSON.parse(readFileSync(join(root, "data", "bible", `${b.id}.json`), "utf8"));
  for (const ch of book.chapters) ch.verses.forEach((t, i) => { if (t) bible.set(`${b.name} ${ch.n}:${i + 1}`, t); });
}

// Psalms 10 to 112 and 116 to 145 in the Vulgate count are one behind the Hebrew count.
const modernPsalm = (n) => ((n >= 10 && n <= 112) || (n >= 116 && n <= 145)) ? n + 1 : null;

const out = [];
let missing = 0;
for (const raw of readFileSync(join(root, "data", "verse-refs.txt"), "utf8").split("\n")) {
  const ref = raw.trim();
  if (!ref || ref.startsWith("#")) continue;
  const m = ref.match(/^(.+) (\d+):(\d+)(?:-(\d+))?$/);
  if (!m) { console.error(`bad reference: ${ref}`); missing++; continue; }
  const [, b, c, a, z] = m;
  const parts = [];
  for (let n = +a; n <= +(z || a); n++) {
    const t = bible.get(`${b} ${c}:${n}`);
    if (!t) { console.error(`not found: ${b} ${c}:${n}`); missing++; } else parts.push(t);
  }
  if (!parts.length) continue;
  let label = ref;
  if (b === "Psalms") {
    const range = `${a}${z ? "-" + z : ""}`;
    const mod = modernPsalm(+c);
    label = `Psalm ${c}:${range}` + (mod ? ` (Psalm ${mod} in most modern Bibles)` : "");
  }
  out.push({ ref: label, text: parts.join(" ") });
}
if (missing) { console.error(`${missing} problem(s); nothing written`); process.exit(1); }
writeFileSync(join(root, "data", "verses.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`wrote ${out.length} passages from ${bible.size} verses parsed`);
