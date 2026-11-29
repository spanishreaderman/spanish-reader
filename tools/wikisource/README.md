Builds the Wikisource tales on the starter shelf (added in v0.2.8).

- ws.py: slow MediaWiki API client for es.wikisource.org (it rate-limits hard; one request every ~40 s from shared IPs). Rendered pages were saved to /tmp/claude-0/wstools/ht/ and nights/.
- ext.py / nights.py: turn a rendered page into paragraphs ('§ ' = heading). nights.py cuts one story out of the chapter pages of "Las mil y una noches" (Blasco Ibáñez's translation of Mardrus).
- modern.py: modernises 19th-century accents using data/forms.json and the "obsolete spelling of" notes in data/dict.json (vivia → vivía, á → a, fué → fue, direccion → dirección). Words are never changed in any other way.
- run1.py: Perrault (tr. Teodoro Baró, 1883) and Andersen (tr. José Roca y Roca, 1908). run2.py: Aladino and Alí Babá.
- Paths inside the scripts point at the scratch folders used when they were built; adjust before re-running.
