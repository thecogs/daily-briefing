#!/usr/bin/env node
// Builds data/mass/<year>.json: the Mass readings of each day for the dioceses of the
// United States, as lectionary REFERENCES plus a mapping of each reference onto the
// Douay-Rheims numbering of data/bible. No Scripture text is stored here: the app loads
// the text from data/bible at run time. See data/mass/README.md for sources and method.
//
//   node tools/build-mass.mjs fetch  [--cache DIR]   download the sources into DIR (slow, polite)
//   node tools/build-mass.mjs build  [--cache DIR]   write data/mass/2026.json and 2027.json
//
// Sources (all cached in DIR, default /tmp/mass-cache):
//   1. USCCB, "Liturgical Calendar for the Dioceses of the United States of America" for
//      2026, 2027 and 2028 (usccb.org/resources/<year>cal.pdf). Gives, for every date, the
//      celebration, its rank and colour, and the readings with their Lectionary numbers.
//      Text extracted with pypdf (run by `fetch` through `uv`; a build-time tool only).
//   2. USCCB daily readings pages (bible.usccb.org/bible/readings/MMDDYY.cfm), read from
//      the Internet Archive's Wayback Machine because the live site serves a bot challenge.
//      Used for: the readings of a date when that date's page is archived, and otherwise
//      the responsorial psalm of the same Lectionary number from an earlier year's page.
//      Only references and day titles are kept; no NABRE text is stored.
//   3. Versification: Paratext standard mappings vul.json (Vulgate) and org.json
//      (BHS/UBS original), by Neil Rees, published by the Copenhagen Alliance
//      (github.com/Copenhagen-Alliance/versification-specification, CC BY-SA 4.0).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------------------
// Books. code = Paratext/UBS code (the pivot), names = how the USCCB pages and the
// calendar write the book, dr = data/bible id. `skip` books are never mapped (see notes).
// ---------------------------------------------------------------------------------------
export const BOOKS = [
  ["GEN", "genesis", ["Genesis", "Gn", "Gen"]],
  ["EXO", "exodus", ["Exodus", "Ex", "Exod"]],
  ["LEV", "leviticus", ["Leviticus", "Lv", "Lev"]],
  ["NUM", "numbers", ["Numbers", "Nm", "Num"]],
  ["DEU", "deuteronomy", ["Deuteronomy", "Dt", "Deut"]],
  ["JOS", "josue", ["Joshua", "Jos", "Josh"]],
  ["JDG", "judges", ["Judges", "Jgs", "Judg"]],
  ["RUT", "ruth", ["Ruth", "Ru"]],
  ["1SA", "1-kings", ["1 Samuel", "1 Sm", "1 Sam"]],
  ["2SA", "2-kings", ["2 Samuel", "2 Sm", "2 Sam"]],
  ["1KI", "3-kings", ["1 Kings", "1 Kgs"]],
  ["2KI", "4-kings", ["2 Kings", "2 Kgs"]],
  ["1CH", "1-paralipomenon", ["1 Chronicles", "1 Chr"]],
  ["2CH", "2-paralipomenon", ["2 Chronicles", "2 Chr"]],
  ["EZR", "1-esdras", ["Ezra", "Ezr"]],
  ["NEH", "2-esdras", ["Nehemiah", "Neh"]],
  ["TOB", "tobias", ["Tobit", "Tb"]],
  ["JDT", "judith", ["Judith", "Jdt"]],
  ["EST", "esther", ["Esther", "Est"]],
  ["1MA", "1-machabees", ["1 Maccabees", "1 Mc", "1 Macc"]],
  ["2MA", "2-machabees", ["2 Maccabees", "2 Mc", "2 Macc"]],
  ["JOB", "job", ["Job", "Jb"]],
  ["PSA", "psalms", ["Psalms", "Psalm", "Pss", "Ps"]],
  ["PRO", "proverbs", ["Proverbs", "Prv", "Prov"]],
  ["ECC", "ecclesiastes", ["Ecclesiastes", "Eccl", "Qoheleth"]],
  ["SNG", "canticle-of-canticles", ["Song of Songs", "Sg", "Song"]],
  ["WIS", "wisdom", ["Wisdom", "Wis"]],
  ["SIR", "ecclesiasticus", ["Sirach", "Sir", "Ecclesiasticus", "Sirarch"]], // "Sirarch": misprint on one USCCB page
  ["ISA", "isaias", ["Isaiah", "Is", "Isa"]],
  ["JER", "jeremias", ["Jeremiah", "Jer"]],
  ["LAM", "lamentations", ["Lamentations", "Lam"]],
  ["BAR", "baruch", ["Baruch", "Bar"]],
  ["EZK", "ezechiel", ["Ezekiel", "Ez", "Ezek"]],
  ["DAN", "daniel", ["Daniel", "Dn", "Dan"]],
  ["HOS", "osee", ["Hosea", "Hos"]],
  ["JOL", "joel", ["Joel", "Jl"]],
  ["AMO", "amos", ["Amos", "Am"]],
  ["OBA", "abdias", ["Obadiah", "Ob"]],
  ["JON", "jonas", ["Jonah", "Jon"]],
  ["MIC", "micheas", ["Micah", "Mi"]],
  ["NAM", "nahum", ["Nahum", "Na"]],
  ["HAB", "habacuc", ["Habakkuk", "Hb"]],
  ["ZEP", "sophonias", ["Zephaniah", "Zep"]],
  ["HAG", "aggeus", ["Haggai", "Hg"]],
  ["ZEC", "zacharias", ["Zechariah", "Zec"]],
  ["MAL", "malachias", ["Malachi", "Mal"]],
  ["MAT", "matthew", ["Matthew", "Mt"]],
  ["MRK", "mark", ["Mark", "Mk"]],
  ["LUK", "luke", ["Luke", "Lk"]],
  ["JHN", "john", ["John", "Jn"]],
  ["ACT", "acts", ["Acts of the Apostles", "Acts"]],
  ["ROM", "romans", ["Romans", "Rom"]],
  ["1CO", "1-corinthians", ["1 Corinthians", "1 Cor"]],
  ["2CO", "2-corinthians", ["2 Corinthians", "2 Cor"]],
  ["GAL", "galatians", ["Galatians", "Gal"]],
  ["EPH", "ephesians", ["Ephesians", "Eph"]],
  ["PHP", "philippians", ["Philippians", "Phil"]],
  ["COL", "colossians", ["Colossians", "Col"]],
  ["1TH", "1-thessalonians", ["1 Thessalonians", "1 Thes", "1 Thess"]],
  ["2TH", "2-thessalonians", ["2 Thessalonians", "2 Thes", "2 Thess"]],
  ["1TI", "1-timothy", ["1 Timothy", "1 Tm", "1 Tim"]],
  ["2TI", "2-timothy", ["2 Timothy", "2 Tm", "2 Tim"]],
  ["TIT", "titus", ["Titus", "Ti"]],
  ["PHM", "philemon", ["Philemon", "Phlm"]],
  ["HEB", "hebrews", ["Hebrews", "Heb"]],
  ["JAS", "james", ["James", "Jas"]],
  ["1PE", "1-peter", ["1 Peter", "1 Pt", "1 Pet"]],
  ["2PE", "2-peter", ["2 Peter", "2 Pt", "2 Pet"]],
  ["1JN", "1-john", ["1 John", "1 Jn"]],
  ["2JN", "2-john", ["2 John", "2 Jn"]],
  ["3JN", "3-john", ["3 John", "3 Jn"]],
  ["JUD", "jude", ["Jude"]],
  ["REV", "apocalypse", ["Revelation", "Rv", "Rev"]],
].map(([code, dr, names]) => ({ code, dr, names }));
const BY_CODE = Object.fromEntries(BOOKS.map((b) => [b.code, b]));
const NAME_RE = new RegExp("^(" + BOOKS.flatMap((b) => b.names).sort((a, b) => b.length - a.length)
  .map((n) => n.replace(/ /g, "\\s*")).join("|") + ")\\.?\\s*(?=[0-9A-F]+\\s*:)", "i");
