#!/usr/bin/env node
// Checks data/mass/<year>.json.
//
//   node tools/check-mass.mjs
//       Structure: every day has a title and readings; every reading has a lectionary
//       reference and either Douay-Rheims ranges or a note saying why not; every range
//       exists, verse by verse, in data/bible. Must pass with no errors.
//
//   node tools/check-mass.mjs --semantic --kjv <engkjvcpb_vpl.txt> [--cache /tmp/mass-cache]
//       Text check: for every mapped reading, takes the same lectionary verses from the
//       King James Version (public domain, modern verse numbering; eBible.org "engkjvcpb"
//       verse-per-line file, eBible.org/Scriptures/engkjvcpb_vpl.zip) and confirms that the
//       Douay-Rheims verses mapped to it are the same passage: the passage must match the KJV
//       better than the same passage moved one or two verses, and its first and last verse
//       must not match a neighbouring Douay verse much better. Prints the pass rate and every
//       failure. A failure must be fixed, unmapped, or read and recorded in REVIEWED before
//       the data is accepted.
//
//   node tools/check-mass.mjs --usccb [--cache /tmp/mass-cache]
//       Second witness, against the lectionary text on the archived USCCB pages (see below).
//       Advisory: read every reading it lists.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRef, nabreMax, loadVersification, loadBible, nabreVerseToDr } from "./build-mass.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const bible = loadBible();
let errors = 0;
const err = (m) => { errors++; console.error("ERROR " + m); };

