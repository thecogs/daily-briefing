#!/usr/bin/env node
// Checks data/bible/ against its sources. Nothing here writes to the repo.
// Usage: node tools/check-bible.mjs /path/to/dr-1581.txt /path/to/pg8300.txt [report.txt]
//   report.txt (default: <tmpdir>/bible-crosscheck-8300.txt) gets every verse that differs from
//   ebook 8300; it must be outside the repo.
// 1. Structure: 73 books in order, ids, chapter counts against the standard Douay-Rheims counts.
// 2. Per-book verse totals, and flags for empty, very long or very short verses and for text that
//    looks like a verse label, bracket, Gutenberg boilerplate or a Challoner note.
// 3. Every verse, title, heading and prologue is found, in order, in the text of ebook 1581.
// 4. A separately written line-based parser re-reads ebook 1581 and must give the same verses
//    (apart from the documented layout decisions in tools/build-bible.mjs).
// 5. The same parser reads ebook 8300 (a second transcription); every verse is compared.
// 6. Every Douay-Rheims quotation in courses/scripture-study.json and every passage in
//    data/verses.json is rebuilt from the book files; any difference fails the check.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "data", "bible");
const [src1581, src8300, reportArg] = process.argv.slice(2);
if (!src1581 || !src8300) { console.error("usage: node tools/check-bible.mjs /path/to/dr-1581.txt /path/to/pg8300.txt [report.txt]"); process.exit(2); }
const reportPath = resolve(reportArg || join(tmpdir(), "bible-crosscheck-8300.txt"));
if (reportPath.startsWith(resolve(root) + "/")) { console.error("the report must be written outside the repo"); process.exit(2); }

const failures = [];
const fail = (m) => failures.push(m);
const section = (t) => console.log(`\n== ${t}`);

// Standard Douay-Rheims chapter counts, in canonical order (1,334 chapters).
const STANDARD = [
  ["Genesis", 50], ["Exodus", 40], ["Leviticus", 27], ["Numbers", 36], ["Deuteronomy", 34], ["Josue", 24], ["Judges", 21],
  ["Ruth", 4], ["1 Kings", 31], ["2 Kings", 24], ["3 Kings", 22], ["4 Kings", 25], ["1 Paralipomenon", 29],
  ["2 Paralipomenon", 36], ["1 Esdras", 10], ["2 Esdras", 13], ["Tobias", 14], ["Judith", 16], ["Esther", 16], ["Job", 42],
  ["Psalms", 150], ["Proverbs", 31], ["Ecclesiastes", 12], ["Canticle of Canticles", 8], ["Wisdom", 19],
  ["Ecclesiasticus", 51], ["Isaias", 66], ["Jeremias", 52], ["Lamentations", 5], ["Baruch", 6], ["Ezechiel", 48],
  ["Daniel", 14], ["Osee", 14], ["Joel", 3], ["Amos", 9], ["Abdias", 1], ["Jonas", 4], ["Micheas", 7], ["Nahum", 3],
  ["Habacuc", 3], ["Sophonias", 3], ["Aggeus", 2], ["Zacharias", 14], ["Malachias", 4], ["1 Machabees", 16],
  ["2 Machabees", 15], ["Matthew", 28], ["Mark", 16], ["Luke", 24], ["John", 21], ["Acts", 28], ["Romans", 16],
  ["1 Corinthians", 16], ["2 Corinthians", 13], ["Galatians", 6], ["Ephesians", 6], ["Philippians", 4], ["Colossians", 4],
  ["1 Thessalonians", 5], ["2 Thessalonians", 3], ["1 Timothy", 6], ["2 Timothy", 4], ["Titus", 3], ["Philemon", 1],
  ["Hebrews", 13], ["James", 5], ["1 Peter", 5], ["2 Peter", 3], ["1 John", 5], ["2 John", 1], ["3 John", 1], ["Jude", 1],
  ["Apocalypse", 22],
];
const BOOK_NAMES_LIST = STANDARD.map(([n]) => n);
// Verse numbers the source itself does not print (documented in data/bible/README.md).
const EXPECTED_EMPTY = new Set([...Array(9)].map((_, i) => `Psalms 115:${i + 1}`).concat([...Array(11)].map((_, i) => `Psalms 147:${i + 1}`)));