const bookByName = (n) => {
  const k = n.replace(/\s+/g, " ").trim().toLowerCase();
  return BOOKS.find((b) => b.names.some((x) => x.toLowerCase() === k));
};

// Books whose Douay-Rheims text is a different recension or arrangement from the one the
// lectionary reads (NABRE follows the Greek): never mapped, the app links to USCCB instead.
export const UNMAPPED_BOOKS = {
  TOB: "Tobit: the Douay-Rheims translates the Vulgate's Tobias, a different form of the book with different verses.",
  JDT: "Judith: the Douay-Rheims translates the Vulgate's Judith, a shorter form of the book with different verses.",
  EST: "Esther: the lectionary numbers the Greek additions with letters (A to F); the Douay-Rheims places them in chapters 10 to 16 with other verse divisions.",
  SIR: "Sirach (Ecclesiasticus): the Vulgate text the Douay-Rheims follows has added verses and different numbering from the lectionary's Greek-based text.",
};

// ---------------------------------------------------------------------------------------
// Reference parsing: "Isaiah 63:16b-17, 19b; 64:2-7", "Mt 9:35—10:1, 5a, 6-8",
// "Psalm 118:1 and 8-9, 19-21, 25-27a", "Psalms 42:3, 5; 43:3, 4", "Mk 14:1—15:47 or 15:1-39".
// Returns { options: [ [ {book, c, v, part} ... ] ... ] } (one verse list per "or" option),
// or null when the string cannot be parsed with certainty.
// ---------------------------------------------------------------------------------------
export function parseRef(input, maxVerse) {
  let s = String(input).replace(/ /g, " ").replace(/[–—]/g, "—").replace(/\s+/g, " ").trim();
  s = s.replace(/[.,;]+$/, "").replace(/\s*&\s*/g, ", ").replace(/\s+and\s+/g, ", ").replace(/:\s+/g, ":").replace(/\s*—\s*/g, "—").replace(/\s*-\s*/g, "-");
  const opts = s.split(/\s+or\s+/i);
  const out = [];
  let book = null;
  for (const opt of opts) {
    const verses = [];
    let chapter = null;
    for (let seg of opt.split(/\s*;\s*/)) {
      const m = seg.match(NAME_RE);
      if (m) { book = bookByName(m[1].replace(/\.$/, "")); seg = seg.slice(m[0].length); chapter = null; }
      if (!book) return null;
      for (let tok of seg.split(/\s*,\s*/)) {
        tok = tok.trim();
        if (!tok) continue;
        // [C:]V[abc][-|—[C2:]W[abc]]
        const t = tok.match(/^(?:([0-9]+|[A-F]):)?([0-9]+)([a-z]*)(?:[-—](?:([0-9]+|[A-F]):)?([0-9]+)([a-z]*))?$/);
        if (!t) return null;
        if (t[1]) chapter = t[1];
        if (chapter == null) return null;
        if (!/^[0-9]+$/.test(chapter)) return { lettered: true, book: book.code };
        const c1 = +chapter, v1 = +t[2];
        if (t[5] == null) { verses.push({ book: book.code, c: c1, v: v1, part: !!t[3] }); continue; }
        const c2 = t[4] ? +t[4] : c1, v2 = +t[5];
        if (t[4] && !/^[0-9]+$/.test(t[4])) return null;
        for (let c = c1; c <= c2; c++) {
          const from = c === c1 ? v1 : 1;
          const to = c === c2 ? v2 : maxVerse(book.code, c);
          if (!to || to < from) return null;
          for (let v = from; v <= to; v++) {
            const part = (c === c1 && v === v1 && !!t[3]) || (c === c2 && v === v2 && !!t[6]);
            verses.push({ book: book.code, c, v, part });
          }
        }
        chapter = String(c2);
      }
    }
    out.push(verses);
  }
  return { options: out };
}

// Canonical form of a parsed option, for comparing two sources ("ISA 26:1-6").
export function canon(verses) {
  const seen = new Set(); const parts = [];
  for (const x of verses) { const k = `${x.book} ${x.c}:${x.v}`; if (!seen.has(k)) { seen.add(k); parts.push(x); } }
  parts.sort((a, b) => a.book.localeCompare(b.book) || a.c - b.c || a.v - b.v);
  let res = [], run = null;
  for (const p of parts) {
    if (run && run.book === p.book && run.c === p.c && p.v === run.to + 1) { run.to = p.v; continue; }
    if (run) res.push(run);
    run = { book: p.book, c: p.c, from: p.v, to: p.v };
  }
  if (run) res.push(run);
  return res.map((r) => `${r.book} ${r.c}:${r.from}${r.to > r.from ? "-" + r.to : ""}`).join("; ");
}

// ---------------------------------------------------------------------------------------
// Versification. Paratext mappings are written "vulgate-verse => original-verse"; the
// lectionary (NABRE) uses the original (Hebrew BHS / Greek NA) numbering, except Daniel 3,
// 13 and 14, where the NABRE keeps the Vulgate's numbering of the Greek additions.
// ---------------------------------------------------------------------------------------
function expandMapKey(key) {
  // "PSA 9:22-39" -> [["PSA",9,22],...]; also "S3Y 1:1-29"
  const m = key.match(/^([0-9A-Z]{3}) (\d+):(\d+)(?:-(\d+))?$/);
  if (!m) return null;
  const out = [];
  for (let v = +m[3]; v <= +(m[4] || m[3]); v++) out.push([m[1], +m[2], v]);
  return out;
}

