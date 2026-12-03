# Daily Briefing: agent guide

A static site on GitHub Pages. No build step, no framework, no package manager. `index.html` is the app shell, `learn.js` and `learn.css` are the learning center, and every course is one JSON file in `courses/`.

## Adding a course

When the owner says what they want to learn:

1. Agree the scope in a sentence or two (subject, starting level, what they want to be able to do at the end).
2. Write `courses/<id>.json` in the format below. `<id>` is lowercase kebab-case and matches the `id` field.
3. Add the id to `courses/index.json` (the order there is the order in the app).
4. Run `node tools/validate-courses.mjs`. It must pass with no errors.
5. Serve the folder (`python3 -m http.server 8080`) and open the course at `http://localhost:8080/#learn/<id>`. On localhost the app skips sign-in.

To extend a course, append units or lessons. Never change or reuse an existing lesson `id`: progress is stored against `<course id>/<lesson id>`.

## Course format

```json
{
  "id": "example-course",
  "title": "Short course title",
  "emoji": "🧪",
  "tagline": "One line that makes someone want to start (under 90 characters).",
  "description": "Two or three sentences: what it covers and what you can do afterwards.",
  "level": "Beginner",
  "units": [
    {
      "id": "u1",
      "title": "Unit title",
      "summary": "One sentence on what this unit gets you.",
      "lessons": [
        {
          "id": "u1-l1",
          "title": "Lesson title",
          "kind": "bite",
          "minutes": 5,
          "hook": "One-sentence teaser shown on cards.",
          "body": [ { "type": "p", "text": "..." } ],
          "takeaways": ["...", "..."],
          "quiz": [ { "type": "mcq", "q": "...", "options": ["...", "..."], "answer": 0, "explain": "..." } ]
        }
      ]
    }
  ]
}
```

### Shape of a course

- A unit is four `bite` lessons followed by one `deep` capstone lesson. A first version of a course has four units (20 lessons).
- `bite`: one idea, 250 to 650 words of body, `minutes` 5 to 8, three or four quiz questions.
- `deep`: 900 to 2000 words of body, `minutes` 15 to 25, six to eight quiz questions. It pulls the unit together and goes further; it is not a recap.
- Use the upper half of those ranges for science, medicine and history, which are pitched at an advanced level (see the writing standard).
- Every lesson has two to four `takeaways`, each one sentence.

### Body blocks

| `type` | Fields | Use |
|---|---|---|
| `p` | `text` | Paragraph |
| `h` | `text` | Sub-heading inside a lesson |
| `list` | `items` (strings) | Bulleted list |
| `quote` | `text`, optional `cite` | Quotation; `\n` keeps line breaks (verse) |
| `callout` | `label`, `text` | A boxed aside: "Try it", "Common mistake", "Why it matters" |
| `terms` | `items` (`[term, definition]` pairs) | Vocabulary or key terms |
| `pairs` | `items` (`[original, translation]` pairs), optional `lang` | Example sentences; with `lang` (for example `fr-FR`) each gets a listen button |
| `say` | `text`, `lang`, optional `translation` | A passage to listen to, with the translation hidden until asked for |

Text fields are plain text. The only markup is `**bold**` and `*italic*`. No HTML, no links, no markdown headings.

### Quiz questions

- `mcq`: `q`, `options` (two to five strings), `answer` (zero-based index of the right option), `explain`.
- `fill`: `q` containing `___`, `answers` (every accepted answer; matching ignores case, accents and surrounding spaces), `explain`.

Every question has an `explain` that teaches: say why the right answer is right, in one to three sentences. Questions test understanding of the lesson, not recall of a stray number. Wrong options must be plausible. Vary where the right option sits.

## Writing standard