// ---------------- 1. structure ----------------
section("Structure");
const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
const books = new Map(); // name -> book json
if (index.books.length !== 73) fail(`index.json lists ${index.books.length} books, not 73`);
let totalCh = 0;
index.books.forEach((b, i) => {
  const [name, count] = STANDARD[i] || [];
  if (b.name !== name) fail(`book ${i + 1} is "${b.name}", expected "${name}"`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(b.id)) fail(`${b.name}: id "${b.id}" is not kebab-case`);
  if (b.testament !== (i < 46 ? "old" : "new")) fail(`${b.name}: testament ${b.testament}`);
  for (const k of ["id", "name", "short", "testament", "group", "chapters", "modern"]) if (!(k in b)) fail(`${b.name}: index entry lacks ${k}`);
  if (b.chapters !== count) fail(`${b.name}: ${b.chapters} chapters in index, standard is ${count}`);
  const f = join(dir, `${b.id}.json`);
  if (!existsSync(f)) { fail(`${b.id}.json missing`); return; }
  const j = JSON.parse(readFileSync(f, "utf8"));
  if (j.id !== b.id || j.name !== b.name) fail(`${b.id}.json: id/name mismatch`);
  if (j.chapters.length !== b.chapters) fail(`${b.name}: file has ${j.chapters.length} chapters, index says ${b.chapters}`);
  j.chapters.forEach((c, k) => { if (c.n !== k + 1) fail(`${b.name}: chapter at position ${k + 1} has n=${c.n}`); });
  totalCh += j.chapters.length;
  books.set(b.name, j);
});
const extraFiles = readdirSync(dir).filter((f) => f !== "index.json" && f !== "README.md" && !index.books.some((b) => `${b.id}.json` === f));
if (extraFiles.length) fail(`unexpected files in data/bible: ${extraFiles.join(", ")}`);
console.log(`books: ${index.books.length}; chapters: ${totalCh} (standard Douay-Rheims total: ${STANDARD.reduce((s, [, n]) => s + n, 0)})`);

// ---------------- 2. totals and flags ----------------
section("Verses per book");
let totalVerses = 0;
const rows = [];
const flags = { emptyChapter: [], empty: [], long: [], short: [], label: [], bracket: [], gutenberg: [], note: [], digit: [] };
const NOTE_SIGNS = [/\.\.\./, /\bVer\.\s*\d/i, /\bver\.\s/, /\bIbid\b/, /\bChalloner\b/, /\bannotation/i, /\bSt\.\s[A-Z]/, /\bi\.\s?e\./, /\bviz\./i, /\bchap\.\s*\d/i, /\bSee\s+(the\s+)?(annotation|note|above|below|chap)/i];
const headingDigits = [];
function scan(where, s, isVerse, isHeading) {
  if (/\d+\s*:\s*\d+/.test(s)) flags.label.push(where);
  if (/[[\]]/.test(s)) flags.bracket.push(where);
  if (/gutenberg/i.test(s)) flags.gutenberg.push(where);
  if (NOTE_SIGNS.some((r) => r.test(s))) flags.note.push(`${where}: ${s.slice(0, 140)}`);
  if (/\d/.test(s)) (isHeading ? headingDigits : flags.digit).push(`${where}: ${s.slice(0, 100)}`);
  if (isVerse) {
    if (s === "") { if (!EXPECTED_EMPTY.has(where)) flags.empty.push(where); }
    else if (s.length < 3) flags.short.push(`${where}: "${s}"`);
    if (s.length > 1200) flags.long.push(`${where} (${s.length} chars)`);
  }
}
for (const [name, b] of books) {
  let n = 0;
  if (b.prologue !== null) scan(`${name} prologue`, b.prologue, false);
  for (const c of b.chapters) {
    if (!c.verses.length || c.verses.every((v) => v === "")) flags.emptyChapter.push(`${name} ${c.n}`);
    if (c.title !== null) scan(`${name} ${c.n} title`, c.title, false);
    for (const [k, h] of Object.entries(c.headings || {})) scan(`${name} ${c.n} heading before ${k}`, h, false, true);
    c.verses.forEach((v, i) => { scan(`${name} ${c.n}:${i + 1}`, v, true); if (v !== "") n++; });
  }
  totalVerses += n;
  rows.push(`${name.padEnd(22)} ${String(b.chapters.length).padStart(3)} ch ${String(n).padStart(6)} verses`);
}
console.log(rows.join("\n"));
console.log(`TOTAL: ${totalCh} chapters, ${totalVerses} verses (plus ${EXPECTED_EMPTY.size} verse numbers the source does not print: Psalms 115:1-9 and 147:1-11)`);