// Word overlap between two texts in different English translations: content words, crudely
// stemmed, shared / size of the smaller set.
const STOP = new Set("a an and the of to in on at by for with from that this these those is are was were be been being it its he she they them their his her him i me my we us our you your ye thee thou thy thine shall shalt will would not no nor but or as so if then than there which who whom what when whereby unto upon into out up down all also even have has had hath do did doth dost said say saith one also any every let o oh lo behold because therefore wherefore yea".split(" "));
const stem = (w) => w.replace(/(eth|est|ing|ed|es|s|e|y)$/, "").replace(/(i|ie)$/, "");
const words = (t) => (t || "").toLowerCase().replace(/[’']s\b/g, "").replace(/[^a-z ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map(stem);
const sim = (a, b) => { const A = new Set(words(a)), B = new Set(words(b)); if (!A.size || !B.size) return 0; let n = 0; for (const x of A) if (B.has(x)) n++; return n / Math.min(A.size, B.size); };

// ---------------- structure ----------------
const years = {};
for (const y of ["2026", "2027"]) {
  const f = join(ROOT, "data", "mass", `${y}.json`);
  if (!existsSync(f)) { err(`missing ${f}`); continue; }
  years[y] = JSON.parse(readFileSync(f, "utf8"));
}
const KINDS = new Set(["first", "psalm", "second", "gospel"]);
const allReadings = [];
for (const [y, obj] of Object.entries(years)) {
  for (const [date, e] of Object.entries(obj)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !date.startsWith(y)) { err(`${y}: bad key ${date}`); continue; }
    if (!e.title || typeof e.title !== "string") err(`${date}: no title`);
    if (!Array.isArray(e.readings)) { err(`${date}: no readings`); continue; }
    const groups = [{ name: e.mass || null, readings: e.readings }, ...(e.masses || [])];
    for (const g of groups) for (const r of g.readings) {
      const where = `${date}${g.name ? " (" + g.name + ")" : ""} ${r.kind} ${r.ref}`;
      if (!KINDS.has(r.kind)) err(`${where}: bad kind`);
      if (r.dr === null) { if (!r.note) err(`${where}: unmapped without a note`); allReadings.push({ date, r }); continue; }
      if (!r.ref) err(`${where}: mapped without a lectionary reference`);
      if (!Array.isArray(r.dr) || !r.dr.length) { err(`${where}: dr must be a non-empty array or null`); continue; }
      for (const d of r.dr) {
        if (!bible.ids.includes(d.book)) { err(`${where}: unknown book ${d.book}`); continue; }
        if (!(d.from >= 1 && d.to >= d.from)) { err(`${where}: bad range ${JSON.stringify(d)}`); continue; }
        for (let v = d.from; v <= d.to; v++) if (!bible.has(d.book, d.chapter, v)) err(`${where}: ${d.book} ${d.chapter}:${v} not in data/bible`);
      }
      allReadings.push({ date, r });
    }
  }
}
const mappedN = allReadings.filter((x) => x.r.dr).length;
console.log(`structure: ${Object.values(years).reduce((n, o) => n + Object.keys(o).length, 0)} days, ${allReadings.length} readings, ${mappedN} mapped, ${allReadings.length - mappedN} unmapped, ${errors} error(s)`);

// ---------------- semantic ----------------
if (args.includes("--semantic")) {
  const cache = opt("--cache", "/tmp/mass-cache");
  const kjvPath = opt("--kjv");
  if (!kjvPath) { console.error("--semantic needs --kjv <engkjvcpb_vpl.txt>"); process.exit(2); }
  const v11n = loadVersification(cache);
  const eng = JSON.parse(readFileSync(join(cache, "v11n", "eng.json"), "utf8"));
  const org = JSON.parse(readFileSync(join(cache, "v11n", "org.json"), "utf8"));
  const expand = (key) => { const m = key.match(/^([0-9A-Z]{3}) (\d+):(\d+)(?:-(\d+))?$/); if (!m) return []; const o = []; for (let v = +m[3]; v <= +(m[4] || m[3]); v++) o.push(`${m[1]} ${m[2]}:${v}`); return o; };
  // original -> English (KJV) numbering
  const orgToEng = new Map(); const engMapped = new Set();
  for (const [k, v] of Object.entries(eng.mappedVerses)) {
    const a = expand(k), b = expand(v); if (!a.length || !b.length) continue;
    if (a.length === b.length) a.forEach((x, i) => { (orgToEng.get(b[i]) || orgToEng.set(b[i], []).get(b[i])).push(x); engMapped.add(x); });
    else for (const x of a) for (const y of b) { (orgToEng.get(y) || orgToEng.set(y, []).get(y)).push(x); engMapped.add(x); }
  }
  // Greek Daniel 3:24-90 (= NABRE) -> Song of the Three (S3Y), as org.json gives it
  const dagToS3y = new Map();
  for (const [k, v] of Object.entries(org.mappedVerses)) { const a = expand(k), b = expand(v); if (a.length === b.length) a.forEach((x, i) => dagToS3y.set(b[i], x)); }
  const KJV_CODE = { SNG: "SOL", EZK: "EZE", JOL: "JOE", NAM: "NAH", MRK: "MAR", JHN: "JOH", PHP: "PHI", JAS: "JAM", "1JN": "1JO", "2JN": "2JO", "3JN": "3JO", S3Y: "PRA", SUS: "SUS", BEL: "BEL" };
  const kjv = new Map();
  for (const line of readFileSync(kjvPath, "utf8").split("\n")) { const m = line.match(/^(\S+) (\d+):(\d+) (.*)$/); if (m) kjv.set(`${m[1]} ${m[2]}:${m[3]}`, m[4]); }
  const nabreToKjv = (code, c, v) => {
    let keys;
    if (code === "DAN" && c === 3 && v >= 24 && v <= 90) keys = [dagToS3y.get(`DAG 3:${v}`)].filter(Boolean);
    else if (code === "DAN" && c === 3 && v >= 91) keys = [v <= 97 ? `DAN 3:${v - 67}` : `DAN 3:${v - 67}`];
    else if (code === "DAN" && c === 13) keys = [`SUS 1:${v}`];
    else if (code === "DAN" && c === 14) keys = [`BEL 1:${v}`];
    else keys = [`${code} ${c}:${v}`];
    const out = [];
    for (const k of keys) {
      if (/^(S3Y|SUS|BEL)/.test(k)) { out.push(k); continue; }
      if (orgToEng.has(k)) out.push(...orgToEng.get(k)); else if (!engMapped.has(k)) out.push(k);
    }
    return out.map((k) => { const [b, cv] = k.split(" "); return `${KJV_CODE[b] || b} ${cv}`; });
  };
  const drText = (book, c, v) => bible.text(book, c, v);
  // Score one reading with the Douay verses shifted by k (k = 0 is the mapping as built).
  // Returns per-verse scores; S(k) is their mean.
  const score = (r, verses, k) => {
    const per = [];
    for (const x of verses) {
      const kk = nabreToKjv(x.book, x.c, x.v).map((q) => kjv.get(q)).filter(Boolean).join(" ");
      const targets = nabreVerseToDr(v11n, x.book, x.c, x.v) || [];
      if (!kk || !targets.length) continue;
      const drBook = r.dr.find((d) => d.chapter === targets[0][1])?.book || r.dr[0].book;
      const dd = targets.map(([, c, v]) => drText(drBook, c, v + k)).join(" ");
      per.push({ v: `${x.c}:${x.v}`, s: dd ? sim(kk, dd) : 0, kk, drBook, c: targets[0][1], dv: targets[0][2] });
    }
    return per;
  };
  const mean = (a) => a.reduce((n, x) => n + x.s, 0) / Math.max(1, a.length);
  // Readings the test flags that were read side by side and found correct. The reason says why
  // the word comparison with the KJV is misleading there. Keyed by the Douay reference.
  const REVIEWED = {
    "Judges 9:6-15": "Douay 9:15 is the bramble's answer, the same verse as KJV 9:15; the neighbouring verse shares more words by chance.",
    "1 Machabees 1:11-16, 43-45, 57-60, 65-66": "KJV 1:62-63 together are Douay 1:65-66 (the Vulgate divides the sentence at another point); the reading ends at the same words.",
    "Psalm 3:2-7": "The KJV file prints the psalm's title inside its verse 1; Douay 3:2, like the lectionary's 3:2, is the first verse after the title.",
    "Daniel 3:68-74": "The KJV Apocrypha follows the Greek order of the canticle; the lectionary text on the USCCB page (dew and rain, frost and chill, ice and snow, nights and days, light and darkness, lightnings and clouds, let the earth) follows the Douay order of verses 68-74.",
  };
  let checked = 0, passed = 0, shiftCaught = 0, reviewed = 0; const fails = []; const byBook = {};
  for (const { date, r } of allReadings) {
    if (!r.dr) continue;
    const p = parseRef(r.ref, nabreMax(v11n));
    if (!p || p.lettered) continue;
    const verses = p.options[0];
    const s0 = score(r, verses, 0);
    if (!s0.length) continue;
    const S = Object.fromEntries([-2, -1, 1, 2].map((k) => [k, mean(score(r, verses, k))]));
    const m0 = mean(s0);
    const bestShift = Math.max(...Object.values(S));
    // (a) the passage as mapped must match the KJV better than the same passage moved 1 or 2 verses
    const passageOk = m0 >= 0.3 && m0 > bestShift;
    // (b) the first and last verse must not belong to a neighbouring Douay verse instead
    const bounds = [s0[0], s0[s0.length - 1]];
    const badBounds = [];
    for (const b of bounds) {
      const nb = Math.max(0, ...[-1, 1].map((k) => { const t = drText(b.drBook, b.c, b.dv + k); return t ? sim(b.kk, t) : 0; }));
      if (nb >= 0.5 && nb - b.s >= 0.25) badBounds.push(`${b.v} (${b.s.toFixed(2)} vs neighbour ${nb.toFixed(2)})`);
    }
    let ok = passageOk && !badBounds.length;
    if (!ok && REVIEWED[r.drLabel]) { ok = true; reviewed++; }
    checked++; if (ok) passed++;
    if (m0 > S[1] && m0 > S[-1]) shiftCaught++;
    const bk = r.dr[0].book; byBook[bk] ||= { checked: 0, passed: 0 }; byBook[bk].checked++; if (ok) byBook[bk].passed++;
    if (!ok) fails.push(`${date} ${r.ref} -> ${r.drLabel}: match ${m0.toFixed(2)}, best shifted ${bestShift.toFixed(2)}${badBounds.length ? "; boundary " + badBounds.join(", ") : ""}`);
  }
  console.log(`semantic: ${passed}/${checked} mapped readings confirmed against the KJV (${(100 * passed / Math.max(1, checked)).toFixed(1)}%), ${passed - reviewed} by the test alone and ${reviewed} after review (listed in REVIEWED)`);
  console.log(`  power: in ${shiftCaught}/${checked} readings the mapped passage beats the same passage shifted one verse either way, so an off-by-one mapping would have been caught`);
  for (const [b, s] of Object.entries(byBook).sort()) if (s.passed < s.checked) console.log(`  ${b}: ${s.passed}/${s.checked}`);
  for (const f of fails) console.log("  FAIL " + f);
  if (fails.length) errors += fails.length;
}
// ---------------- second witness: the lectionary's own text ----------------
//   node tools/check-mass.mjs --usccb [--cache /tmp/mass-cache]
// For every mapped reading that came from an archived USCCB page, compares the Douay verses with
// the lectionary (NABRE) text printed on that page (cached by the build, never stored in data/).
// The first and last Douay verse must match the beginning and end of the lectionary text better
// than the verse before or after them does.
if (args.includes("--usccb")) {
  const cache = opt("--cache", "/tmp/mass-cache");
  const sources = JSON.parse(readFileSync(join(cache, "mass-sources.json"), "utf8"));
  const byRef = new Map();
  for (const { r } of allReadings) if (r.dr) byRef.set(r.ref + (r.or ? " or " + r.or : ""), r);
  const firstWords = (t, n) => t.split(/\s+/).slice(0, n).join(" ");
  const lastWords = (t, n) => t.split(/\s+/).slice(-n).join(" ");
  let n = 0, ok = 0; const bad = [];
  for (const src of sources) {
    const r = byRef.get(src.ref);
    if (!r) continue;
    let t = src.text;
    if (r.kind === "psalm") {
      const m = t.match(/^R\.\s*(?:\([^)]*\))?\s*([^.!?]*[.!?])/);
      if (m && m[1].trim().length > 3) t = t.split(m[1].trim()).join(" ");
      t = t.replace(/\bor:\s*R\.\s*Alleluia\.?/gi, " ").replace(/\bR\.\s*(\([^)]*\))?/g, " ");
    }
    const first = r.dr[0], last = r.dr[r.dr.length - 1];
    const v = (d, c, x) => bible.text(d.book, c, x);
    const head = firstWords(t, 40), tail = lastWords(t, 40);
    const s0 = sim(head, v(first, first.chapter, first.from)), sPrev = sim(head, v(first, first.chapter, first.from - 1)), sNext = sim(head, v(first, first.chapter, first.from + 1));
    const e0 = sim(tail, v(last, last.chapter, last.to)), eNext = sim(tail, v(last, last.chapter, last.to + 1)), ePrev = sim(tail, v(last, last.chapter, last.to - 1));
    const whole = sim(t, r.dr.map((d) => { let x = ""; for (let i = d.from; i <= d.to; i++) x += " " + v(d, d.chapter, i); return x; }).join(" "));
    // a single-verse range has no inner neighbour to beat
    const startOk = s0 >= sPrev && (first.to > first.from || r.dr.length > 1 ? true : s0 >= sNext);
    const endOk = e0 >= eNext && (last.to > last.from || r.dr.length > 1 ? true : e0 >= ePrev);
    n++;
    if (startOk && endOk && whole >= 0.3) ok++;
    else bad.push(`${src.ref} -> ${r.drLabel}: start ${s0.toFixed(2)} (verse before ${sPrev.toFixed(2)}), end ${e0.toFixed(2)} (verse after ${eNext.toFixed(2)}), overlap ${whole.toFixed(2)} [${src.page}]`);
  }
  console.log(`usccb: ${ok}/${n} mapped readings start and end where the lectionary text on the USCCB page starts and ends (${(100 * ok / Math.max(1, n)).toFixed(1)}%)`);
  for (const b of bad) console.log("  CHECK " + b);
}
process.exit(errors ? 1 : 0);
