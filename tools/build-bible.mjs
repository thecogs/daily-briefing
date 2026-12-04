#!/usr/bin/env node
// Builds data/bible/ (index.json plus one JSON file per book) by copying the text of the
// Douay-Rheims Bible (Challoner revision), word for word, out of Project Gutenberg ebook 1581.
// No Scripture is typed here: this file holds only book metadata, parsing rules and a short list
// of reviewed layout exceptions. Every verse, title, heading and prologue is copied by the parser.
// Usage: node tools/build-bible.mjs /path/to/dr-1581.txt
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "data", "bible");
const src = process.argv[2];
if (!src) { console.error("usage: node tools/build-bible.mjs /path/to/dr-1581.txt"); process.exit(2); }

// ---------- book metadata (names exactly as the source's "<Book> Chapter <n>" headings) ----------
// [name, short, group, modern name or null]; the first 46 are the Old Testament.
const BOOKS = [
  ["Genesis", "Gen", "Pentateuch", null], ["Exodus", "Ex", "Pentateuch", null],
  ["Leviticus", "Lev", "Pentateuch", null], ["Numbers", "Num", "Pentateuch", null],
  ["Deuteronomy", "Deut", "Pentateuch", null],
  ["Josue", "Jos", "Historical", "Joshua"], ["Judges", "Judg", "Historical", null], ["Ruth", "Ruth", "Historical", null],
  ["1 Kings", "1 Kgs", "Historical", "1 Samuel"], ["2 Kings", "2 Kgs", "Historical", "2 Samuel"],
  ["3 Kings", "3 Kgs", "Historical", "1 Kings"], ["4 Kings", "4 Kgs", "Historical", "2 Kings"],
  ["1 Paralipomenon", "1 Par", "Historical", "1 Chronicles"], ["2 Paralipomenon", "2 Par", "Historical", "2 Chronicles"],
  ["1 Esdras", "1 Esd", "Historical", "Ezra"], ["2 Esdras", "2 Esd", "Historical", "Nehemiah"],
  ["Tobias", "Tob", "Historical", "Tobit"], ["Judith", "Jdt", "Historical", null], ["Esther", "Esth", "Historical", null],
  ["Job", "Job", "Wisdom", null], ["Psalms", "Ps", "Wisdom", null], ["Proverbs", "Prov", "Wisdom", null],
  ["Ecclesiastes", "Eccles", "Wisdom", null], ["Canticle of Canticles", "Cant", "Wisdom", "Song of Songs"],
  ["Wisdom", "Wis", "Wisdom", null], ["Ecclesiasticus", "Ecclus", "Wisdom", "Sirach"],
  ["Isaias", "Isa", "Major Prophets", "Isaiah"], ["Jeremias", "Jer", "Major Prophets", "Jeremiah"],
  ["Lamentations", "Lam", "Major Prophets", null], ["Baruch", "Bar", "Major Prophets", null],
  ["Ezechiel", "Ezech", "Major Prophets", "Ezekiel"], ["Daniel", "Dan", "Major Prophets", null],
  ["Osee", "Os", "Minor Prophets", "Hosea"], ["Joel", "Joel", "Minor Prophets", null], ["Amos", "Amos", "Minor Prophets", null],
  ["Abdias", "Abd", "Minor Prophets", "Obadiah"], ["Jonas", "Jon", "Minor Prophets", "Jonah"],
  ["Micheas", "Mich", "Minor Prophets", "Micah"], ["Nahum", "Nah", "Minor Prophets", null],
  ["Habacuc", "Hab", "Minor Prophets", "Habakkuk"], ["Sophonias", "Soph", "Minor Prophets", "Zephaniah"],
  ["Aggeus", "Agg", "Minor Prophets", "Haggai"], ["Zacharias", "Zach", "Minor Prophets", "Zechariah"],
  ["Malachias", "Mal", "Minor Prophets", "Malachi"],
  ["1 Machabees", "1 Mach", "Historical", "1 Maccabees"], ["2 Machabees", "2 Mach", "Historical", "2 Maccabees"],
  ["Matthew", "Matt", "Gospels", null], ["Mark", "Mark", "Gospels", null], ["Luke", "Luke", "Gospels", null],
  ["John", "John", "Gospels", null], ["Acts", "Acts", "Acts", "Acts of the Apostles"],
  ["Romans", "Rom", "Pauline Epistles", null], ["1 Corinthians", "1 Cor", "Pauline Epistles", null],
  ["2 Corinthians", "2 Cor", "Pauline Epistles", null], ["Galatians", "Gal", "Pauline Epistles", null],
  ["Ephesians", "Eph", "Pauline Epistles", null], ["Philippians", "Phil", "Pauline Epistles", null],
  ["Colossians", "Col", "Pauline Epistles", null], ["1 Thessalonians", "1 Thess", "Pauline Epistles", null],
  ["2 Thessalonians", "2 Thess", "Pauline Epistles", null], ["1 Timothy", "1 Tim", "Pauline Epistles", null],
  ["2 Timothy", "2 Tim", "Pauline Epistles", null], ["Titus", "Tit", "Pauline Epistles", null],
  ["Philemon", "Philem", "Pauline Epistles", null], ["Hebrews", "Heb", "Pauline Epistles", null],
  ["James", "Jas", "Catholic Epistles", null], ["1 Peter", "1 Pet", "Catholic Epistles", null],
  ["2 Peter", "2 Pet", "Catholic Epistles", null], ["1 John", "1 John", "Catholic Epistles", null],
  ["2 John", "2 John", "Catholic Epistles", null], ["3 John", "3 John", "Catholic Epistles", null],
  ["Jude", "Jude", "Catholic Epistles", null], ["Apocalypse", "Apoc", "Apocalypse", "Revelation"],
];
const OT_COUNT = 46;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const META = new Map(BOOKS.map(([name, short, group, modern], i) => [name, { id: slug(name), name, short, testament: i < OT_COUNT ? "old" : "new", group, chapters: 0, modern }]));

