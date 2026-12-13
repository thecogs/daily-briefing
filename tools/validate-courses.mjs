#!/usr/bin/env node
// Validates courses/*.json against the format in AGENTS.md.
// Usage: node tools/validate-courses.mjs [course-id ...]   (no ids = everything in courses/index.json)
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "courses");
const ids = process.argv.slice(2).length
  ? process.argv.slice(2)
  : JSON.parse(readFileSync(join(root, "index.json"), "utf8")).courses;

let errors = 0, warnings = 0;
const err = (where, msg) => { errors++; console.log(`ERROR  ${where}: ${msg}`); };
const warn = (where, msg) => { warnings++; console.log(`warn   ${where}: ${msg}`); };
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const words = (s) => (String(s).match(/\S+/g) || []).length;
const BAD_MARKUP = /<[a-zA-Z/][^>]*>|\]\(|^#{1,6}\s/m;
// Subject colours defined in index.html ([data-subj="..."]) and accepted by learn.js. Keep the three lists in step.
const COLORS = ["oxblood", "navy", "plum", "gold", "forest", "teal", "brick"];

function blockText(b) {
  switch (b.type) {
    case "p": case "h": case "quote": case "say": return [b.text, b.cite, b.translation];
    case "callout": return [b.label, b.text];
    case "list": return b.items || [];
    case "terms": case "pairs": return (b.items || []).flat();
    default: return [];
  }
}

function checkBlock(w, b) {
  if (!b || typeof b !== "object") return err(w, "block is not an object");
  const pairList = () => Array.isArray(b.items) && b.items.length > 0 &&
    b.items.every((p) => Array.isArray(p) && p.length === 2 && p.every(isStr));
  switch (b.type) {
    case "p": case "h": if (!isStr(b.text)) err(w, `${b.type} needs text`); break;
    case "quote": if (!isStr(b.text)) err(w, "quote needs text"); break;
    case "callout": if (!isStr(b.label) || !isStr(b.text)) err(w, "callout needs label and text"); break;
    case "list": if (!Array.isArray(b.items) || !b.items.length || !b.items.every(isStr)) err(w, "list needs string items"); break;
    case "terms": if (!pairList()) err(w, "terms needs [term, definition] pairs"); break;
    case "pairs": if (!pairList()) err(w, "pairs needs [original, translation] pairs"); break;
    case "say": if (!isStr(b.text) || !isStr(b.lang)) err(w, "say needs text and lang"); break;
    default: err(w, `unknown block type "${b.type}"`);
  }
  for (const t of blockText(b)) if (t && BAD_MARKUP.test(t)) err(w, "HTML, links or markdown headings are not allowed in text");
}

function checkQuestion(w, q) {
  if (!q || typeof q !== "object") return err(w, "question is not an object");
  if (!isStr(q.q)) err(w, "question needs q");
  if (!isStr(q.explain)) err(w, "question needs explain");
  if (q.type === "mcq") {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 5 || !q.options.every(isStr)) err(w, "mcq needs 2 to 5 string options");
    else {
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) err(w, "mcq answer must index an option");
      if (new Set(q.options.map((o) => o.trim().toLowerCase())).size !== q.options.length) err(w, "mcq has duplicate options");
    }
  } else if (q.type === "fill") {
    if (!isStr(q.q) || !q.q.includes("___")) err(w, "fill question needs ___ in q");
    if (!Array.isArray(q.answers) || !q.answers.length || !q.answers.every(isStr)) err(w, "fill needs answers");
  } else err(w, `unknown question type "${q.type}"`);
}