section("Flags");
const showFlag = (label, arr, hard) => {
  console.log(`${label}: ${arr.length}`);
  arr.slice(0, 40).forEach((x) => console.log("   " + x));
  if (arr.length > 40) console.log(`   ... and ${arr.length - 40} more`);
  if (hard && arr.length) fail(`${label}: ${arr.length}`);
};
showFlag("chapters with no verses", flags.emptyChapter, true);
showFlag("unexpected empty verses", flags.empty, true);
showFlag("verses over 1,200 characters", flags.long, true);
showFlag("verses under 3 characters", flags.short, true);
showFlag("digits-and-colon patterns", flags.label, true);
showFlag("square brackets", flags.bracket, true);
showFlag("\"Gutenberg\"", flags.gutenberg, true);
showFlag("any digit at all in verses, titles or prologues", flags.digit, true);
showFlag("digits in headings (editorial, allowed)", headingDigits, false);
showFlag("possible Challoner-note wording (review by eye)", flags.note, false);

// ---------------- 3. every string is copied, in order, from ebook 1581 ----------------
section("Copied from ebook 1581");
const raw1581 = readFileSync(src1581, "utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
const body1581 = raw1581.slice(raw1581.indexOf("\nGenesis Chapter 1\n") - 2000, raw1581.indexOf("\nAPPENDICES\n"));
// strip verse labels and the bracketed cross-references the build removes, then collapse whitespace
const XREF = /\s*\[[1-4]\s+Kings\s+\d+\.(\d+)?\]/g;
const flat1581 = body1581.replace(/^\d+a?:\d+\.\s*/gm, "").replace(XREF, "").replace(/\s+/g, " ");
{
  let pos = 0, found = 0;
  const seek = (where, s) => {
    if (s === "") return;
    const i = flat1581.indexOf(s, pos);
    if (i < 0) { fail(`not found in ebook 1581 (in order): ${where}: ${s.slice(0, 100)}`); return; }
    pos = i + s.length; found++;
  };
  for (const [name, b] of books) {
    if (b.prologue !== null) seek(`${name} prologue`, b.prologue);
    for (const c of b.chapters) {
      if (c.title !== null) seek(`${name} ${c.n} title`, c.title);
      c.verses.forEach((v, i) => { const h = c.headings?.[i + 1]; if (h) seek(`${name} ${c.n} heading`, h); seek(`${name} ${c.n}:${i + 1}`, v); });
    }
  }
  console.log(`strings found verbatim and in order in ebook 1581: ${found}`);
}
{ // Challoner's notes open with a lemma quoted from the verses above them ("A firmament.... By this
  // name..."). A dropped "..." paragraph whose lemma is not in its chapter's verses is listed for review,
  // so that no paragraph of Scripture can be lost as a "note" without someone looking at it.
  const paras = body1581.split(/\n\s*\n/).map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean);
  const words = (s) => s.toLowerCase().replace(/’/g, "'").match(/[a-z']+/g) || [];
  let bk = null, verseWords = new Set(), dotted = 0; const review = [];
  for (const p of paras) {
    const h = p.match(/^(.+) Chapter (\d+)$/);
    if (h && BOOK_NAMES_LIST.includes(h[1])) { bk = `${h[1]} ${h[2]}`; verseWords = new Set(); continue; }
    const v = p.match(/^\d+a?:\d+\.\s*(.*)$/);
    if (v) { words(v[1]).forEach((w) => verseWords.add(w)); continue; }
    if (!bk || !p.includes("...")) continue;
    dotted++;
    const lemma = words(p.slice(0, p.indexOf("..."))).filter((w) => w !== "etc");
    if (!lemma.length || lemma.filter((w) => verseWords.has(w)).length / lemma.length < 0.6) review.push(`${bk}: ${p.slice(0, 110)}`);
  }
  console.log(`dropped note paragraphs ("..." lemma): ${dotted}; lemma not quoted from the chapter's verses (read: all are notes on titles, Latin or cross-references): ${review.length}`);
  review.forEach((r) => console.log("   " + r));
}

// ---------------- 4/5. independent line-based parser ----------------
const BOOK_NAMES = new Set(BOOK_NAMES_LIST);
function lineParse(file) {
  const L = readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r/g, "").split("\n");
  const res = new Map(); // "Book" -> [[verses of ch1], ...]
  const events = [];
  let bk = null, ch = 0, arr = null, cur = null, last = 0, offset = 0, blankBefore = true;
  const close = () => { if (cur) { arr[cur.n - 1] = cur.text.replace(/\s+/g, " ").trim(); cur = null; } };
  const openChapter = (b, n) => {
    close(); bk = b; ch = n; arr = [];
    if (!res.has(b)) res.set(b, []);
    res.get(b)[n - 1] = arr; last = 0; offset = 0;
  };
  const startVerse = (c, suffix, v, text, lineNo) => {
    close();
    if (c !== ch) {
      if (c === ch + 1 && v === 1 && !suffix) { events.push(`${bk} ${c}: chapter heading missing, chapter started from label at line ${lineNo}`); openChapter(bk, c); }
      else if (!suffix) { events.push(`${bk} ${ch}: foreign label ${c}:${v} at line ${lineNo}, ignored`); return; }
    }
    if (suffix && !offset) { offset = last; events.push(`${bk} ${ch}: labels ${c}${suffix}:n continue after verse ${last}`); }
    if (v === 1 && last > 1 && !suffix && !offset) { offset = last; events.push(`${bk} ${ch}: numbering restarts at 1 after verse ${last}; continued from ${last + 1}`); }
    let n = v + offset;
    if (n === last) { // repeated label: the earlier paragraph belongs to the verse before it
      events.push(`${bk} ${ch}: label ${v} repeated; the first is joined to verse ${last - 1}`);
      arr[last - 2] += " " + arr[last - 1]; arr[last - 1] = undefined;
    } else if (last && n !== last + 1) events.push(`${bk} ${ch}: verse ${n} follows ${last}`);
    cur = { n, text }; last = n;
  };
  for (let i = 0; i < L.length; i++) {
    const t = L[i].trim();
    if (t === "APPENDICES" || t.startsWith("*** END OF")) break;
    const h = t.match(/^(.+) Chapter (\d+)$/);
    if (h && BOOK_NAMES.has(h[1])) { openChapter(h[1], +h[2]); blankBefore = false; continue; }
    if (!bk) continue;
    if (t === "") { close(); blankBefore = true; continue; }
    // labels: "1:1. ", "19:18.They" (1581), "1:18: " and "12:20 " (8300)
    const m = blankBefore ? t.match(/^(\d+)(a?):(\d+)(?:[.:]\s*|\s+)(.*)$/) : null;
    blankBefore = false;
    if (m) { startVerse(+m[1], m[2], +m[3], m[4], i + 1); }
    else if (cur) {
      // a label in the middle of a line ("...host.  4:32. Strike them") starts the next verse
      const mid = t.match(/^(.*?\S)\s+(\d+):(\d+)\.\s+(.*)$/);
      if (mid && +mid[2] === ch && +mid[3] + offset === last + 1) {
        cur.text += " " + mid[1];
        events.push(`${bk} ${ch}: label ${mid[2]}:${mid[3]} found inside a line at ${i + 1}`);
        startVerse(+mid[2], "", +mid[3], mid[4], i + 1);
      } else cur.text += (/[A-Za-z]-$/.test(cur.text) ? "" : " ") + t;
    }
  }
  close();
  return { res, events };
}
const getV = (parsed, name, c, v) => parsed.res.get(name)?.[c - 1]?.[v - 1];

// 4. ebook 1581 re-read by the independent parser
section("Independent re-parse of ebook 1581");
const p1581 = lineParse(src1581);
p1581.events.forEach((e) => console.log("   event: " + e));
{
  let same = 0; const diffs = [];
  for (const [name, b] of books) for (const c of b.chapters) {
    const n2 = (p1581.res.get(name)?.[c.n - 1] || []).length;
    if (n2 !== c.verses.length) diffs.push(`${name} ${c.n}: ${c.verses.length} verses in output, ${n2} in re-parse`);
    c.verses.forEach((v, i) => {
      const w = getV(p1581, name, c.n, i + 1) ?? "";
      if (v === w) { same++; return; }
      const key = `${name} ${c.n}:${i + 1}`;
      // documented layout decisions: bracketed cross-references removed; Job 31:40 keeps the
      // unnumbered closing line printed under it
      if (w.replace(/\s*\[[^\]]*\]/g, "") === v) { console.log(`   expected: ${key} bracketed cross-reference removed`); same++; return; }
      if (key === "Job 31:40" && v.startsWith(w + " ")) { console.log(`   expected: ${key} closing line appended`); same++; return; }
      diffs.push(`${key}\n      output:   ${v}\n      re-parse: ${w}`);
    });
  }
  console.log(`verses identical to the re-parse: ${same}; differences: ${diffs.length}`);
  diffs.forEach((d) => console.log("   " + d));
  if (diffs.length) fail(`independent re-parse of 1581 differs in ${diffs.length} place(s)`);
}

