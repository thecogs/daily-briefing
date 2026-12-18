# Daily Briefing: agent guide

A static site on GitHub Pages. No build step, no framework, no package manager. `index.html` is the app shell, `learn.js` and `learn.css` are the learning center, and every course is one JSON file in `courses/`.

## Adding a course

When the owner says what they want to learn:

1. Agree the scope in a sentence or two (subject, starting level, what they want to be able to do at the end).
2. Write `courses/<id>.json` in the format below. `<id>` is lowercase kebab-case and matches the `id` field.
3. Add the id to `courses/index.json` (the order there is the order in the app). The Learn routes `review`, `cases`, `study`, `markets`, `notes` and `recall` are reserved.
4. Run `node tools/validate-courses.mjs`. It must pass with no errors.
5. Serve the folder (`python3 -m http.server 8080`) and open the course at `http://localhost:8080/#learn/<id>`. On localhost the app skips sign-in.

To extend a course, append units or lessons. Never change or reuse an existing lesson `id`: progress is stored against `<course id>/<lesson id>`.

For a second volume, append `-part-2` to the original course id and list it immediately after the first volume in `courses/index.json`. Learn uses this suffix to link the volumes and tracks progress separately.

For Markets Mental Models and courses ending in `-part-2`, put each lesson’s sources in `data/lesson-sources.json` under `<course id>/<lesson id>` as an array of `{ "work": "...", "url": "https://..." }` entries. To use the lesson sources panel on another course, include its id in the panel condition in `learn.js`. Anthologies keep their own course-level sources.

## Course format

```json
{
  "id": "example-course",
  "title": "Short course title",
  "emoji": "🧪",
  "color": "teal",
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

### Subject colour

`color` gives the course its subject colour: its card on Learn, progress bars, badges, lesson eyebrows and heading rules, takeaways, quiz accents and its row under Continue learning. Pick one of `navy`, `plum`, `gold`, `forest`, `teal`, `brick` (or `oxblood`, the app's main accent) for the subject, and reuse a colour for a related subject rather than inventing one:

| Colour | Use for |
|---|---|
| `navy` | French and other languages, Markets Mental Models |
| `plum` | Poetry and literature |
| `gold` | Scripture, prayer, the Bible |
| `forest` | History, politics, ideas |
| `teal` | Biology and the life sciences |
| `brick` | Medicine and health |

A course without `color` uses the main oxblood accent (the validator warns). The names are defined once, as CSS custom properties in the `<style>` block of `index.html` (`--navy`, `--navy-fill`, `--navy-hover`, `--navy-hero`, `--navy-deep`, `--navy-wash`, light and dark), and applied by putting `data-subj="navy"` on any container: inside it, `--accent*` and the `--subj*` tokens take that colour. Use the same attribute for subject screens outside courses (Bible screens use `data-subj="gold"`). A new colour needs its tokens in all three theme blocks of `index.html`, a `[data-subj="..."]` rule there, and its name added to `SUBJECT_COLORS` in `learn.js` and `COLORS` in `tools/validate-courses.mjs`; check its text contrast (4.5:1) in both themes before using it. Quiz right and wrong answers keep their own olive and rust, with a tick, a cross, a dashed outline and a label, so they never depend on hue.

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
- Scripture is always the Catholic Bible: the Douay-Rheims (Challoner revision), with its 73 books, book names and Psalm numbering. Scripture text is never generated, paraphrased, completed or typed from memory, anywhere in a course, the app or its copy. It is copied by script or by hand from a fetched copy of the Douay-Rheims and checked against it. The daily verses are built this way: curate `data/verse-refs.txt`, then run `node tools/build-verses.mjs`, which copies each passage out of `data/bible/` (the whole Douay-Rheims, built by `tools/build-bible.mjs` from Project Gutenberg ebook 1581) into `data/verses.json`.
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
- Keep the principal report in `source`. Additional sources can go in `further`, an array of the same name and URL objects with HTTPS links.
- Never change or reuse an `id`: the day's pick and the quiz result (`tasks._story`) are stored against it. Add stories anywhere in the file; the rotation shows each story once before any repeats.
- Run `node tools/validate-stories.mjs` after editing. It must pass with no errors.

## Word deck (French flashcards)

`deck.js` and `deck.css` are the `#deck` review screen and the "words due" card in the French tile (`window.Deck`: `init`, `mountTile`, `show`, `addStory`, `dueCount`; documented at the top of `deck.js`). No card text is written for it: a story's glossary joins the deck once its quiz is finished (`tasks._story`), and a French course lesson's `terms` and French `pairs` once the lesson is finished (`tasks._learn`); the owner can add his own words too.

- Card ids are a hash of the source and the French text, so editing a glossary entry or term makes a new card (its old progress is dropped). Fix typos freely, but don't reword entries just for style.
- `terms` rows containing `→` and English labels (a term ending in "-ing") are skipped; anything else in a French lesson's `terms` or `pairs` becomes a card.
- Scheduling state lives in `AppState` under `srs` (only ids, due day, box and lapses; text only for hand-added words). Don't store card text there.

## Bible reader

`bible.js` and `bible.css` are the `#bible` screens and the "Continue reading" card on Today (`window.Bible`: `init`, `show`, `mountContinue`, `nextPsalmRoute`, `loadBook`; documented at the top of `bible.js`). Routes: `#bible`, `#bible/plans`, `#bible/<book id>`, `#bible/<book id>/<chapter>` and `#bible/<book id>/<chapter>/<verse>` (scrolls to the verse and highlights it).

