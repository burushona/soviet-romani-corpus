# Corpus of Soviet Romani: static search site

A search interface for the Soviet Romani corpus that runs on GitHub Pages, without a server.
Users can search, see the sentences around a hit, and read whole texts, in Cyrillic or in Latin
transliteration. With `--shuffle` the texts are stored in random sentence order instead, and only
single sentences can be seen.

## What is in this folder

| | |
|---|---|
| `build_corpus.py` | reads the texts and the metadata, analyses every word with the parser, writes the index to `docs/data/` |
| `docs/` | the website (`index.html`, `app.js`, `style.css`), plus the index once it is built |
| `docs/translit.js` | the transliteration scheme (Cyrillic → Latin); edit its tables to change it |

## Settings at the top of `build_corpus.py`

- `FIELDS`: which metadata columns are published and how they are used (filter by checkboxes, by a
  range, by text, shown with each hit, or the full reference shown on hover). Columns that are not
  listed are not published.
- `NORMALISE`: spelling variants in the metadata that should be merged (`худ` → `художественная литература`, …).
- `--shuffle`: store the sentences in random order, and switch off the sentences around a hit and
  reading whole texts (for texts that should not be readable on the site).
- `--russian-threshold`, `--paren-threshold`: how readily sentences and text in parentheses are treated
  as Russian (stage directions, speaker labels in plays). These passages are shown in grey and are left
  out of the search unless the user ticks "include speaker labels and Russian passages".

## What the script does to the texts

- Splits each line into sentences, and sentences into words.
- Turns Latin look-alike letters into Cyrillic in Cyrillic words (`capo` → `саро`).
- Marks speaker labels at the start of a line (`Рябой:`), and Russian passages in parentheses or whole
  Russian sentences. This is a heuristic based on how many words the Romani parser recognises, so it
  makes mistakes in both directions.
- Keeps the sentences in reading order and remembers paragraph breaks, so that whole texts can be read
  (unless you build with `--shuffle`).

## Transliteration

The switch Cyrillic / Latin at the top shows the texts, word forms and lemmas in either script; Russian
passages stay in Cyrillic. Word forms and lemmas can be searched in either script, and the
palatalisation mark ʼ may be left out when searching. The scheme is in `docs/translit.js`; the help
section of the site shows the whole table. No rebuild is needed after changing it.