export function loadVersification(cache) {
  const vul = JSON.parse(readFileSync(join(cache, "v11n", "vul.json"), "utf8"));
  const org = JSON.parse(readFileSync(join(cache, "v11n", "org.json"), "utf8"));
  // original verse -> list of vulgate verses
  const orgToVul = new Map();
  const vulMapped = new Set();
  // Chapters touched by a mapping entry that contradicts the file's own chapter lengths
  // (JON 1:17 => JON 2:1, where the Vulgate Jonas 1 has 16 verses): not trusted at all.
  const unreliable = new Set();
  const inRange = (max, [code, c, v]) => !max[code] || (c <= max[code].length && v <= +max[code][c - 1]);
  for (const [k, v] of Object.entries(vul.mappedVerses)) {
    const a = expandMapKey(k), b = expandMapKey(v);
    if (!a?.length || !b?.length) continue;
    // Only books of the Vulgate canon as printed in the Douay-Rheims (skip DAG, 1ES, S3Y, ...).
    if (!BY_CODE[a[0][0]]) continue;
    if (!a.every((x) => inRange(vul.maxVerses, x)) || !b.every((x) => inRange(org.maxVerses, x))) {
      for (const x of a) unreliable.add(`vul ${x[0]} ${x[1]}`);
      for (const y of b) unreliable.add(`org ${y[0]} ${y[1]}`);
      continue;
    }
    if (a.length !== b.length) {
      // many-to-one or one-to-many: pair every left verse with every right verse
      for (const x of a) for (const y of b) { const kk = y.join(" "); if (!orgToVul.has(kk)) orgToVul.set(kk, []); orgToVul.get(kk).push(x); }
      a.forEach((x) => vulMapped.add(x.join(" ")));
      continue;
    }
    a.forEach((x, i) => { const kk = b[i].join(" "); if (!orgToVul.has(kk)) orgToVul.set(kk, []); orgToVul.get(kk).push(x); vulMapped.add(x.join(" ")); });
  }
  const maxOrg = (code, c) => +(org.maxVerses[code] || [])[c - 1] || 0;
  const maxVul = (code, c) => +(vul.maxVerses[code] || [])[c - 1] || 0;
  return { orgToVul, vulMapped, maxOrg, maxVul, unreliable };
}

// NABRE chapter length, used only to expand cross-chapter ranges like 9:35—10:1.
export function nabreMax(v11n) {
  return (code, c) => (code === "DAN" && (c === 3 || c === 13 || c === 14)) ? v11n.maxVul("DAN", c) : v11n.maxOrg(code, c);
}

// One NABRE verse -> list of [code, chapter, verse] in Vulgate (= data/bible) numbering.
export function nabreVerseToVul(v11n, code, c, v) {
  if (code === "DAN" && (c === 3 || c === 13 || c === 14)) return [[code, c, v]]; // NABRE = Vulgate here
  const key = `${code} ${c} ${v}`;
  if (v11n.unreliable.has(`org ${code} ${c}`)) return null;
  const hit = v11n.orgToVul.get(key) || (v11n.vulMapped.has(key) ? null : [[code, c, v]]);
  if (hit && hit.some(([b, cc]) => v11n.unreliable.has(`vul ${b} ${cc}`))) return null;
  return hit; // null when that Vulgate verse number is used for a different verse
}

// Corrections to the concordance for the Challoner text. Empty: where the Challoner chapter has a
// different verse count from the concordance, mapReference refuses the chapter instead.
export const CLEMENTINE_OVERRIDES = {};

// Verses where the Challoner text divides a verse differently from the lectionary although the
// chapter has the same number of verses, found by tools/check-mass.mjs --semantic (the
// boundary verse of the reading matched the neighbouring Douay verse instead). A reading that
// begins or ends on one of these verses is not mapped, because its first or last Douay verse
// would hold text that is not part of the reading, or miss text that is.
export const BOUNDARY_EXCEPTIONS = {
  "ACT 8:8": "In the Douay-Rheims the words of Acts 8:8 (great joy in that city) begin verse 9, so the reading cannot end on a whole Douay verse.",
  "LUK 9:43": "In the Douay-Rheims, Luke 9:43 is the end of the healing (Luke 9:42 in the lectionary) and the lectionary's 9:43 is in verse 44, so the reading cannot start on a whole Douay verse.",
};

// One NABRE verse -> Douay-Rheims verses ([code, chapter, verse] in data/bible numbering),
// with the corrections above applied. null when there is no verified equivalent.
export function nabreVerseToDr(v11n, code, c, v) {
  const ov = CLEMENTINE_OVERRIDES[`${code} ${c}`];
  return ov ? ov(v) : nabreVerseToVul(v11n, code, c, v);
}

// ---------------------------------------------------------------------------------------
// Map one lectionary reference to Douay-Rheims ranges.
// ---------------------------------------------------------------------------------------
export function mapReference(ref, ctx) {
  const { v11n, bible } = ctx;
  const parsed = parseRef(ref, nabreMax(v11n));
  if (!parsed) return { dr: null, note: "The reference could not be read with certainty." };
  if (parsed.lettered) return { dr: null, note: UNMAPPED_BOOKS[parsed.book] || "Lettered chapter; not mapped." };
  const verses = parsed.options[0];
  if (!verses.length) return { dr: null, note: "Empty reference." };
  const codes = new Set(verses.map((x) => x.book));
  for (const code of codes) if (UNMAPPED_BOOKS[code]) return { dr: null, note: UNMAPPED_BOOKS[code] };
  for (const x of [verses[0], verses[verses.length - 1]]) {
    const exc = BOUNDARY_EXCEPTIONS[`${x.book} ${x.c}:${x.v}`];
    if (exc) return { dr: null, note: exc };
  }
  const out = []; const partial = [];
  for (const x of verses) {
    const ov = CLEMENTINE_OVERRIDES[`${x.book} ${x.c}`];
    const targets = nabreVerseToDr(v11n, x.book, x.c, x.v);
    if (!targets || !targets.length) return { dr: null, note: `No verified Douay-Rheims equivalent for ${x.book} ${x.c}:${x.v}.` };
    for (const [code, c, v] of targets) {
      const id = BY_CODE[code === "LJE" ? "BAR" : code]?.dr;
      const cc = code === "LJE" ? 6 : c;
      if (!id) return { dr: null, note: `No Douay-Rheims book for ${code}.` };
      // Refuse chapters whose verse division differs between Vulgate editions.
      const drCount = bible.count(id, cc);
      const vulCode = code === "LJE" ? "BAR" : code;
      if (!ov && drCount !== v11n.maxVul(vulCode, cc) && !(code === "DAN" && (cc === 13 || cc === 14)))
        return { dr: null, note: `The Douay-Rheims divides the verses of ${bible.name(id)} ${cc} differently from the published Vulgate concordance; not mapped.` };
      if (!bible.has(id, cc, v)) return { dr: null, note: `${bible.name(id)} ${cc}:${v} is not in the Douay-Rheims text.` };
      out.push({ book: id, chapter: cc, verse: v });
      if (x.part) partial.push(`${cc}:${v}`);
    }
  }
  // de-duplicate and merge into ranges, keeping the lectionary's order (a psalm's stanzas can
  // run out of order, as in "Psalm 9:2-3, 6 and 16, 8-9")
  const seen = new Set(); const list = [];
  for (const o of out) { const k = `${o.book}|${o.chapter}|${o.verse}`; if (!seen.has(k)) { seen.add(k); list.push(o); } }
  const dr = [];
  for (const o of list) {
    const last = dr[dr.length - 1];
    if (last && last.book === o.book && last.chapter === o.chapter && o.verse === last.to + 1) last.to = o.verse;
    else dr.push({ book: o.book, chapter: o.chapter, from: o.verse, to: o.verse });
  }
  // Does the Douay reference read differently from the lectionary's (other chapter or verse
  // numbers, or a book that modern Bibles call by another book's name)?
  const nabreCv = [...new Set(verses.map((x) => `${x.c}:${x.v}`))].join(",");
  const drCv = list.map((o) => `${o.chapter}:${o.verse}`).join(",");
  const renamed = [...codes].some((c) => ["1SA", "2SA", "1KI", "2KI", "EZR", "NEH"].includes(c));
  return { dr, partial: [...new Set(partial)], drLabel: drLabel(dr, bible), differs: nabreCv !== drCv || renamed };
}