- The reader shows only text from `data/bible/` plus neutral interface labels: no summaries, introductions, devotional copy or quizzes. Titles, `headings` and the prologue (Ecclesiasticus, Lamentations) are shown exactly as stored; empty verse strings (Psalms 115 and 147 in Vulgate numbering) are skipped, keeping the true verse numbers.
- Reading plans are generated in code from `data/bible/index.json` (an even split of chapters over the plan's days). Never hand-type chapter lists. Don't rename plan ids (`gospels-30`, `psalms-30`, `nt-90`, `bible-365`, `book`): saved plans point at them.
- All saved state is one `AppState` key, `bible`: `{ last, read: { <book id>: [chapters] }, plan, prefs, marks, ps }` (shape at the top of `bible.js`). Keep it chapter-level and compact.
- It only ticks a habit when the reader presses its "Mark Pray done" button after finishing a plan day; never tick habits automatically.

## Mass readings

`mass.js` shows the day's Mass readings in the Pray tile (`Mass.mount(el, "YYYY-MM-DD")`). `data/mass/<year>.json` holds only references: which passages the lectionary for the dioceses of the United States reads that day, and where each one is in the Douay-Rheims numbering of `data/bible`. The text is always loaded from `data/bible`. A reading that could not be mapped with certainty has `"dr": null` and a `note`; the app then shows the reference and a link to the USCCB page for the day, never a guess.

- Rebuild with `node tools/build-mass.mjs fetch` then `node tools/build-mass.mjs build` (sources, method and limits are in `data/mass/README.md`). Never edit the year files by hand, and never add a reference or a mapping from memory.
- `node tools/check-mass.mjs` must pass with no errors. After a rebuild, also run the text checks (`--semantic --kjv <file>` and `--usccb`) and read every reading they flag before accepting the data.
- Extend to a new year by adding that year's USCCB calendar to the build and rebuilding.

## Planner data and weather

One-off tasks and events are rows in the `AppState` key `agenda` (`AppState.agenda` in `state.js`; the desk in `dispatch.js` draws them). A row is `{ title, day, star, done, period, issue, t }`, each user-changed field with its own clock (`titleAt`, `dayAt`, ...), plus these optional planner fields, each with its own clock:

| Field | Values | Meaning |
|---|---|---|
| `kind` | `""` (task) or `"event"` | Events are never due, overdue or completed. |
| `time`, `endTime` | `""` or `"HH:MM"` (24-hour Eastern) | Start time; end time (only with `time`; after `time` on a one-day item). |
| `end` | `""` or `YYYY-MM-DD` | Inclusive last day of a multi-day item, not before `day`. A task with `end` is due through it. |
| `tags` | sorted, unique, at most 8, each `^[a-z0-9][a-z0-9-]{0,23}$` | Contexts (calls, errands, study). One clock for the whole list. |
| `note` | `""` or at most `NOTE_MAX` (2000) characters, newlines allowed, no other control characters | Whole value, newest clock wins. Shown through `noteParts` (plain text and checked `https:` links). |
| `deadline` | `""` or a real day other than `SOMEDAY` | Tasks only. A second date beside `day`; it never makes a task due or overdue. |
| `skip` | `true` or absent | Only read with `done`: a skipped occurrence (`agenda.skipped(row)`). |
| `rec` | `null` or a repeat rule | Tasks only, one clocked unit. See "Recurring tasks". |
| `steps` | map of steps | Not a clocked field: merged step by step. See "Checklist". |

- A field at its default with no clock is left out, so rows from earlier releases are unchanged. A non-default value always has a clock, so a copy from an older release (which drops fields it doesn't know) never wins over it, and the next sync from a current device puts the fields back. Ship a `sw.js` `VERSION` bump with any change here so old tabs update.
- `edit()` refuses malformed planner values and the rules between fields, but only for fields the patch actually changes (every rule on a new or restored row). The editors submit whole forms, so a field sent with its current value is not a change: a combination that a merge produced never blocks marking a task done, renaming it or re-saving its form. Rules: `endTime` needs `time`; `end` not before `day`; on a one-day item `endTime` after `time`; events are never completed or starred. Moving `day` without `end` moves `end` by the same number of days; a bad `end` (before `day`) is cleared by a move. Readers use `span(row)` (`{ first, last }`), which treats a bad `end` as one day.
- More rules between fields (same "only fields the patch changes" test): an event has no deadline, no rule and no steps change; a Someday row has no rule; an event's day is never `SOMEDAY`; `skip: true` needs `done`. A patch that moves `day` to `SOMEDAY` clears `end`, `time`, `endTime` and the star; moving `end` with `day` is skipped when either day is `SOMEDAY`; changing `done` without `skip` clears a `skip`. Readers ignore `deadline`, `rec` and `steps` on events and `time`/`end` on Someday rows, which a merge can still produce.
- Ids never change shape (`p-` + 24 hex or `d-...`): an old tab drops ids it doesn't know. Recurring occurrences and captured tasks are `p-` ids.
- Events never hold a star. Turning a starred task into an event clears the star; starring an event is refused, and so is turning a completed task into an event. Saving an event's form (a patch that gives `kind`) also clears a star or a completion that a merge or an earlier release left on it.
- Selectors (pure, rows are copies with `id` and `last` added, safe to pass back to `edit()` as `expected`): `focus(src, today)` gives `{ events, due, overdue, done, deadlines }` for one Eastern day (`deadlines`: open tasks not already due or overdue whose deadline is on or before today + `DEADLINE_SOON`, 3) (events carry `allDay` and `continues`; due and overdue tasks sort starred first, then by period, then timed tasks by start time before untimed ones); `between(src, from, to)` gives every live item overlapping the range (at most 400 days), never an open Someday row; `deadlinesBetween(src, from, to)` gives open tasks whose deadline is in the range, by deadline, title, id. `groups()` has a `someday` key, and `later` excludes Someday rows. `batch(src, edits, now)` applies up to 200 `{ id, patch, expected }` edits through `edit()`, all or nothing. Always compute `today` with `AppState.agenda.eastern()`.
- The three-star focus cap lives in one helper (`capStars` in `state.js`), used by both `groups()` and `focus()`, so the desk and Focus always show the same stars. Among open tasks planned on or before the day, only the three most recently starred keep their star in the view; the others, and any event a merge left starred, come back with `star: false` and `focusOverflow: true`, which `edit()` reads back when the row is passed as `expected`. Star controls check the cap with `groups(...).today`.

`weather.js` (`window.Weather`, API documented at the top of the file) loads the forecast for the Eastern day from Open-Meteo (no key) for one saved place: the place's own calendar day with that date (`timezone=auto`, with `past_days=1&forecast_days=2` so the date is always in the response, east or west of Eastern). For a place far east of Eastern, late in the Eastern day that is the place's previous day; the current conditions are always live. The saved place is the `AppState` key `weather` = `{ name, lat, lon, t }` (lat and lon rounded to 2 decimals) or `{ cleared: true, t }`; newest `t` wins. It never asks for the device's position. Every call returns data, never throws: `today()` resolves `{ status: "unset" | "ok" | "offline" | "timeout" | "error" | "aborted", ... }`. The forecast cache goes through `Writer.setItem`; a control that calls `setLocation` or `clearLocation` belongs in `WRITE_CONTROLS`. Tests inject `fetch` (`Weather.create`) and never use the network: `tests/weather.test.mjs`, `tests/agenda-fields.test.mjs`.

## Google Calendar

`gcal.js` (`window.GCal`) reads the account’s selected calendars from the `google-calendar` Edge Function. The writer caches the last response in `daily-briefing:gcal:v1:<account>` through `Writer.setItem`. Other tabs read that copy. Keep events out of AppState, `agenda` and `daily_logs`. Refresh the Eastern window (60 days back through 400 days ahead) after 15 minutes, on return and on request, measuring age on the device's own clock (the server's `fetched_at` is only shown). Keep cached rows marked out of date on failure, including `reconnect_required`; a copy that is only old shows no out-of-date line while the page's first refresh or any refresh is under way, only if it fails or the tab can't refresh (offline, read-only); only a `{connected:false}` reply clears them. A failure is saved with the cache (`failure`, `failedAt`, `retryAt`), so a reload keeps the warning and checks again at once, after any rate-limit time; if that write fails the cache is removed rather than left looking fresh. A rate limit delays refresh and selection, never Connect or Disconnect. The site may ship before the function is deployed. A missing function can't be read in the browser (Supabase's 404 fails the cross-origin check, so `fetch` rejects): on a device with no cache and no connection info, two rejected fetches while online, at least a few seconds apart in the page (the first is retried once after `RETRY`, through the injectable `pause`), or a readable 404, means `not_set_up`: one quiet line in Account, no Focus prompt, no banner. Each page load checks once whatever was stored; within the page, returns and `online` check at most hourly, and the Refresh button (`refresh("explicit")`) always does. Once the device has had a reply, a rejected fetch is an ordinary `upstream` or offline failure. A failed Connect changes nothing stored: it keeps the reconnect state and its Connect buttons, shows a failure line and never records `not_set_up`. Reconnecting the same account (only `connected_at` changed) keeps the cached rows until the new events are saved; another account clears them first. A selection refused with `conflict` (the connection changed since the server read it) re-reads status and keeps the rows unless the account changed. On the server, the same Google account is decided by its subject (`account_sub`), and every disconnect moves `gcal_epochs` on so a callback already past its state check can't restore the connection.

