# Lector: offline Spanish reader

A personal, LingQ-style Spanish reader that runs as a web app on iPhone (Add to Home Screen) and works offline once opened.

- Import PDF, EPUB, web pages, plain text or pasted text
- Words are coloured by how well you know them (blue = new, yellow 1 to 4 = learning, plain = known)
- Tap a word for an instant English meaning from the bundled offline dictionary; extend the selection to look up phrases
- Known words are remembered by their dictionary form, so *hablo*, *hablé* and *hablando* all count as *hablar*
- Back up and restore your words as a file

Live app: https://spanishreaderman.github.io/spanish-reader/

## Data

`data/` is built by `tools/build_data.py` from [doozan/spanish_data](https://github.com/doozan/spanish_data):
dictionary and word forms from Wiktionary (CC BY-SA), word frequency from hermitdave/FrequencyWords (CC BY-SA 3.0).
PDF reading uses pdf.js (Apache 2.0); EPUB unzipping uses JSZip (MIT).

Online extras (only when you tap them): sentence translation via MyMemory, web page import via r.jina.ai.
