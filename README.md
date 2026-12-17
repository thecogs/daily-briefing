# Daily Briefing

[![Live](https://img.shields.io/badge/live-thecogs.github.io%2Fdaily--briefing-2ea44f)](https://thecogs.github.io/daily-briefing/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Plan your day, read the morning Dispatch and keep up with habits and lessons. Sign in with Google to sync across devices. The site is static and requires no build step.

**Live:** https://thecogs.github.io/daily-briefing/

## Contents

- [What it does](#what-it-does)
- [Notes, Recall and Locked in](#notes-recall-and-locked-in)
- [Courses](#courses)
  - [Québec French](#québec-french)
  - [Markets](#markets)
  - [Learn and the casebook](#learn-and-the-casebook)
- [Authentication and sync](#authentication-and-sync)
- [Why some things link out instead of embedding](#why-some-things-link-out-instead-of-embedding)
- [Data and storage](#data-and-storage)
- [Running locally](#running-locally)
- [Offline and installing](#offline-and-installing)
- [Deploying changes](#deploying-changes)
- [Content sources and licensing](#content-sources-and-licensing)

## What it does

**Appearance** opens from the sun, moon or half-circle in the toolbar. **Riviera** is the default on devices without a saved style. Today, Focus, Month and Learn each show a different set of Côte d’Azur scenes. The sets rotate at midnight Eastern. Phones show two scenes at a time, cycling through all 24 over twelve days. Tap the photos to pick or shuffle scenes for that page until you reload or the day changes. Reset returns to the day’s selection. **Workspace** puts quick entry and a collapsible habit list on Today, a day or night view of Mount Fuji on Learn and a timeline of events on Focus. **Almanac** offers illustrated Alps and Fuji landscapes. Each has a daylight and moonlit version. **Desk** brings back the walnut notebook and evening study. Each device remembers its style and Light, Dark or Auto setting.

**My day** collects one-off tasks. In Riviera or Workspace, press Q to add a task or event in plain English. Check the date and time in the preview before pressing Return. Choose **Plan by date** to open the calendar and the separate task form. Select a date in the week strip to see what’s due and add a task for that date. Use the arrows to page by week and Today to jump back. With the keyboard, use Left and Right for days, Page Up and Page Down for weeks, and Home and End for the first and last dates. The planner follows Eastern time. Type “Pick up coffee tomorrow morning” or “Call home next Friday” and accept the suggested schedule to remove the date phrase from your draft. Pressing Return without accepting keeps the exact wording. Later and Done include all dates. Choose up to three priorities, change a due date, move a task to tomorrow or mark it done. Unfinished tasks stay visible. One-off tasks do not affect a habit streak.

**Today’s reading** in Search lists the available poem, Mass readings, verse and French story by name. The same links are offered in Dispatch while waiting for the latest issue. Opening one does not complete a habit.

**The Dispatch** opens the latest private edition in the app. Use **Week ahead** to jump to the weather chart. Larger screens show days across the page. Narrow screens show one day per row. Missing temperatures remain blank or marked with a dash. Tables and timelines use the text delivered with the issue. **Originals and attachments** opens the complete artwork or charts whose data was omitted. Read by section, follow sources, take the quiz and turn a story or run into a task. The [archive](https://thecogs.github.io/daily-briefing/#dispatch/archive) supports date lookup, search across loaded editions and local JSON preview. If an edition is late, the previous issue is labeled with its date. A separate [delivery guide](docs/DISPATCH.md) covers the personal Drive archive and Supabase receiver.

Six tabs keep **Today**, **Focus**, **Dispatch**, **Learn**, **Bible** and **History** on one page. Lessons, the Bible reader, the word deck and the crossword open inside it, and the browser's Back button and deep links (`#learn/…`, `#bible/…`, `#deck`, `#story`, `#history`) work throughout. It installs as an app (see [Offline and installing](#offline-and-installing)) and opens offline once it has been visited.

**Navigation** adapts to the space available. Riviera starts with top tabs and a More menu. Workspace has a sidebar from 1024 CSS pixels and Almanac from 1280 CSS pixels, with study shortcuts, due words and the next lesson. The sidebar button switches between layouts from 1024 pixels up. Your choice stays on that device. Smaller windows use tabs. Riviera keeps these at the top on phones. Press ⌘K, Ctrl+K or / outside an editor to search. Start with > for commands only. Use the arrow keys and Return to choose a result.

In **My day → Week**, compare open task counts across the seven visible dates. Today's count includes carried tasks. Tap a row to open the day. From the task editor, Today, Tomorrow and In a week set the draft date in Eastern time. Only Save moves the task.

**Focus** shows today’s events in Eastern time, with due and overdue tasks, filters and an optional local forecast. In Riviera or Workspace, choose a time block to edit the event.

**Timer** on Today starts a timer for an open session, a task due today or a remaining habit. It preselects the first starred task due today or carried over. Pause it, extend it in five-minute increments or close the sheet to keep the countdown in view while you read. Choose Immersive during a session for a full-window landscape. Surf, rain and brown noise are optional, generated on the device and muted by default. Closing or reloading the tab ends the session. The timer never marks anything complete. Search (⌘K or Ctrl+K) also opens Focus, task capture, checklist editing and the stretch guide.

**Today's 15 minutes**, the button at the top of Today, runs a short guided sequence with nothing to choose: today's French story and its quiz, then the next lesson in the course touched most recently, then the next unread psalm. A slim strip shows the step ("1 of 3 · Story") with Next, Skip and Exit; steps already done today are skipped, and finishing all three turns the button into "Done for today".

**Study session** in Learn builds a 5, 10, 15 or 30 minute reading list from unfinished lessons. Mix subjects or stay in one course. The queue lasts for this tab and lesson results sync normally.

**French listening** on Story lets you hide the transcript, listen at three speeds and reveal one paragraph at a time. Story, Words, the course and the conversation prefer a Canadian French voice (`fr-CA`), then a France French voice (`fr-FR`). The available voices and their pronunciation depend on the device. Full lesson narration uses only installed voices.

**French** opens with a three-turn conversation. Listen, choose a reply and travel through seven stops in Québec, from Montréal to the Cantons-de-l’Est. Scores and stamps are for this session. The game leaves your daily habit untouched. Story, Words and Course keep the existing practice tools.

**Now** limits the checklist to the current part of the day plus Anytime. It follows the device clock, switching at noon and 6 PM. Tap it again to show everything. The stretch guide uses each move’s repetition count and waits for you to advance. You can close it and resume in the same tab.

**Today** starts its checklist with Morning stretch and groups the routine into Morning, Daytime and Evening. Choose Morning, Daytime, Evening or Anytime in Edit list. Arrows move tasks within the selected group. In My day, choose a time when adding a task or tap its title to change it. Starred tasks come first. Use **Checklist** under the greeting to jump to the checklist, then use an arrow beside a habit to open its activity. Each activity and its checklist row share a single completion.

Open **Checklist → Edit list** to see the time and repeat days for each habit. Expand a row to change its schedule, or use **Add task** to jump to the new habit form.

The page tracks a daily list of habits as one-tap checkboxes that move into a "Completed today" list when done (tap the chip to undo). It starts with 14 built-in habits. **Edit list**, on the Checklist tile, adds your own tasks (shown as Checklist rows, in the list's order), renames them, sets the days of the week each task is on, hides or reorders any task, and deletes your own (with Undo); built-in habits can be hidden but not deleted, and their tiles disappear from Today while hidden. The list syncs across devices. Choose a day in the 14-day strip to see its entry in History. Progress and streaks use each day’s own list; a day with nothing on its list never counts toward a streak. Some habits open into their own tile:

- **Continue learning**: the next lesson in up to three courses, and how many missed quiz questions are waiting for review.
- **Strength training** and **Cardio** (hike, run or 10k steps): plain check-offs.
- **Read a poem**: a real, different poem fetched live every day from [PoetryDB](https://poetrydb.org) (public domain).
- **Pray**: a daily passage from the Douay-Rheims Bible, with a link to the [day's Mass readings](https://bible.usccb.org/daily-bible-reading).
- **20 min of French**: a French story of the day from `data/french-stories.json` (listen to it, open the glossary, take the short quiz, read the original), then the next lesson of the French course, with the older rotating short reads folded underneath. Finishing the story quiz or a French lesson ticks the habit. A **word deck** card on top shows how many words are due: the glossary of every story whose quiz you've finished and the vocabulary of every finished French lesson become flashcards (`#deck`), reviewed on a spaced schedule (Leitner boxes, 1 to 64 days; well-known words switch to typing the French). Reviewing 10 words in a day, or everything due, also ticks French.
- **Crossword** opens Stan Newman’s daily puzzle directly on Today. Use the shortcut under the greeting to jump down to the preloaded player. Hide and Resume keep the same puzzle. Full screen, an external Dictionary.com link and a local 5×5 warm-up are also available.
- **Morning stretch**: Baduanjin, the "Eight Pieces of Brocade" qigong set.
- **Learn something new**: one fact a day from `data/facts.json`, with its topic and a link to its source (Shuffle shows another); finishing any lesson ticks this habit. If the file can't be read the tile says so; it never shows unsourced facts.

**Learn** opens to an illustrated library. Filter courses by progress and the length of the next unfinished lesson. Resume reopens the last unfinished lesson you visited in this tab. After a reload the library uses saved course progress. **Listen** narrates lessons using voices installed on your device. Jump between passages, follow the highlighted text or adjust the speed. You need a local voice for each language in the lesson.

Each course has units of four short lessons and a longer capstone. Scripture uses a reading completion button. Other courses include quizzes. Missed questions go into Recall. You can also practise them immediately in Review. Finishing a lesson is recorded against the day, so it shows in History and syncs across devices.

**Bible** is the whole Douay-Rheims (Challoner revision, 73 books) read in the page from `data/bible/`: every book grouped by testament with chapters read, a quick-jump field ("jn 3", "ps 22", "1 sam 3", "apoc"), a long-form reader (text size, verse numbers on or off, book and chapter pickers, Previous/Next across books, swipe and arrow keys), bookmarks, copy with reference, verse links (`#bible/john/3/16`), reading plans (the Gospels in 30 days, the Psalms in a month, the New Testament in 90 days, the whole Bible in a year, or one book at a time) and a one-tap download of every book for offline reading. A chapter counts as read when you reach its end or tap **Mark as read**. Your place, read chapters, plan and bookmarks are saved under `bible` in `AppState`, so they sync across devices. Today shows a **Continue reading** card with the plan's next reading.

**Daily 5K** appears on Cardio days. On a phone in Almanac, find it immediately after My day. On a wider screen, open Week to bring the log alongside the plan. Enter one distance for today in kilometres and optionally a time (mm:ss or h:mm:ss) to see pace. Check the Cardio option to log a Run and the habit together. The seven rings show distance toward 5 km, with a check at or above 5 km. Removing a distance leaves the habit alone. A plain Run check never implies a distance.

**History** opens to Week. Runs shows 28 days of measured distances, days at or above 5 km and the fastest timed run of exactly 5 km in that period. Timed pace divides all timed seconds by all timed kilometres. Month lets you pick a date to see completed and outstanding habits. Trends shows four seven-day periods ending today, with the recorded days for each habit. Days without a record are gaps. Use the arrows above the rings to page through earlier weeks. Week lists every past day with the habits and lessons completed, counted against that day's list (tasks since removed still show, by name).

The interface follows the system light or dark theme, with an Auto / Light / Dark switch, and respects the reduced-motion, reduced-transparency and increased-contrast settings.

## Notes, Recall and Locked in

**Capture a takeaway.** Open Learn → Notes (`#learn/notes`) or press ⌘K or Ctrl+K, type `> note` and press Return. Choose **Add note** in a lesson, on a Bible verse, in a Dispatch story, in Markets or on a French story to keep a link back. Select text first to include an excerpt, or use **Bookmark** to save just the reference. A French story link (`#story/<id>`) still opens the same reading when the daily pick changes. A Dispatch link (`#dispatch/<date>/<item>`) opens the issue at the story. Reopening a private issue requires a connection unless it is still in memory.

**Organise and retrieve.** Give a note a subject, comma-separated tags, a source and an optional HTTPS link. The Medical Education, Jean-Guy and Barnaby buttons fill in the source, subject and tag. Searching for Barnaby also finds earlier notes tagged Finance Bot. These are manual shortcuts. The app never contacts a tutor. Save with the button or ⌘/Ctrl+Return. Notes lets you filter by subject, search, edit, delete or download all active notes as JSON or Markdown. The export includes questions and links. Treat downloaded files as private.

**Find it again.** Search (⌘K, Ctrl+K or /) looks through notes, tags, sources, loaded lessons including terms and takeaways, Casebook field notes, French story titles, Bible references such as `jn 3:16`, and Dispatch issues loaded in this tab. Matching runs on the device. The app never writes search terms to storage or a URL. Following a result opens its own address. Private notes use a random ID.

**Review what you learn.** Choose **Add to Recall** while writing a note, or **+ Card** beside a lesson term or takeaway. Write the question on the front and use the note as the answer. `#learn/recall` mixes these cards with outstanding lesson quiz mistakes and misses from new Story quizzes. Reveal and grade a card, or answer a quiz question and choose **Save & continue**. The French deck’s seven boxes use 1, 2, 4, 8, 16, 32 and 64 calendar days. Again returns to the first box, Hard holds, Good advances one and Easy advances two. A wrong quiz answer uses Again and a correct one uses Good. Editing a question or answer restarts its schedule.

**Review** (`#learn/review`) still offers an immediate round of missed questions. Correct answers leave that pile and stay in spaced Recall. Retrying early does not advance the schedule twice. French words and Casebook keep their own routines and completion rules.

**Locked in** on Learn shows due counts for Recall, Words and Cases. Open the suggested weak spot to review a due card or revisit its source. Expand **By subject** for course progress, 28-day Recall accuracy, a comparison of the past seven days with the previous seven, notes saved since Monday and the three most recently edited notes. Tap a subject’s due count to start with its weakest due card. Each active card contributes its first grade per local day. Again counts as a miss. A dash means there were no attempts. All counts come from saved activity on this device.

## Courses

The library has 13 courses, 265 lessons and 1,060 quiz questions. Each course is one JSON file in [`courses/`](courses), listed in `courses/index.json`. [`AGENTS.md`](AGENTS.md) defines the format and writing standard. Run `node tools/validate-courses.mjs` to check it.

| Course | Lessons | Focus |
|---|---:|---|
| [French from B1 to B2](courses/french-b1-b2.json) | 25 | Grammar, register and listening in Québec |
| [System Architecture](courses/system-architecture.json) | 20 | Application boundaries, records and reliable delivery |
| [System Architecture — Part 2](courses/system-architecture-part-2.json) | 20 | Distributed data, streams, reliability and identity |
| [Systems Thinking](courses/systems-thinking.json) | 20 | Feedback, queues and constraints |
| [Markets Mental Models](courses/markets-mental-models.json) | 20 | Valuation, market structure, risk and economic cycles |
| [Greek Mythology](courses/greek-mythology.json) | 20 | Greek myths and their tellers |
| [How to Read a Poem](courses/poetry-and-literature.json) | 20 | Poetry and criticism |
| [Scripture in Context](courses/scripture-study.json) | 20 | Douay-Rheims readings and historical commentary |
| [History and Big Ideas](courses/history-and-big-ideas.json) | 20 | States, political thought, revolution and industrialisation |
| [History and Big Ideas — Part 2](courses/history-and-big-ideas-part-2.json) | 20 | Global exchange, knowledge, empire and independence |
| [Biology — How Life Works](courses/biology-how-life-works.json) | 20 | Cells, genomes, evolution and microbes |
| [Biology — Part 2](courses/biology-how-life-works-part-2.json) | 20 | Inheritance, development, ecology and animal senses |
| [Medicine — Mechanisms of Health and Disease](courses/medicine-how-the-body-works.json) | 20 | Physiology, disease and evidence |

You can open either part of a series at any time. Follow **Continue to Part 2** from the first volume or its final lesson. After you finish Part 1, Today and mixed Study sessions can suggest the next volume. Each part has its own progress and Recall history. The paired course IDs share a stem, with `-part-2` on the second.

**Sources for this lesson** lists the evidence behind each Markets Mental Models and Part 2 lesson. The app caches [the bibliography](data/lesson-sources.json) alongside the courses. It maps each `course-id/lesson-id` to titles and HTTPS links. Opening a publisher’s copy needs a connection. Some publishers provide only an abstract without a subscription.

In **How to Read a Poem** and **Scripture in Context**, each reading is copied from a named author in a public-domain edition and checked by script against the fetched source. Scripture uses the Douay-Rheims Bible (Challoner revision).

The daily verses are built the same way: `data/verse-refs.txt` is a curated list of references, and `tools/build-verses.mjs` copies the text for each out of the Douay-Rheims in `data/bible/` (built from Project Gutenberg ebook 1581) into `data/verses.json`.

### Québec French

The first four units keep their existing lesson and vocabulary IDs. Québec usage notes accompany the grammar. The fifth unit, **Hearing Québec**, covers pronunciation, informal questions, borrowed words, sacres and register. The 40-story listening library includes ten new Canadian stories with glossary, quizzes and source links. Search by title to listen again. Only the daily pick offers the habit quiz.

The language references include the OQLF on [affrication](https://vitrinelinguistique.oqlf.gouv.qc.ca/24467/la-prononciation/phenomenes-phonetiques/laffrication), [tu and vous](https://vitrinelinguistique.oqlf.gouv.qc.ca/25140/la-redaction-et-la-communication/protocole-et-activites-publiques/contextes-demploi-du-vouvoiement-et-du-tutoiement), [borrowings](https://vitrinelinguistique.oqlf.gouv.qc.ca/25443/les-emprunts-a-langlais/questions-frequentes-sur-lemprunt-linguistique) and [chocolatine](https://vitrinelinguistique.oqlf.gouv.qc.ca/fiche-gdt/fiche/25399166/chocolatine). The Université de Sherbrooke explains [the question particle -tu](https://fdlq.recherche.usherbrooke.ca/zonedecouverte/tu-maimes-tu-explications-particule-interrogative-tu.html). See also Usito on [char](https://usito.usherbrooke.ca/d%C3%A9finitions/char), [sacres](https://usito.usherbrooke.ca/articles/th%C3%A9matiques/vincent_1) and [joual](https://usito.usherbrooke.ca/articles/th%C3%A9matiques/laur_1), and the [Théâtre du Rideau Vert production archive](https://rideauvert.qc.ca/piece/les-belles-soeurs-0/).

### Markets

**Markets Mental Models** follows the cash behind a price, the parties to a transaction, the arithmetic of risk and the role of credit and investor behaviour. In the third capstone, change a hypothetical withdrawal and compare two accounts with identical returns in reverse order. Barnaby handles the separate weekday trading lessons.

**Learn → Markets** opens five SEC and St. Louis Fed readings. Each links to its related course lesson and back. The questions and one-year bond price illustration work offline. A correct answer unlocks Save progress. Saved reading IDs sync per day and appear in History. Locked in tracks the short readings under **Markets** and the full course under **Market models**.

### Learn and the casebook

Search the downloaded lesson collection in Learn. The eight interactive cases at `#learn/cases` use illustrative models with explicit assumptions. Only the final self-assessment saves an entry. Each date holds one entry per case in `tasks._cases[caseId]` with the choice, optional field note and recall interval. Revisit schedules tomorrow. Got it advances to 3, 7 and then 21 days. A case counts for the learning streak and leaves quiz scores and habits alone. The oldest due case takes priority over unexplored cases. Choose **Copy to Notes** on a saved field note to tag it or make a card. This leaves the original Casebook entry intact.

## Authentication and sync

Sign-in is Google OAuth, handled by [Supabase](https://supabase.com) Auth — no accounts or passwords of this app's own. Once signed in, habit state syncs to a Postgres table so it follows you across devices.

To stand this up for a new Supabase project:

1. Create a project, then run [`supabase/schema.sql`](supabase/schema.sql) in its SQL Editor — it creates the `daily_logs` table with row-level security so each account can only touch its own rows.
2. **Authentication → Providers → Google**: turn it on. Supabase shows a callback URL (`https://<project-ref>.supabase.co/auth/v1/callback`).
3. In [Google Cloud Console](https://console.cloud.google.com), create an OAuth client (Web application), add that callback URL under **Authorized redirect URIs**, and put the resulting Client ID/Secret into Supabase's Google provider screen.
4. **Authentication → URL Configuration**: set **Site URL** (and add to **Redirect URLs**) to the app's real deployed URL — e.g. `https://thecogs.github.io/daily-briefing/`. Skipping this sends people back to Supabase's placeholder `localhost:3000` after sign-in instead of the app.
5. **Project Settings → API**: copy the **Project URL** and **anon public** key into the `SUPABASE_URL` / `SUPABASE_ANON_KEY` constants near the top of the script in `index.html`.

The first time a device with existing local history signs in, that history is imported into Supabase automatically.

Sync is in `state.js` (`DaySync` for days, `AppState` for everything else), used by `index.html`:

- **Kept per account.** Everything on the device is stored under keys for the signed-in account (`mlg1:<account id>:…`), so another person signing in on the same device starts from their own data and never sees, or uploads, the previous person's. The shared cache older versions kept goes only to the account the old version was signed in as (read from the session it left behind; with none it is left untouched). Its days are merged in gently (they fill gaps, and a completed habit or lesson beats a not-done one), and the old cache is removed only once the server has confirmed every one of them.
- **One writer per device.** Only one tab per device changes anything: the one holding the account's writer lease (a Web Lock, `navigator.locks`, plus a fencing key `mlg1:<account>:writer` that every save and upload checks, so a tab that wakes from being frozen after another took over is refused before it writes). Other tabs are read-only: they follow the writer's changes live, dim and block the controls that change data, and show "Daily Briefing is open in another tab. This one is read-only." with a **Use here** button, which asks the writer to hand over and takes the lease after about 200 ms if it doesn't answer. Leaving a page releases its lease; coming back takes it again only if it's free, and a visible read-only tab takes it as soon as the writer tab closes. A tab that can't store its claim (storage full or blocked) doesn't write and shows "Not saved on this device" instead. Browsers without the Web Locks API (Safari before 15.4, Chrome before 69, Firefox before 96) fall back to the fencing key alone, where the last tab to open writes; there, two tabs racing between the fence check and the write can still lose one edit, and a tab left behind by a closed writer stays read-only until **Use here** is pressed. That is accepted: no IndexedDB transaction layer will be added for those browsers. An installed iPhone or iPad app and a Safari tab don't share storage: they count as two devices, and each fetches the other's changes from the server when it is shown or focused.
- **Saved on the device first.** The writer stores each change, with its queue, synchronously at the moment it's made, so a tab that closes or crashes right after an edit loses nothing and leaves nothing to recover. If the device refuses a change (storage full), it stays on screen, is put back over anything that arrives for it (a download, another tab's copy), and the warning stays until it is stored. The header shows a red "Not saved on this device" while any day or key could not be stored (storage full or blocked), a quiet "Saved on this device · sync pending" while anything is not yet confirmed by the server, and "Not synced: <reason>" (offline, signed out, refused by the server, too large to send) after repeated failures.
- **Field by field to the server.** A changed field (a habit, unticking one, one lesson result in `_learn`, one step in `_fifteen`, one cleared review question, one cardio option) stays queued until an upload of that exact value is confirmed, so an undo made while an upload is in flight is never lost, even if the tab closes. Only the writer uploads, one day at a time; every request has a 15-second time limit and is cancelled when the tab loses the lease or the account changes. The upload reads the row, applies only the queued fields, and writes it back (even when the row already matches, so the version moves on and any older write still on its way fails) only if the row is exactly as it was read: the same `updated_at` and, when the request stays a safe size (about 6 KB encoded), the same `tasks` and `cardio`; a "too long" answer (414/431) retries on `updated_at` alone. The new `updated_at` is always at least a millisecond past the one read and past the device clock. A row whose `updated_at` is null is matched with `is null`. It never writes unconditionally: if it keeps losing a race or the database refuses, the fields stay queued and it tries again later, waiting longer each time. No schema change.
- **Safe downloads.** On start-up, on reconnect (`online`), when the app is shown or focused again and when a tab becomes the writer, queued days go up first, then every row comes down in pages (past Supabase's 1,000-row limit). A day with queued fields, or changed since the download began, is never replaced; nothing is ever deleted or queued by a download; a day that can't be stored makes the download count as failed. Answers that arrive after the account changed, or after signing out, are thrown away.
- **Offline start.** Offline with an expired token, supabase-js can't refresh the session and reports none, but keeps it stored. The app then opens from the device's copy as that account and connects once the token refreshes. Only a real sign-out (or a session supabase-js deletes) shows the sign-in screen. If the sign-in library itself can't load, the app still opens for an account that signed in before.
- **Midnight.** A tab left open moves to the new day at midnight and before recording anything, so a lesson finished at 00:10 counts for the new day; it reloads for the new day's picks when that interrupts nothing.

`node tools/test-state.mjs` tests all of this against a stubbed Supabase client (accounts, the writer lease and read-only tabs, two devices, races, slow reads, timeouts, paging, merges; `NO_LOCKS=1` runs it as a browser without Web Locks). The signed-in browser path can't run off the deployed URL; on `localhost` a test can hand the page a stub client as `window.__DB_TEST_CLIENT__` (the deployed site ignores it). Real Supabase has not been exercised by these tests.

## Why some things link out instead of embedding

This was originally built as a Claude Artifact, which sandboxes the page and blocks nearly all outbound network requests and embeds. Moving it to a plain static page (this repo) lifted that restriction — which is what makes the live poem fetch and Supabase sync possible at all. Poetry Foundation is still out of reach for a different reason: it blocks cross-site fetching from any origin (no CORS headers, and it sits behind a bot challenge), so it links out instead of mirroring the content — everything else that reads "fetched live" (the poem, via PoetryDB) actually is.

The crossword uses the same [Arkadium player](https://dictionary.arkadiumarena.com/arenaapi/game/stans-daily-crossword/html5) as [Dictionary.com](https://www.dictionary.com/games/crossword). When the crossword is scheduled and unfinished, Today requests the player once after the app starts. This contacts Arkadium before you click, with no referrer or briefing data in the URL. Hide the crossword in Edit list to opt out before the next visit. The browser running this page controls ad blocking. Open Daily Briefing in Brave with Shields up to use Brave’s protections. The site cannot operate another browser or click controls inside a third-party frame. The player runs its own play screen, calendar and any advertising. Use Reload puzzle if loading stalls. The service worker never caches the game.

[Crossword only](crossword.html) is available on the sign-in page if you want to keep the game open in a separate Brave tab. This page follows the device theme. It includes only the public puzzle, has no account or sync code and cannot mark a habit complete.

## Data and storage

**Notes and Recall** share the per-account `AppState` key `vault`. Explicit saves work offline under the same writer lease as other changes. Drafts stay in the open editor until saved. A note holds up to 4,000 characters and 12 tags. Each field merges by its own timestamp. Deletion retains only a removal marker and removes the card, so a stale device cannot restore the text. The newest schedule per card wins, with first grades merged by date. The last 28 recorded dates per card support accuracy, and separate activity dates keep the learning streak. Quiz text stays in the content files. Older Story scores lack missed-question indexes and are never guessed.

**One-off tasks** sync under the per-account `agenda` key in AppState. They use Eastern dates, as do Dispatch editions. Habit history follows the device clock. The private `dispatch_editions` table holds one structured issue per owner and date. The app fetches editions after sign-in and keeps them in memory. Original files stay in Google Drive. Opening an original passes the signed-in account as a hint to Google. The app has no Drive read or write permission.

Each day's checkbox and cardio state lives in the `daily_logs` table described above (one row per user per date, `tasks` and `cardio` as JSONB columns). Learning records share `tasks` under `_learn`, `_review`, `_story`, `_cases`, `_markets` and `_fifteen`. A measured run is a separate `_run` entry with integer `meters` and `seconds`. An untimed run stores zero seconds. These keys never count as habits. `localStorage` holds each account's copy on the device (see [Authentication and sync](#authentication-and-sync)); it is what the app opens from offline, and the source for the one-time import into Supabase on an account's first sign-in.

| Key | What it holds |
|---|---|
| `mlg1:<account>:d:<date>` | One day for one account: `{ t: tasks, c: cardio, q: fields waiting to go up, u: old-cache fields waiting to go up, r: revision, w: write id }` |
| `mlg1:<account>:state` | That account's `AppState` copy, whether it has unsent changes, and a write id |
| `mlg1:<account>:writer` | The page id of this device's writer tab for that account (the fencing key; see "One writer per device") |
| `mlg1:legacy-owner`, `mlg1:<account>:legacy` | Whose the old shared cache (`morning-ledger-v7`, `morning-ledger-cardio-log-v1`) was, and that account's record of merging it; the old cache is removed once the server has confirmed it |
| `morning-ledger-learn-recent-v1:<account>`, `morning-ledger-fifteen-run-v1:<account>` (session) | Recently opened courses, and a guided run in progress, per account |
| `daily-briefing-navigation`, `daily-briefing-design`, `daily-briefing-scene`, `morning-ledger-theme-v1` | Device preferences for style, landscape and appearance |
| `morning-ledger-idx-v7` | Which rotating poem/verse/lesson was picked for each date (not synced — deterministic from the date, so it's identical on every device anyway) |

**State that isn't tied to a day** (Bible reading place and plans under `bible`, flashcard scheduling under `srs`, the daily list under `habits`, tasks under `agenda` and notes and Recall under `vault`) goes through `window.AppState` in `state.js`: `get(key)`, `set(key, value)`, `subscribe(fn)` and `ready`. Its server copy is one extra `daily_logs` row per user with `log_date = '1970-01-01'` and `tasks = { "_state": { "<key>": { "v": value, "t": ms } } }`; two devices merge key by key, written back only if the row is unchanged since it was read. `AppState.registerMerge(key, fn)` sets how a key's two copies combine; `bible`, `srs` and `habits` merge at the level you edit them (reading place and settings by their own timestamps, read chapters and bookmarks one by one with removals remembered, flashcards per card by latest review, the daily list task by task), and keys without a registered merge take the newest copy. Everything that walks days skips that row (`DaySync` never lets it into the day store, and History, the streak, the 14-day strip and the Learn progress scan all filter it). "Today's 15 minutes" records its steps in the day's `tasks._fifteen`.

**The daily list** is the `AppState` key `habits`: `{ items: { <id>: { label, emoji, days, period, order, hidden, del, t } } }`. Custom tasks have ids `c-` plus 4 to 16 lowercase letters or digits, and a custom task's ticks are stored in the day's `tasks` under that id like any habit. The 14 built-in ids appear only as overrides; a built-in with no item keeps its defaults. `days` lists weekdays (0 = Sunday; absent = every day), `hidden` takes a task off the list, `del` marks a deleted custom task (it keeps its name for History), and `t` is when that item last changed; two devices merge item by item, the newest `t` winning, and the result never depends on the order copies arrive in. The list holds at most 200 items, deleted ones included; Edit list says so rather than adding more. An edit changes only the fields you touched. If another device changed the same task more recently and this one hasn't caught up, Edit list says so, changes nothing, fetches the latest list in the background and asks you to try again once it has arrived; offline, the newest change to each task wins. A deleted task can't be edited until Undo brings it back. Each day also records which tasks were on its list in `tasks._plan`: one number per task, `rev * 2 + on`, where `rev` is the task's `t` (0 for an unchanged built-in) and `on` is 1 if it was on the list, else 0. The larger number comes from the newer version of the task, so wherever two copies meet (an upload, a download, another device's copy) the larger one stays and is sent back to the server if it held a smaller one; a day synced late can't bring back an old list. Even a day with nothing on its list keeps a record. It is written only for today, with each save of today, and again by the writing tab when the list or today's day changes on another device. Counting uses it: today counts the live list for today's weekday, a past day counts its `_plan` entries that are odd (on), and a day from before the list was editable counts the 14 built-ins. The rules live in `AppState.habits` in `state.js`; details are in `AGENTS.md`.

The Supabase project URL and anon key are embedded in `index.html` — that's expected for Supabase's client-side model; the anon key can't read or write anyone's data on its own, only what the row-level security policies allow for the signed-in user. The database password and the Google OAuth client secret are **not** in this repo (see `.env`, which is gitignored) — they're only needed once, inside Supabase's own dashboard.

## Running locally

It's a static site, so you can serve it like any other (the courses are fetched, so open it through a server, not as a file):

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

On `localhost` the app skips sign-in and runs on local storage only ("local preview"), because Google and Supabase only redirect back to the deployed URL (see [Authentication and sync](#authentication-and-sync)). Verify the actual sign-in flow on the deployed site.

The service worker also runs on `localhost`. It is network-first, so edits show on reload; to test the subpath the live site uses, serve a parent folder with the repo linked in as `daily-briefing/` and open `http://localhost:<port>/daily-briefing/`.

Run the local checks without installing packages. The browser-independent tests exercise the agenda, worker, Dispatch, study records, vault merges, Recall scheduling, search, running history and account sync. The second state run simulates a browser without Web Locks.

```bash
node --test tests/*.mjs tools/test-dispatch.mjs
node tools/test-state.mjs
NO_LOCKS=1 node tools/test-state.mjs
node tools/validate-courses.mjs
node tools/validate-stories.mjs
node tools/check-mass.mjs
```

## Offline and installing

- `manifest.webmanifest` and the icons in `icons/` make it installable: **Install app** under Account on Chrome, Edge and Android; on iPhone and iPad a one-time note on Today explains Share → Add to Home Screen. Sign in in Safari before adding it to the Home Screen: an installed iOS web app keeps its own storage, and Google sign-in started inside it may not come back to it.
- `sw.js` caches the app so it opens offline once visited. Pages, code, styles and small JSON (courses, stories, facts, verses, Mass readings) are network first, so a deploy shows up on the next load, with the cached copy used offline or when the network stalls. `data/bible/*.json` is cache first in its own cache and is kept when the app updates. It never touches other sites (Supabase, PoetryDB, the crossword), anything but GET, or sign-in callbacks (`?code=`, `error=`, `access_token=`).
- Open **Account → Offline library** to check the number of cached courses and Bible books on this device. These are file counts. The sync indicator still reports the state of personal edits.
- The installer also tries to save the Bible index, Genesis, Psalms, the current Mass calendar and the books mapped for installation day in Eastern time. The full Bible remains an explicit download in Bible → Offline reading. Manifest shortcuts point to Dispatch, Study session, the French word deck and Bible.
- When `sw.js` changes, the new version takes over at once and the page offers **Reload**. Bump `VERSION` in `sw.js` when shipping changed assets. Bump `BIBLE_VERSION` only if the Bible files themselves change. Every `CORE` file must cache or the new version does not install at all (the previous one stays in charge with its complete cache).
- An **Offline** badge shows in the header while there's no connection; changes made then are queued and synced when it returns.
- supabase-js is vendored and pinned in `vendor/` (version and SHA-384 in `vendor/README.md`), so start-up never depends on a CDN.

## Deploying changes

Pushing to `main` is enough — GitHub Pages serves directly from the branch root (Settings → Pages → Deploy from a branch → `main` / `/`).

```bash
git add -A
git commit -m "Describe the change"
git push
```

## Content sources and licensing

- Poems on the Today tab: fetched live from PoetryDB (Dickinson, Blake, Keats, Shelley, Whitman and Rossetti, all public domain in the US). A small bundled set is shown only if the fetch fails.
- Scripture: the Douay-Rheims Bible, Challoner revision, public domain, copied from Project Gutenberg ebook 1581.
- Poetry and Scripture courses: public-domain texts, each listed with its source in the course's `sources` and shown at the foot of the course page.
- Other courses, the short French reads, the qigong descriptions and the crossword word bank: written for this project.
- Facts of the day (`data/facts.json`): written for this project, each linking to the source it rests on.
- French stories of the day: short French texts written for this project about real news stories, each linking to the original report.
- The daily crossword: Stan Newman's Daily Crossword, played in Arkadium's own player (their content, ads and terms), not copied here.

## License

Code in this repo is MIT-licensed (see [LICENSE](LICENSE)). The public-domain poems, Scripture and quoted texts in `index.html`, `data/` and `courses/` are not under copyright.
