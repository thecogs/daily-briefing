# Daily Briefing

[![Live](https://img.shields.io/badge/live-thecogs.github.io%2Fdaily--briefing-2ea44f)](https://thecogs.github.io/daily-briefing/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A personal daily-routine dashboard and learning center: a static site, no build step. Sign in with Google to sync your habits, streak, and history across every device.

**Live:** https://thecogs.github.io/daily-briefing/

## Contents

- [What it does](#what-it-does)
- [Courses](#courses)
- [Authentication and sync](#authentication-and-sync)
- [Why some things link out instead of embedding](#why-some-things-link-out-instead-of-embedding)
- [Data and storage](#data-and-storage)
- [Running locally](#running-locally)
- [Deploying changes](#deploying-changes)
- [Content sources and licensing](#content-sources-and-licensing)

## What it does

Three tabs: **Today**, **Learn** and **History**.

**Today** tracks 14 daily habits as one-tap checkboxes that move into a "Completed today" list when done (tap the chip to undo). Progress, a 14-day strip and a day streak are computed from what you've checked off. Some habits open into their own tile:

- **Continue learning**: the next lesson in up to three courses, and how many missed quiz questions are waiting for review.
- **Strength training** and **Cardio** (hike, run or 10k steps): plain check-offs.
- **Read a poem**: a real, different poem fetched live every day from [PoetryDB](https://poetrydb.org) (public domain).
- **Pray**: a daily passage from the Douay-Rheims Bible, with a link to the [day's Mass readings](https://bible.usccb.org/daily-bible-reading).
- **20 min of French**: a French story of the day from `data/french-stories.json` (listen to it, open the glossary, take the short quiz, read the original), then the next lesson of the French course, with the older rotating short reads folded underneath. Finishing the story quiz or a French lesson ticks the habit.
- **Crossword**: Stan Newman's Daily Crossword (the one Dictionary.com runs), playable inside the tile on wider screens and in a full-screen sheet on phones, with an "Open in new tab" fallback; plus a quick 5×5 warm-up generated every day.
- **Morning stretch**: Baduanjin, the "Eight Pieces of Brocade" qigong set.
- **Learn something new**: a shuffleable fact tile; finishing any lesson ticks this habit.

**Learn** is a set of short courses. Each course is units of four 5-minute lessons and one longer capstone, every lesson ending in a quiz. Missed questions come back in Review until answered correctly. Finishing a lesson is recorded against the day, so it shows in History and syncs across devices.

**History** lists every past day with the habits and lessons completed.

The interface follows the system light or dark theme, with an Auto / Light / Dark switch, and respects the reduced-motion, reduced-transparency and increased-contrast settings.

## Courses

Each course is one JSON file in [`courses/`](courses), listed in `courses/index.json`. [`AGENTS.md`](AGENTS.md) defines the format, the writing standard and how to add a course; `node tools/validate-courses.mjs` checks them.

Two kinds of course:

- **Written courses** (French, history, biology, medicine): original lessons written for this project.
- **Human-text-only courses** (poetry and literature, Scripture): every reading is quoted word for word from a named author in a public-domain edition, checked by script against the fetched source. Only the titles and quiz questions are written for the project. Scripture is always the Douay-Rheims Bible (Challoner revision).

The daily verses are built the same way: `data/verse-refs.txt` is a curated list of references, and `tools/build-verses.mjs` copies the text for each out of the Douay-Rheims (Project Gutenberg ebook 8300) into `data/verses.json`.

## Authentication and sync

Sign-in is Google OAuth, handled by [Supabase](https://supabase.com) Auth — no accounts or passwords of this app's own. Once signed in, habit state syncs to a Postgres table so it follows you across devices.

To stand this up for a new Supabase project:

1. Create a project, then run [`supabase/schema.sql`](supabase/schema.sql) in its SQL Editor — it creates the `daily_logs` table with row-level security so each account can only touch its own rows.
2. **Authentication → Providers → Google**: turn it on. Supabase shows a callback URL (`https://<project-ref>.supabase.co/auth/v1/callback`).
3. In [Google Cloud Console](https://console.cloud.google.com), create an OAuth client (Web application), add that callback URL under **Authorized redirect URIs**, and put the resulting Client ID/Secret into Supabase's Google provider screen.
4. **Authentication → URL Configuration**: set **Site URL** (and add to **Redirect URLs**) to the app's real deployed URL — e.g. `https://thecogs.github.io/daily-briefing/`. Skipping this sends people back to Supabase's placeholder `localhost:3000` after sign-in instead of the app.
5. **Project Settings → API**: copy the **Project URL** and **anon public** key into the `SUPABASE_URL` / `SUPABASE_ANON_KEY` constants near the top of the script in `index.html`.

The first time a device with existing local history signs in, that history is imported into Supabase automatically (see `loadRemoteData` in `index.html`).

## Why some things link out instead of embedding

This was originally built as a Claude Artifact, which sandboxes the page and blocks nearly all outbound network requests and embeds. Moving it to a plain static page (this repo) lifted that restriction — which is what makes the live poem fetch and Supabase sync possible at all. Poetry Foundation is still out of reach for a different reason: it blocks cross-site fetching from any origin (no CORS headers, and it sits behind a bot challenge), so it links out instead of mirroring the content — everything else that reads "fetched live" (the poem, via PoetryDB) actually is.

The crossword is the one embed that works. Dictionary.com's own page refuses framing (`X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`), but the puzzle on it is an iframe from its puzzle partner Arkadium (`dictionary.arkadiumarena.com/arenaapi/game/stans-daily-crossword/html5`), which is served with `Content-Security-Policy: frame-ancestors *` and `X-Frame-Options: ALLOWALL`. The tile frames that player directly, only when you press Play (it opens with a video ad). The New York Times (`X-Frame-Options: DENY`, and the full daily puzzle needs a subscription) and Apple News (`X-Frame-Options: DENY`, and its puzzles exist only inside the Apple News app, with no web player) can't be embedded.

## Data and storage

Each day's checkbox and cardio state lives in the `daily_logs` table described above (one row per user per date, `tasks` and `cardio` as JSONB columns). Learning progress rides in the same `tasks` column under keys that start with `_` (`_learn` for finished lessons and scores, `_review` for cleared review questions, `_story` for the day's French story quiz), so it needed no schema change. `localStorage` plays a supporting role: it's an offline cache written alongside every sync, and it's the source for the one-time import into Supabase on a device's first sign-in.

| Key | What it holds |
|---|---|
| `morning-ledger-v7` | Local cache of each day's checkbox state, keyed by date |
| `morning-ledger-idx-v7` | Which rotating poem/verse/lesson was picked for each date (not synced — deterministic from the date, so it's identical on every device anyway) |
| `morning-ledger-cardio-log-v1` | Local cache of which cardio option(s) were checked each day |

The Supabase project URL and anon key are embedded in `index.html` — that's expected for Supabase's client-side model; the anon key can't read or write anyone's data on its own, only what the row-level security policies allow for the signed-in user. The database password and the Google OAuth client secret are **not** in this repo (see `.env`, which is gitignored) — they're only needed once, inside Supabase's own dashboard.

## Running locally

It's a static site, so you can serve it like any other (the courses are fetched, so open it through a server, not as a file):

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

On `localhost` the app skips sign-in and runs on local storage only ("local preview"), because Google and Supabase only redirect back to the deployed URL (see [Authentication and sync](#authentication-and-sync)). Verify the actual sign-in flow on the deployed site.

## Deploying changes

Pushing to `main` is enough — GitHub Pages serves directly from the branch root (Settings → Pages → Deploy from a branch → `main` / `/`).

```bash
git add -A
git commit -m "Describe the change"
git push
```

## Content sources and licensing

- Poems on the Today tab: fetched live from PoetryDB (Dickinson, Blake, Keats, Shelley, Whitman and Rossetti, all public domain in the US). A small bundled set is shown only if the fetch fails.
- Scripture: the Douay-Rheims Bible, Challoner revision, public domain, copied from Project Gutenberg ebook 8300.
- Poetry and Scripture courses: public-domain texts, each listed with its source in the course's `sources` and shown at the foot of the course page.
- Other courses, the fun facts, the short French reads, the qigong descriptions and the crossword word bank: written for this project.
- French stories of the day: short French texts written for this project about real news stories, each linking to the original report.
- The daily crossword: Stan Newman's Daily Crossword, played in Arkadium's own player (their content, ads and terms), not copied here.

## License

Code in this repo is MIT-licensed (see [LICENSE](LICENSE)). The public-domain poems, Scripture and quoted texts in `index.html`, `data/` and `courses/` are not under copyright.
