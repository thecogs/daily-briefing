#!/usr/bin/env node
// Builds data/verses.json by copying verse text, word for word, out of the
// Douay-Rheims Bible (Challoner revision), Project Gutenberg ebook #8300.
// No verse text is typed by hand or generated: only data/verse-refs.txt is curated.
// Usage: node tools/build-verses.mjs /path/to/pg8300.txt
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = process.argv[2];
if (!src) { console.error("usage: node tools/build-verses.mjs /path/to/pg8300.txt"); process.exit(2); }

// Parse "Book Chapter N" headings and "C:V. text" verse paragraphs.
const bible = new Map(); // "Book C:V" -> text
let book = null, chapter = null, cur = null;
const flush = () => { if (cur) bible.set(cur.key, cur.lines.join(" ").replace(/\s+/g, " ").trim()); cur = null; };
for (const line of readFileSync(src, "utf8").replace(/\r/g, "").split("\n")) {
  const head = line.match(/^(.+) Chapter (\d+)$/);
  if (head) { flush(); book = head[1]; chapter = +head[2]; continue; }
  if (!line.trim()) { flush(); continue; }
  const v = line.match(/^(\d+):(\d+)\. (.*)$/);
  if (v && book && +v[1] === chapter) { flush(); cur = { key: `${book} ${v[1]}:${v[2]}`, lines: [v[3]] }; continue; }
  if (cur) cur.lines.push(line.trim());
}
flush();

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