export function drLabel(dr, bible) {
  let s = "", prevBook = null, prevCh = null;
  for (const r of dr) {
    const vv = r.from === r.to ? `${r.from}` : `${r.from}-${r.to}`;
    if (r.book !== prevBook) {
      const many = dr.filter((x) => x.book === r.book).map((x) => x.chapter);
      let name = bible.name(r.book);
      if (r.book === "psalms") name = new Set(many).size > 1 ? "Psalms" : "Psalm";
      s += (s ? "; " : "") + `${name} ${r.chapter}:${vv}`;
    } else if (r.chapter !== prevCh) s += `; ${r.chapter}:${vv}`;
    else s += `, ${vv}`;
    prevBook = r.book; prevCh = r.chapter;
  }
  return s;
}

// data/bible access
export function loadBible(dir = join(ROOT, "data", "bible")) {
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  const names = Object.fromEntries(index.books.map((b) => [b.id, b.name]));
  const cache = {};
  const book = (id) => (cache[id] ||= JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")));
  const chap = (id, c) => book(id).chapters.find((x) => x.n === c);
  return {
    name: (id) => names[id] || id,
    count: (id, c) => { const ch = chap(id, c); return ch ? ch.verses.length : 0; },
    has: (id, c, v) => { const ch = chap(id, c); return !!(ch && typeof ch.verses[v - 1] === "string" && ch.verses[v - 1].trim()); },
    text: (id, c, v) => { const ch = chap(id, c); return ch ? ch.verses[v - 1] || "" : ""; },
    ids: index.books.map((b) => b.id),
  };
}

// ---------------------------------------------------------------------------------------
// USCCB daily readings page (archived HTML) -> { title, lect, readings: [{label, ref}] }
// ---------------------------------------------------------------------------------------
const decode = (s) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&rsquo;/g, "’")
  .replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, " ").trim();

export function parseUsccbPage(html) {
  const h2 = html.match(/<div class="innerblock">\s*<h2>([\s\S]*?)<\/h2>\s*<p>Lectionary:\s*([^<]*)<\/p>/);
  if (!h2) return null;
  const readings = [];
  const re = /<h3 class="name">([\s\S]*?)<\/h3>\s*<(div|p) class="address">([\s\S]*?)<\/\2>/g;
  let m;
  const heads = [];
  while ((m = re.exec(html))) heads.push({ m, end: re.lastIndex });
  for (let i = 0; i < heads.length; i++) {
    m = heads[i].m;
    const label = decode(m[1]); let ref = decode(m[3]);
    // the reading's text runs to the next heading, or for the last one to the end of its block
    const endBlock = html.slice(heads[i].end).search(/<\/div>\s*<\/div>\s*<\/div>/);
    const stop = i + 1 < heads.length ? heads[i + 1].m.index : heads[i].end + (endBlock > 0 ? endBlock : 0);
    const text = decode(html.slice(heads[i].end, stop).replace(/<br\s*\/?>/g, " "));
    // older pages omit the book name of the psalm ("22:8-9, 17-18")
    if (/psalm/i.test(label) && /^\d+\s*:/.test(ref)) ref = "Psalm " + ref;
    readings.push({ label, ref, text });
  }
  return { title: decode(h2[1].replace(/\s*<br\s*\/?>\s*/g, " · ")).replace(/\[([^\]]+)\]/g, "$1"), lect: decode(h2[2]), readings };
}

// Which headings are Scripture readings, and of what kind. Acclamations and sequences are skipped.
export function kindOf(label, prevKind) {
  const l = label.toLowerCase().replace(/\s+/g, " ").replace(/^at the mass\s*[-–—]\s*/, "").trim();
  if (/^(alleluia|verse before the gospel|sequence|gospel acclamation)/.test(l)) return null;
  if (/^responsorial( psalm)?$|responsorial psalm|^psalm/.test(l)) return "psalm";
  if (/gospel/.test(l)) return "gospel";
  if (/^reading (ii|2)$/.test(l) || /^second reading/.test(l) || /^epistle/.test(l)) return "second";
  if (/^reading (i|1)$/.test(l) || /^first reading/.test(l)) return "first";
  if (/^reading ([ivx]+|\d+)$/.test(l)) return "first";
  if (/^or\b/.test(l)) return prevKind || null; // an alternative to the reading before it
  return undefined; // unknown heading: caller decides
}

// ---------------------------------------------------------------------------------------
// USCCB liturgical calendar (text extracted from the PDF) -> Map(date -> entry)
// ---------------------------------------------------------------------------------------
const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const COLOURS = "white|violet|red|green|rose|black";
const SMALL = new Set(["of", "the", "and", "in", "a", "an", "to", "for", "on", "at", "by", "with", "from", "or"]);
export function titleCase(s) {
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().split(/(\s+|-|\(|\))/).map((w, i) => (i > 0 && SMALL.has(w)) ? w : w.replace(/^[a-zà-ÿ]/, (ch) => ch.toUpperCase())).join("")
    .replace(/\bUsa\b/, "USA");
}