// 5. ebook 8300
section("Cross-check against ebook 8300");
const p8300 = lineParse(src8300);
p8300.events.forEach((e) => console.log("   8300 event: " + e));
const norm = (s) => s.replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/—/g, "--").replace(/æ/g, "ae").replace(/Æ/g, "Ae")
  .replace(/([A-Za-z])- ([A-Za-z])/g, "$1-$2").replace(/\s+/g, " ").trim();
const toks = (s) => s.match(/[A-Za-z']+|\d+|[^\sA-Za-z'\d]/g) || [];
function tokenDiff(a, b) { // word-level edit script (LCS)
  const A = toks(a), B = toks(b), n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0, del = [], ins = [];
  const flush = () => { if (del.length || ins.length) out.push({ del: del.join(" "), ins: ins.join(" ") }); del = []; ins = []; };
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { flush(); i++; j++; }
    else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) ins.push(B[j++]);
    else del.push(A[i++]);
  }
  flush();
  return { ops: out, lenA: n, lenB: m };
}
const wordFreq = new Map();
for (const [, b] of books) for (const c of b.chapters) for (const v of c.verses) for (const w of v.match(/[A-Za-z]+/g) || []) wordFreq.set(w.toLowerCase(), (wordFreq.get(w.toLowerCase()) || 0) + 1);
{
  let identical = 0, punctOnly = 0, wordDiff = 0, missing = 0, compared = 0, layout = 0;
  const structural = [], reportLines = [], typo1581 = [], missingList = [], layoutList = [];
  const bare = (s) => norm(s).toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  for (const [name, b] of books) for (const c of b.chapters) {
    c.verses.forEach((v, i) => {
      if (v === "") return;
      compared++;
      const key = `${name} ${c.n}:${i + 1}`;
      let w = getV(p8300, name, c.n, i + 1);
      if (w === undefined || w === "") { missing++; missingList.push(key); reportLines.push(`${key}  [NOT IN 8300]\n  1581: ${v}`); return; }
      w = w.replace(XREF, ""); // 8300 prints the same bracketed cross-references; the build removes them
      if (norm(v) === norm(w)) { identical++; return; }
      // layout, not wording: a psalm title that 1581 prints on its own line and 8300 inside verse 1,
      // and the closing line of Job 31 that 1581 prints under verse 40
      // (8300 sometimes labels the title alone as verse 1 and prints the verse as an unnumbered paragraph)
      const asLayout = (i === 0 && c.title && [c.title + " " + v, c.title].some((x) => norm(x) === norm(w))) || (key === "Job 31:40" && norm(v).startsWith(norm(w) + " "));
      if (asLayout) { layout++; layoutList.push(key); reportLines.push(`${key}  [layout: same words, printed differently]\n  1581: ${i === 0 && c.title ? `(title) ${c.title} | ` : ""}${v}\n  8300: ${w}`); return; }
      if (bare(v) === bare(w)) { punctOnly++; reportLines.push(`${key}  [punctuation/case]\n  1581: ${v}\n  8300: ${w}`); return; }
      wordDiff++;
      const d = tokenDiff(norm(v), norm(w));
      const changed = d.ops.reduce((s, o) => s + Math.max(toks(o.del).length, toks(o.ins).length), 0);
      const isStructural = changed > Math.max(6, 0.3 * Math.max(d.lenA, d.lenB));
      const summary = d.ops.map((o) => `"${o.del}" -> "${o.ins}"`).join("; ");
      reportLines.push(`${key}  [${isStructural ? "STRUCTURAL" : "words"}] ${summary}\n  1581: ${v}\n  8300: ${w}`);
      if (isStructural) structural.push(`${key}: ${summary.slice(0, 300)}`);
      // a 1581 word that is rare in the whole Bible where 8300 has a common word: possible 1581 typo
      for (const o of d.ops) {
        const a = o.del.match(/^[A-Za-z]+$/) ? o.del.toLowerCase() : null, z = o.ins.match(/^[A-Za-z]+$/) ? o.ins.toLowerCase() : null;
        if (a && z && (wordFreq.get(a) || 0) <= 2 && (wordFreq.get(z) || 0) >= 3) typo1581.push(`${key}: 1581 "${o.del}" (x${wordFreq.get(a)}), 8300 "${o.ins}" (x${wordFreq.get(z)})`);
      }
    });
  }
  let extra = 0; const extraList = [];
  for (const [name, chs] of p8300.res) chs.forEach((arr, ci) => (arr || []).forEach((w, vi) => {
    if (w === undefined || w === "") return;
    const v = books.get(name)?.chapters[ci]?.verses[vi];
    if (v === undefined || v === "") { extra++; extraList.push(`${name} ${ci + 1}:${vi + 1}`); reportLines.push(`${name} ${ci + 1}:${vi + 1}  [ONLY IN 8300]\n  8300: ${w}`); }
  }));
  console.log(`verses compared: ${compared}`);
  console.log(`  identical (ignoring quote style, dashes, ligatures, spacing): ${identical}`);
  console.log(`  same words, different layout (title inside verse 1 in 8300; Job 31:40): ${layout} -> ${layoutList.join(", ")}`);
  console.log(`  differ only in punctuation or capitals: ${punctOnly}`);
  console.log(`  differ in words: ${wordDiff} (of which large enough to be structural: ${structural.length})`);
  console.log(`  missing in 8300: ${missing}${missing ? " -> " + missingList.join(", ") : ""}`);
  console.log(`  only in 8300: ${extra}${extra ? " -> " + extraList.join(", ") : ""}`);
  console.log(`structural candidates (each investigated; see data/bible/README.md):`);
  structural.forEach((s) => console.log("   " + s));
  console.log(`possible typos in 1581 (rare word where 8300 has a common one; not fixed): ${typo1581.length}`);
  typo1581.forEach((s) => console.log("   " + s));
  writeFileSync(reportPath, `Verses in data/bible (ebook 1581) that differ from ebook 8300\nQuote style, dashes, ligatures and spacing are ignored.\n` +
    `identical ${identical}; layout ${layout}; punctuation/case ${punctOnly}; words ${wordDiff}; missing in 8300 ${missing}; only in 8300 ${extra}\n\n` + reportLines.join("\n\n") + "\n");
  console.log(`full list written to ${reportPath}`);
}

