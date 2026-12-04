# Mass readings: data files

`2026.json` (29 November to 31 December 2026) and `2027.json` (all of 2027) list, for each day, the readings of Mass in the dioceses of the United States, as **references only**. The Scripture text is never stored here: `mass.js` loads it from `data/bible/` (the Douay-Rheims, Challoner revision). The files are written by `tools/build-mass.mjs` and checked by `tools/check-mass.mjs`. Do not edit them by hand.

## Format

```json
"2026-12-03": {
  "title": "Memorial of Saint Francis Xavier, Priest",
  "rank": "Memorial", "season": "Advent", "colour": "white",
  "optional": ["..."],
  "mass": "Mass during the Day",
  "region": "...",
  "lect": "178",
  "readings": [
    { "kind": "first", "label": "Reading I", "ref": "Isaiah 26:1-6",
      "dr": [ { "book": "isaias", "chapter": 26, "from": 1, "to": 6 } ], "drLabel": "Isaias 26:1-6" },
    { "kind": "psalm", "ref": "Psalm 118:1 and 8-9, 19-21, 25-27a",
      "dr": [ "..." ], "drLabel": "Psalm 117:1, 8-9, 19-21, 25-27", "differs": true, "partial": ["117:27"] },
    { "kind": "first", "ref": "Sir 3:2-6, 12-14", "dr": null, "note": "Why it is not mapped" }
  ],
  "masses": [ { "name": "Vigil Mass", "lect": "13", "readings": [ "..." ] } ],
  "titleSource": "usccb"
}
```

- `optional`: optional memorials the calendar lists ("BVM" is the Blessed Virgin Mary on Saturday). `mass`: the name of the Mass shown first when a day has several; the others are in `masses`. `region`: only on days the calendar splits by ecclesiastical province (the Ascension). `lect`: the Lectionary for Mass number(s).
- `kind` is `first`, `psalm`, `second` or `gospel`. `label` is the heading the USCCB page used ("Reading 3", "Epistle", "or:"); `alt: true` marks an alternative to the reading before it.
- `ref` is the lectionary's own reference (New American Bible numbering). `or` holds the other options it gives ("15:1-39" for the shorter Passion).
- `dr` lists Douay-Rheims ranges in `data/bible` numbering, in the lectionary's order; `null` means "not mapped", and `note` says why. `differs` is set when the Douay chapter or verse numbers, or the book's name in modern Bibles, differ from the lectionary's. `partial` lists Douay verses of which the lectionary reads only part (a half-verse such as "7b"); the whole verse is shown.
- `choice` replaces `readings` on days whose readings are chosen freely (All Souls). `psalmsMissing` marks a Mass whose responsorial psalms could not be sourced.
- `titleSource`: `usccb` (that day's USCCB page), `usccb-lect` (the USCCB page of another year for the same Lectionary number, weekdays only), `calendar-week` (weekday title made from the week the USCCB calendar names), `calendar` (the calendar's own name for the day).

## Sources

| Source | Used for | Licence |
|---|---|---|
| USCCB, *Liturgical Calendar for the Dioceses of the United States of America* 2027 (first printing April 2025, emended February 2026) and 2028 (first printing April 2026): `usccb.org/resources/2027cal.pdf`, `2028cal.pdf` | Every date's celebration, rank, colour and optional memorials; the references of the first reading, second reading and Gospel; the Lectionary numbers | © USCCB, all rights reserved. Only facts are taken (dates, names of celebrations, Scripture references); none of the document's text is reproduced. |
| USCCB daily readings pages, `bible.usccb.org/bible/readings/MMDDYY.cfm`, read from the Internet Archive's Wayback Machine | The responsorial psalm references (the calendar does not list them), day titles, and a cross-check of the calendar | The live site answers scripts with a bot challenge (HTTP 403, "Checking connection"), so archived copies were used: 882 pages (2021, which has the same Sunday cycle B and weekday cycle I as 2027; November 2024 to 2025; November 2026 to June 2027, most of them archived on 21 November 2026). Only headings, references and titles are kept. The New American Bible text on those pages (© Confraternity of Christian Doctrine) is not stored. |
| Paratext standard versification mappings `vul.json`, `org.json`, `eng.json` by Neil Rees, published by the Copenhagen Alliance: `github.com/Copenhagen-Alliance/versification-specification` | The concordance of Vulgate (Douay) and Hebrew/Greek (lectionary) verse numbers | Data CC BY-SA 4.0. The `dr` fields are derived from it, so this attribution applies to them. |
| King James Version, eBible.org "engkjvcpb" (KJV Cambridge Paragraph Bible), verse-per-line file | Only in `check-mass.mjs --semantic`, to confirm mappings; not stored | Public domain in the United States |

Fetching was sequential, about one request every 2.5 seconds, with a generic user agent, cached in `/tmp/mass-cache`.

## Method