export function parseCalendar(text) {
  const lines = text.replace(/\r/g, "").split("\n");
  const entries = new Map();
  let year = null, month = null, cur = null, inFootnote = false, started = false, region = null;
  // Where the calendar gives a day twice, one for named ecclesiastical provinces and one for
  // "All Other U.S. Ecclesiastical Provinces" (the Ascension), the latter is the main entry
  // and the former is kept as a variant.
  const finish = () => {
    if (!cur) return;
    const prev = entries.get(cur.date);
    if (prev && cur.region) {
      if (/^All Other/i.test(cur.region)) { cur.variants = [...(prev.variants || []), prev]; delete prev.variants; entries.set(cur.date, cur); }
      else (prev.variants ||= []).push(cur);
    } else entries.set(cur.date, cur);
    cur = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (/^=====PAGE/.test(line)) { inFootnote = false; continue; }
    const mh = line.trim().match(new RegExp(`^(${MONTHS.join("|")})(?:[-–](${MONTHS.join("|")}))? (\\d{4})$`));
    if (mh) { finish(); year = +mh[3]; month = MONTHS.indexOf(mh[1]) + 1; started = true; continue; }
    if (!started) continue;
    if (/^\s*\d+\s*$/.test(line) || !line.trim()) continue; // page numbers, blanks
    if (/^YEAR [ABC]\s*[–-]\s*WEEKDAYS/.test(line.trim())) continue; // running heads
    const mr = line.trim().match(/^((?:All Other U\.S\. )?Ecclesiastical Provinces[^:]*):$/);
    if (mr) { finish(); region = mr[1]; continue; }
    const me = line.match(/^(\d{1,2}) (SUN|Mon|Tue|Wed|Thu|Fri|Sat) (.+)$/);
    if (me) {
      finish(); inFootnote = false;
      const day = +me[1];
      if (cur === null && entries.size) {
        const last = [...entries.values()].pop();
        if (last && last.y === year && last.m === month && day < last.d) { month++; if (month > 12) { month = 1; year++; } }
      }
      const thisRegion = region; region = null;
      let rest = me[3].trim();
      const mc = rest.match(new RegExp(`\\s((?:${COLOURS})(?:(?:/| or )(?:${COLOURS}))*)$`));
      const colour = mc ? mc[1] : null;
      if (mc) rest = rest.slice(0, mc.index).trim();
      const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      cur = { date, y: year, m: month, d: day, dow: me[2], name: [rest.replace(/(\D)\d{1,2}$/, "$1")], colour, rank: null, optional: [], refs: [], region: thisRegion };
      continue;
    }
    if (inFootnote) continue;
    if (/^\d{1,2} [A-Z“"]/.test(line) && !/^\d+ (Sm|Kgs|Chr|Cor|Thes|Tm|Pt|Jn|Mc) /.test(line)) { inFootnote = true; continue; }
    if (!cur) continue;
    const t = line.trim();
    if (/^(Memorial|Feast|Solemnity)\b/.test(t) && !cur.refs.length) { cur.rank = t.replace(/\s+/g, " "); continue; }
    if (cur.openBracket && !cur.refs.length) { cur.optional[cur.optional.length - 1] += " " + t.replace(/\]\d*$/, ""); if (/\]\d*$/.test(t)) cur.openBracket = false; continue; }
    if (/^\[/.test(t) && !cur.refs.length) { cur.optional.push(t.replace(/^\[|\]\d*$/g, "")); cur.openBracket = !/\]\d*$/.test(t); continue; }
    if (!cur.refs.length && !/\(\d+[A-Z]?\)|:\d/.test(t)) { cur.name.push(t); continue; }
    cur.refs.push(t);
  }
  finish();
  for (const e of [...entries.values()].flatMap((x) => [x, ...(x.variants || [])])) {
    // Name lines: capitals are title-cased line by line; a mixed-case line after a line in
    // capitals is a subtitle ("SOLEMNITY OF MARY..." / "The Octave Day of the Nativity of the Lord").
    let title = "";
    e.name.forEach((raw, i) => {
      const l = raw.replace(/\s+/g, " ").trim().replace(/^USA:\s*/, "");
      const caps = l === l.toUpperCase() && /[A-Z]/.test(l);
      const prevCaps = i > 0 && e.name[i - 1] === e.name[i - 1].toUpperCase();
      const tl = caps ? titleCase(l) : l;
      title += i === 0 ? tl : /^\(/.test(l) ? " " + tl.replace(/^\(Or /, "(or ") : prevCaps && !caps ? " · " + tl : " " + tl;
    });
    const wm = title.match(/\s*\(([A-Z][a-z]+(?:-[A-Z][a-z]+)?(?: or Last)? Week in Ordinary Time)\)/);
    if (wm) { e.weekMarker = wm[1].replace(" or Last", ""); title = title.replace(wm[0], ""); }
    e.name = title.trim();
    e.optional = e.optional.map((x) => x.replace(/\s+/g, " ").trim());
    let rt = e.refs.join(" ").replace(/\s+/g, " ").trim();
    if (!e.colour) { const mc = rt.match(new RegExp(`\\s(${COLOURS})$`)); if (mc) { e.colour = mc[1]; rt = rt.slice(0, mc.index).trim(); } }
    e.refsText = rt.replace(/\s+Pss (I{1,3}V?|IV|Prop)\d*\b.*$/, "").replace(/\s+Pss (I{1,3}V?|IV|Prop)\d*\s+/g, " ").trim();
    e.lects = [...e.refsText.matchAll(/\((\d+[A-Z]?)(?=[-,)])/g)].map((x) => x[1]);
    const no = e.name.match(/\s+Any readings from no\. (\d+)\b.*$/);
    if (no) { e.lects = [no[1]]; e.refsText = e.name.slice(no.index).replace(/\s+Pss\s+\S+$/, "").trim(); e.name = e.name.slice(0, no.index).trim(); }
  }
  return entries;
}

// ---------------------------------------------------------------------------------------
// Fetch (polite, cached)
// ---------------------------------------------------------------------------------------
const UA = "Mozilla/5.0 (compatible; readings-fetch/1.0)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, file, { binary = false, validate } = {}) {
  if (existsSync(file)) return true;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA } });
      const body = binary ? Buffer.from(await r.arrayBuffer()) : await r.text();
      if (r.ok && (!validate || validate(body))) { writeFileSync(file, body); return true; }
      if (r.status === 404 || r.status === 403) return false;
    } catch { /* retry */ }
    await sleep(8000 * (i + 1));
  }
  return false;
}

