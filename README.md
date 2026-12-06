# Lector: offline Spanish reader

A personal, LingQ-style Spanish reader that runs as a web app on iPhone (Add to Home Screen) and works offline once opened.

- Import PDF, EPUB, Word (.docx), web pages, plain text or pasted text
- Words are coloured: blue = new, yellow = tapped this reading session, plain = known
- Tap a word for an instant English meaning from the bundled offline dictionary; extend the selection to look up phrases
- Known words are remembered by their dictionary form, so *hablo*, *hablé* and *hablando* all count as *hablar*
- Chapters, bookmarks, a page slider and search inside each book; Lector remembers where you stopped and syncs your place between devices
- Back up and restore your words, books, reading positions and bookmarks as a file (add from a backup, or roll back to one)

Live app: https://spanishreaderman.github.io/spanish-reader/

## Data

`data/` is built by `tools/build_data.py` from [doozan/spanish_data](https://github.com/doozan/spanish_data):
dictionary and word forms from Wiktionary (CC BY-SA), word frequency from hermitdave/FrequencyWords (CC BY-SA 3.0).
PDF reading uses pdf.js (Apache 2.0); EPUB unzipping uses JSZip (MIT).

Online extras (only when you tap them): sentence translation via MyMemory, web page import via r.jina.ai.

## Releases

Each release raises `VERSION` in both `app.js` and `sw.js` (0.2.0, 0.2.1, 0.2.2, …). The number shows at the bottom of the library, so you can check which version a device is running.