// ---------- reviewed layout exceptions in ebook 1581 (see data/bible/README.md) ----------
// Unnumbered paragraphs printed after a verse that are NOT Challoner notes.
// "Book C:V" = the verse they follow. Each must exist exactly as described or the build stops.
const APPEND_TO_VERSE = new Set([
  "Job 31:40", // "The words of Job are ended." Vulgate 31:40 ends "Finita sunt verba Job."
]);
const HEADING_BEFORE_NEXT_VERSE = new Set([
  "Psalms 9:21", // "Psalm 10 according to the Hebrews." printed before the second half of Psalm 9
]);
// Unnumbered paragraphs after a verse with no "..." lemma that were read and are Challoner's notes
// (or, for 2 Esdras 7:69, a parenthetical gloss that the Clementine Vulgate does not have in the verse).
const REVIEWED_NOTES = new Set([
  "Deuteronomy 22:6", "4 Kings 4:31", "1 Esdras 9:1", "2 Esdras 7:69", "Job 19:25", "Job 38:1",
  "Psalms 9:21", "Canticle of Canticles 2:8", "Osee 10:14", "Luke 7:36", "John 12:8", "Romans 3:4", "2 Peter 2:13",
]);
// Chapters whose text before verse 1 holds more than Challoner's one-paragraph summary (not Psalms).
// value: what each extra paragraph is, in order.
const PRE_VERSE_EXTRA = { "Baruch 6": ["title"], "Daniel 13": ["note"] };
// All-caps section headings printed between two chapters of the same book: heading before verse 1.
const SECTION_HEADINGS = new Set(["Proverbs 10", "Lamentations 5"]);
// Books with an unnumbered prologue printed under its own heading before chapter 1.
const PROLOGUE_HEADINGS = { "Ecclesiasticus": "THE PROLOGUE.", "Lamentations": "PREFACE" };
// Chapters whose first printed verse is not 1 (the Vulgate/Douay count continues the previous psalm).
const LATE_START = { "Psalms 115": 10, "Psalms 147": 12 };
// Psalms whose Latin incipit and Challoner's summary are printed as one paragraph.
const PSALM_ONE_PARA_SUMMARY = new Set([9, 56]);