async function fetchAll(cache) {
  mkdirSync(join(cache, "v11n"), { recursive: true });
  mkdirSync(join(cache, "wb"), { recursive: true });
  for (const y of [2026, 2027, 2028]) await get(`https://www.usccb.org/resources/${y}cal.pdf`, join(cache, `${y}cal.pdf`), { binary: true });
  for (const f of ["vul.json", "org.json", "eng.json"])
    await get(`https://raw.githubusercontent.com/Copenhagen-Alliance/versification-specification/master/versification-mappings/standard-mappings/${f}`, join(cache, "v11n", f));
  const cdx = join(cache, "cdx-all.txt");
  await get("http://web.archive.org/cdx/search/cdx?url=bible.usccb.org/bible/readings/*&filter=statuscode:200&collapse=urlkey&fl=original,timestamp&from=2024", cdx,
    { validate: (t) => /usccb/.test(t) });
  const want = [];
  for (const line of readFileSync(cdx, "utf8").split("\n")) {
    const [u, ts] = line.split(" ");
    const m = u && u.match(/bible\/readings\/((\d\d)(\d\d)(\d\d)(?:-[A-Za-z0-9-]+)?(?:\.cfm)?)$/);
    if (!m) continue;
    const [, name, mm, , yy] = m;
    if (yy === "21" || yy === "25" || yy === "27" || ((yy === "24" || yy === "26") && (mm === "11" || mm === "12"))) want.push([name, ts]);
  }
  let n = 0;
  for (const [name, ts] of want) {
    const file = join(cache, "wb", `${name.replace(/[^A-Za-z0-9.-]/g, "_")}.html`);
    if (existsSync(file)) continue;
    await get(`https://web.archive.org/web/${ts}id_/https://bible.usccb.org/bible/readings/${name}`, file,
      { validate: (t) => /Lectionary:/.test(t) && !/Checking connection/.test(t) });
    if (++n % 25 === 0) console.log(`fetched ${n}`);
    await sleep(2500);
  }
  // Calendar text: extracted once with pypdf (a build-time tool only; the site has no dependencies).
  const py = "import sys\nfrom pypdf import PdfReader\nr=PdfReader(sys.argv[1])\nopen(sys.argv[2],'w').write(''.join('\\n=====PAGE %d=====\\n' % (i+1) + (p.extract_text() or '') for i,p in enumerate(r.pages)))";
  for (const y of [2026, 2027, 2028]) {
    const pdf = join(cache, `${y}cal.pdf`), txt = join(cache, `${y}cal.txt`);
    if (!existsSync(pdf) || existsSync(txt)) continue;
    const r = spawnSync("uv", ["run", "-q", "--with", "pypdf", "python", "-I", "-c", py, pdf, txt], { stdio: "inherit" });
    if (r.status !== 0) console.error(`could not extract ${pdf}; run: uv run --with pypdf python -I -c "<pdf to text>" ${pdf} ${txt}`);
  }
}

export { fetchAll };

// ---------------------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------------------
const MASS_NAMES = {
  "Vigil": "Vigil Mass", "Night": "Mass during the Night", "Dawn": "Mass at Dawn", "Day": "Mass during the Day",
  "Chrism Mass": "Chrism Mass", "Evening Mass of the Lord’s Supper": "Evening Mass of the Lord’s Supper",
  "Easter Vigil": "Easter Vigil", "Morning": "Mass in the Morning", "Extended Vigil": "Extended Vigil",
};
const MASS_RE = new RegExp(`(?:^|\\s)(${Object.keys(MASS_NAMES).sort((a, b) => b.length - a.length).join("|")}):\\s`, "g");

// Calendar entry -> [{ label, lects, slots: [refString...] }], principal Mass first.
export function calendarMasses(e) {
  const text = e.refsText;
  const marks = [...text.matchAll(MASS_RE)];
  const segs = [];
  if (!marks.length) segs.push({ label: null, body: text });
  else marks.forEach((m, i) => segs.push({ label: m[1], body: text.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined) }));
  const out = [];
  for (const s of segs) {
    if (s.label === "Extended Vigil") continue;
    const body = s.body.split(/\s+or,?\s+(?:for (?:the|Thanksgiving)\b|any readings|at an afternoon|(?:in|for) Year [ABC]\b)/i)[0].replace(/\s+or,?\s*(for the)?\s*$/i, "").trim();
    let lects = [...body.matchAll(/\((?:Lectionary for Mass Supplement,\s*)?(\d+[A-Z]?)(?=[-,)])/g)].map((x) => x[1]);
    // "... or, in Year B, ... (17)": the number at the end covers the alternatives too
    if (!lects.length) lects = [...s.body.matchAll(/\((\d+[A-Z]?)\)/g)].map((x) => x[1]).slice(-1);
    const clean = body.replace(/\((?:Lectionary for Mass Supplement,\s*)?\d+[A-Z]?(?:[-,][^)]*)?\)/g, " ").replace(/\s+/g, " ").trim();
    if (/^any readings\b/i.test(clean)) { out.push({ label: s.label, name: s.label ? MASS_NAMES[s.label] : null, lects, slots: [], choice: clean }); continue; }
    const slots = clean.split("/").map((x) => x.trim()).filter(Boolean);
    if (!lects.length && !slots.length) continue;
    out.push({ label: s.label, name: s.label ? MASS_NAMES[s.label] : null, lects, slots });
  }
  // principal Mass: the Day Mass, the Evening Mass of the Lord's Supper, else the first listed
  const pi = out.findIndex((m) => m.label === "Day" || m.label === "Evening Mass of the Lord’s Supper");
  if (pi > 0) out.unshift(...out.splice(pi, 1));
  return out;
}