for (const id of ids) {
  if (["study", "markets", "cases", "review", "notes", "recall"].includes(id)) err(id, "id is reserved by a Learn route");
  const file = join(root, `${id}.json`);
  if (!existsSync(file)) { err(id, "file missing"); continue; }
  let c;
  try { c = JSON.parse(readFileSync(file, "utf8")); } catch (e) { err(id, `invalid JSON: ${e.message}`); continue; }
  if (c.id !== id) err(id, `id field "${c.id}" does not match file name`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) err(id, "id must be lowercase kebab-case");
  for (const f of ["title", "emoji", "tagline", "description", "level"]) if (!isStr(c[f])) err(id, `missing ${f}`);
  if (isStr(c.tagline) && c.tagline.length > 90) warn(id, "tagline over 90 characters");
  if (c.color === undefined) warn(id, `no color; the course will use the main accent (pick one of ${COLORS.join(", ")})`);
  else if (!COLORS.includes(c.color)) err(id, `color must be one of ${COLORS.join(", ")} (got ${JSON.stringify(c.color)})`);
  if (!Array.isArray(c.units) || !c.units.length) { err(id, "no units"); continue; }

  const seen = new Set();
  let lessons = 0, questions = 0, answerSpots = [];
  for (const u of c.units) {
    const uw = `${id}/${u.id}`;
    if (!isStr(u.id) || !isStr(u.title) || !isStr(u.summary)) err(uw, "unit needs id, title, summary");
    if (!Array.isArray(u.lessons) || !u.lessons.length) { err(uw, "unit has no lessons"); continue; }
    const kinds = u.lessons.map((l) => l.kind).join(",");
    if (kinds !== "bite,bite,bite,bite,deep") warn(uw, `unit shape is ${kinds}; expected four bites then one deep`);
    for (const l of u.lessons) {
      const lw = `${id}/${l.id}`;
      lessons++;
      if (!isStr(l.id) || !/^[a-z0-9-]+$/.test(l.id)) err(lw, "lesson id must be lowercase letters, digits, hyphens");
      if (seen.has(l.id)) err(lw, "duplicate lesson id");
      seen.add(l.id);
      for (const f of ["title", "hook"]) if (!isStr(l[f])) err(lw, `missing ${f}`);
      if (l.kind !== "bite" && l.kind !== "deep") err(lw, 'kind must be "bite" or "deep"');
      if (!Number.isInteger(l.minutes) || l.minutes < 1) err(lw, "minutes must be a positive integer");
      if (!Array.isArray(l.takeaways) || l.takeaways.length < 2 || l.takeaways.length > 4 || !l.takeaways.every(isStr)) err(lw, "needs 2 to 4 takeaways");
      if (!Array.isArray(l.body) || !l.body.length) { err(lw, "no body"); continue; }
      l.body.forEach((b, i) => checkBlock(`${lw} body[${i}]`, b));
      const n = l.body.reduce((s, b) => s + blockText(b).reduce((t, x) => t + words(x || ""), 0), 0);
      // Human-text-only courses (they carry `sources`) are long reads and may have no quiz.
      const humanText = Array.isArray(c.sources);
      const [lo, hi] = l.kind === "deep" ? [900, humanText ? 3500 : 2000] : [250, humanText ? 1400 : 650];
      if (n < lo * 0.9 || n > hi * 1.15) warn(lw, `${n} words; a ${l.kind} lesson should be ${lo} to ${hi}`);
      const [qlo, qhi] = l.kind === "deep" ? [6, 8] : [3, 4];
      const noQuiz = humanText && Array.isArray(l.quiz) && l.quiz.length === 0;
      if (!noQuiz && (!Array.isArray(l.quiz) || l.quiz.length < qlo || l.quiz.length > qhi)) err(lw, `a ${l.kind} lesson needs ${qlo} to ${qhi} quiz questions`);
      (l.quiz || []).forEach((q, i) => {
        questions++;
        checkQuestion(`${lw} quiz[${i}]`, q);
        if (q && q.type === "mcq" && Number.isInteger(q.answer)) answerSpots.push(q.answer);
      });
    }
  }
  const first = answerSpots.filter((a) => a === 0).length;
  if (answerSpots.length >= 10 && (first / answerSpots.length > 0.45)) warn(id, `${first} of ${answerSpots.length} mcq answers are the first option; vary the position`);
  console.log(`ok     ${id}: ${c.units.length} units, ${lessons} lessons, ${questions} questions`);
}

console.log(`\n${errors} error(s), ${warnings} warning(s)`);
process.exit(errors ? 1 : 0);
