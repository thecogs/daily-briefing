#!/usr/bin/env node
// Validates data/french-stories.json (the French story of the day on Today) against the format in AGENTS.md.
// Usage: node tools/validate-stories.mjs [path]   (default: data/french-stories.json)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const file = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "..", "data", "french-stories.json");

let errors = 0, warnings = 0;
const err = (where, msg) => { errors++; console.log(`ERROR  ${where}: ${msg}`); };
const warn = (where, msg) => { warnings++; console.log(`warn   ${where}: ${msg}`); };
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const words = (s) => (String(s).match(/\S+/g) || []).length;
const BAD_MARKUP = /<[a-zA-Z/][^>]*>|\]\(|^#{1,6}\s/m;
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEYS = new Set(["id", "title", "when", "paragraphs", "glossary", "quiz", "source", "further"]);

function text(w, v) { if (isStr(v) && BAD_MARKUP.test(v)) err(w, "HTML, links or markdown headings are not allowed in text"); }

function checkQuestion(w, q) {
  if (!q || typeof q !== "object") return err(w, "question is not an object");
  if (!isStr(q.q)) err(w, "question needs q");
  if (!isStr(q.explain)) err(w, "question needs explain");
  if (q.type === "mcq") {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 5 || !q.options.every(isStr)) err(w, "mcq needs 2 to 5 string options");
    else {
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) err(w, "mcq answer must index an option");
      if (new Set(q.options.map((o) => o.trim().toLowerCase())).size !== q.options.length) err(w, "mcq has duplicate options");
      q.options.forEach((o, i) => text(`${w} option ${i}`, o));
    }
  } else if (q.type === "fill") {
    if (!isStr(q.q) || !q.q.includes("___")) err(w, "fill question needs ___ in q");
    if (!Array.isArray(q.answers) || !q.answers.length || !q.answers.every(isStr)) err(w, "fill needs a non-empty answers array of strings");
  } else err(w, `unknown question type "${q.type}" (mcq or fill)`);
  text(w, q.q); text(w, q.explain);
}

let list;
try { list = JSON.parse(readFileSync(file, "utf8")); }
catch (e) { console.log(`ERROR  ${file}: ${e.code === "ENOENT" ? "file not found" : "not valid JSON (" + e.message + ")"}`); process.exit(1); }

if (!Array.isArray(list)) { console.log(`ERROR  ${file}: the top level must be an array of stories`); process.exit(1); }
if (!list.length) err(file, "no stories");

const seen = new Set();
list.forEach((s, i) => {
  const w = `story ${i}${s && isStr(s.id) ? ` (${s.id})` : ""}`;
  if (!s || typeof s !== "object" || Array.isArray(s)) return err(w, "is not an object");
  for (const k of Object.keys(s)) if (!KEYS.has(k)) warn(w, `unknown field "${k}" is ignored`);

  if (!isStr(s.id) || !ID_RE.test(s.id)) err(w, "id must be lowercase kebab-case");
  else if (seen.has(s.id)) err(w, "duplicate id"); else seen.add(s.id);
  if (!isStr(s.title)) err(w, "needs a title"); else text(`${w} title`, s.title);
  if (!isStr(s.when)) err(w, "needs when (for example \"mars 2019\")"); else text(`${w} when`, s.when);

  if (!Array.isArray(s.paragraphs) || !s.paragraphs.length || !s.paragraphs.every(isStr)) err(w, "paragraphs must be a non-empty array of strings");
  else {
    s.paragraphs.forEach((p, k) => text(`${w} paragraph ${k}`, p));
    const n = s.paragraphs.reduce((t, p) => t + words(p), 0);
    if (n < 60) warn(w, `story is short (${n} words)`);
    if (n > 450) warn(w, `story is long for a Today tile (${n} words)`);
  }

  if (!Array.isArray(s.glossary) || !s.glossary.length) err(w, "glossary must be a non-empty array of [expression, meaning] pairs");
  else s.glossary.forEach((g, k) => {
    if (!Array.isArray(g) || g.length !== 2 || !g.every(isStr)) err(`${w} glossary ${k}`, "must be [expression, meaning]");
    else g.forEach((t) => text(`${w} glossary ${k}`, t));
  });

  if (!Array.isArray(s.quiz) || !s.quiz.length) err(w, "quiz must be a non-empty array of questions");
  else {
    s.quiz.forEach((q, k) => checkQuestion(`${w} quiz ${k}`, q));
    if (s.quiz.length < 3 || s.quiz.length > 6) warn(w, `quiz has ${s.quiz.length} questions (3 to 6 suits the tile)`);
  }

  if ("further" in s && !Array.isArray(s.further)) err(w, "further must be a list of sources");
  for (const source of [s.source, ...(Array.isArray(s.further) ? s.further : [])]) {
    if (!isStr(source?.name)) err(w, "source needs a name");
    if (!isStr(source?.url) || !/^https?:\/\/\S+$/i.test(source.url)) err(w, "source url must be an http(s) link");
    else if (source !== s.source && !/^https:/i.test(source.url)) err(w, "additional sources need HTTPS links");
  }
});

console.log(`\n${list.length} ${list.length === 1 ? "story" : "stories"}, ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}.`);
process.exit(errors ? 1 : 0);