1. **Days and readings.** The calendar text is split into days, including the several Masses of Christmas, Vigils, the Chrism Mass, and both forms of the Ascension (Thursday in the provinces of Boston, Hartford, New York, Omaha and Philadelphia; Sunday elsewhere, shown first). Alternatives the calendar marks "or, for the Optional Memorial", "or, in Year A" and similar are not used as the day's readings.
2. **Psalms and titles.** For each Mass the build looks for an archived USCCB page: first the page of that very date, then a page from another year with the same Lectionary number. A page is used only if its readings other than the psalm are exactly those the calendar gives for the date; the psalm is then taken from it. If no page agrees, the Mass keeps the calendar's readings and its psalm is shown as "not found" with the USCCB link.
3. **Mapping to the Douay-Rheims.** Each lectionary verse is mapped to its Vulgate verse through the concordance, then looked up in `data/bible`. The NABRE keeps the Vulgate numbering for Daniel 3, 13 and 14, so those are mapped as they are. Half-verses map to the whole verse and are listed in `partial`. A reading is left unmapped (`dr: null`) when:
   - the book is Tobit, Judith, Esther (lettered chapters) or Sirach, whose Douay text follows a different form of the book;
   - a verse has no single counterpart in the concordance (the Vulgate joins or splits it);
   - the Douay chapter has a different number of verses from the concordance's Vulgate chapter (the Challoner text follows the Clementine Vulgate, which divides some chapters differently: Genesis 5, 2 Kings 13, Psalms 15, 19, 28, 42, 125, 135 and 150, Isaias 45 and 46, Amos 9, John 11, 2 Corinthians 1, 1 Thessalonians 4, 2 Thessalonians 2 and 3 John);
   - the concordance contradicts its own chapter lengths (Jonas 1 and 2);
   - the text check found that the Douay verse division moves the reading's first or last verse (Acts 8:8, Luke 9:43: `BOUNDARY_EXCEPTIONS` in the build);
   - the reference is misprinted and cannot be read with certainty.

## Checks and results (build of 3 December 2026)

- **Reference source against USCCB.** On 70 Masses (67 dates from 29 November 2026 to 10 June 2027: Sundays of Advent, Lent and Easter, Christmas with its four Masses, the Immaculate Conception, Our Lady of Guadalupe, the Day of Prayer for the Unborn, the Epiphany, Easter Sunday, Trinity Sunday, feasts of apostles, memorials, and weekdays of every season) the archived USCCB page of the same date gives exactly the readings the calendar gives: **70 of 70 agree**.
- **Psalm source.** On the 64 dates that have both their own page and another year's page with the same Lectionary number, both give the same psalm: **64 of 64**.
- **Structure** (`node tools/check-mass.mjs`): every range exists verse by verse in `data/bible`; 0 errors.
- **Text against the KJV** (`--semantic --kjv <engkjvcpb_vpl.txt>`): for every mapped reading (1,259), the Douay passage is compared with the KJV text of the same lectionary verses. It must match better than the same passage moved one or two verses, and its first and last verses must not belong to a neighbouring verse. **1,259 of 1,259 pass**: 1,255 by the test alone, 4 after being read side by side (Judges 9:6-15, 1 Machabees 1, Psalm 3:2-7, Daniel 3:68-74, where the KJV's own layout misleads the test; reasons in `REVIEWED`). In every reading, moving the Douay passage by one verse made the match worse, so an off-by-one mapping would have been caught.
- **Text against the lectionary itself** (`--usccb`): the first and last Douay verse of each reading are compared with the beginning and end of the NABRE text on the archived USCCB page (1,225 readings). **1,193 pass** automatically; the other 32 were read side by side and all are correctly mapped. They were flagged because the page prints an alternative reading straight after the first, because the translations differ freely, or because the Vulgate divides a psalm verse half a line differently.

### Coverage

398 days; 1,327 readings (1,196 distinct references). **Mapped: 1,259 (94.9%). Unmapped: 68.** The main Mass of 331 days is mapped in full.

Mapped of total, by lectionary book: Psalms 359/375, Luke 128/129, Matthew 117/118, John 87/89, Mark 77/79, Acts 55/59, Isaiah 54/56, Hebrews 36/36, Genesis 30/31, Romans 28/28, 1 John 23/23, Exodus 23/23, Daniel 20/20, 2 Corinthians 17/19, Ephesians 16/16, 1 Corinthians 13/13, Jeremiah 13/13, Numbers, Colossians and Deuteronomy 10/10 each, Wisdom 9/9, Ezekiel 7/7, 1 Timothy 7/7, 1 Thessalonians 5/9, Jonah 4/5, every other book read in these dates fully mapped; **Sirach 0/14, Tobit 0/6, Judith 0/1, Esther 0/1**. Nine Masses have no psalm reference (no archived page agrees with the calendar for them), and one psalm reference is misprinted on its page (Psalm 85:9-10-11-12, Second Sunday of Advent 2026).

## Known limits

- Psalms and day titles depend on archived USCCB pages. The 2027 pages were archived in November 2026; a later USCCB correction will not be seen until the data is rebuilt.
- Where the Vulgate divides a psalm verse half a line differently from the Hebrew, the first or last Douay verse can include half a line more, or less, than the lectionary reads. The text is still the referenced passage.
- The Vulgate sometimes differs in content from the Hebrew and Greek the NABRE translates (for example Luke 9:56). The Douay text is shown as it is.
- Responsorial psalm refrains are never shown, only the Douay verses.
- The calendar is that of the dioceses of the United States; diocesan proper feasts are not included.
