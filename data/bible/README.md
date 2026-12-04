# The Bible: data files

The whole Catholic Bible, Douay-Rheims (Challoner revision): 73 books, 1,334 chapters, 35,804 verses. Every word was copied by `tools/build-bible.mjs` out of the source file. Nothing was typed, generated or corrected by hand.

## Source and public-domain status

- Project Gutenberg ebook 1581, *The Holy Bible, Douay-Rheims Version, Challoner Revision* (release December 1998, updated 23 September 2023): https://www.gutenberg.org/ebooks/1581 (mirror: https://gutenberg.pglaf.org/1/5/8/1581/1581-0.txt).
- The translation (Douay 1609-1610, Rheims 1582) and Bishop Challoner's revision (1749-1752) are centuries out of copyright, and Project Gutenberg publishes this ebook as a public-domain work in the United States. The data files contain only the biblical text. The Project Gutenberg licence, header and boilerplate are not copied.

## Files

`index.json` lists the books in canonical Douay-Rheims order:

```json
{ "translation": "Douay-Rheims Bible (Challoner revision)", "source": "Project Gutenberg ebook 1581",
  "books": [ { "id": "1-kings", "name": "1 Kings", "short": "1 Kgs", "testament": "old", "group": "Historical", "chapters": 31, "modern": "1 Samuel" } ] }
```

`modern` is the name most modern Bibles use when it is different (for example Sirach, Revelation, Nehemiah). Otherwise it is `null`.

`<id>.json` holds one book:

```json
{ "id": "psalms", "name": "Psalms", "prologue": null,
  "chapters": [ { "n": 118, "title": "Alleluia.", "headings": { "1": "ALEPH.", "9": "BETH." }, "verses": ["Blessed are the undefiled...", "..."] } ] }
```

- `verses[i]` is verse i+1: plain text, with no verse numbers and no notes.
- `title` is the unnumbered title line printed before verse 1, exactly as printed (for example "A gradual canticle."). Otherwise it is `null`. 33 psalms have one, and so does Baruch 6 ("A copy of the epistle that Jeremias sent..."). Most psalm titles are numbered as verse 1 in the Douay, so they are in `verses[0]`, not in `title`.
- `headings` is optional. It maps a verse number to a heading printed before that verse:
  - the 22 Hebrew letters of Psalm 118 (ALEPH. to TAU.);
  - "Psalm 10 according to the Hebrews." before Psalm 9:22;
  - "THE PARABLES OF SOLOMON" before Proverbs 10:1;
  - "THE PRAYER OF JEREMIAS THE PROPHET" before Lamentations 5:1.
- `prologue` is unnumbered text printed before chapter 1. Two books have one: Ecclesiasticus (the grandson's prologue) and Lamentations (the preface "And it came to pass, after Israel was carried into captivity..."). Otherwise it is `null`.
- Numbering is the Vulgate and Douay numbering as printed, including the Psalms. Daniel 3:24-90, Daniel 13-14 and Esther 10:4-16:24 are in place.
- Two psalms start after verse 1, because the Douay continues the count of the psalm before:
  - Psalm 115 begins at verse 10, so verses 1-9 are `""`;
  - Psalm 147 begins at verse 12, so verses 1-11 are `""`.

  A reader should skip empty verses. No other verse is empty.

## What is left out

- Challoner's chapter summaries, notes and book introductions.
- The Latin first words printed over each psalm.
- Seven bracketed cross-references inside psalm titles, for example "[1 Kings 21.]" in Psalm 33:1. They are editorial and were removed.
- The appendices of the ebook: the Prayer of Manasses, 3 and 4 Esdras, the 1609/1582 sample texts and the glossary. None of these is in the 73-book canon.

## Layout decisions

These are made in `tools/build-bible.mjs`, and the build stops if the source no longer matches them.

| Place | In ebook 1581 | In the data |
|---|---|---|
| Psalm 9 | The second half is labelled 9a:1 to 9a:18 | Verses 22-39, the Douay count, as in ebook 8300 and drbo.org |
| Psalm 113 | The count restarts at 1 after verse 8 | Verses 9-26, as in ebook 8300 and drbo.org |
| Proverbs 12 | "12:12." is printed twice | The first paragraph is the second sentence of verse 11, as in the Vulgate, ebook 8300 and drbo.org, so it is joined to verse 11 |
| Job 31:40 | "The words of Job are ended." is on its own line under the verse | Kept at the end of verse 40 (Vulgate: "Finita sunt verba Job") |
| 2 Esdras 7:69 | A bracketed comment, "(Hitherto is related what was written in the record...)" | Dropped as a note. It is not in the Vulgate verse |

## Rebuild and check

```sh
node tools/build-bible.mjs /path/to/dr-1581.txt
node tools/check-bible.mjs /path/to/dr-1581.txt /path/to/pg8300.txt /tmp/bible-crosscheck-8300.txt
```

The check confirms these things:

- the 73 books and the standard chapter counts;
- the verse totals, plus flags for empty, overlong or suspicious verses;
- every string in the data appears verbatim, and in order, in ebook 1581;
- a separately written parser gives the same verses from ebook 1581;
- every verse matches Project Gutenberg ebook 8300, a second transcription of the same Bible, with the differences listed in the report file;
- every Douay-Rheims quotation in `courses/scripture-study.json` and every passage in `data/verses.json` can be rebuilt from these files.

## Known typos in the source (left as printed)

ebook 8300 and drbo.org both print these words differently:

- Exodus 28:17 "stones . In" (a stray space before the full stop)
- Leviticus 6:7 "bath" (hath)
- Jeremias 44:30 "Efree" (Ephree)
- Romans 9:29 "Sabbaoth" (Sabaoth)

The next seven are in ebook 8300 as well, but drbo.org has the usual spelling:

- Genesis 35:3 "accompained"
- Leviticus 11:19 "charadroin"
- Psalm 3:2 "multipied"
- Wisdom 7:25 "emmanation"
- Wisdom 17:3 "forgetfullness"
- Ecclesiasticus 42:11 "anytime"
- Acts 25:7 "grievious"

In three places ebook 1581 follows a different Challoner printing from ebook 8300 and drbo.org: Exodus 18:10-11, Exodus 31:16-17 and Daniel 3:53. The text is copied as ebook 1581 prints it.