// ---------- read the source ----------
const raw = readFileSync(src, "utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
if (!/\[eBook #1581\]/.test(raw.slice(0, 2000))) { console.error("this does not look like Project Gutenberg ebook 1581"); process.exit(1); }
const lines = raw.split("\n");
const startAt = lines.findIndex((l) => l.startsWith("*** START OF THE PROJECT GUTENBERG EBOOK"));
const endAt = lines.findIndex((l) => l.trim() === "APPENDICES"); // the appendices hold non-canonical extras
if (startAt < 0 || endAt < 0) { console.error("could not find the start marker or APPENDICES"); process.exit(1); }

// paragraphs = runs of non-blank lines; each keeps its first line number for messages
const paras = [];
{
  let cur = null;
  for (let i = startAt + 1; i < endAt; i++) {
    const l = lines[i].trim();
    if (!l) { if (cur) paras.push(cur); cur = null; continue; }
    if (!cur) cur = { line: i + 1, lines: [] };
    cur.lines.push(l);
  }
  if (cur) paras.push(cur);
}
const textOf = (lineArr) => lineArr.join(" "); // the source has no line-end hyphenation to repair

const errors = [];
const fail = (msg) => errors.push(msg);
const log = { notesDropped: 0, summariesDropped: 0, crossRefsRemoved: [], structural: [], titles: 0, headings: 0, gaps: [] };

const books = new Map(); // name -> { prologue, chapters: Map(n -> chapter) }
let book = null, chap = null, lastV = null; // current book name, chapter object, last verse number
let gap = []; // unnumbered paragraphs since the last verse (or since the chapter heading)
let pendingHeading = null; // heading text waiting for the next verse
let offset = 0, prevLabel = 0; // verse renumbering inside Psalms 9 and 113
let prov12Seen = 0;

const HEADING_RE = /^(.+) Chapter (\d+)$/;
const VERSE_RE = /^(\d+)(a?):(\d+)\.\s*(.*)$/; // a few labels in the source lack the space: "19:18.They"
const isCaps = (s) => /^[A-Z][A-Z ,.’']+$/.test(s);
const looksLikeNote = (s) => s.includes("...");

function setVerse(n, text, where) {
  if (chap.verses[n] !== undefined) { fail(`${where}: duplicate verse ${book} ${chap.n}:${n}`); return; }
  chap.verses[n] = text;
}

// handle the unnumbered paragraphs collected since the last verse, before a new verse or chapter
function flushAfterVerse(nextIsNewChapterOfSameBook) {
  for (const p of gap) {
    const t = textOf(p.lines);
    const key = `${book} ${chap.n}:${lastV}`;
    if (book === "Psalms" && chap.n === 118 && /^[A-Z]+\.$/.test(t)) { pendingHeading = t; continue; }
    if (looksLikeNote(t)) { log.notesDropped++; continue; }
    if (APPEND_TO_VERSE.has(key)) { chap.verses[lastV] += " " + t; log.structural.push(`${key}: unnumbered line "${t}" kept as the end of the verse`); APPEND_TO_VERSE.delete(key); continue; }
    if (HEADING_BEFORE_NEXT_VERSE.has(key) && t.length < 60) { pendingHeading = t; HEADING_BEFORE_NEXT_VERSE.delete(key); continue; }
    if (nextIsNewChapterOfSameBook && isCaps(t)) { p.sectionHeading = t; continue; }
    if (REVIEWED_NOTES.has(key)) { log.notesDropped++; continue; }
    fail(`line ${p.line}: unreviewed unnumbered paragraph after ${key}: ${t.slice(0, 120)}`);
  }
}

function newChapter(name, n, p) {
  const prevBook = book;
  // paragraphs between the last verse and this heading
  if (book && name === book) {
    flushAfterVerse(true);
    const sh = gap.filter((g) => g.sectionHeading);
    if (sh.length) {
      if (!SECTION_HEADINGS.has(`${name} ${n}`) || sh.length !== 1) fail(`line ${p.line}: unexpected section heading before ${name} ${n}`);
      else { pendingHeading = sh[0].sectionHeading; SECTION_HEADINGS.delete(`${name} ${n}`); }
    }
  } else {
    // a new book: everything since the previous book's last verse is notes, the next book's title
    // and Challoner's introduction, except an unnumbered prologue printed under its own heading
    if (!META.has(name)) { fail(`line ${p.line}: unknown book "${name}"`); return; }
    if (books.has(name)) { fail(`line ${p.line}: book "${name}" appears twice`); return; }
    const order = [...META.keys()];
    if (order.indexOf(name) !== (prevBook ? order.indexOf(prevBook) + 1 : 0)) fail(`line ${p.line}: book "${name}" out of order`);
    if (n !== 1) fail(`line ${p.line}: ${name} starts at chapter ${n}`);
    // after the previous book's last verse, only notes may come before the next all-caps title
    const firstCaps = gap.findIndex((g) => isCaps(textOf(g.lines)));
    if (prevBook && firstCaps < 0) fail(`line ${p.line}: no book title before ${name}`);
    for (const g of gap.slice(0, firstCaps)) {
      if (looksLikeNote(textOf(g.lines))) log.notesDropped++;
      else fail(`line ${g.line}: unreviewed paragraph after ${prevBook} ${chap?.n}:${lastV}: ${textOf(g.lines).slice(0, 120)}`);
    }
    let prologue = null;
    const ph = PROLOGUE_HEADINGS[name];
    const at = ph ? gap.findIndex((g) => textOf(g.lines) === ph) : -1;
    if (ph && at < 0) fail(`${name}: prologue heading "${ph}" not found`);
    if (at >= 0) {
      const body = gap.slice(at + 1).filter((g) => !looksLikeNote(textOf(g.lines)));
      if (body.length !== 1) fail(`${name}: expected one prologue paragraph, found ${body.length}`);
      else prologue = textOf(body[0].lines);
    }
    books.set(name, { prologue, chapters: new Map() });
  }
  if (chap) finishChapter();
  book = name;
  const b = books.get(name);
  if (b.chapters.size + 1 !== n) fail(`line ${p.line}: ${name} chapter ${n} out of sequence`);
  chap = { n, title: null, headings: {}, verses: {} };
  b.chapters.set(n, chap);
  lastV = null; gap = []; offset = 0; prevLabel = 0;
}

// paragraphs between the chapter heading and verse 1
function flushPreVerse() {
  const where = `${book} ${chap.n}`;
  const ps = gap.map((g) => textOf(g.lines));
  if (book === "Psalms") {
    // [0] Latin incipit, [1] Challoner's summary (Psalms 9 and 56 print both in one paragraph),
    // then the psalm's own title line(s); Hebrew letter lines are headings; "..." paragraphs are notes.
    const lead = PSALM_ONE_PARA_SUMMARY.has(chap.n) ? 1 : 2;
    if (ps.length < lead) fail(`${where}: expected the Latin incipit and summary before verse 1`);
    const rest = ps.slice(lead);
    log.summariesDropped += Math.min(ps.length, lead);
    const titles = [];
    for (const t of rest) {
      if (looksLikeNote(t)) { log.notesDropped++; continue; }
      if (/^[A-Z]+\.$/.test(t)) { pendingHeading = t; continue; }
      titles.push(t);
    }
    if (titles.length > 1) fail(`${where}: more than one title line`);
    if (titles.some((t) => t.length > 160)) fail(`${where}: title line too long to be a title: ${titles[0].slice(0, 80)}`);
    if (titles.length) { chap.title = titles[0]; log.titles++; }
  } else {
    const extra = PRE_VERSE_EXTRA[where] || [];
    if (ps.length > 1 + extra.length || (extra.length && ps.length !== 1 + extra.length)) fail(`${where}: ${ps.length} paragraphs before verse 1: ${ps.map((s) => s.slice(0, 50)).join(" | ")}`);
    if (ps.length) log.summariesDropped++;
    extra.forEach((kind, i) => {
      const t = ps[i + 1];
      if (t === undefined) return;
      if (kind === "title") { chap.title = t; log.titles++; } else log.notesDropped++;
    });
  }
  gap = [];
}

function finishChapter() {
  if (lastV === null) { flushPreVerse(); fail(`${book} ${chap.n}: no verses`); }
}

for (const p of paras) {
  const first = p.lines[0];
  const mh = p.lines.length === 1 ? first.match(HEADING_RE) : null;
  if (mh && (META.has(mh[1]) || book)) { newChapter(mh[1], Number(mh[2]), p); continue; }
  if (!book) continue; // front matter
  const mv = first.match(VERSE_RE);
  if (!mv) { gap.push(p); continue; }

  // ---- a numbered verse ----
  const [, cLabel, suffix, vLabel, rest] = mv;
  const where = `line ${p.line}`;
  if (Number(cLabel) !== chap.n) { fail(`${where}: label ${cLabel}${suffix}:${vLabel} inside ${book} ${chap.n}`); continue; }
  if (lastV === null) flushPreVerse(); else flushAfterVerse(false);
  gap = [];
  let v = Number(vLabel);
  const text = textOf([rest, ...p.lines.slice(1)].filter(Boolean));

  // Psalm 9: the second half (Psalm 10 in Hebrew Bibles) is labelled "9a:1" to "9a:18" in this
  // transcription; the source's own note says the Hebrews make "ver. 22" the start of Psalm 10,
  // so 9a:n is stored as verse 21 + n (the Vulgate/Douay count, 39 verses).
  if (suffix) {
    if (!(book === "Psalms" && chap.n === 9)) { fail(`${where}: unexpected label ${cLabel}${suffix}:${vLabel}`); continue; }
    if (!offset) { offset = lastV; log.structural.push(`Psalms 9: labels 9a:1-9a:18 stored as verses ${offset + 1}-${offset + 18}`); }
  }
  // Psalm 113: this transcription restarts the count at 1 after verse 8 (where Hebrew Bibles begin
  // Psalm 115); the Douay/Vulgate count runs on, 9 to 26, as in ebook 8300 and drbo.org.
  if (book === "Psalms" && chap.n === 113 && !offset && v === 1 && prevLabel > 1) {
    offset = prevLabel;
    log.structural.push(`Psalms 113: second run of labels 113:1-113:18 stored as verses ${offset + 1}-${offset + 18}`);
  }
  // Proverbs 12: "12:12." is printed twice; the first is the second sentence of verse 11 (one
  // verse in the Vulgate, in ebook 8300 and on drbo.org), so it is joined to verse 11.
  if (book === "Proverbs" && chap.n === 12 && v === 12 && prov12Seen++ === 0) {
    chap.verses[11] += " " + text;
    log.structural.push(`Proverbs 12: first of two paragraphs labelled 12:12 joined to verse 11`);
    continue;
  }
  prevLabel = v;
  v += offset;
  if (lastV !== null && v !== lastV + 1) fail(`${where}: ${book} ${chap.n}:${v} follows verse ${lastV}`);
  if (lastV === null && v !== (LATE_START[`${book} ${chap.n}`] ?? 1)) fail(`${where}: ${book} ${chap.n} starts at verse ${v}`);

  // bracketed cross-references printed inside a few psalm titles, e.g. "[1 Kings 21.]", are
  // editorial annotations, not Scripture: removed (and listed in the build log)
  let clean = text;
  for (const m of text.matchAll(/\s*\[([^\]]*)\]/g)) {
    if (!/^[1-4] Kings \d+\.(\d+)?$/.test(m[1])) fail(`${where}: unexpected bracket "${m[0]}"`);
    log.crossRefsRemoved.push(`${book} ${chap.n}:${v} ${m[0].trim()}`);
    clean = clean.replace(m[0], "");
  }
  setVerse(v, clean, where);
  if (pendingHeading) { chap.headings[v] = pendingHeading; log.headings++; pendingHeading = null; }
  lastV = v;
}
if (chap) { flushAfterVerse(false); finishChapter(); }
if (book !== "Apocalypse") fail(`last book parsed is ${book}, expected Apocalypse`);
for (const [what, left] of [["APPEND_TO_VERSE", APPEND_TO_VERSE], ["HEADING_BEFORE_NEXT_VERSE", HEADING_BEFORE_NEXT_VERSE], ["SECTION_HEADINGS", SECTION_HEADINGS]])
  if (left.size) fail(`${what} entries not used: ${[...left].join(", ")}`);
if (prov12Seen !== 2) fail(`Proverbs 12: expected the label 12:12 twice, saw ${prov12Seen}`);
if (books.size !== BOOKS.length) fail(`parsed ${books.size} books, expected ${BOOKS.length}`);

// ---------- assemble ----------
const out = [];
let totalVerses = 0, totalChapters = 0;
for (const [name, b] of books) {
  const meta = META.get(name);
  meta.chapters = b.chapters.size;
  totalChapters += b.chapters.size;
  const chapters = [];
  for (const [n, c] of b.chapters) {
    const nums = Object.keys(c.verses).map(Number);
    const max = nums.length ? Math.max(...nums) : 0;
    const verses = [];
    for (let v = 1; v <= max; v++) {
      if (c.verses[v] === undefined) { verses.push(""); log.gaps.push(`${name} ${n}:${v}`); }
      else { verses.push(c.verses[v]); totalVerses++; }
      if (/\s{2}/.test(verses[v - 1]) || verses[v - 1] !== verses[v - 1].trim()) fail(`${name} ${n}:${v}: stray whitespace`);
    }
    const ch = { n, title: c.title, verses };
    if (Object.keys(c.headings).length) ch.headings = Object.fromEntries(Object.entries(c.headings).map(([k, v]) => [String(k), v]));
    chapters.push(ch);
  }
  out.push({ id: meta.id, name, prologue: b.prologue, chapters });
}

if (errors.length) {
  console.error(`${errors.length} problem(s); nothing written:`);
  errors.forEach((e) => console.error("  " + e));
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f.endsWith(".json")) unlinkSync(join(outDir, f));
const index = {
  translation: "Douay-Rheims Bible (Challoner revision)",
  source: "Project Gutenberg ebook 1581",
  books: [...META.values()].map(({ id, name, short, testament, group, chapters, modern }) => ({ id, name, short, testament, group, chapters, modern })),
};
writeFileSync(join(outDir, "index.json"), JSON.stringify(index, null, 1) + "\n");
for (const b of out) writeFileSync(join(outDir, `${b.id}.json`), JSON.stringify(b, null, 1) + "\n");

console.log(`wrote ${out.length} books, ${totalChapters} chapters, ${totalVerses} verses to data/bible/`);
console.log(`dropped: ${log.summariesDropped} chapter summaries and Latin incipits, ${log.notesDropped} note paragraphs`);
console.log(`kept: ${log.titles} chapter titles, ${log.headings} headings, ${out.filter((b) => b.prologue).length} prologues (${out.filter((b) => b.prologue).map((b) => b.name).join(", ")})`);
console.log(`layout decisions:\n  ${log.structural.join("\n  ")}`);
console.log(`bracketed cross-references removed (${log.crossRefsRemoved.length}):\n  ${log.crossRefsRemoved.join("\n  ")}`);
console.log(`verse numbers absent in the source, stored as "" (${log.gaps.length}): ${log.gaps.join(", ") || "none"}`);