The cache keeps only displayed fields and drops declined events. Replies hold at most 5,000 events (the server's cap; the client keeps the first 5,000 of a longer one). Cached JSON stays under 1.5 MB and must leave 256 KB of storage free, checked by writing and removing the probe key `<cache key>:probe`: otherwise keep fewer events nearest today and mark the copy `trimmed`; if not even an empty copy fits, remove the cache and report `storage`. A refused or failed write reports `storage`, never success. `trimmed` and `partial` saves are successes: they never stop a selection's events request. Dismissing the Focus prompt is remembered per account in `daily-briefing:gcal-prompt:v1:<account>`; Account still offers Connect.

Only the Focus schedule and Month opt into the optional read-only event array passed to `agenda.focus`, `agenda.between` and `MonthGrid.build` (`opts.overlay`). Never send those rows to an editor, filters or weekly review. Details open in a separate dialog. Month notes, in one line, a visible month that reaches outside the fetched window (`GCal.window()`). Account actions use `data-gcal-write`. Connect waits only for a modal dialog (`calendarBusy` in `index.html`: the crossword panel and the calendar's own detail dialog don't count) or a draft. The `#calendar/connected` and `#calendar/failed/<code>` callbacks return to the saved home without changing sign-in (`calendarReturn`). The function maps a timed event that ends exactly at Eastern midnight to `endTime: "23:59"` on the previous day. Run `node --test tests/gcal.test.mjs tests/gcal-ui.test.mjs tests/google-calendar-fn.test.mjs`.

## Recurring tasks

One real row per occurrence (`state.js`, `Agenda`). The rule is the row's `rec`: `{ s, n, at, unit, every, days?, dom?, month?, after?, until?, g? }` (`s` 16 hex series id, `n` the occurrence number from 0, `at` its nominal date, `unit` day/week/month/year, `every` 1 to 999, `days` weekdays 0 to 6 for weekly rules, `dom`/`month` anchors, `after` counts from the completion day, `until` the last allowed day, `g` the stamp the row was generated at; `rec.g === t` means untouched). `recOK` cleans it; a bad rule drops the field, not the row.

- Ids: occurrence `n + 1` of series `s` is always `occId(s, n + 1)` (a `p-` id); `s` is `seriesOf(id)` of the first row, never random, so two devices agree offline. `nextDay(rec, ref)` is O(1), keeps the rule's phase and never lands in the past.
- Completing or skipping a live task with `rec` (any `edit()` that closes it) creates the successor from the closed row: same title, period, time, tags, note, span and deadline offset, unticked steps, `rec.n + 1`, all stamped with the completion's stamp. Reopening removes the successor only while it is pristine. Focus, the desk and Weekly review need no special code for this.
- Skip: `{ done: today, skip: true, star: false }`; undo `{ done: "", skip: false, star }`. Skipped rows are labelled "Skipped" and left out of Weekly review's completions.
- Editing: a plain `edit()` changes this and the upcoming occurrences; `rec: AppState.agenda.rule(spec, day, id, row.rec)` changes the rule; `only: true` edits this occurrence only (the series carries on from the unedited row, this row loses `rec`); `rec: null` stops repeating; removing the row ends the series. `repeatSpec(rec)` turns a rule back into an editor spec.
- `heal(src)` adds a missing successor for completions that arrived from elsewhere and reconciles generated successors when the parent's repeat rule, fields, or steps changed, stopped, switched series, or restarted offline. It reads no clock, so devices write identical rows. Automatic retraction advances a monotonic `retract` counter past `rev` and moves `day` to `rday` (omitting `day`, so older releases drop retracted rows cleanly with zero phantom tasks and never turn them into explicit deletes), while every non-removed row in the same explicit lifetime (`restoredAt`) merges field-by-field and step-by-step so old-release completions/edits and offline edits both survive; `recAuto`, `genDayAt`, `detachAt`, `det`, and `end: true` handle auto-cleared repeats, generated vs user-moved days, detaches, and open-series removal cascades. `index.html` runs `heal()` in the writer tab only, at start-up, on becoming the writer and on every `agenda` change, guarded against re-entry. Recurring events are out of scope.

## Checklist (steps)

A task's `steps` is `{ "<sid>": { text, order, t, del?, on?, onAt? } }` (`sid` `^s[a-f0-9]{8}$`, `text` 1 to 140 characters). The definition (`text`, `order`, `del`) and the tick (`on`, `onAt`) merge as two registers per step, so a tick and a rename on two devices both survive. `edit()` refuses a new step past 40 (tombstones included); the merge bounds hostile data at 80. Patch shape: `{ steps: { <sid>: { text?, order?, del?, on? } } }`. Helpers on `AppState.agenda.steps`: `list`, `progress`, `move`, `newId`, `LIMIT`, `TEXT_MAX`. One level only; ticking every step never completes the task, and completing it never ticks steps.

## Someday and deadlines

A task is on the Someday list when `day` is `AppState.agenda.SOMEDAY` (`"9999-12-31"`); there is no separate field (`isSomeday(row)`). Someday rows have no time, span, star or rule, are never due or overdue, and are left out of `focus()`, `between()`, MonthGrid and Weekly review's open loops (`WeekReview` reports them in `someday` for triage). Every UI prints "Someday", never the date, and date inputs stop at `9999-12-30`. Old releases show the row at the end of Later, valid and editable.

`deadline` is a second date. `deadlineState(row, today)` gives `""`, `"late"`, `"today"`, `"soon"` (within 3 days) or `"later"`. It shows as badges (with words, never colour alone), Focus's Deadlines card, the `deadlines` built-in filter, Weekly review's "Past deadline" group and deadlines on the days ahead, and a flag with a count in Month cells (`Day.deadlines`, outside the lanes and counts). A deadline before the planned day is allowed and flagged.

## Shared planner UI

`planner-ui.js` (`window.PlannerUI`) and `planner.css` (`.pl-` classes) are the shared builders for Focus, Month, Weekly review and the desk: `dayLabel`, `repeatLabel`, `badges`, `note`, the form readers `noteField`, `deadlineField`, `somedayField`, `repeatField`, `scopeField`, `stepsField` (each appends to a form and returns a `read` function, like `Filters.tagEditor`), and `tray(row, today, { save, write, actions })` for a row's step ticks and quick moves (Today, Tomorrow, Next week, Someday, Skip). It never writes storage: the host passes `save` and the dataset key it fences (`focusWrite`, `reviewWrite`, `dpWrite`). Hosts call it behind guards, so a missing module never breaks a page. Run `node --test tests/planner-ui.test.mjs`.

## Evening shutdown and the reflection line

`shutdown.js` (`window.Shutdown.mount`) is mounted by Focus. A quiet "Evening shutdown" button is always there; from 17:00 Eastern a card appears while there are unfinished tasks or no reflection line yet ("Not today" hides it for that Eastern day in this tab, never stored). The sheet rolls unfinished tasks to tomorrow with one `agenda.rollover()` / `batch()` save and one Undo (`rolloverUndo`); every moved row loses its star. Its saving buttons carry `data-focus-write` and its form is `.fc-editor`. Run `node --test tests/shutdown.test.mjs tests/rollover.test.mjs`.

The reflection line is `tasks._journal` in that day's `daily_logs` row: `{ text, t }` (1 to 280 characters, one line) or `null`, saved through `persistDay` and merged as a whole value (not in `MAP_KEYS`). `AppState.journal.clean` is its only reader. The shell passes Focus a `journal` hook: `day()`, `read()`, `canTick()` (Journal is on today's list and not done), `save(text, tick, expectedDay)` returning `"ok"`, `"read-only"`, `"unstored"`, `"stale-day"` or `"invalid"` (`""` removes the line), and `onThisDay()`. `save` ticks the Journal habit in the same save only when the owner checked the box (unchecked by default), and on any refusal puts the day back and leaves the draft on screen. The line follows the habit store's local day, which is the Eastern day only on a device set to Eastern time. History shows each day's line (`p.bh-journal`) and an "On this day" section (`BriefHistory.onThisDay`, at most 5 earlier years).