const lectSet = (s) => new Set(String(s || "").split(/[^0-9A-Z]+/).filter(Boolean));
const WEEKDAYS = { SUN: "Sunday", Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday" };

function optionCanons(ref, v11n) {
  const p = parseRef(ref, nabreMax(v11n));
  if (!p) return null;
  if (p.lettered) return [`${p.book} lettered ${ref}`];
  return p.options.map(canon);
}

function seasonOf(date, marks) {
  // marks: sorted [date, season] boundaries taken from the calendar itself
  let s = null;
  for (const [d, name] of marks) if (date >= d) s = name;
  return s;
}

export async function build(cache) {
  const v11n = loadVersification(cache);
  const bible = loadBible();
  const cal27 = parseCalendar(readFileSync(join(cache, "2027cal.txt"), "utf8"));
  const cal28 = parseCalendar(readFileSync(join(cache, "2028cal.txt"), "utf8"));
  const days = new Map();
  for (const [d, e] of cal27) if (d >= "2026-11-29" && d <= "2027-11-27") days.set(d, e);
  for (const [d, e] of cal28) if (d >= "2027-11-28" && d <= "2027-12-31") days.set(d, e);

  // Season boundaries, read from the calendar entries.
  const marks = [];
  for (const [d, e] of days) {
    const n = e.name.toUpperCase();
    if (n === "FIRST SUNDAY OF ADVENT") marks.push([d, "Advent"]);
    if (/^THE NATIVITY OF THE LORD/.test(n)) marks.push([d, "Christmas"]);
    if (/^THE BAPTISM OF THE LORD/.test(n)) marks.push([d.replace(/\d\d$/, (x) => String(+x + 1).padStart(2, "0")), "Ordinary Time"]);
    if (n === "ASH WEDNESDAY") marks.push([d, "Lent"]);
    if (/^THURSDAY OF HOLY WEEK/.test(n)) marks.push([d, "Paschal Triduum"]);
    if (/^EASTER SUNDAY/.test(n)) marks.push([d, "Easter"]);
    if (/^PENTECOST SUNDAY/.test(n)) marks.push([d.replace(/\d\d$/, (x) => String(+x + 1).padStart(2, "0")), "Ordinary Time"]);
  }
  marks.sort((a, b) => a[0].localeCompare(b[0]));

  // The week each day belongs to, read from the calendar: a Sunday named "Second Sunday of
  // Advent" (or "Fifteenth Sunday in Ordinary Time") starts that week; a Monday marked
  // "(Seventh Week in Ordinary Time)" starts that one.
  const weekOf = new Map();
  let week = null;
  for (const [d, e] of days) {
    const sm = e.name.match(/^([A-Z][a-z]+(?:-[A-Z][a-z]+)?) Sunday (of Advent|of Lent|of Easter|in Ordinary Time)\b/);
    if (e.dow === "SUN") week = sm ? `${sm[1]} Week ${sm[2]}` : null;
    if (e.weekMarker) week = e.weekMarker;
    if (e.dow !== "SUN" && week) weekOf.set(d, week);
  }

  // All archived USCCB pages.
  const pages = [];
  const wb = join(cache, "wb");
  for (const f of readdirSync(wb)) {
    const m = f.match(/^(\d\d)(\d\d)(\d\d)(?:-([A-Za-z0-9-]+?))?(?:\.cfm)?\.html$/);
    if (!m) continue;
    const p = parseUsccbPage(readFileSync(join(wb, f), "utf8"));
    if (!p) continue;
    p.date = `20${m[3]}-${m[1]}-${m[2]}`; p.suffix = m[4] || ""; p.file = f; p.lects = lectSet(p.lect);
    pages.push(p);
  }
  const report = { direct: 0, byLect: 0, calendarOnly: 0, mismatches: [], crossChecked: 0, crossAgree: 0, psalmTest: [], psalmRepaired: [] };

  function pageReadings(p) {
    const list = []; let prev = null, prevSkipped = false;
    for (const r of p.readings) {
      let k = kindOf(r.label, prev);
      // An unlabeled heading: first on the page is the first reading; after an acclamation, the Gospel.
      if (!r.label.trim()) k = !list.length ? "first" : prevSkipped ? "gospel" : undefined;
      prevSkipped = k === null;
      if (k === null) continue;
      if (k === undefined) { report.mismatches.push(`unknown heading "${r.label}" in ${p.file}`); continue; }
      list.push({ kind: k, label: r.label, ref: r.ref, alt: /^or\b/i.test(r.label) || undefined, pageText: r.text, page: p.file });
      prev = k;
    }
    return list;
  }
  const nonPsalmCanons = (p) => {
    const s = new Set();
    for (const r of pageReadings(p)) if (r.kind !== "psalm") for (const c of optionCanons(r.ref, v11n) || [`?${r.ref}`]) s.add(c);
    return s;
  };
  const slotCanons = (m) => m.slots.map((slot) => optionCanons(slot, v11n) || [`?${slot}`]);
  // The page agrees with the calendar when every reading on the page is one of the calendar's
  // options and every calendar slot has at least one of its options on the page.
  const agrees = (pageSet, slots, permitted = slots) => slots.length > 0 && [...pageSet].every((x) => permitted.some((o) => o.includes(x))) && slots.every((o) => o.some((x) => pageSet.has(x)));

  function findPage(date, m, e) {
    const want = slotCanons(m);
    // Alternatives the calendar lists after "or, at an afternoon Mass" etc. may also appear on the page.
    const permitted = want.map((o) => [...o]);
    for (const piece of e.refsText.split(/\s+or,?\s+(?:at an afternoon or evening Mass,|in Year [ABC],)\s*/i).slice(1))
      for (const slot of piece.replace(/\(\d+[A-Z]?\)/g, " ").split("/")) for (const c of optionCanons(slot.trim(), v11n) || []) permitted.push([c]);
    const direct = pages.filter((p) => p.date === date && m.lects.some((l) => p.lects.has(l)));
    const others = pages.filter((p) => p.date !== date && m.lects.every((l) => p.lects.has(l)) && p.lects.size === new Set(m.lects).size);
    others.sort((a, b) => (b.date.startsWith("2021") - a.date.startsWith("2021")) || b.date.localeCompare(a.date));
    const byLect = () => others.find((p) => agrees(nonPsalmCanons(p), want, permitted));
    for (const p of direct) {
      report.crossChecked++;
      if (agrees(nonPsalmCanons(p), want, permitted)) {
        report.crossAgree++;
        // Test of the fallback: would another year's page with the same Lectionary number have
        // given the same psalm?
        const alt = byLect();
        if (alt) {
          const ps = (q) => pageReadings(q).filter((r) => r.kind === "psalm").map((r) => (optionCanons(r.ref, v11n) || [r.ref]).join("|")).join(" / ");
          report.psalmTest.push({ date, page: p.file, other: alt.file, same: ps(p) === ps(alt), a: ps(p), b: ps(alt) });
        }
        return { page: p, how: "direct", others: others.filter((q) => agrees(nonPsalmCanons(q), want, permitted)) };
      }
    }
    if (direct.length) report.mismatches.push(`${date} ${m.label || ""}: archived page ${direct[0].file} differs from the calendar: page [${[...nonPsalmCanons(direct[0])].join(" | ")}] calendar [${want.map((o) => o.join(" or ")).join(" | ")}]`);
    const alt = byLect();
    return alt ? { page: alt, how: "lect", others: others.filter((q) => q !== alt && agrees(nonPsalmCanons(q), want, permitted)) } : null;
  }

  const years = { 2026: {}, 2027: {} };
  const sources = []; // lectionary text on the archived USCCB pages, for check-mass --usccb (kept in the cache only)
  const MASS_SUFFIX = /\s*[-–:·]?\s*(Mass during the Day|Mass during the Night|Mass at Dawn|Vigil Mass|At the Vigil Mass|Evening Mass of the Lord['’]s Supper|Chrism Mass|Mass in the Morning)$/i;
  function mapOne(r) {
    const o = { kind: r.kind };
    if (r.pageText) sources.push({ ref: r.ref, page: r.page, text: r.pageText });
    if (r.label) o.label = r.label;
    if (r.alt) o.alt = true;
    if (!r.ref) { o.ref = null; o.dr = null; o.note = "The psalm reference for this day was not found in an archived USCCB page."; return o; }
    // "A or B": the first is the reading shown; the others are listed beside it.
    const parts = r.ref.split(/\s+or\s+/i);
    o.ref = parts[0];
    if (parts.length > 1) o.or = parts.slice(1).join(" or ");
    const mp = mapReference(r.ref, { v11n, bible });
    o.dr = mp.dr;
    if (mp.dr) { o.drLabel = mp.drLabel; if (mp.differs) o.differs = true; if (mp.partial.length) o.partial = mp.partial; }
    else o.note = mp.note;
    return o;
  }
  function buildDay(date, e) {
    const built = [];
    let title = null, titleFrom = null;
    for (const m of calendarMasses(e)) {
      if (m.choice) { built.push({ name: m.name, lect: (m.choice.match(/no\. (\d+)/) || [, ""])[1], choice: m.choice, readings: [] }); continue; }
      const hit = m.lects.length ? findPage(date, m, e) : null;
      let readings, psalmsMissing = false;
      if (hit) {
        readings = pageReadings(hit.page);
        // A psalm reference misprinted on the page ("Psalm 85:9-10-11-12") is taken from another
        // year's page with the same Lectionary number (the build's psalm test shows they agree).
        readings = readings.map((r) => {
          if (r.kind !== "psalm" || parseRef(r.ref, nabreMax(v11n))) return r;
          for (const q of hit.others) {
            const ps = pageReadings(q).filter((x) => x.kind === "psalm" && parseRef(x.ref, nabreMax(v11n)));
            if (ps.length === 1) { report.psalmRepaired.push(`${date}: "${r.ref}" -> "${ps[0].ref}" (${q.file})`); return { ...ps[0], label: r.label, pageText: undefined }; }
          }
          return r;
        });
        if (hit.how === "direct") report.direct++; else report.byLect++;
        if (!title && hit.how === "direct") { title = hit.page.title.replace(MASS_SUFFIX, ""); titleFrom = "usccb"; }
        if (!title && hit.how === "lect" && /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) (of|within|after) /.test(hit.page.title)
          && hit.page.title.startsWith(WEEKDAYS[e.dow]) && /Weekday/i.test(e.name) && !e.rank) { title = hit.page.title.replace(MASS_SUFFIX, ""); titleFrom = "usccb-lect"; }
      } else {
        report.calendarOnly++;
        const n = m.slots.length;
        const kinds = n === 2 ? ["first", "gospel"] : n === 3 ? ["first", "second", "gospel"] : m.slots.map((_, i) => (i === n - 1 ? "gospel" : i === n - 2 ? "second" : "first"));
        readings = m.slots.map((ref, i) => ({ kind: kinds[i], label: null, ref }));
        if (n === 2 || n === 3) readings.splice(1, 0, { kind: "psalm", label: "Responsorial Psalm", ref: null });
        else psalmsMissing = true;
      }
      const b = { name: m.name, lect: m.lects.join(", "), readings: readings.map(mapOne) };
      if (psalmsMissing) b.psalmsMissing = true;
      built.push(b);
    }
    if (!title && /^(Advent |Lenten |Easter )?Weekday$/.test(e.name) && weekOf.get(date)) {
      title = `${WEEKDAYS[e.dow]} of the ${weekOf.get(date)}`; titleFrom = "calendar-week";
    }
    if (!title) { title = e.name; titleFrom = "calendar"; }
    return { built, title, titleFrom };
  }
  for (const [date, e] of days) {
    const { built, title, titleFrom } = buildDay(date, e);
    const entry = { title, rank: e.rank ? e.rank.replace(/\s*\[.*$/, "") : undefined, season: seasonOf(date, marks), colour: e.colour || undefined };
    if (e.optional.length) entry.optional = e.optional.join("; ").split(/;\s*/).map((x) => x.replace(/^USA:\s*/, "").trim()).filter(Boolean);
    if (e.region) entry.region = e.region;
    const main = built[0] || { readings: [], lect: "" };
    if (main.name) entry.mass = main.name;
    entry.lect = main.lect;
    if (main.choice) entry.choice = main.choice;
    if (main.psalmsMissing) entry.psalmsMissing = true;
    entry.readings = main.readings;
    const more = built.slice(1).map((b) => ({ name: b.name, lect: b.lect, ...(b.choice ? { choice: b.choice } : {}), ...(b.psalmsMissing ? { psalmsMissing: true } : {}), readings: b.readings }));
    for (const v of e.variants || []) {
      const vb = buildDay(date, v);
      for (const b of vb.built) more.push({ name: `${vb.title}${b.name ? " · " + b.name : ""}`, region: v.region, lect: b.lect, ...(b.psalmsMissing ? { psalmsMissing: true } : {}), readings: b.readings });
    }
    if (more.length) entry.masses = more;
    entry.titleSource = titleFrom;
    years[date.slice(0, 4)][date] = entry;
  }
  const outDir = join(ROOT, "data", "mass");
  mkdirSync(outDir, { recursive: true });
  for (const [y, obj] of Object.entries(years)) writeFileSync(join(outDir, `${y}.json`), JSON.stringify(obj, null, 1) + "\n");
  // summary
  let mapped = 0, unmapped = 0;
  const byBook = {};
  for (const obj of Object.values(years)) for (const e of Object.values(obj)) for (const r of [...e.readings, ...(e.masses || []).flatMap((m) => m.readings)]) {
    const book = r.dr ? r.dr[0].book : null;
    if (r.dr) mapped++; else unmapped++;
    const key = book || (r.ref ? (r.ref.match(/^(\d\s)?[A-Za-z ]+?(?=\s+[0-9A-F]+:)/) || [r.ref])[0] : "(psalm missing)");
    byBook[key] ||= { mapped: 0, unmapped: 0 }; byBook[key][r.dr ? "mapped" : "unmapped"]++;
  }
  const seenSrc = new Set();
  writeFileSync(join(cache, "mass-sources.json"), JSON.stringify(sources.filter((x) => !seenSrc.has(x.ref + x.page) && seenSrc.add(x.ref + x.page))));
  writeFileSync(join(cache, "build-report.json"), JSON.stringify({ ...report, mapped, unmapped, byBook }, null, 1));
  console.log(`days ${days.size}; masses from archived page of the same date ${report.direct}, from another year's page with the same Lectionary number ${report.byLect}, calendar only ${report.calendarOnly}`);
  console.log(`same-date pages cross-checked against the calendar: ${report.crossAgree}/${report.crossChecked} agree`);
  console.log(`readings mapped ${mapped}, unmapped ${unmapped}`);
  const pt = report.psalmTest;
  console.log(`psalm fallback test: on ${pt.filter((x) => x.same).length}/${pt.length} dates with their own archived page, another year's page with the same Lectionary number gives the same psalm`);
  for (const x of report.psalmRepaired) console.log(`  psalm reference misprinted on the page, taken from another year: ${x}`);
  for (const x of pt.filter((x) => !x.same)) console.log(`  ! psalm differs ${x.date}: ${x.a} (own page) vs ${x.b} (${x.other})`);
  for (const m of report.mismatches.slice(0, 40)) console.log("  !", m);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = process.argv.slice(2);
  const cache = args.includes("--cache") ? args[args.indexOf("--cache") + 1] : "/tmp/mass-cache";
  if (args[0] === "fetch") await fetchAll(cache);
  else if (args[0] === "build") await build(cache);
  else { console.error("usage: node tools/build-mass.mjs fetch|build [--cache DIR]"); process.exit(2); }
}