// ---------------- 6. spot checks ----------------
section("Spot checks");
const byName = (n) => books.get(n === "Psalm" ? "Psalms" : n);
const maxV = (book, c) => book.chapters[c - 1].verses.length;
function segmentsFromRef(ref) { // "Deuteronomy 31:9-13, 24-26" | "Genesis 1:1-2:3" | "Psalm 22" | "Romans 8"
  const m = ref.match(/^(.+?) (\d.*)$/);
  const book = byName(m[1]);
  if (!book) throw new Error(`unknown book in ${ref}`);
  const segs = []; let lastCh = null;
  for (const part of m[2].split(/,\s*/)) {
    let mm; const seg = [];
    if ((mm = part.match(/^(\d+):(\d+)-(\d+):(\d+)$/))) {
      const [c1, v1, c2, v2] = mm.slice(1).map(Number);
      for (let c = c1; c <= c2; c++) for (let v = c === c1 ? v1 : 1; v <= (c === c2 ? v2 : maxV(book, c)); v++) seg.push([c, v]);
      lastCh = c2;
    } else if ((mm = part.match(/^(\d+):(\d+)(?:-(\d+))?$/))) { for (let v = +mm[2]; v <= +(mm[3] || mm[2]); v++) seg.push([+mm[1], v]); lastCh = +mm[1]; }
    else if ((mm = part.match(/^(\d+)-(\d+)$/)) && lastCh) { for (let v = +mm[1]; v <= +mm[2]; v++) seg.push([lastCh, v]); }
    else if ((mm = part.match(/^(\d+)$/))) { for (let v = 1; v <= maxV(book, +mm[1]); v++) seg.push([+mm[1], v]); lastCh = +mm[1]; }
    else throw new Error(`cannot read reference ${ref}`);
    segs.push(seg);
  }
  return { book, segs };
}
{ // courses/scripture-study.json: exact rebuild of every Douay-Rheims quote block
  const course = JSON.parse(readFileSync(join(root, "courses", "scripture-study.json"), "utf8"));
  let blocks = 0, ok = 0;
  for (const u of course.units) for (const l of u.lessons) for (const b of l.body) {
    if (b.type !== "quote" || !/\(Douay-Rheims/.test(b.cite || "")) continue;
    const ref = b.cite.replace(/ \(Douay-Rheims.*$/, "");
    blocks++;
    let rebuilt;
    if (ref === "Ecclesiasticus, the Prologue") rebuilt = books.get("Ecclesiasticus").prologue;
    else {
      const { book, segs } = segmentsFromRef(ref);
      rebuilt = segs.map((seg) => seg.map(([c, v], k) => {
        const ch = book.chapters[c - 1];
        const pre = [];
        if (k === 0 && v === 1 && ch.title) pre.push(ch.title);
        if (ch.headings?.[v]) pre.push(ch.headings[v]);
        return [...pre, ch.verses[v - 1]].join("\n");
      }).join("\n")).join("\n[...]\n");
    }
    if (rebuilt === b.text) ok++;
    else fail(`scripture-study ${l.id} "${b.cite}" is not reproducible from data/bible`);
  }
  console.log(`courses/scripture-study.json: ${blocks} Douay-Rheims quote blocks, ${ok} rebuilt exactly from data/bible`);
}
{ // data/verses.json: tools/build-verses.mjs copies it out of data/bible, so rebuilding it here the same way
  // (same references, same joining) must give exactly the same file. Every difference is a failure.
  const verses = JSON.parse(readFileSync(join(root, "data", "verses.json"), "utf8"));
  const text = new Map(); // "Book C:V" -> verse text, keyed the way build-verses.mjs keys it
  for (const b of index.books) {
    const book = JSON.parse(readFileSync(join(dir, `${b.id}.json`), "utf8"));
    for (const ch of book.chapters) ch.verses.forEach((t, i) => { if (t) text.set(`${b.name} ${ch.n}:${i + 1}`, t); });
  }
  const modernPsalm = (n) => ((n >= 10 && n <= 112) || (n >= 116 && n <= 145)) ? n + 1 : null;
  const refs = readFileSync(join(root, "data", "verse-refs.txt"), "utf8").split("\n").map((r) => r.trim()).filter((r) => r && !r.startsWith("#"));
  if (refs.length !== verses.length) fail(`data/verses.json has ${verses.length} passages but data/verse-refs.txt lists ${refs.length}; rebuild with node tools/build-verses.mjs`);
  let ok = 0;
  refs.forEach((ref, i) => {
    const m = ref.match(/^(.+) (\d+):(\d+)(?:-(\d+))?$/);
    if (!m) { fail(`data/verse-refs.txt: bad reference "${ref}"`); return; }
    const parts = [];
    for (let n = +m[3]; n <= +(m[4] || m[3]); n++) {
      const t = text.get(`${m[1]} ${m[2]}:${n}`);
      if (!t) fail(`data/verse-refs.txt: ${m[1]} ${m[2]}:${n} is not in data/bible`); else parts.push(t);
    }
    let label = ref;
    if (m[1] === "Psalms") {
      const mod = modernPsalm(+m[2]);
      label = `Psalm ${m[2]}:${m[3]}${m[4] ? "-" + m[4] : ""}` + (mod ? ` (Psalm ${mod} in most modern Bibles)` : "");
    }
    const e = verses[i];
    if (!e) return;
    const want = parts.join(" ");
    if (e.ref !== label) fail(`data/verses.json #${i + 1}: ref "${e.ref}" should be "${label}"`);
    else if (e.text !== want) fail(`data/verses.json ${e.ref}: ${tokenDiff(want, e.text).ops.map((o) => `data/bible "${o.del}" vs verses.json "${o.ins}"`).join("; ")}`);
    else ok++;
  });
  console.log(`data/verses.json: ${verses.length} passages, ${ok} identical to data/bible (rebuilt the way tools/build-verses.mjs builds it)`);
}

section("Result");
if (failures.length) { console.log(`FAILED (${failures.length}):`); failures.forEach((f) => console.log("  " + f)); process.exit(1); }
console.log("all checks passed");