## Streak pause

`AppState` key `streak` = `{ paused: { "YYYY-MM-DD": [1 | 0, t] } }`, merged per day (newest stamp wins, off wins a tie). Change it only through `AppState.streak.set(v, from, to, on, now)` (at most 62 days at once, 366 paused days in all); read it with `clean`, `isPaused` and `ranges`. `computeStreak()` in `index.html` calls `AppState.streak.compute({ today, floor, done, paused })`: a paused day neither breaks the streak nor counts; a completed day still counts. `streak.js` (`window.Streak`: `init`, `open`) is the dialog. The Streak tile's "Pause" and History's "Pause streak" only open it, so they work read-only; its saving controls carry `data-streak-write` and its form is `.sk-form`, and its `.sk-lease` note flashes with the bar. The tile reads "Paused today" when it applies, and History's calendar marks paused days. Run `node --test tests/streak.test.mjs tests/streak-ui.test.mjs`.

## Capture from outside (`capture_item`)

`dispatch-inbox` exposes a second MCP tool, `capture_item`, beside `save_dispatch` (server version `0.3.0`). It adds one task to `agenda` or one note to `vault` inside the `1970-01-01` row's `tasks._state`, through the `capture_item` SQL function (`supabase/migrations/20261218000000_capture_item.sql`, service role only). Each call carries an `idempotency_key`; a retry with the same payload returns `duplicate`, a different payload `conflict`. Item ids are derived from the owner, kind and key (`p-` tasks, `n-` notes); an item that already exists, live or removed, is never written again. Written rows use exactly the client's shapes (tags in plain code-unit order) and bump the row's `updated_at`, so the app's conditional writes see the change. Ship the client release before deploying the migration and function: an old tab would drop `note` and `deadline` from a captured task. See `docs/DISPATCH.md`. Tests: `node --test tests/dispatch-inbox.test.mjs tests/capture-shapes.test.mjs`, and `tests/capture-rpc.sql` on a disposable local database.

## Focus