- Write for one curious adult who is doing this for fun. Open with something concrete: a story, a puzzle, a surprising case. Explain it, then name the idea. No textbook drone, no filler, no "in this lesson we will".
- Pitch it high. The reader is a well-read adult, not a school pupil: aim at a strong upper-level university course told by a first-rate writer. Give the real mechanisms, the key experiments or sources and how they showed what they showed, the technical vocabulary (defined once, in passing), and the live debates. Never simplify to the point of being wrong.
- Accuracy over colour. State only what is well established; where experts disagree or a popular claim is a myth, say so. Never invent quotations, dates, statistics or study results.
- Quote only public-domain text (poems and prose whose authors died before 1955). Describe modern works instead of quoting them.
- Scripture is always the Catholic Bible: the Douay-Rheims (Challoner revision), with its 73 books, book names and Psalm numbering. Scripture text is never generated, paraphrased, completed or typed from memory, anywhere in a course, the app or its copy. It is copied by script or by hand from a fetched copy of the Douay-Rheims and checked against it. The daily verses are built this way: curate `data/verse-refs.txt`, then run `node tools/build-verses.mjs /path/to/pg8300.txt` (Project Gutenberg ebook 8300) to write `data/verses.json`.
- Medicine and health courses teach how the body works. They are not advice; do not tell the reader what to take or do about a condition.
- Each lesson stands on its own but builds on the ones before it.

## Human-text-only courses

Scripture, poetry and literature courses (`scripture-study`, `poetry-and-literature`, and any new course on those subjects) contain no AI-written reading text. In these courses:

- Every lesson body is `quote` blocks of text by a named human author, copied word for word from a public-domain edition fetched for the purpose, each with a precise `cite`, plus `h` blocks used only as short neutral labels. No `p`, `callout`, `list`, `terms` or `pairs` blocks.
- The teaching is done by human writers too: the poets and critics on poetry; the Fathers, Catholic commentators and the Catholic Encyclopedia on Scripture.
- `takeaways` are verbatim lines from that lesson's quoted texts.
- Only titles, hooks, summaries, labels and quiz questions are written by the course builder. Quiz questions ask about the quoted texts and their `explain` points back to the quoted words, adding no interpretation.
- Excerpts are cut only at sentence, verse or stanza boundaries; a cut inside a passage is a line containing only `[...]`.
- Scripture courses have no quizzes (`"quiz": []` on every lesson; the app shows "Mark as done") and are mostly Bible text: whole psalms, chapters and pericopes from the Douay-Rheims, with at most a short commentary quote or two per lesson. These lessons may run long (a `bite` up to about 1400 words, a `deep` up to about 3500).
- The course carries a top-level `sources` array (`author`, `work`, `year`, `url`), and every quotation is checked by script against the fetched source before the course is accepted.

## French story of the day

`data/french-stories.json` feeds the "Story of the day" in the French tile on Today: one story per day, with a listen button per paragraph and for the whole story, a glossary, a short quiz and a link to the original. Finishing the quiz ticks French. The file is an array of stories:

```json
{
  "id": "kebab-case-id",
  "title": "Titre en français",
  "when": "mars 2019",
  "paragraphs": ["Paragraphe 1...", "Paragraphe 2..."],
  "glossary": [["mot ou expression", "English meaning"]],
  "quiz": [ { "type": "mcq", "q": "...", "options": ["...", "..."], "answer": 0, "explain": "..." } ],
  "source": { "name": "Publication", "url": "https://..." }
}
```

- Text is plain, with only `**bold**` and `*italic*`; quiz questions follow the course quiz rules above (`mcq` or `fill`), three to six per story.
- Never change or reuse an `id`: the day's pick and the quiz result (`tasks._story`) are stored against it. Add stories anywhere in the file; the rotation shows each story once before any repeats.
- Run `node tools/validate-stories.mjs` after editing. It must pass with no errors.

## Rules for code changes

- Keep it a static site: no build step, no new dependencies.
- Keep every existing habit, tile and control working. Consolidate rather than remove.
- Learning progress is stored inside each day's `tasks` JSON under keys that start with `_`, so it syncs through the existing `daily_logs` table. Code that counts habits must keep ignoring `_` keys.