`#focus` uses `focus.js` and `focus.css`. The `home` AppState preference is `"focus"` or `"today"` (default). Only a launch with no hash uses it. Focus and My day share `agenda`. After a local edit, refresh the desk through `DispatchDesk.refreshAgenda()` without interrupting its editor. Focus uses `agenda.focus()` with the Eastern day, keeps drafts in its dialog and fences saves with `data-focus-write`. Its sheet carries its own read-only note (`.fc-lease`), which flashes with the bar when a write control is blocked. A refused place (`setLocation` reason `invalid`) is reported as a bad place, not as a read-only tab. Task rows show `PlannerUI` badges and their note, and a "More" disclosure opens the row tray (opening works read-only). The editor adds Someday, Deadline, Repeat (with "This one only" or "All upcoming" on a repeating row), Notes and Checklist, all hidden for events. A Deadlines card shows when `focus().deadlines` isn't empty. `Focus.init` takes the shell's `journal` hook for the evening shutdown. `#focus/add` (the manifest's first shortcut, "Add task") opens Focus with the quick-entry input focused through `QuickAdd.focus()`, falling back to `Focus.prefill` without QuickAdd, then replaces the address with `#focus` so a reload doesn't fire it again; before the modules load it waits for `whenModules`' `route(true)`. Never name a filter `add`. Run `node --test tests/focus.test.mjs` for the view and its controls.

## Month layout model

`monthgrid.js` (`window.MonthGrid`, result shape documented at the top of the file) is a pure model for the month view: `MonthGrid.build(agendaSrc, year, month, opts)` (month 1 to 12) and `MonthGrid.months(agendaSrc, year, month, count, opts)` for continuous scrolling (at most `MAX_MONTHS`, 24). It reads `AppState.agenda` (load it after `state.js`) and nothing else. Weeks are rows of 7 whole UTC days from `opts.weekStart` (default Sunday); days outside the month are marked and hold nothing, so stacked months never repeat an item. Single-day items sit in their day (all-day first, then by time); multi-day items become one segment per week, clipped to the month, with `startsBefore` and `continuesAfter`. Lanes are packed per week by sorting segments by start column, then longer first, then first day, events first, title and id, and giving each the lowest free lane, so they never overlap and use as many lanes as the busiest day needs. Each in-month day also has `deadlines` (open tasks whose deadline is that day, from `deadlinesBetween`), which take no lane and never count toward `shown`, `more` or `items`; open Someday rows never appear. With `opts.maxPerDay` a segment beyond the visible lanes is hidden for its whole week piece and counted in `more` on each day it covers; single items fill the rows left under the week's visible lanes. Item and segment rows are agenda row copies, safe to pass back to `edit()` as `expected`. Run `node --test tests/monthgrid.test.mjs`.

## Month view

`#month` opens the week containing today in Eastern time. `#month/YYYY-MM` opens a month from 1900-01 through 2200-12. `month.js` passes Monday as `weekStart` and keeps at most seven months mounted. Scrolling replaces the current hash and preserves the visible section when adding months above it. Keep each week's bars in the shared grid above single-day rows. On narrow screens each numbered span has a matching full-width title. The day dialog includes hidden spans. Only the shared Focus editor writes. Before opening it, Month moves focus to the item's day cell (the roving tab stop), so Cancel lands there; the save callback refreshes the affected months and puts focus back on that cell. An agenda change redraws the open day dialog only when that day's rows changed, keeping focus on the same item (else Close if it was there, else Add item). Closing the dialog returns focus to the open day's current cell unless it closed to hand off to the editor. The window scroll, document `visibilitychange` and ResizeObserver listeners are attached in `show(true)` and removed, with any pending frame or timer, in `show(false)`. Keyboard moves clamp to 1900-01-01 and 2200-12-31. On a coarse pointer above phone width, bars and single-day items are at least 44px tall. Run `node --test tests/monthgrid.test.mjs tests/month.test.mjs`.

## Quick entry

`quickentry.js` parses one line locally with `QuickEntry.parse(text, {today: AppState.agenda.eastern(), ignore, dates})`. Keep the parser deterministic: same text and options, same result. Its `matches` and the `start`/`end` on `ambiguous` notes are offsets into the original line. `ignore` spans are phrases the user kept as title words (they still count for the start, end and capital-letter rules). `dates` spans turn an uncued slash pair (a `fraction` note) into the date; that choice wins over every other date phrase, which returns to the title as `extra-date`, and the parser reports it as a `chosen-date` note. Never edit the line or mask words to change a reading; pass these options. Every lookup table has a null prototype, so words like "constructor" stay ordinary words. The result also has `deadline`, `repeat` and `someday` (rules 12 to 18 in `tests/quickentry.test.mjs`): braces mean a deadline and nothing else (`{next Friday}`; `by` and `due` outside braces still set the planned day); `every[!] ...` is a repeat, with `until DATE` after it; with no date phrase a repeat starts on its first rule date on or after today (`repeat-first`); a deadline or a repeat makes the item a task (`task-only`); `for 2 hours` after one start time sets `endTime`; `someday` only as the first or last word files it under Someday, and loses to a date or a repeat. `quickadd.js` converts `repeat` to `rec` (`agenda.rule`) and drops `someday` before passing the result to `edit()`; `QuickAdd.focus()` mounts the form in Focus and focuses it. Show every `ambiguous` note and offer its alternative where present, keyed by its span. `quickadd.js` moves one form between Focus and the My day disclosure. Its draft and choices stay in the tab. Press Q outside an editor and any open dialog to focus it. Enter does nothing while an IME is composing or the key repeats. Keep the desk’s original capture form and picker independent. Quick entry uses the agenda model for both creation and Undo, which checks the complete saved row. Edit details opens the Focus sheet as a new item. Run `node --test tests/quickentry.test.mjs tests/quickadd.test.mjs tests/focus.test.mjs`.

## Contexts and filters

Contexts are an agenda item's `tags`. The filter engine is pure, lives beside the Agenda block in `state.js`, and never reads the clock: the caller passes the Eastern day and time.

- `AppState.agenda.filter(src, spec, now)`, with `now = { today: "YYYY-MM-DD", time: "HH:MM" }` (`today` from `agenda.eastern()`). It returns live rows as copies with `id`, `last` and `bucket`, which are safe to pass back to `edit()` as `expected`. Buckets come in this order: `event` (covering today, as `focus()`, with `allDay` and `continues`), `due`, `overdue` (as `focus()`), `later` (as `between()`), `someday` (by title, then id), `past` (events that are over) and `done` (latest completion day first). `filters.js` needs a label for every bucket. Stars follow the shared three-star cap (`capStars`). A bad spec or `now` gives `[]`, and so does `now: true` without a valid `time`.
- `AppState.agenda.validSpec(spec)` returns the cleaned spec or `null`, and never throws. Only plain objects are specs (prototype `Object.prototype` or `null`; never a Date, RegExp, Map, array or class instance). Unknown keys are dropped. A known key with a bad value makes the whole spec `null`, and so does a tag or period array with holes or one longer than its bound before scanning (`TAGS_MAX * 8` raw tags, 8 periods). Defaults and empty lists are left out, so equal filters compare equal. Every key is optional, and keys combine with AND:

| Key | Values | Meaning |
|---|---|---|
| `any`, `all`, `none` | tag lists (any order, at most 8) | has one of / every one of / none of these tags |
| `untagged` | `true` | only items without tags |
| `kind` | `"all"` (default), `"task"`, `"event"` | |
| `status` | `"open"` (default: tasks not done, events not over), `"done"`, `"all"` | |
| `star` | `true` | open tasks on or before today that kept their star after the cap (never future or completed tasks a merge left starred: they have no star control) |
| `when` | `"any"` (default), `"overdue"`, `"today"`, `"due"` (today and overdue), `"week"` (today and the next 6 days) | a completed task is placed by its `done` day |
| `periods` | subset of `"morning"`, `"daytime"`, `"evening"`, `"anytime"` (no period) | |
| `now` | `true` | can do now (below) |
| `someday` | `true` | only open Someday tasks; without it they never match (bucket `someday`) |
| `deadline` | `"any"` (default), `"set"`, `"none"`, `"late"`, `"today"`, `"week"` | `late`/`today`/`week` are open tasks by deadline (`week` is on or before today + 6, late included) |
| `steps` | `"any"` (default), `"has"`, `"open"`, `"none"` | live steps: at least one, at least one unticked, none |
| `repeat` | `true` | only rows with a rule |

- **Can do now** (`now: true`) means an open task, never an event, whose day has come. That covers today, overdue tasks and multi-day tasks through and past their `end`. If the task has a start time, that time is not later than `now.time` on its start day. If it has a period, the period is the current one or an earlier one on each day the task is due. An overdue task's period has already passed, so it always counts. The day parts are named constants: morning runs from 00:00, `DAYTIME_START` is `"12:00"` and `EVENING_START` is `"17:00"`, through to midnight. `agenda.periodAt("HH:MM")` gives the part for a time. Change the boundaries only there.
- `AppState.agenda.tagCounts(src, today)` returns `[{ tag, count }]` for every tag on live open items, sorted by most used, then by name. The context chips use it.

Saved filters use the `AppState` key `filters`, which has the shape `{ items: { <id>: { name, spec, order, hidden, del, t } } }`. The rules live in `AppState.filters`: `clean`, `merge` (registered), `list`, `edit`, `move`, `canAdd`, `newId`, `isId`, `isBuiltin`, `cleanName`, `BUILTINS`, `LIMIT`, `HARD`. They are shaped like `AppState.habits`.

- The built-ins are defined in code (`BUILTINS`) and are never stored or deleted. They are `do-now` "Do now" `{now:true}`, `overdue` "Overdue" `{kind:"task",when:"overdue"}`, `calls`, `errands`, `study` and `training` (each `{any:[<tag>]}`), then `deadlines` "Deadlines" `{kind:"task",deadline:"week"}` and `someday` "Someday" `{someday:true}` (appended, so existing chips keep their places). A built-in item may hold only `hidden` and `order`. Hiding it is how the owner removes it. Don't rename the built-in ids. In the bar, "Do now" looks like every other filter; only the selected filter is highlighted.
- A saved filter's id matches `^f-[a-f0-9]{12}$` (`newId()`). Its `name` is 1 to 40 characters of plain text, trimmed, with no control characters. Its `spec` must pass `validSpec`. Keys from a newer release are stored after a JSON round trip (so `NaN` and `Infinity` become `null`, as storage would make them), up to 1000 characters of JSON, and ignored here. A spec that cannot be serialized (a cycle, a throwing getter or `toJSON`) is refused. `clean`, `merge`, `edit` and `validSpec` never throw. `list()` hands out the `validSpec` form. Never change or reuse an id.
- `edit(items, patches, now)` takes patches of the form `{ id: { field: value } }`, where `null`, `false` or `undefined` removes a field. It stamps each changed item with `t = max(now, previous t + 1)`. It returns a new map, or `null` if any patch is refused: an unknown id, a name or spec that would not survive validation, a built-in given anything but `hidden` and `order`, or a stamp past 2^51. Deleting sets `del: true` and keeps `name` and `spec`. Undo is `{ del: false }`.
- Per item, the newest `t` wins, and equal stamps pick by content. The merge is commutative, associative and idempotent. `canAdd` refuses a new saved filter once the map holds `LIMIT` (60) items, tombstones included. `HARD` (300) only bounds hostile data, keeping the built-ins and the lowest ids. `__proto__`, `constructor` and `prototype` are never accepted, and lookups use null-prototype maps.
- A control that saves `filters` belongs in `WRITE_CONTROLS`. Tests: `node --test tests/filters.test.mjs`.

`filters.js` mounts inside Focus. The bar shows counts for visible filters in saved order. `#focus/<id>` selects a filter, `#focus/tag-<tag>` selects a context without a built-in, and an unknown filter falls back to the full day. Pressing the active filter (a bar button or a context chip) clears it, back to `#focus`; `aria-pressed` shows which one is on, and "Clear filter" stays. Every `now` comes from one `Date.now()` reading: Focus passes the instant it read the day to `paint`, so the day and time always agree across the Eastern midnight. Hiding a built-in removes it from the bar but keeps its links working. Never store the active selection or a draft in AppState. Focus and My day use the same `Filters.chips` for links, and the item editor includes pending tag text when saving. Contexts display with a leading #.

Focus refreshes time-sensitive counts, results and the live preview on Eastern minute boundaries while visible, and checks again at visibility changes. Keep the quick-entry card and the shared dialog mounted through refreshes. Filter writes use `data-filter-write`, the existing `.fc-editor` form fence, and the dialog’s Use here notice. Exercise routes, the clock, editing, deletion and refusal with `node --test tests/filters-ui.test.mjs`.

## Weekly review model

`weekreview.js` (`window.WeekReview`, result shape documented at the top of the file) is a pure model for the weekly review page: `WeekReview.build(agendaSrc, today, opts)` with `today` from `AppState.agenda.eastern()`. It reads `AppState.agenda` (load it after `state.js`) and nothing else: no DOM, storage or clock. Weeks are whole UTC days and start on Monday unless `opts.weekStart` (0 Sunday to 6) says otherwise. The reviewed week (`last`) is the most recent full week, or the current week on its last day (`wrapUp`), so a Sunday-evening and a Monday-morning review look at the same week; `ahead` runs from today (tomorrow on the wrap-up day) to the end of next week. Each open task appears once in `openLoops` under its first reason in `REASONS` (overdue, deadline, missed, starred, untagged), with every reason listed; `deadline` means a deadline before today. Each `ahead` day lists its `deadlines`. Open Someday tasks are never in `ahead` or open loops; they are in `someday: { total, rows }` (first 50) for triage. Skipped occurrences are left out of completions and the completion rate. Only open tasks planned on or before `today` hold a star, after the shared three-star cap (`focus(src, today)`); every other row with a stored star (a future or completed task, an event) comes back with `star: false` and `focusOverflow: true`, so it never counts as starred, never sorts first ahead, and can still be passed to `edit()` as `expected`. The completion rate's denominator is tasks whose span overlaps the reviewed week and that were not completed before it began. Habit counts come only from `opts.days`, which the page reads from the day store; without it `habits` is null. Run `node --test tests/weekreview.test.mjs`.

## Weekly review

`#review` follows the Eastern day. `#review/YYYY-MM-DD` pins the model’s anchor, from 1900-01-01 to 2200-12-31; a date outside that range (or not a date) shows this week and the address is replaced with `#review`. Previous and next shift that anchor by seven days and are disabled at the bounds. Paging is announced through one live region that stays mounted. The unfinished group reads "Missed last week", "Unfinished this week" on the wrap-up Sunday, or "Missed that week" on a pinned week. A star control appears only on tasks planned on or before the real Eastern today, and the cap is checked with `groups(src, today).today` for that day. "Completed by context" lists only contexts with at least one completion. Edits always use the actual Eastern date, with Next week meaning the next Monday. The summary uses the shell’s `countDay` for logged days only. The four groups count each open task once by its primary reason. Direct actions use `data-review-write` and the full expected row, including Undo. An Undo this tab couldn't save stays retryable; one refused because the row changed elsewhere is dropped, and an open Reschedule pane then switches to the current row. Contexts and edits open the shared Focus sheet. The Sunday and Monday reminder shares one dismissal in the current tab, keyed by Sunday. Run `node --test tests/review.test.mjs`.

## Rules for code changes

- Keep it a static site: no build step, no new dependencies.
- Keep every existing habit, tile and control working. Consolidate rather than remove.
- Learning progress is stored inside each day's `tasks` JSON under keys that start with `_`, so it syncs through the existing `daily_logs` table. Code that counts habits must keep ignoring `_` keys.
- One tab per device writes (`state.js`, `createWriter`): the holder of the account's Web Lock lease, checked against the fencing key `mlg1:<account>:writer` before every save and upload. Other tabs are read-only: `persist` and `AppState.set` refuse there (and put the stored value back), and `index.html` dims and blocks the controls listed in `WRITE_CONTROLS` and shows the "Use here" bar. A new control that changes data needs adding to `WRITE_CONTROLS`. A module that writes storage itself goes through `Writer.setItem(key, value)` (fenced like everything else). An action that saves must check the result (`persistDay` returns false, deck's `save()` returns false) and, when refused, keep its card or result on screen for a retry and point to "Use here" instead of reporting progress.
- Every change to a day goes through `persistDay(date)` in `index.html`, right after the change and in the same task. The writer stores it, with its queue, synchronously; the changed fields stay queued until the server confirms those values, and `daily_logs` is only ever written conditionally (never an unconditional upsert). Never write a stored day or the AppState copy outside that path. Never write `daily_logs` or the `mlg1:` storage keys any other way, and never replace the `store` or `cardioLog` objects: merges update them in place.
- `tasks._journal` (the evening reflection line) merges as a whole value and is read only through `AppState.journal.clean`; save it only through the shell's `journal` hook, which goes through `persistDay`.
- Inside a day’s `tasks`, `_learn`, `_fifteen`, `_plan`, `_cases` and `_markets` merge entry by entry. `_review.cleared` merges member by member. Other task keys merge as a whole. A new map that two devices may both add to needs adding to `MAP_KEYS` in `state.js`.
- The daily list is the `AppState` key `habits`: `{ items: { <id>: { label, emoji, days, period, order, hidden, del, t } } }`. Its rules live in one place, `AppState.habits` in `state.js` (`clean`, `merge`, `list`, `planFor`, `planMap`, `reconcileDay`, `edit`, `move`, `canAdd`, documented above `cleanHabit`); `index.html` and `tools/test-state.mjs` both use them, so change them there, never by copying logic. Ids are the 14 built-ins (`ALL_TASK_IDS` in `index.html`, `HABIT_IDS` in `state.js`; keep them the same) or custom ids matching `^c-[a-z0-9]{4,16}$`. Built-ins appear only as overrides and are never deleted, only `hidden`; deleting a custom task sets `del: true` and keeps its `label` and `emoji`. `label` is 1 to 60 characters, `emoji` at most 16, `days` distinct ints 0 (Sunday) to 6 (absent = every day). Each change stamps only the items it changes, `t = max(now, previous t + 1, rev of today's _plan entry for that habit + 1)`, so an edit always outranks the definition today's saved plan came from, even on a slow clock; an edit that would pass the `t` ceiling of 2^51 is refused, never stored as 0. An edit is a field patch (hide, days, period, label, emoji, order, delete, undo), decided at once by `checkEdit` (`guardedSave` in `index.html`), never by waiting: if today's saved plan advertises a newer rev for that habit than this device holds (`isStale`) and the device is online, the edit is refused (nothing stored, typed text kept on screen) and the list is fetched in the background, so the user repeats it against the newer definition; nothing bypasses that refusal while online. Today's `_plan` is only written from a list that is stored on this device (`saveHabits` saves the day after the list, `beforePersist` and `reconcileToday` wait for a stored list), so a refused save never advertises a revision that isn't on the device, and once an unstored list becomes stored (any path; `onStoredAgain` in `index.html`) today's plan catches up through `reconcileToday`; offline it goes onto the local copy and the newest change per habit wins. An ordinary edit to a deleted habit is skipped; only undo restores it. There is no patch queue. A list change this device couldn't store is retried when the sheet opens or closes and otherwise dropped (`AppState.revert`), so the sheet always shows what is on disk. The list is sorted by `order`, then built-in position, then id; a move gives the moved item an `order` between its new neighbours, and when those two share an order (two devices appended at once) it first spreads that tied group out, so one move is always one place. Per item the newest `t` wins, and the merge is commutative, associative and idempotent: never add a cap or rule that depends on the order copies arrive in. The app refuses to add a task once the map holds 200 items (`LIMIT`, tombstones included; only an id that already is an item may be saved past it); the merge only bounds hostile data at 1000 (`HARD`), keeping the built-ins and the lowest ids. Validation drops an `order` beyond ±1e9 and a `t` beyond 2^51; a move that can't find a valid order strictly between its neighbours renumbers the list. The checklist shows the remaining scheduled built-ins and custom habits by period, then by list order. Keep each expanded row open across an in-place editor update.
- Each day's `tasks._plan` records that day's list, one entry per habit the device knows (all 14 built-ins, custom tasks including deleted ones, and anything already in the map): the whole number `rev * 2 + on`, where `rev` is that habit item's `t` (0 for a built-in with no item) and `on` is 1 if it was on the list, else 0. A habit's place on a given weekday follows from its definition, so the entry from the newer definition is simply the larger number, and wherever two copies of an entry meet the larger one stays: on upload (`applyPaths`), whenever a day from elsewhere is adopted (a download, an acknowledgement, the old cache, even over the same entry already queued: `keepPlan` and `applyUnion` in `state.js`) and on a new save (`planMap`). A `_plan` entry never goes down anywhere; if the server's is smaller, ours is queued to correct it, past days included (a day's own `_plan` entries are the only thing ever written back to a past day). A late upload of an older plan can't undo a newer one, and a queued entry that loses leaves the queue once the server confirms the row. If today's entry has the same rev as the live definition but the other on/off bit (two definitions stamped with the same `t`), the writer stamps that habit again, unchanged, at rev + 1 and saves the plan from it (`planConflicts`, `reconcileToday`); every device does this identically from the merged list. Plain `1` and `0` read as on and off with rev 0. Counting takes entries whose low bit is 1. A day with nothing on its list is still a non-empty map of even numbers, which survives field-level sync (an empty map would queue no field and be lost); an id the device doesn't know keeps its stored value. It is written only for today: by `persistDay` as part of each save of today, and, in the writer tab only, whenever the list or today's saved day arrives from elsewhere and they disagree, and once when the page has started (`reconcileDay`, called by `reconcileToday` in `index.html`). "Today has something saved" means tasks or cardio; an untouched day gets its `_plan` with its first save. Never write it to a past day. Every count goes through `planFor`: today = the live list for today's weekday (not hidden, not deleted); a past day = its `_plan` entries with the low bit set (an empty or all-off map: nothing); a past day without `_plan` = the 14 built-ins. A day with nothing on its list is never complete and never counts toward a streak. History chips show every ticked non-`_` id, even one no longer listed.
- Anything that writes `habits` or `_plan` from outside the app (a server-side agent) must keep exactly these shapes and stamps (item `t` a whole number past the previous one; `_plan` entries `rev * 2 + on` from the item's `t`, never lowering an entry that is already there), write `habits` inside the `1970-01-01` row's `tasks._state.habits` as `{ v, t }` (with `t` past the previous one), and bump the row's `updated_at` on every write to `daily_logs`, so the app's conditional writes see the change.
- `run.js` treats `tasks._run` as one optional measurement for the day. Keep distance in integer metres and duration in integer seconds. Zero seconds means untimed, and a null entry removes the measurement. Never infer distance from a Cardio tick. Confirming the optional Cardio tick uses the same day save. Removing a measurement leaves the habit alone.
- `#learn/notes` and `#learn/recall` share the `vault` key. Use `AppState.vault` for validation and field merges, and `Deck.schedule` for intervals. Store quiz ids and indexes only. Preserve prior question order, note removal markers and the first grade of each day. Keep Finder queries and unsaved drafts in the tab.
- `#learn/study` keeps its queue in the tab. Only the original lesson and quiz actions record course progress. `#learn/markets` uses local reading prompts and a separate map of completed reading ids. Keep existing ids stable.
- Record completions through `setTaskDone`, or call `ensureToday()` first: it moves the page to the new day after midnight so nothing lands on yesterday.
- State that isn't tied to a day uses `window.AppState` (`state.js`): `get(key)`, `set(key, value)` (always set a new value; `get` returns a copy), `subscribe(fn)`, `ready`, and `registerMerge(key, fn)` for how two devices' copies combine (without one the newer copy wins). `bible`, `srs`, `habits` and `streak` have merges in `state.js` that rely on the timestamps `bible.js`, `deck.js` and `index.html` write (each stamp at least one past the item's previous stamp, so a slow clock still wins with the newest change; plans carry an instance id and per-day tick stamps; flashcard counters are per device); change those shapes together. Synced dictionaries never accept `__proto__`, `constructor` or `prototype` keys. Its server copy is the `daily_logs` row dated `1970-01-01`. Any code that walks the store by date must skip that date (`DaySync.isDayKey(k)` is the test); `node tools/test-state.mjs` must pass after touching `state.js`.
- Anything read back from storage, `AppState`, another device or the URL is untrusted: validate it and escape it (or set it with `textContent`) before it reaches the page.
- Feature modules (`bible.js`, `mass.js`, `deck.js`) load with `<script defer>`; `index.html` calls them only after `DOMContentLoaded` and only through guarded calls, so a missing module never breaks the page. A new route needs an entry in `routeOf()` in `index.html` and a view container.
- `sw.js` is the offline cache. Bump its `VERSION` when shipping changed assets. Add required startup files to `CORE`, which must cache in full for a version to install. Best-effort content goes in `OPTIONAL`. Bump `BIBLE_VERSION` only if `data/bible/` changes. New styles for the shell go in `shell.css`, using the colour tokens defined in `index.html`, never hardcoded colours.
- Third-party code is vendored and pinned in `vendor/` with its SHA-384 (see `vendor/README.md`); never load scripts from a CDN.

## Riviera and Workspace layouts

Riviera is the default when this device has no saved design. Preserve explicit choices of Workspace, Almanac and Desk. Riviera adds `data-riviera` to the Workspace layout and uses `data-riviera-top` while the sidebar is absent. `riviera.js` rotates the 24 local scenes by Eastern calendar date on Today, Focus, Month and Learn home. Gallery choices stay in memory for the current page until reload or midnight Eastern. Run `node --test tests/riviera.test.mjs tests/workspace.test.mjs`.

Workspace uses `data-workspace` alongside `data-design="almanac"` on the root element. Keep the first paint and `autoNavigation()` in sync. On style changes, `layoutChecklist()` and `DispatchDesk.layout()` move the existing checklist, completed habits, quick entry and Dispatch cover to match their visual order. Preserve both task drafts and the selected date. Keep the Fuji illustration on the Learn home and the time column on the Focus schedule scoped to Workspace and its Riviera variant. Riviera replaces the Fuji banner with its own photos.

## Checking a release

Run `node --test tests/*.mjs tools/test-dispatch.mjs`, `node tools/test-state.mjs` and `NO_LOCKS=1 node tools/test-state.mjs`. `tests/worker.test.mjs` checks every startup script and stylesheet is in `CORE` and the manifest shortcuts; `tests/workspace.test.mjs` checks the shell wiring (script order, fences, `#focus/add`, heal, the journal hook). Also check, in a read-only tab, that the Streak dialog and the shutdown sheet open but refuse to save, and that the "Add task" shortcut opens quick entry once. Use the course, story and Mass validators above for content changes. On localhost, check a second tab is read-only until **Use here**, then test a reload offline. Cache counts in Account reflect the current scoped cache. A worker update should offer Reload without interrupting a draft.

Check both themes with top tabs, a sidebar and the floating phone tabs. Workspace uses the sidebar automatically from 1024 CSS pixels and Almanac from 1280. Riviera defaults to top tabs even on phones. All three support a manual sidebar choice from 1024. Test tablet rotation, keyboard access, touch targets, reduced motion and Desk as well. Keep a control that only opens a sheet or disclosure available in a read-only tab. Fence the actions that save.

Measure the rendered sizes of single-choice menus in WebKit and Chromium. WebKit can shrink a native menu to 21–23 pixels despite a 44-pixel CSS minimum. Keep the native `select` and the shared arrow in `shell.css`. Use `background-color` for selected states so they retain that arrow.
