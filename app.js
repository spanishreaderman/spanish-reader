/* Lector: offline Spanish reader. Plain JS, no build step. */
(() => {
'use strict';
const VERSION = '0.2.22'; // raise with every release (0.2.0, 0.2.1, 0.2.2 ...), together with VERSION in sw.js
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const KNOWN = 5, IGNORED = 9; // 0 = never marked, 1 = looked up / marked not known (old levels 2 to 4 read as 1)
const isKnown = s => s === KNOWN || s === IGNORED;
const WORD_RE = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;

/* ---------------- storage (IndexedDB, with in-memory fallback) ---------------- */
const Store = {
  db: null, mem: {texts: new Map(), words: new Map(), phrases: new Map(), meta: new Map()},
  async open() {
    try {
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open('lector', 1);
        r.onupgradeneeded = () => { for (const s of ['texts','words','phrases','meta']) r.result.createObjectStore(s, {keyPath: 'k'}); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
    } catch (e) { this.db = null; console.warn('IndexedDB unavailable', e); }
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode); const os = t.objectStore(store);
      const out = fn(os); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error);
    });
  },
  async all(store) { if (!this.db) return [...this.mem[store].values()]; return this.tx(store, 'readonly', os => os.getAll()); },
  async get(store, k) { if (!this.db) return this.mem[store].get(k); return this.tx(store, 'readonly', os => os.get(k)); },
  async put(store, v) { if (!this.db) { this.mem[store].set(v.k, v); return; } return this.tx(store, 'readwrite', os => { os.put(v); }); },
  async putMany(store, vs) { if (!this.db) { vs.forEach(v => this.mem[store].set(v.k, v)); return; } return this.tx(store, 'readwrite', os => { vs.forEach(v => os.put(v)); }); },
  async del(store, k) { if (!this.db) { this.mem[store].delete(k); return; } return this.tx(store, 'readwrite', os => { os.delete(k); }); },
  async clear(store) { if (!this.db) { this.mem[store].clear(); return; } return this.tx(store, 'readwrite', os => { os.clear(); }); }
};

/* ---------------- state ---------------- */
const S = {
  words: new Map(),    // lemma -> {k, s, t, d}
  phrases: new Map(),  // phrase -> {k, s, t, d}
  lemmaPick: new Map(),// surface form -> chosen lemma
  pickD: new Map(),    // surface form -> when it was chosen (for sync)
  progress: new Map(), // book fingerprint -> {k, p: paragraph, d, m: bookmarks, f: finished}
  lib: new Map(),      // synced library list: 'shelf:<id>' or 'web:<url>' -> {k, ti: title, d}; other devices download these themselves
  hard: new Map(),     // lemma -> {k, on, d, b: book fingerprint, ti: book title, p: paragraph} (hard words to revisit, pink)
  settings: {fs: 21, quick: false},
  texts: [],           // metadata list
  cur: null,           // open text
  pageIdx: 0, tokens: [], sel: null,
  session: new Map()   // words tapped since the app was opened -> status before the tap (shown yellow)
};

/* ---------------- dictionary ---------------- */
const Dict = {ready: false, dict: null, forms: new Map(), rank: new Map()};
async function loadDict() {
  const st = $('#dictStatus');
  st.innerHTML = 'Loading the offline dictionary… <div class="progressbar"><i id="dp"></i></div>';
  const bar = () => $('#dp');
  try {
    const [d, f, r] = await Promise.all(['data/dict.json', 'data/forms.json', 'data/freq.json'].map(u => fetch(u).then(x => { if (!x.ok) throw new Error(u + ' ' + x.status); return x.json(); })));
    if (bar()) bar().style.width = '30%';
    Dict.dict = d; r.forEach((w, i) => { if (!Dict.rank.has(w)) Dict.rank.set(w, i); }); Dict.freqList = [...Dict.rank.keys()].filter(w => /^\p{Ll}+$/u.test(w));
    const entries = Object.entries(f); const N = entries.length;
    for (let i = 0; i < N; i++) {
      const [lemma, enc] = entries[i];
      for (const e of enc.split('|')) {
        const m = /^(\d+)(.*)$/.exec(e);
        const form = m ? lemma.slice(0, +m[1]) + m[2] : lemma + e;
        const prev = Dict.forms.get(form);
        if (prev === undefined) Dict.forms.set(form, lemma);
        else if (typeof prev === 'string') { if (prev !== lemma) Dict.forms.set(form, [prev, lemma]); }
        else if (!prev.includes(lemma)) prev.push(lemma);
      }
      if (i % 8000 === 0) { if (bar()) bar().style.width = (30 + 70 * i / N) + '%'; await new Promise(r => setTimeout(r, 0)); }
    }
    Dict.ready = true; st.textContent = '';
    await fixEarlyMarks();
    if (S.cur) renderPage();
  } catch (e) {
    Dict.failed = true; if (S.cur) updateDoneBtn();
    st.innerHTML = '<span class="err">The dictionary could not load (' + esc(e.message) + '). Word colours still work; translations need the dictionary. Close and reopen the app to try again.</span>';
  }
}
// older versions could save a spelling (tiene) instead of its dictionary word (tener) if a page was finished
// before the dictionary had loaded: move those marks onto the dictionary word, once
async function fixEarlyMarks() {
  if (S.fixedEarly) return; S.fixedEarly = true;
  const done = await Store.get('meta', 'fix1'); if (done) return;
  const now = Date.now(); const put = []; const picked = new Set(S.lemmaPick.values());
  for (const r of [...S.words.values()]) {
    if (!r.s || picked.has(r.k)) continue;
    const own = Dict.dict[r.k]; if (own && !isOnlyFormOf(own)) continue; // a real dictionary word
    const k = keyFor(r.k); if (k === r.k || !Dict.dict[k]) continue;
    const lem = S.words.get(k);
    if (!lem || !lem.s || (lem.d || 0) < (r.d || 0)) { const v = {k, s: r.s, t: (lem && lem.t) || r.t || '', d: now}; S.words.set(k, v); put.push(v); }
    const z = {k: r.k, s: 0, t: '', d: now}; S.words.set(r.k, z); put.push(z);
  }
  if (put.length) { await Store.putMany('words', put); Sync.soon(); }
  await Store.put('meta', {k: 'fix1', v: put.length});
}
const rankOf = w => Dict.rank.has(w) ? Dict.rank.get(w) : 1e9;
const FORM_OF = /\b(plural|feminine|masculine|singular|form|inflection|participle|gerund|diminutive|augmentative|superlative|spelling)\b[^"]* of "?[^"]+"?$/i;
function isOnlyFormOf(entry) { return entry.every(p => p.slice(1).every(g => FORM_OF.test(g))); }
const stripAcc = s => s.replace(/[áéíóú]/g, c => 'aeiou'['áéíóú'.indexOf(c)]);
const isVerb = l => /(ar|er|ir|ír)(se)?$/.test(l);
// very common spellings where the frequency order picks the wrong word
const PREFER = {'le': 'le', 'sé': 'saber', 've': 'ver', 'tu': 'tu', 'una': 'uno', 'río': 'río', 'siéntate': 'sentar', 'siéntese': 'sentar', 'siéntense': 'sentar', 'sentaos': 'sentar'};
function lemmasOf(w) {
  const out = [];
  const own = Dict.dict && Dict.dict[w];
  const fl = Dict.forms.get(w); let from = fl ? (typeof fl === 'string' ? [fl] : fl) : [];
  const ownReal = own && !isOnlyFormOf(own);
  if (ownReal) { out.push(w); from = from.filter(isVerb); } // madre is its own word, not a form of padre; él is not a form of ella
  for (const l of from) if (!out.includes(l)) out.push(l);
  out.sort((a, b) => rankOf(a) - rankOf(b));
  if (!out.length && own) out.push(w);
  return out;
}
function candidates(raw) {
  const w = raw.toLowerCase().normalize('NFC').replace(/’/g, "'");
  if (!Dict.ready) return [w];
  let c = lemmasOf(w);
  if (PREFER[w]) c = [PREFER[w], ...c.filter(x => x !== PREFER[w])];
  if (!c.length) { // clitic pronouns attached to verbs: dámelo, decirte, comiéndoselo
    let base = w;
    for (let i = 0; i < 3 && !c.length; i++) {
      const m = /^(.{2,}?)(nos|los|las|les|me|te|se|os|lo|la|le)$/.exec(base);
      if (!m) break; base = m[1];
      for (const b of [base, stripAcc(base)]) { c = lemmasOf(b).filter(isVerb); if (c.length) break; }
    }
  }
  return c.length ? c : [w];
}
const keyCache = new Map();
function keyFor(raw) {
  const low = raw.toLowerCase().normalize('NFC');
  if (S.lemmaPick.has(low)) return S.lemmaPick.get(low);
  let k = keyCache.get(low);
  if (k === undefined) { k = candidates(low)[0]; if (Dict.ready) keyCache.set(low, k); }
  return k;
}
const statusOf = k => { const r = S.words.get(k); return r ? r.s : 0; };
function defsFor(k) { return (Dict.dict && Dict.dict[k]) || null; }
function shortGloss(k) {
  const d = defsFor(k); if (!d) return '';
  return d[0][1].split(/;|, (?=to )/)[0].replace(/\s*\(.*?\)\s*/g, ' ').trim();
}

/* ---------------- word & phrase records ---------------- */
async function setStatus(k, s, isPhrase) {
  const map = isPhrase ? S.phrases : S.words; const store = isPhrase ? 'phrases' : 'words';
  // status 0 is kept as a dated record so a reset also reaches your other devices
  const r = map.get(k) || {k, t: ''};
  // sync only adds: a known word (or saved phrase) is un-known everywhere only when you tap it yourself, which is marked x
  const kept = isPhrase ? v => v > 0 : isKnown;
  if (kept(s)) delete r.x; else if (r.s != null && kept(r.s)) r.x = 1;
  r.s = s; r.d = Date.now(); map.set(k, r); await Store.put(store, r); Sync.soon();
}
async function saveHard() { await Store.put('meta', {k: 'hard', v: [...S.hard.values()]}); Sync.soon(); }
async function setHard(k, on, i) { // i = token index in the open book, remembered so the hard list can link back
  const h = {k, on: on ? 1 : 0, d: Date.now()};
  const old = S.hard.get(k);
  if (on && S.cur && i != null && S.tokens[i]) { h.b = S.cur.fp; h.ti = S.cur.title; h.p = S.tokens[i].p; }
  else if (old) { h.b = old.b; h.ti = old.ti; h.p = old.p; }
  S.hard.set(k, h);
  if (on && isKnown(statusOf(k))) { S.session.delete(k); await setStatus(k, 1); } // hard = not known yet
  else if (on && statusOf(k) === 0) await setStatus(k, 1);
  await saveHard();
}
async function setNote(k, t, isPhrase) {
  const map = isPhrase ? S.phrases : S.words; const store = isPhrase ? 'phrases' : 'words';
  const r = map.get(k) || {k, s: isPhrase ? 1 : 0}; r.t = t; r.d = Date.now(); map.set(k, r); await Store.put(store, r); Sync.soon();
}

/* ---------------- text model ---------------- */
// paragraphs are strings; '§ ' marks a heading; '\n' inside a paragraph is a line break (poems, letters)
const LIG = {'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st'};
const cleanText = s => String(s).normalize('NFC').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[\uFB00-\uFB06]/g, c => LIG[c] || c).replace(/[\u00A0\u2009\u202F]/g, ' ');
const nWords = p => (p.match(/\S+/g) || []).length;
function splitLong(paras, map = []) { // tidy whitespace and keep paragraphs manageable for paging; map[old index] = new index
  const out = [];
  for (let [i, p] of paras.entries()) {
    map[i] = out.length;
    p = cleanText(p).replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim(); if (!p || p === '§') continue;
    if (nWords(p) <= 220) { out.push(p); continue; }
    const sents = p.match(/[^.!?…]+[.!?…»”"]*\s*/g) || [p]; let buf = '';
    for (const s of sents) { if (nWords(buf + s) > 180 && buf) { out.push(buf.trim()); buf = ''; } buf += s; }
    if (buf.trim()) out.push(buf.trim());
  }
  return out;
}
function paginate(paras, target = 260) { // a new chapter heading starts a new page
  const pages = []; let cur = [], n = 0;
  paras.forEach((p, i) => {
    const c = nWords(p);
    if (cur.length && (n + c > target || (p.startsWith('§ ') && n >= 40 && !paras[i - 1].startsWith('§ ')))) { pages.push(cur); cur = []; n = 0; }
    cur.push(i); n += c;
  });
  if (cur.length) pages.push(cur);
  return pages.map(a => [a[0], a[a.length - 1] + 1]);
}
const pageOfPara = (t, pi) => { const i = t.pages.findIndex(([a, b]) => pi >= a && pi < b); return i < 0 ? 0 : i; };
function fingerprint(title, paras) { // same book imported on two devices gets the same id, so progress can sync
  let h = 2166136261; const s = title + '|' + paras.length + '|' + paras.slice(0, 40).join(' ').slice(0, 4000);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 'b' + (h >>> 0).toString(36) + paras.length.toString(36);
}
function chaptersFrom(paras) { return paras.map((p, i) => p.startsWith('§ ') ? {title: p.slice(2).replace(/\n/g, ' ').slice(0, 120), p: i} : null).filter(Boolean); }
function upgradeText(t) { // books saved by older versions: clean text, chapter pages, chapter list
  if (t.pv === 2) return false;
  const oldStart = t.pages && t.pages[t.page || 0] ? t.pages[t.page || 0][0] : 0;
  t.paras = t.paras.map(p => cleanText(p) || ' ');
  if (t.para == null) t.para = oldStart;
  t.pages = paginate(t.paras, t.k === 'sample' ? 400 : 260);
  if (!t.chapters) t.chapters = chaptersFrom(t.paras);
  t.marks = t.marks || []; t.fp = t.fp || fingerprint(t.title, t.paras); t.pv = 2;
  t.page = pageOfPara(t, t.para || 0);
  return true;
}
async function addText(title, paras, source, chapters, extra) {
  title = cleanText(title || 'Untitled').replace(/\s+/g, ' ').trim() || 'Untitled';
  const map = []; paras = splitLong(paras, map);
  if (chapters) chapters = chapters.map(c => ({title: cleanText(c.title).trim(), p: map[c.p] != null ? map[c.p] : paras.length}));
  if (!paras.join('').match(WORD_RE)) throw new Error('No readable text was found. If this is a scanned PDF (photos of pages), it has no text layer to read yet.');
  const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const quiet = extra && extra.noOpen; if (extra) delete extra.noOpen;
  const chs = (chapters && chapters.length ? chapters : chaptersFrom(paras)).filter(c => c.p < paras.length);
  const t = {k: id, title: title.slice(0, 140), source: source || '', added: Date.now(), paras, pages: paginate(paras), page: 0, para: 0, chapters: chs, marks: [], pv: 2};
  t.fp = fingerprint(t.title, paras);
  if (extra) Object.assign(t, extra);
  const pr = S.progress.get(t.fp); if (pr) applyProgress(t, pr); // already reading this book on another device
  const lk = libKey(t); const le = lk && S.lib.get(lk); if (le && CATS.includes(le.c)) t.cat = le.c; // category chosen on another device
  await Store.put('texts', t);
  if (lk && libHidden.delete(lk)) await saveHidden();
  if (lk && !S.lib.has(lk)) { S.lib.set(lk, {k: lk, ti: t.title, d: Date.now()}); await saveLib(); }
  await refreshLibrary();
  if (!quiet) openText(id);
}
/* ---------------- synced library: starter-shelf books and web pages appear on all your devices ---------------- */
// Only the list travels through sync; each device downloads the text itself. The list only grows:
// deleting a book removes it from this device only (and stops it coming back here).
const libKey = t => t.shelf ? 'shelf:' + t.shelf : /^https?:\/\//i.test(t.source || '') ? 'web:' + t.source : null;
let libHidden = new Set(), libFailed = new Map(), libBusy = false;
async function saveLib() { await Store.put('meta', {k: 'lib', v: [...S.lib.values()]}); Sync.soon(); }
async function saveHidden() { await Store.put('meta', {k: 'libHidden', v: [...libHidden]}); }
async function backfillLib() { // books added before this version join the list
  let n = 0; for (const t of S.texts) { const k = libKey(t); if (k && !S.lib.has(k)) { S.lib.set(k, {k, ti: t.title, d: t.added || Date.now()}); n++; } }
  if (n) await saveLib();
}
/* ---------------- library categories: Books, Articles, Other ---------------- */
// Worked out from how something was added (web page = article, EPUB or starter-shelf story = book, long PDF/text = book,
// anything else = other). You can move an item yourself; that choice is saved on the item (t.cat) and, for
// starter-shelf stories and web pages, travels with the synced library list (c, cd) so other devices sort it the same.
const CATS = ['books', 'articles', 'other'];
const CAT_NAME = {all: 'All', books: 'Books', articles: 'Articles', other: 'Other'};
const BOOK_WORDS = 15000; // a PDF or text this long is treated as a book
const autoCatMemo = new Map();
function autoCat(t) {
  if (t.shelf || t.source === 'EPUB') return 'books';
  if (/^https?:\/\//i.test(t.source || '')) return 'articles';
  let n = autoCatMemo.get(t.k);
  if (n == null) { n = 0; for (const p of t.paras || []) { n += nWords(p); if (n >= BOOK_WORDS) break; } autoCatMemo.set(t.k, n); }
  return n >= BOOK_WORDS ? 'books' : 'other';
}
const catOf = t => CATS.includes(t.cat) ? t.cat : autoCat(t);
let libCat = 'all';
try { const c = localStorage.getItem('libCat'); if (c === 'all' || CATS.includes(c)) libCat = c; } catch (e) {}
function catModal(id) {
  const t = S.texts.find(x => x.k === id); if (!t) return;
  const cur = catOf(t), auto = autoCat(t);
  modal(`<div class="sh-head"><div class="sh-word">Move to…</div><button data-close aria-label="Close">✕</button></div><p class="note">${esc(t.title)}</p><div class="catPick">${CATS.map(c => `<button data-setcat="${c}" data-id="${esc(t.k)}" class="${c === cur ? 'primary' : ''}" aria-pressed="${c === cur}">${CAT_NAME[c]}${c === auto ? ' <small>(automatic)</small>' : ''}</button>`).join('')}</div>`);
}
async function setCat(id, c) {
  const t = await Store.get('texts', id); if (!t || !CATS.includes(c)) return;
  if (c === autoCat(t)) delete t.cat; else t.cat = c; // picking the automatic one goes back to automatic sorting
  await Store.put('texts', t);
  const lk = libKey(t); const e = lk && S.lib.get(lk);
  if (e) { e.c = t.cat || ''; e.cd = Date.now(); await saveLib(); }
  closeModal(); await refreshLibrary(); toast(`Moved to ${CAT_NAME[c]}`);
}
function libMissing() { const have = new Set(S.texts.map(libKey).filter(Boolean)); return [...S.lib.values()].filter(e => !have.has(e.k) && !libHidden.has(e.k)); }
async function fetchLibrary() {
  if (libBusy) return; const miss = libMissing(); if (!miss.length) { renderLibNote(); return; }
  if (navigator.onLine === false) { renderLibNote(); return; }
  libBusy = true; let added = 0;
  for (const e of miss) {
    if ((libFailed.get(e.k) || 0) > Date.now() - 10 * 60000) continue; // a failed download waits 10 minutes before trying again
    try {
      if (e.k.startsWith('shelf:')) {
        const id = e.k.slice(6); const r = await fetch('shelf/' + id + '.json'); if (!r.ok) throw new Error(r.status);
        const d = await r.json(); const x = (SHELF || []).find(y => y.id === id) || {};
        await addText(d.title, d.paras, 'Starter shelf' + (x.level ? ' · ' + x.level : ''), null, {shelf: id, author: x.author || d.author, src: d.src, noOpen: true});
      } else await importWeb(e.k.slice(4), true);
      libFailed.delete(e.k); added++;
    } catch (err) { libFailed.set(e.k, Date.now()); }
  }
  libBusy = false; renderLibNote();
  if (added) toast(`${added} book${added > 1 ? 's' : ''} from your other devices added to your library`);
}
function renderLibNote() {
  const el = $('#libSyncNote'); if (!el) return; const miss = libMissing();
  if (!miss.length) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `${miss.length} book${miss.length > 1 ? 's' : ''} from your other devices ${navigator.onLine === false ? 'will download when you are back online' : 'could not be downloaded yet'}: ${miss.slice(0, 3).map(e => esc(e.ti || e.k)).join(', ')}${miss.length > 3 ? '…' : ''}. <button class="linkbtn" id="libRetry">Try again</button>`;
}

/* ---------------- importers ---------------- */
const JUNK_TITLE = /microsoft word|\.(docx?|odt|rtf|pages|indd|pdf|txt)\b|^untitled|^sin título|^document\d*$|^\s*$/i;
async function importPDF(file) {
  if (!window.pdfjsLib) throw new Error('PDF reader did not load.');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const pdf = await pdfjsLib.getDocument({data: await file.arrayBuffer()}).promise;
  const endSent = /[.!?…:»”"]$/;
  // 1. read every page into lines
  const pagesLines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    progress('Reading page ' + p + ' of ' + pdf.numPages);
    const page = await pdf.getPage(p); const tc = await page.getTextContent();
    const lines = []; let cur = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 10, x = it.transform[4];
      if (!cur || Math.abs(y - cur.y) > h * 0.6) { if (cur) lines.push(cur); cur = {t: '', y, h, x}; }
      cur.t += it.str; if (it.hasEOL) cur.t += ' ';
    }
    if (cur) lines.push(cur);
    pagesLines.push(lines.map(l => ({...l, t: cleanText(l.t).replace(/\s+/g, ' ').trim()})).filter(l => l.t && !/^[-–—\s]*\d{1,4}[-–—\s]*$/.test(l.t)));
  }
  // 2. running headers and footers: the same line at the top or bottom of many pages
  const norm = t => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const edge = new Map();
  for (const ls of pagesLines) for (const k of new Set([ls[0], ls[1], ls[ls.length - 1], ls[ls.length - 2]].filter(Boolean).map(l => norm(l.t)))) edge.set(k, (edge.get(k) || 0) + 1);
  const minRep = Math.max(3, Math.round(pdf.numPages * 0.3));
  const isRunning = (l, i, n) => (i < 2 || i >= n - 2) && l.t.length < 90 && (edge.get(norm(l.t)) || 0) >= minRep;
  // 3. join lines into paragraphs
  const paras = []; let para = ''; const headAt = new Map();
  pagesLines.forEach((all, pi) => {
    const clean = all.filter((l, i) => !isRunning(l, i, all.length));
    const gaps = []; for (let i = 1; i < clean.length; i++) gaps.push(Math.abs(clean[i - 1].y - clean[i].y));
    const med = gaps.length ? gaps.slice().sort((a, b) => a - b)[gaps.length >> 1] : 12;
    const lens = clean.map(l => l.t.length).sort((a, b) => a - b); const medLen = lens.length ? lens[lens.length >> 1] : 60;
    const minX = Math.min(...clean.map(l => l.x));
    const hs = clean.map(l => l.h).sort((a, b) => a - b); const medH = hs.length ? hs[hs.length >> 1] : 10;
    clean.forEach((l, i) => {
      const gap = i ? Math.abs(clean[i - 1].y - l.y) : 0;
      const prev = i ? clean[i - 1] : null;
      const heading = l.t.length < 80 && !endSent.test(l.t) && /\p{L}/u.test(l.t) && (l.h > medH * 1.25 || /^(cap[ií]tulo|parte|libro|pr[oó]logo|ep[ií]logo|introducci[oó]n)\b/i.test(l.t));
      if (heading) { if (para) paras.push(para); para = ''; paras.push('§ ' + l.t); if (!headAt.has(pi)) headAt.set(pi, paras.length - 1); return; }
      const brk = i && (gap > med * 1.45 || (prev.t.length < medLen * 0.7 && endSent.test(prev.t)) || (l.x - minX > Math.max(6, l.h * 0.7) && endSent.test(prev.t)) || (/^[—–]/.test(l.t) && endSent.test(prev.t)));
      if (brk && para) { paras.push(para); para = ''; }
      if (/[-‐]$/.test(para) && /^[a-záéíóúñü]/.test(l.t)) para = para.slice(0, -1) + l.t;
      else para = para ? para + ' ' + l.t : l.t;
    });
    if (para && endSent.test(para)) { paras.push(para); para = ''; }
  });
  if (para) paras.push(para);
  let title = file.name.replace(/\.pdf$/i, '').replace(/_+/g, ' ');
  try { const md = await pdf.getMetadata(); const mt = md.info && md.info.Title && md.info.Title.trim(); if (mt && mt.length > 2 && !JUNK_TITLE.test(mt)) title = mt; } catch (e) {}
  // 4. chapters: use the PDF's own bookmarks (outline) when it has them, otherwise its headings
  let chapters = null;
  try {
    const out = await pdf.getOutline();
    if (out && out.length) {
      chapters = [];
      for (const o of out.slice(0, 300)) {
        let dest = o.dest; if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (!dest || !dest[0]) continue;
        const pg = await pdf.getPageIndex(dest[0]);
        const want = norm(cleanText(o.title || '')).slice(0, 30);
        let pi = want ? paras.findIndex(p => p.startsWith('§ ') && norm(p.slice(2)).startsWith(want)) : -1;
        if (pi < 0 && headAt.has(pg)) pi = headAt.get(pg);
        if (pi >= 0) chapters.push({title: cleanText(o.title || '').trim().slice(0, 120) || 'Chapter', p: pi});
      }
      chapters = chapters.length ? dedupeChapters(chapters, paras.length) : null;
    }
  } catch (e) { chapters = null; }
  return addText(title, paras, 'PDF', chapters);
}
// turn a block of HTML into paragraphs: keeps text that sits next to paragraphs, and keeps line breaks
const BLOCK_TAGS = new Set(['p','div','section','article','main','blockquote','li','ul','ol','dd','dt','dl','pre','td','th','tr','table','tbody','thead','h1','h2','h3','h4','h5','h6','header','footer','aside','figure','figcaption','body','center','hr','address','details','summary']);
const SKIP_TAGS = new Set(['script','style','noscript','nav','svg','math','iframe','object','button','select','input','textarea','form','template','head','rt','rp']);
function domParas(root, out = []) {
  let buf = '';
  const flush = () => {
    for (const part of buf.split(/\n[^\S\n]*\n/)) { const t = part.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim(); if (t && /\p{L}/u.test(t)) out.push(t); }
    buf = '';
  };
  const walk = n => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { buf += c.nodeValue.replace(/\s+/g, ' '); continue; }
      if (c.nodeType !== 1) continue;
      const tag = (c.localName || '').toLowerCase();
      if (tag === 'br') { buf += '\n'; continue; }
      if (SKIP_TAGS.has(tag)) continue;
      if (tag === 'sup' && /^\s*[\[(]?[\d*†]+[\])]?\s*$/.test(c.textContent)) continue; // footnote numbers
      if (/^h[1-6]$/.test(tag)) { flush(); const t = c.textContent.replace(/\s+/g, ' ').trim(); if (t && /\p{L}/u.test(t)) out.push('§ ' + t); continue; }
      if (BLOCK_TAGS.has(tag)) { flush(); walk(c); flush(); } else walk(c);
    }
  };
  walk(root); flush(); return out;
}
function dedupeChapters(chs, n) { const out = []; const seen = new Set(); for (const c of chs.sort((a, b) => a.p - b.p)) { const k = c.p + '|' + c.title; if (!seen.has(k) && c.p < n && c.title) { seen.add(k); out.push(c); } } return out; }
async function importEPUB(file) {
  if (!window.JSZip) throw new Error('EPUB reader did not load.');
  const zip = await JSZip.loadAsync(file);
  const read = p => { const f = zip.file(p) || zip.file(decodeURIComponent(p)); return f ? f.async('text') : Promise.resolve(null); };
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const contTxt = await read('META-INF/container.xml'); if (!contTxt) throw new Error('This EPUB file looks damaged (it has no container.xml).');
  const opfPath = xml(contTxt).querySelector('rootfile').getAttribute('full-path');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = xml(await read(opfPath));
  const man = {}, props = {}, types = {};
  opf.querySelectorAll('manifest > item').forEach(i => { const id = i.getAttribute('id'); man[id] = i.getAttribute('href'); props[id] = i.getAttribute('properties') || ''; types[id] = i.getAttribute('media-type') || ''; });
  const titleEl = opf.getElementsByTagNameNS('*', 'title')[0];
  const title = (titleEl && titleEl.textContent.trim()) || file.name.replace(/\.epub$/i, '');
  const spineIds = [...opf.querySelectorAll('spine > itemref')].map(i => i.getAttribute('idref')).filter(id => man[id]);
  // table of contents (EPUB 3 nav, or EPUB 2 NCX)
  const toc = [];
  try {
    const navId = Object.keys(props).find(id => /\bnav\b/.test(props[id]));
    const sp = opf.querySelector('spine'); const ncxId = (sp && sp.getAttribute('toc')) || Object.keys(types).find(id => /ncx/.test(types[id]));
    if (navId) {
      const navPath = resolvePath(base, man[navId]); const navBase = navPath.slice(0, navPath.lastIndexOf('/') + 1);
      const nd = new DOMParser().parseFromString(await read(navPath), 'text/html');
      const navs = [...nd.getElementsByTagName('nav')]; const tocNav = navs.find(n => /toc/.test(n.getAttribute('epub:type') || '')) || navs[0];
      if (tocNav) for (const a of tocNav.getElementsByTagName('a')) { const h = a.getAttribute('href'); if (h) toc.push({title: a.textContent.replace(/\s+/g, ' ').trim(), file: resolvePath(navBase, h.split('#')[0]), anchor: h.split('#')[1] || ''}); }
    }
    if (!toc.length && ncxId && man[ncxId]) {
      const ncxPath = resolvePath(base, man[ncxId]); const ncxBase = ncxPath.slice(0, ncxPath.lastIndexOf('/') + 1);
      const nd = xml(await read(ncxPath));
      for (const np of nd.getElementsByTagName('navPoint')) {
        const lab = np.getElementsByTagName('text')[0]; const c = np.getElementsByTagName('content')[0]; const h = c && c.getAttribute('src');
        if (h) toc.push({title: lab ? lab.textContent.replace(/\s+/g, ' ').trim() : '', file: resolvePath(ncxBase, h.split('#')[0]), anchor: h.split('#')[1] || ''});
      }
    }
  } catch (e) { console.warn('EPUB contents not read', e); }
  const paras = []; const chapters = [];
  for (let i = 0; i < spineIds.length; i++) {
    progress('Reading chapter ' + (i + 1) + ' of ' + spineIds.length);
    if (/\bnav\b/.test(props[spineIds[i]])) continue;
    const href = resolvePath(base, man[spineIds[i]].split('#')[0]);
    const html = await read(href); if (!html) continue;
    let doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body || doc.getElementsByTagName('body')[0] || doc.documentElement;
    const start = paras.length;
    const entries = toc.filter(e => e.file === href && e.title);
    entries.forEach((e, j) => { // plant a marker where each contents entry starts
      const el = e.anchor && (doc.getElementById(e.anchor) || doc.querySelector('[name="' + e.anchor.replace(/["\\]/g, '') + '"]'));
      if (el && el.parentNode && body.contains(el)) el.parentNode.insertBefore(doc.createTextNode('\uE000' + j + '\uE001'), el);
    });
    for (let q of domParas(body)) {
      for (const x of q.match(/\uE000\d+\uE001/g) || []) { const e = entries[+x.slice(1, -1)]; if (e && e.p == null) e.p = paras.length; }
      q = q.replace(/\uE000\d+\uE001/g, '').trim(); if (q && q !== '§') paras.push(q);
    }
    if (paras.length > start) for (const e of entries) chapters.push({title: e.title, p: Math.min(e.p != null ? e.p : start, paras.length - 1)});
    entries.forEach(e => delete e.p);
  }
  return addText(title, paras, 'EPUB', chapters.length ? dedupeChapters(chapters, paras.length) : null);
}
// Word .docx: a zip of XML. Text comes from word/document.xml; headings are found from the paragraph style
// (Heading 1-6 / Title, worked out from styles.xml so a Spanish Word's 'Título 1' counts too) or an outline level.
async function importDOCX(file) {
  if (!window.JSZip) throw new Error('Word reader did not load.');
  let zip; try { zip = await JSZip.loadAsync(file); } catch (e) { throw new Error('This does not look like a Word .docx file. Old .doc files need to be saved as .docx (or PDF) first.'); }
  const read = p => { const f = zip.file(p); return f ? f.async('text') : Promise.resolve(null); };
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const docTxt = await read('word/document.xml'); if (!docTxt) throw new Error('This Word file looks damaged (it has no document.xml).');
  progress('Reading the Word document');
  const attr = (el, n) => el && (el.getAttributeNS(W, n) || el.getAttribute('w:' + n));
  const kid = (el, n) => el && [...el.children].find(c => c.localName === n);
  const headStyle = new Map(); // style id -> true when it is a heading or title style
  try {
    const st = await read('word/styles.xml');
    if (st) for (const s of xml(st).getElementsByTagNameNS(W, 'style')) {
      const id = attr(s, 'styleId'); const name = (attr(kid(s, 'name'), 'val') || '').toLowerCase();
      const ol = attr(kid(kid(s, 'pPr'), 'outlineLvl'), 'val');
      if (id && (/^(heading [1-6]|title|t[ií]tulo( [1-6])?)$/.test(name) || (ol != null && +ol < 6))) headStyle.set(id, true);
    }
  } catch (e) { console.warn('Word styles not read', e); }
  const isHead = id => !!id && (headStyle.get(id) || /^(heading[1-6]|title|t[ií]tulo[1-6]?)$/i.test(id));
  const paras = [];
  const doPara = p => {
    const pPr = kid(p, 'pPr');
    const head = isHead(attr(kid(pPr, 'pStyle'), 'val')) || (attr(kid(pPr, 'outlineLvl'), 'val') != null && +attr(kid(pPr, 'outlineLvl'), 'val') < 6);
    let txt = '';
    const walk = el => {
      for (const c of el.children) {
        const n = c.localName;
        if (n === 'pPr' || n === 'rPr' || n === 'delText' || n === 'instrText' || n === 'Fallback' || n === 'footnoteReference' || n === 'endnoteReference' || n === 'del') continue;
        if (n === 't') txt += c.textContent;
        else if (n === 'tab') txt += ' ';
        else if (n === 'br' || n === 'cr') { if (attr(c, 'type') === 'page') { flushPart(); } else txt += '\n'; }
        else if (n === 'noBreakHyphen') txt += '-';
        else if (n === 'p') { flushPart(); doPara(c); } // a text box inside the paragraph
        else walk(c);
      }
    };
    const flushPart = () => { const q = txt.replace(/[^\S\n]+/g, ' ').trim(); if (q) paras.push(head ? '§ ' + q.replace(/\n/g, ' ') : q); txt = ''; };
    walk(p); flushPart();
  };
  const body = xml(docTxt).getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error('This Word file looks damaged.');
  const walkBody = el => { for (const c of el.children) { if (c.localName === 'p') doPara(c); else if (c.localName !== 'sectPr' && c.localName !== 'Fallback') walkBody(c); } };
  walkBody(body); // tables, content controls and the like hold paragraphs too
  let title = '';
  try { const core = await read('docProps/core.xml'); if (core) { const t = xml(core).getElementsByTagNameNS('*', 'title')[0]; title = t ? t.textContent.trim() : ''; } } catch (e) {}
  if (JUNK_TITLE.test(title)) title = file.name.replace(/\.docx$/i, '').replace(/_+/g, ' ');
  return addText(title, paras, 'Word');
}
function resolvePath(base, rel) {
  const parts = (base + rel).split('/'); const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.') out.push(p); }
  return out.join('/');
}
// pick the part of a web page that holds the article, drop menus, footers, cookie notices and reference links
const JUNK_SEL = 'nav,header,footer,aside,form,figure,figcaption,table,iframe,noscript,script,style,svg,button,[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=dialog],[aria-hidden=true],[hidden],sup.reference,.reference,.mw-editsection,.navbox,.reflist,.references,ol.references,.toc,#toc,.thumb,.infobox,.metadata,.mw-jump-link,.catlinks,.printfooter';
const JUNK_RX = /(^|[\s_-])(cookie|consent|gdpr|share|sharing|social|comment|comments|related|recommend|newsletter|subscribe|promo|advert|ads?|banner|sidebar|breadcrumb|menu|navbar|nav|footer|header|masthead|popup|modal|signup|login|paywall|tags?)([\s_-]|$)/i;
function articleParas(html, url) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let title = ((doc.querySelector('meta[property="og:title"]') || {}).content || (doc.querySelector('h1') || {}).textContent || (doc.querySelector('title') || {}).textContent || '').replace(/\s+/g, ' ').trim();
  const shortTitle = title.replace(/\s+[-|–—]\s+[^-|–—]{2,45}$/, ''); // "… - Wikipedia, la enciclopedia libre"
  if (shortTitle.length >= 8) title = shortTitle;
  doc.querySelectorAll(JUNK_SEL).forEach(n => n.replaceWith(' ')); // a space, so 'papas[3]o' does not become 'papaso'
  doc.querySelectorAll('[class],[id]').forEach(n => { if (n === doc.body || n.closest('article,main') === n) return; const c = (n.getAttribute('class') || '') + ' ' + (n.id || ''); if (JUNK_RX.test(c) && n.textContent.length < 3000) n.remove(); });
  // score blocks by how much sentence-like text they hold
  const score = new Map();
  for (const el of doc.body ? doc.body.querySelectorAll('p,div,section,article,main,td,blockquote,li') : []) {
    let own = ''; for (const c of el.childNodes) if (c.nodeType === 3 || (c.nodeType === 1 && /^(a|b|i|em|strong|span|br|q|cite|small|mark|u|abbr)$/i.test(c.localName))) own += c.textContent;
    own = own.replace(/\s+/g, ' ').trim(); if (own.length < 25) continue;
    const linkTxt = [...el.querySelectorAll(':scope > a')].reduce((n, a) => n + a.textContent.length, 0);
    if (linkTxt > own.length * 0.5) continue;
    const pts = own.length + 40 * (own.match(/[.,;:!?¿¡]/g) || []).length;
    for (let up = el.parentElement, w = 1; up && w > 0.2; up = up.parentElement, w *= 0.7) if (/^(div|section|article|main|td|body|blockquote)$/i.test(up.localName)) score.set(up, (score.get(up) || 0) + pts * w);
  }
  let best = null, bs = 0; for (const [el, v] of score) if (v > bs) { bs = v; best = el; }
  if (!best) return {title, paras: []};
  const paras = domParas(best).filter(p => {
    const t = p.replace(/^§ /, '');
    if (/https?:\/\/|www\.|©|cookies?\b/i.test(t) && nWords(t) < 30) return false;
    if (/^[\s|=\-–—·•*]+$/.test(t)) return false;
    return true;
  });
  // drop sign-off lines at the end (newsletter, follow us, download the app)
  while (paras.length && /suscr[ií]b|newsletter|s[ií]gue(nos)?\b|seguirnos|desc[aá]rga|\bapp\b|^(datos|multimedia|libros y manuales|control de autoridades):/i.test(paras[paras.length - 1]) && nWords(paras[paras.length - 1]) < 40) paras.pop();
  return {title, paras};
}
function markdownParas(md) {
  const body = md.split(/^Markdown Content:\s*$/m)[1] || md;
  return body.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[[^\]]*\]\]\([^)]*\)/g, '').replace(/\[\d+\]/g, '')     // reference links like [[3]](…)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/(\*\*|__|\*|`)/g, '')
    .split(/\n\s*\n/).map(p => p.replace(/^#+\s*/, '§ ').replace(/\n/g, ' ').trim())
    .filter(p => p && !/^\|/.test(p) && !/^[=\-|\s]+$/.test(p) && (p.startsWith('§') || /^[—–«"¿¡-]/.test(p) || nWords(p) >= 6) && !/ {4,}/.test(p));
}
async function importWeb(url, quiet) {
  const ex = () => quiet ? {noOpen: true} : undefined;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let title = url.replace(/^https?:\/\//, '').slice(0, 60);
  // 1. the page's HTML through a reader service (needs internet), and pull out the article ourselves
  try {
    const r = await fetch('https://r.jina.ai/' + url, {headers: {'X-Return-Format': 'html'}});
    if (r.ok) { const a = articleParas(await r.text(), url); if (a.paras.filter(p => !p.startsWith('§') && nWords(p) >= 8).join(" ").length > 250) return addText(a.title || title, a.paras, url, null, ex()); }
  } catch (e) {}
  // 2. the reader service's own text version
  try {
    const r = await fetch('https://r.jina.ai/' + url, {headers: {'Accept': 'text/plain'}});
    if (r.ok) { const text = await r.text(); const tm = /^Title:\s*(.+)$/m.exec(text); if (tm) title = tm[1].trim(); const paras = markdownParas(text); if (paras.length) return addText(title, paras, url, null, ex()); }
  } catch (e) {}
  // 3. the page directly (works only for sites that allow it)
  let html = null;
  try { const r = await fetch(url); if (r.ok) html = await r.text(); } catch (e) {}
  if (!html) throw new Error('That page could not be fetched. You need internet to import a web page, and some sites block it. You can copy the article text and use Paste text instead.');
  const a = articleParas(html, url);
  return addText(a.title || title, a.paras, url, null, ex());
}
function importPlain(title, text, src) {
  const paras = text.replace(/\r/g, '').split(/\n\s*\n|\n(?=\s{2,}|\t)/).map(p => p.replace(/\n/g, ' '));
  const fin = paras.length < 2 ? text.split(/\n/) : paras;
  return addText(title, fin, src);
}

/* ---------------- views ---------------- */
function show(view) {
  for (const v of ['libraryView', 'readerView', 'wordsView']) $('#' + v).hidden = v !== view;
  $('#backBtn').hidden = view === 'libraryView';
  $('#barRight').innerHTML = '';
  document.body.classList.toggle('reading', view === 'readerView'); // page buttons are pinned to the bottom while reading
  closeSheet(); window.scrollTo(0, 0); $('#readerView').scrollTop = 0;
}
// While reading, the text scrolls inside #readerView and the page itself never scrolls. Safari's toolbar then never
// shrinks or grows, so the pinned Previous/Next bar stays in exactly the same place on short and long pages.
const RV = () => $('#readerView');
async function refreshLibrary() {
  const all = await Store.all('texts');
  S.texts = all.sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  renderLibrary();
}
function counts() {
  let known = 0, learning = 0;
  for (const r of S.words.values()) { if (r.s === KNOWN) known++; else if (r.s >= 1 && r.s <= 4) learning++; }
  return {known, learning, phrases: [...S.phrases.values()].filter(p => p.s > 0).length};
}
const pctRead = t => t.pages.length ? (t.done ? 100 : Math.round(100 * (t.page || 0) / t.pages.length)) : 0;
function chapterAt(t, pi) { let c = null; for (const ch of t.chapters || []) { if (ch.p <= pi) c = ch; else break; } return c; }
function libProgress(t) { // the newest position, from this device or (through sync) another one
  const pr = t.fp && S.progress.get(t.fp);
  if (pr && (pr.d || 0) > (t.pd || 0)) { const x = {...t}; applyProgress(x, pr); return x; }
  return t;
}
/* ---------------- starter shelf: public-domain Spanish stories by estimated level ---------------- */
// shelf/index.json is the catalogue (cached for offline use); each story is fetched only when added, then lives in the library like any import
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
let SHELF = null, shelfLv = null;
async function loadShelf() {
  try { SHELF = await (await fetch('shelf/index.json')).json(); } catch (e) { SHELF = []; }
  try { shelfLv = localStorage.getItem('shelfLv'); } catch (e) {}
  if (!LEVELS.includes(shelfLv)) shelfLv = 'A1';
  // closed by default; remember if you open it
  const det = $('#shelfBox'); try { det.open = localStorage.getItem('shelfOpen') === '1'; } catch (e) {}
  det.addEventListener('toggle', () => { try { localStorage.setItem('shelfOpen', det.open ? '1' : '0'); } catch (e) {} });
  renderShelf();
}
function renderShelf() {
  const box = $('#shelf'); if (!box || !SHELF) return;
  if (!SHELF.length) { box.hidden = true; return; }
  box.hidden = false;
  $('#shelfCount').textContent = SHELF.length + ' stories';
  const lvs = LEVELS.filter(l => SHELF.some(x => x.level === l));
  if (!lvs.includes(shelfLv)) shelfLv = lvs[0];
  $('#lvTabs').innerHTML = lvs.map(l => `<button data-lv="${l}" class="${l === shelfLv ? 'on' : ''}" aria-pressed="${l === shelfLv}">${l}<small>${SHELF.filter(x => x.level === l).length}</small></button>`).join('');
  $('#shelfList').innerHTML = SHELF.filter(x => x.level === shelfLv).map(x => {
    const have = S.texts.find(t => t.shelf === x.id);
    const mins = Math.max(1, Math.round(x.words / 120));
    const len = mins < 60 ? `about ${mins} min` : `about ${Math.round(mins / 60)} h`;
    return `<li><div class="t"><b>${esc(x.title)}</b><span class="by">${esc(x.author)}</span><span class="bl">${esc(x.blurb)}</span><span>${x.words.toLocaleString()} words · ${len}${x.note ? ' · ' + esc(x.note) : ''} · <a href="${esc(x.src)}" target="_blank" rel="noopener">source</a></span></div>`
      + (have ? `<button class="ghost" data-open="${esc(have.k)}">Open</button>` : `<button class="primary" data-shelf="${esc(x.id)}">Add</button>`) + '</li>';
  }).join('');
}
async function addFromShelf(id, btn) {
  const x = (SHELF || []).find(y => y.id === id); if (!x) return;
  const have = S.texts.find(t => t.shelf === id); if (have) return openText(have.k);
  btn.disabled = true; btn.textContent = 'Adding…';
  try {
    const r = await fetch('shelf/' + id + '.json'); if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    await addText(d.title, d.paras, 'Starter shelf · ' + x.level, null, {shelf: id, author: x.author, src: x.src});
  } catch (e) {
    btn.disabled = false; btn.textContent = 'Add';
    toast(navigator.onLine === false ? 'Adding a story needs internet once. After that it works offline.' : 'Could not download this story. Try again in a moment.');
  }
}
function renderLibrary() {
  $('#barTitle').textContent = 'Lector';
  const c = counts();
  $('#stats').innerHTML = `<button id="statBtn" class="stat known" aria-label="Known words and phrases: open Your words"><b>${(c.known + c.phrases).toLocaleString()}</b><span>Known words and phrases</span><i class="go">Your words ›</i></button>`;
  renderShelf(); renderLibNote();
  const ul = $('#libList'); const cont = $('#continue');
  const tabs = $('#catTabs');
  if (!S.texts.length) { tabs.hidden = true; ul.innerHTML = '<li class="note">Nothing here yet. Import a PDF, EPUB, Word document or web page above.</li>'; cont.hidden = true; return; }
  const n = {all: S.texts.length, books: 0, articles: 0, other: 0}; for (const t of S.texts) n[catOf(t)]++;
  tabs.hidden = false;
  tabs.innerHTML = ['all', ...CATS].map(c => `<button data-cat="${c}" class="${c === libCat ? 'on' : ''}" aria-pressed="${c === libCat}">${CAT_NAME[c]}<small>${n[c]}</small></button>`).join('');
  const last = S.texts.find(t => t.opened && !t.done);
  if (last) {
    const x = libProgress(last); const ch = x.pages.length ? chapterAt(x, x.pages[Math.min(x.page || 0, x.pages.length - 1)][0]) : null;
    cont.hidden = false;
    cont.innerHTML = `<button class="contCard" data-open="${esc(last.k)}"><span class="lbl">Continue reading</span><b>${esc(last.title)}</b><span>${ch ? esc(ch.title) + ' · ' : ''}page ${(x.page || 0) + 1} of ${x.pages.length} · ${pctRead(x)}%</span><div class="meter"><i style="width:${pctRead(x)}%"></i></div></button>`;
  } else cont.hidden = true;
  const shown = libCat === 'all' ? S.texts : S.texts.filter(t => catOf(t) === libCat);
  if (!shown.length) { ul.innerHTML = `<li class="note">No ${CAT_NAME[libCat].toLowerCase()} yet. Tap Move on any item to put it here.</li>`; return; }
  ul.innerHTML = shown.map(t0 => {
    const t = libProgress(t0); const pct = pctRead(t);
    const kp = t.knownPct != null ? ` · ${t.knownPct}% of words known` : '';
    const where = t.done ? 'finished' : `page ${(t.page || 0) + 1} of ${t.pages.length} · ${pct}%`;
    const bm = (t.marks || []).length ? ` · ${t.marks.length} bookmark${t.marks.length > 1 ? 's' : ''}` : '';
    return `<li><div class="t" data-open="${esc(t.k)}"><b>${esc(t.title)}</b><span>${esc(t.source && t.source.startsWith('http') ? 'Web' : t.source || 'Text')} · ${where}${bm}${kp}</span><div class="meter"><i style="width:${pct}%"></i></div></div><button class="del" data-move="${esc(t.k)}" aria-label="Move to another category">${libCat === 'all' ? CAT_NAME[catOf(t)] : 'Move'}</button><button class="del" data-del="${esc(t.k)}" aria-label="Delete">Delete</button></li>`;
  }).join('');
}
async function openText(id) {
  const t = await Store.get('texts', id); if (!t) return;
  let dirty = upgradeText(t);
  const pr = S.progress.get(t.fp); if (pr && (pr.d || 0) > (t.pd || 0)) { applyProgress(t, pr); dirty = true; }
  S.cur = t; S.pageIdx = Math.min(t.page || 0, t.pages.length - 1);
  t.opened = Date.now(); Store.put('texts', t); if (dirty) saveProgress(t, true);
  show('readerView');
  $('#barTitle').textContent = t.title;
  $('#barRight').innerHTML = '<button id="tocBtn" aria-label="Contents, bookmarks and search">☰</button><button id="markBtn" aria-label="Bookmark this page" aria-pressed="false">🔖</button><button id="quickBtn" aria-pressed="false">Quick ✓</button>';
  renderPage(); showQuick();
  scrollToPara(t.para);
}
function scrollToPara(pi) {
  const el = pi != null && $('#page').querySelector(`[data-p="${pi}"]`);
  const sc = RV(); const top0 = sc.getBoundingClientRect().top;
  if (el && pi !== S.cur.pages[S.pageIdx][0]) sc.scrollTop = el.getBoundingClientRect().top - top0 + sc.scrollTop - 14; else sc.scrollTop = 0;
}
// Builds the HTML for one page (also used for the neighbouring page that slides in while you swipe)
function pageHtml(idx) {
  const t = S.cur; const [a, b] = t.pages[idx];
  const toks = []; let html = '';
  for (let pi = a; pi < b; pi++) {
    let p = t.paras[pi]; const head = p.startsWith('§ '); if (head) p = p.slice(2);
    let last = 0, inner = '';
    const gap = s => esc(s).replace(/\n/g, '<br>');
    for (const m of p.matchAll(WORD_RE)) {
      inner += gap(p.slice(last, m.index));
      const i = toks.length; const k = keyFor(m[0]);
      // a capitalised word in the middle of a sentence is almost always a name: leave it uncoloured
      const raw = p.slice(0, m.index); const before = raw.replace(/[\s«"“‘(—–-]+$/, '');
      const name = /^\p{Lu}/u.test(m[0]) && before !== '' && !/[.!?¡¿…:;]$/.test(before) && !/\n[^\S\n]*[«"“‘(—–-]*[^\S\n]*$/.test(raw);
      toks.push({w: m[0], k, p: pi, o: m.index, name});
      inner += `<span class="w${cls(k, name || autoName(k))}" data-i="${i}">${esc(m[0])}</span>`;
      last = m.index + m[0].length;
    }
    inner += gap(p.slice(last));
    html += head ? `<h3 data-p="${pi}">${inner}</h3>` : `<p data-p="${pi}">${inner}</p>`;
  }
  return {html, toks};
}
function renderPage() {
  const t = S.cur; if (!t) return;
  const a = t.pages[S.pageIdx][0];
  const {html, toks} = pageHtml(S.pageIdx);
  S.tokens = toks;
  const pg = $('#page'); pg.style.setProperty('--fs', S.settings.fs + 'px'); pg.innerHTML = html;
  markPhrases();
  const ch = chapterAt(t, a);
  $('#pageNum').textContent = `${S.pageIdx + 1} / ${t.pages.length} · ${Math.round(100 * S.pageIdx / t.pages.length)}%`;
  $('#chapNow').textContent = ch ? ch.title : '';
  $('#prevBtn').disabled = S.pageIdx === 0;
  $('#nextBtn').disabled = S.pageIdx >= t.pages.length - 1;
  updateDoneBtn(); showMark();
}
function markPhrases(root = $('#page'), T = S.tokens) {
  if (!S.phrases.size) return;
  const spans = root.querySelectorAll('.w');
  for (let i = 0; i < T.length; i++) {
    let s = T[i].w.toLowerCase();
    for (let j = i + 1; j < Math.min(T.length, i + 16) && T[j].p === T[i].p; j++) {
      s += ' ' + T[j].w.toLowerCase(); const r = S.phrases.get(s);
      if (r && r.s >= 1 && r.s <= 4) for (let x = i; x <= j; x++) spans[x].classList.add('ph');
    }
  }
}
const isHard = k => { const h = S.hard.get(k); return !!(h && h.on); };
// Words the offline dictionary doesn't have are nearly always names or places: by default they are left uncoloured and
// not counted, until you mark them yourself (Known, Track it). "This is a name" stores status IGNORED, which syncs like any word.
const NOT_NAMES = new Set(['a', 'buenos', 'buenas', 'ud', 'uds', 'um', 'etc', 'o', 'u', 'e', 'y']); // common words the dictionary file lacks
const autoName = k => S.settings.dictNames !== false && Dict.ready && !NOT_NAMES.has(k) && !defsFor(k) && statusOf(k) === 0 && !S.session.has(k) && !isHard(k);
const isName = t => !!(t && (t.name || autoName(t.k)));
function cls(k, name) { const s = statusOf(k); if (S.session.has(k)) return ' sy'; if (isKnown(s)) return ''; if (isHard(k)) return ' sh'; if (s === 0) return name ? '' : ' s0'; return ' sl'; }
function newOnPage() { const ks = new Set(); for (const t of S.tokens) if (!isName(t) && statusOf(t.k) === 0) ks.add(t.k); return ks; }
const dictWaiting = () => !Dict.ready && !Dict.failed;
function dictBusy() { if (!dictWaiting()) return false; toast('The dictionary is still loading. Try again in a moment.'); return true; }
function updateDoneBtn() {
  const btn = $('#doneBtn'); if (!btn) return; // it lives in the ☰ menu
  if (dictWaiting()) { btn.textContent = 'Loading the dictionary…'; btn.disabled = true; return; }
  btn.disabled = false;
  const n = newOnPage().size; const last = S.pageIdx >= S.cur.pages.length - 1;
  btn.textContent = n ? `Finish page: mark ${n} blue word${n > 1 ? 's' : ''} as known${last ? '' : ' and go on'}` : (last ? 'Finish book' : 'Next page ›');
}
function refreshColours() {
  const spans = $('#page').querySelectorAll('.w');
  S.tokens.forEach((t, i) => { const el = spans[i]; el.classList.remove('s0','sl','sy','sh','ph'); const c = cls(t.k, isName(t)).trim(); if (c) el.classList.add(c); });
  markPhrases(); if (S.sel) markSel(); updateDoneBtn();
}
/* ---------------- reading position, bookmarks (saved per book, synced by the book's fingerprint) ---------------- */
function applyProgress(t, pr) {
  t.para = Math.min(pr.p || 0, t.paras.length - 1); t.page = pageOfPara(t, t.para); t.marks = (pr.m || []).filter(x => x.p < t.paras.length); t.done = !!pr.f; t.pd = pr.d;
}
let progT = null;
async function saveProgress(t, now) {
  t.pd = Date.now();
  S.progress.set(t.fp, {k: t.fp, p: t.para || 0, d: t.pd, m: t.marks || [], f: t.done ? 1 : 0, ti: t.title.slice(0, 60)});
  const write = async () => { await Store.put('meta', {k: 'progress', v: [...S.progress.values()]}); Sync.soon(); };
  clearTimeout(progT); if (now) await write(); else progT = setTimeout(write, 1500);
}
async function gotoPage(i, para) {
  const t = S.cur; S.pageIdx = Math.max(0, Math.min(t.pages.length - 1, i)); t.page = S.pageIdx;
  t.para = para != null ? para : t.pages[S.pageIdx][0];
  closeSheet(); renderPage(); scrollToPara(t.para);
  await Store.put('texts', t); saveProgress(t, true);
}
const gotoPara = pi => gotoPage(pageOfPara(S.cur, pi), pi);
function onScrollSave() { // remember which paragraph is at the top of the screen
  if (!S.cur || $('#readerView').hidden) return;
  const ps = $('#page').querySelectorAll('[data-p]'); let top = null;
  for (const el of ps) { if (el.getBoundingClientRect().bottom > 64) { top = +el.dataset.p; break; } }
  if (top != null && top !== S.cur.para) { S.cur.para = top; saveProgress(S.cur); }
}
function markHere() { const t = S.cur; const [a, b] = t.pages[S.pageIdx]; return (t.marks || []).find(m => m.p >= a && m.p < b); }
function showMark() { const b = $('#markBtn'); if (b) { const on = !!markHere(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); } }
async function toggleMark() {
  const t = S.cur; t.marks = t.marks || []; const m = markHere();
  if (m) { t.marks = t.marks.filter(x => x !== m); toast('Bookmark removed'); }
  else { t.marks.push({p: t.para != null && pageOfPara(t, t.para) === S.pageIdx ? t.para : t.pages[S.pageIdx][0], d: Date.now()}); t.marks.sort((a, b) => a.p - b.p); toast('Page bookmarked'); }
  showMark(); await Store.put('texts', t); saveProgress(t, true);
}
const snippet = (t, pi, n = 70) => { const s = t.paras[pi].replace(/^§ /, '').replace(/\n/g, ' '); return s.length > n ? s.slice(0, n) + '…' : s; };
const fold = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function tocModal(tab) {
  const t = S.cur; tab = tab || (t.chapters && t.chapters.length ? 'ch' : 'bm');
  const here = t.pages[S.pageIdx][0]; const cur = chapterAt(t, here);
  const tabs = `<div class="tabs" role="tablist"><button data-toc="ch" class="${tab === 'ch' ? 'on' : ''}">Chapters</button><button data-toc="bm" class="${tab === 'bm' ? 'on' : ''}">Bookmarks${(t.marks || []).length ? ' (' + t.marks.length + ')' : ''}</button><button data-toc="find" class="${tab === 'find' ? 'on' : ''}">Search</button></div>`;
  let body = '';
  if (tab === 'ch') body = (t.chapters || []).length ? `<ul class="toc">${t.chapters.map(c => `<li><button data-gopara="${c.p}" class="${c === cur ? 'here' : ''}"><span>${esc(c.title)}</span><small>p. ${pageOfPara(t, c.p) + 1}</small></button></li>`).join('')}</ul>` : '<p class="note">This text has no chapters. Use the page slider above, bookmarks or search.</p>';
  if (tab === 'bm') body = (t.marks || []).length ? `<ul class="toc">${t.marks.map((m, i) => `<li><button data-gopara="${m.p}"><span>${esc(snippet(t, m.p))}</span><small>p. ${pageOfPara(t, m.p) + 1}</small></button><button class="x" data-unmark="${i}" aria-label="Remove bookmark">✕</button></li>`).join('')}</ul>` : '<p class="note">No bookmarks yet. Tap 🔖 at the top of a page to bookmark it.</p>';
  if (tab === 'find') body = `<form id="findForm" class="form"><input id="findQ" type="search" placeholder="Find a word or phrase in this book" autocomplete="off" autocapitalize="off"></form><ul class="toc" id="findRes"></ul>`;
  modal(`<div class="sh-head"><div class="sh-word">${esc(t.title)}</div><button data-close aria-label="Close">✕</button></div>
   <button id="doneBtn" class="primary wide"></button>
   <div class="where"><span>Page ${S.pageIdx + 1} of ${t.pages.length} · ${Math.round(100 * S.pageIdx / t.pages.length)}% read</span></div>
   <div class="jump"><input id="pgSlider" type="range" min="1" max="${t.pages.length}" value="${S.pageIdx + 1}" aria-label="Page"><input id="pgNum" type="number" inputmode="numeric" min="1" max="${t.pages.length}" value="${S.pageIdx + 1}" aria-label="Page number"><button id="pgGo" class="primary">Go</button></div>
   ${tabs}${body}
   <div class="row fsrow"><span class="note">Text size</span><button id="fsDown" aria-label="Smaller text">A−</button><button id="fsUp" aria-label="Larger text">A+</button></div>
   <div class="row fsrow"><span class="note">Words not in the dictionary</span><button id="dictNames" aria-pressed="${S.settings.dictNames !== false}">${S.settings.dictNames !== false ? '✓ Treated as names' : 'Coloured as words'}</button></div>
   <p class="note">Names and places are usually missing from the dictionary, so they are left uncoloured and not counted. A word you mark yourself (Known, Track it) is always coloured again.</p>`);
  $('#modal').dataset.tab = tab; updateDoneBtn();
  if (tab === 'find') setTimeout(() => $('#findQ') && $('#findQ').focus(), 50);
}
function findInBook(q) {
  const t = S.cur; const f = fold(q.trim()); const out = $('#findRes'); if (!out) return;
  if (f.length < 2) { out.innerHTML = ''; return; }
  const hits = [];
  for (let i = 0; i < t.paras.length && hits.length < 60; i++) {
    const pf = fold(t.paras[i]); const at = pf.indexOf(f); if (at < 0) continue;
    const raw = t.paras[i].replace(/^§ /, '').replace(/\n/g, ' '); const off = Math.max(0, at - 35);
    hits.push(`<li><button data-gopara="${i}"><span>${off ? '…' : ''}${esc(raw.slice(off, at))}<mark>${esc(raw.slice(at, at + q.trim().length))}</mark>${esc(raw.slice(at + q.trim().length, at + q.trim().length + 45))}…</span><small>p. ${pageOfPara(t, i) + 1}</small></button></li>`);
  }
  out.innerHTML = hits.length ? hits.join('') + (hits.length >= 60 ? '<li class="note">Showing the first 60 matches.</li>' : '') : '<li class="note">Not found in this book.</li>';
}
// phrase selected: mark every word in it known at once (names and ignored words are left alone)
async function knowEachWord() {
  if (!S.sel || dictBusy()) return;
  const ks = [...new Set(S.tokens.slice(S.sel.a, S.sel.b + 1).filter(x => !isName(x)).map(x => x.k))].filter(k => !isKnown(statusOf(k)) && statusOf(k) !== IGNORED);
  const now = Date.now(); const prev = ks.map(k => S.words.get(k) ? {...S.words.get(k)} : null);
  const recs = ks.map(k => { if (!S.session.has(k)) S.session.set(k, statusOf(k)); const r = S.words.get(k) || {k, t: ''}; r.s = KNOWN; r.d = now; S.words.set(k, r); return r; });
  if (recs.length) { await Store.putMany('words', recs); Sync.soon(); }
  refreshColours(); if (S.sel) renderSheet();
  toast(recs.length ? `${recs.length} word${recs.length > 1 ? 's' : ''} marked known` : 'You already know every word here', recs.length ? 'Undo' : undefined, recs.length ? async () => { ks.forEach(k => S.session.delete(k)); await undoMark(ks, prev); } : undefined);
}
async function undoMark(ks, prev) { // put words back exactly as they were before a bulk mark
  const now = Date.now(); const recs = ks.map((k, i) => { const r = prev[i] ? {...prev[i], d: now} : {k, s: 0, t: '', d: now}; if (!isKnown(r.s)) r.x = 1; S.words.set(k, r); return r; });
  await Store.putMany('words', recs); Sync.soon();
  if (S.cur && !$('#readerView').hidden) { refreshColours(); if (S.sel && !$('#sheet').hidden) renderSheet(); } if (!$('#wordsView').hidden) renderWords(); if (!$('#libraryView').hidden) renderLibrary();
  toast('Undone');
}
async function finishPage() {
  if (dictBusy()) return;
  const ks = [...newOnPage()];
  const now = Date.now(); const prev = ks.map(k => S.words.get(k) ? {...S.words.get(k)} : null);
  const recs = ks.map(k => { const r = S.words.get(k) || {k, t: ''}; r.s = KNOWN; r.d = now; S.words.set(k, r); return r; });
  const fromPage = S.pageIdx;
  if (recs.length) { await Store.putMany('words', recs); Sync.soon(); }
  const t = S.cur; const uniq = new Set(S.tokens.filter(x => !isName(x)).map(x => x.k));
  let kn = 0; uniq.forEach(k => { if (statusOf(k) === KNOWN || statusOf(k) === IGNORED) kn++; });
  t.knownPct = Math.round(100 * kn / Math.max(1, uniq.size));
  const last = S.pageIdx >= t.pages.length - 1;
  if (recs.length) toast(`${last ? 'Finished! ' : ''}${recs.length} word${recs.length > 1 ? 's' : ''} marked known`, 'Undo', async () => {
    await undoMark(ks, prev); if (last) { t.done = false; saveProgress(t, true); }
    if (S.cur === t) {
      if (fromPage !== S.pageIdx) await gotoPage(fromPage);
      const uq = new Set(S.tokens.filter(x => !isName(x)).map(x => x.k)); let k2 = 0; uq.forEach(k => { if (isKnown(statusOf(k))) k2++; });
      t.knownPct = Math.round(100 * k2 / Math.max(1, uq.size)); Store.put('texts', t);
    }
  });
  if (S.pageIdx < t.pages.length - 1) gotoPage(S.pageIdx + 1);
  else { t.done = true; await Store.put('texts', t); saveProgress(t, true); refreshColours(); if (!recs.length) toast('Finished. ¡Bien hecho!'); }
}

/* ---------------- selection & the translation sheet ---------------- */
function markSel() {
  const spans = $('#page').querySelectorAll('.w'); spans.forEach(s => s.classList.remove('sel'));
  if (!S.sel) return; for (let i = S.sel.a; i <= S.sel.b; i++) spans[i] && spans[i].classList.add('sel');
}
function sentenceAround(i) {
  const t = S.cur; const para = t.paras[S.tokens[i].p].replace(/^§ /, '');
  const off = S.tokens[i].o;
  const sents = para.match(/[^.!?…]+(?:[.!?…]+[»”"’)]*|$)\s*/g) || [para]; let pos = 0;
  for (const s of sents) { if (off < pos + s.length) return s.trim(); pos += s.length; }
  return para;
}
async function quickTap(i) { // quick mode: one tap = known, tap again = not known
  if (dictBusy()) return;
  const t = S.tokens[i]; const s = statusOf(t.k);
  if (S.session.has(t.k)) { const prev = S.session.get(t.k); S.session.delete(t.k); await setStatus(t.k, prev); } // second tap undoes
  else { S.session.set(t.k, s); await setStatus(t.k, KNOWN); }
  refreshColours();
}
let lastTap = null;
async function dblKnown(i, prev) {
  if (dictBusy()) return;
  const k = S.tokens[i].k; S.sel = {a: i, b: i}; markSel(); // the bar stays open on this word
  if (isName(S.tokens[i]) || isKnown(statusOf(k))) { refreshColours(); renderSheet(); return; }
  if (!S.session.has(k)) S.session.set(k, prev ? prev.s : 0);
  await setStatus(k, KNOWN); refreshColours(); if (S.sel && S.sel.a === i) renderSheet();
  toast(`“${S.tokens[i].w}” marked known`, 'Undo', async () => { S.session.delete(k); await undoMark([k], [prev]); });
}
async function toggleHard() {
  const sh = $('#sheet'); if (sh.hidden || sh.dataset.phrase || !S.sel) return;
  const i = S.sel.a, k = S.tokens[i].k, on = !isHard(k);
  await setHard(k, on, i); refreshColours();
  renderSheet();
  if (on) toast(`“${S.tokens[i].w}” added to hard words`, 'Undo', async () => { await setHard(k, false); refreshColours(); if (S.sel && !$('#sheet').hidden && $('#sheet').dataset.key === k) renderSheet(); });
}
async function openHard(k) { // open the book where a hard word was found, at that paragraph
  const h = S.hard.get(k); const t = h && S.texts.find(x => x.fp === h.b);
  if (!t) { toast(h && h.ti ? `“${h.ti}” is no longer in your library.` : 'This word has no book saved with it.'); return; }
  await openText(t.k); if (h.p != null) await gotoPara(h.p);
  const i = S.tokens.findIndex(x => x.k === k && x.p === h.p);
  if (i >= 0) { S.sel = {a: i, b: i}; markSel(); const el = $('#page').querySelectorAll('.w')[i]; if (el) el.scrollIntoView({block: 'center'}); }
}
async function onTap(i) {
  if (dictBusy()) return;
  if (S.sel && S.sel.a === i && S.sel.b === i) { closeSheet(); return; }
  S.sel = {a: i, b: i}; markSel();
  const k = S.tokens[i].k;
  if (statusOf(k) === 0 && !isName(S.tokens[i])) { await setStatus(k, 1); refreshColours(); } // looked up = not known; Finish page will leave it blue
  if (!S.sel || S.sel.a !== i) return; // a double-tap already handled this word
  renderSheet();
}
function phraseText() { return S.tokens.slice(S.sel.a, S.sel.b + 1).map(t => t.w).join(' '); }
function lookupPhrase(words) {
  const low = words.map(w => w.toLowerCase());
  const tries = [low.join(' ')];
  candidates(low[0]).forEach(l => tries.push([l, ...low.slice(1)].join(' ')));
  if (low.length > 1) candidates(low[low.length - 1]).forEach(l => tries.push([...low.slice(0, -1), l].join(' ')));
  for (const t of tries) if (Dict.dict && Dict.dict[t]) return {key: t, defs: Dict.dict[t]};
  return null;
}
function defsHtml(defs) {
  if (!defs) return '<p class="note">Not in the offline dictionary. Add your own meaning below, or translate the sentence.</p>';
  let first = true;
  return '<ul class="defs">' + defs.map(p => p.slice(1).map(g => { const h = `<li${first ? ' class="gloss1"' : ''}><em>${esc(p[0])}</em>${esc(g)}</li>`; first = false; return h; }).join('')).join('') + '</ul>';
}
// The meaning panel is a slim bar docked at the bottom by default; tap it for the full panel. The choice is remembered.
// The full panel is only for the word you opened it on: the next word you tap is back in the slim bar.
let sheetBigFor = ''; try { localStorage.removeItem('sheetBig'); } catch (e) {}
const selId = () => S.sel ? S.sel.a + '-' + S.sel.b : '';
function setSheetBig(on) { sheetBigFor = on ? selId() : ''; if (S.sel && !$('#readerView').hidden) renderSheet(); }
function renderMini() {
  const sh = $('#sheet'); const one = S.sel.a === S.sel.b; const tok = S.tokens[S.sel.a];
  let k, gl, btns, isPhrase = !one;
  if (one) {
    k = tok.k; const s = statusOf(k); const low = tok.w.toLowerCase(); const auto = autoName(k);
    gl = esc(shortGloss(k) || (s === IGNORED || auto || tok.name ? 'not in the dictionary, probably a name' : 'not in the offline dictionary')) + (k !== low ? ` <span class="mini-lm">(${esc(k)})</span>` : '') + (s === IGNORED ? ' <span class="mini-lm">· marked as a name</span>' : '');
    btns = s === IGNORED ? `<button class="b1" data-st="1">Not a name, track it</button><button id="say" aria-label="Listen">🔊</button>`
      : auto ? `<button class="bk" data-st="${KNOWN}">Known <kbd>A</kbd></button><button class="b1" data-st="1">Track it</button><button class="bn" data-st="${IGNORED}">Name <kbd>N</kbd></button><button id="say" aria-label="Listen">🔊</button>`
      : `<button class="bk${s === KNOWN ? ' on' : ''}" data-st="${KNOWN}">${s === KNOWN ? '✓ Known' : 'Known'} <kbd>A</kbd></button>`
      + (s === KNOWN ? `<button class="b1" data-st="1">Not known</button>` : '')
      + `<button id="hardBtn" class="bh${isHard(k) ? ' on' : ''}">${isHard(k) ? '✓ Hard' : 'Hard'} <kbd>E</kbd></button>`
      + (s === KNOWN ? '' : `<button class="bn" data-st="${IGNORED}">Name <kbd>N</kbd></button>`) + `<button id="say" aria-label="Listen">🔊</button>`;
  } else {
    k = phraseText().toLowerCase(); const s = S.phrases.has(k) ? S.phrases.get(k).s : 0;
    gl = '<span id="phEn">Translating…</span>';
    btns = `<button class="b1${s > 0 ? ' on' : ''}" data-st="1">${s > 0 ? '✓ Saved' : 'Save phrase'} <kbd>P</kbd></button><button class="bk" id="knowEach">Know each word <kbd>A</kbd></button><button id="say" aria-label="Listen">🔊</button>`;
  }
  sh.innerHTML = `<div><div class="mini-top"><button class="mini-main" id="shExpand" aria-label="Show the full meaning"><span class="mini-w">${esc(one ? tok.w : phraseText())}</span><span class="mini-gl">${gl}</span><span class="mini-up" aria-hidden="true">⌃</span></button><button id="shClose" aria-label="Close">✕</button></div><div class="mini-btns">${btns}</div></div>`;
  sh.classList.add('mini'); sh.dataset.key = k; sh.dataset.phrase = isPhrase ? '1' : '';
  sh.hidden = false; document.body.classList.add('sheetOpen', 'sheetMini');
  if (isPhrase) phraseTranslation(phraseText(), k);
  keepSelVisible();
}
function keepSelVisible() {
  const sh = $('#sheet'); const el = $('#page').querySelectorAll('.w')[S.sel.a];
  if (el) { const r = el.getBoundingClientRect(); const top = sh.getBoundingClientRect().top; if (r.bottom > top - 10) RV().scrollBy({top: r.bottom - top + 40, behavior: 'smooth'}); }
}
function renderSheet() {
  if (!S.sel) return;
  if (!sheetBigFor || sheetBigFor !== selId()) return renderMini();
  const sh = $('#sheet'); const one = S.sel.a === S.sel.b; const tok = S.tokens[S.sel.a];
  sh.classList.remove('mini'); document.body.classList.remove('sheetMini');
  let body = '', k, isPhrase = !one, s;
  if (one) {
    k = tok.k; s = statusOf(k);
    const cands = candidates(tok.w); const low = tok.w.toLowerCase();
    const lemmaLine = k !== low ? `<div class="sh-lemma">form of <b>${esc(k)}</b>${shortGloss(k) ? '' : ''}</div>` : '';
    const chips = cands.length > 1 ? `<div class="note">This spelling can come from more than one word. Pick the right one:</div><div class="chips">${cands.slice(0, 5).map(c => `<button class="chip${c === k ? ' on' : ''}" data-lemma="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : '';
    body = lemmaLine + chips + defsHtml(defsFor(k));
  } else {
    const words = S.tokens.slice(S.sel.a, S.sel.b + 1).map(t => t.w);
    k = words.join(' ').toLowerCase(); s = S.phrases.has(k) ? S.phrases.get(k).s : 0;
    const hit = lookupPhrase(words);
    body = '<div class="phtr"><div class="lbl">Translation</div><div id="phEn" class="big">Translating…</div></div>'
      + (hit ? `<div class="sh-lemma">dictionary entry: <b>${esc(hit.key)}</b></div>` + defsHtml(hit.defs) : '')
      + '<div class="note">Word by word:</div><ul class="defs">' + words.map(w => { const kk = keyFor(w); return `<li><b>${esc(w)}</b> ${esc(shortGloss(kk) || '?')}</li>`; }).join('') + '</ul>';
  }
  const rec = (isPhrase ? S.phrases : S.words).get(k);
  const levels = isPhrase ? [[1, 'Save phrase', 'b1', s > 0], [0, 'Not saved', '', s === 0]] : [[KNOWN, '✓ I know it', 'bk', s === KNOWN], [1, 'Not known yet', 'b1', !isKnown(s)]];
  sh.innerHTML = `<div>
   <div class="sh-head"><div class="sh-word">${esc(one ? tok.w : phraseText())}</div><button id="say" aria-label="Listen">Listen</button><button id="shShrink" aria-label="Make the panel small">⌄</button><button id="shClose" aria-label="Close">✕</button></div>
   ${body}
   <input id="note" placeholder="Your own meaning or note (optional)" value="${esc(rec && rec.t || '')}" autocomplete="off">
   ${isPhrase
    ? `<div class="status two" role="group" aria-label="Save"><button class="b1${s > 0 ? ' on' : ''}" data-st="1">${s > 0 ? '✓ Phrase saved' : 'Save phrase'} <kbd>P</kbd></button><button class="bk" id="knowEach">I know each word <kbd>A</kbd></button></div>${s > 0 ? '<div class="row"><button id="unsavePh">Remove saved phrase</button></div>' : ''}`
    : `<div class="status two" role="group" aria-label="Do you know it">${levels.map(([v, l, c, on]) => `<button class="${c}${on ? ' on' : ''}" data-st="${v}">${l}${v === KNOWN ? ' <kbd>A</kbd>' : ''}</button>`).join('')}</div><div class="row"><button id="hardBtn" class="bh${isHard(k) ? ' on' : ''}">${isHard(k) ? '✓ Hard word (tap to remove)' : 'Hard word, revisit later'} <kbd>E</kbd></button></div><div class="row">${s === IGNORED ? '<button class="bn on" data-st="1">✓ Marked as a name (tap to track it as a word)</button>' : `<button class="bn" data-st="${IGNORED}">This is a name, don't colour or count it <kbd>N</kbd></button>`}</div>`}
   ${isPhrase ? '<div class="note">Saved phrases are underlined wherever they appear.</div>' : ''}
   <div class="sentence"><div class="es">${esc(sentenceAround(S.sel.a))}</div><div class="en" id="sentEn"></div><div class="row"><button id="sentTr">Translate sentence (online)</button><button id="sentSay">Listen</button></div></div>
  </div>`;
  sh.dataset.key = k; sh.dataset.phrase = isPhrase ? '1' : '';
  sh.hidden = false; document.body.classList.add('sheetOpen');
  if (isPhrase) phraseTranslation(phraseText(), k);
  keepSelVisible(); // the page has extra space at the bottom while the sheet is open
}
function closeSheet() { $('#sheet').hidden = true; document.body.classList.remove('sheetOpen', 'sheetMini'); S.sel = null; if (!$('#readerView').hidden) markSel(); }
function speak(text) {
  try {
    speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'es-ES'; u.rate = 0.9;
    const v = speechSynthesis.getVoices().find(v => /^es[-_]/i.test(v.lang)); if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) { toast('Speech is not available here'); }
}
// phrases are translated online as soon as they are selected; results are kept for this session
const trCache = new Map();
async function mtFetch(text) {
  if (trCache.has(text)) return trCache.get(text);
  const r = await fetch('https://api.mymemory.translated.net/get?langpair=es|en&q=' + encodeURIComponent(text.slice(0, 480)));
  const j = await r.json(); const tr = j && j.responseData && j.responseData.translatedText;
  if (!tr || (j.responseStatus && +j.responseStatus !== 200) || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(tr)) throw new Error('no result');
  trCache.set(text, tr); return tr;
}
async function phraseTranslation(text, key) {
  const out = () => { const el = $('#phEn'); return el && $('#sheet').dataset.key === key ? el : null; };
  if (trCache.has(text)) { out().textContent = trCache.get(text); return; }
  const mini = $('#sheet').classList.contains('mini');
  if (mini && navigator.onLine === false) { out().innerHTML = '<span class="note">Offline: tap here for the word meanings</span>'; return; }
  if (navigator.onLine === false) { out().innerHTML = '<span class="note">Offline: the phrase translation needs internet. The word meanings are below.</span>'; return; }
  try { const tr = await mtFetch(text); const el = out(); if (el) el.textContent = tr; }
  catch (e) { const el = out(); if (el && mini) { el.innerHTML = '<span class="note">No translation right now: tap here for the word meanings</span>'; return; } if (el) el.innerHTML = '<span class="note">The translation service did not answer. The word meanings are below.</span> <a target="_blank" rel="noopener" href="https://translate.google.com/?sl=es&tl=en&text=' + encodeURIComponent(text) + '">Google Translate</a>'; }
}
async function translateOnline(text, out) {
  out.textContent = 'Translating…';
  try {
    const r = await fetch('https://api.mymemory.translated.net/get?langpair=es|en&q=' + encodeURIComponent(text.slice(0, 480)));
    const j = await r.json(); const tr = j && j.responseData && j.responseData.translatedText;
    if (!tr) throw new Error('no result');
    out.textContent = tr;
  } catch (e) {
    out.innerHTML = 'No connection to the translation service. <a target="_blank" rel="noopener" href="https://translate.google.com/?sl=es&tl=en&text=' + encodeURIComponent(text) + '">Open in Google Translate</a>';
  }
}

/* ---------------- words view ---------------- */
// How often each word (by dictionary form) appears across all imported texts. Cached until texts change.
let freqCache = null;
function textSig() { return S.texts.map(t => t.id + ':' + (t.paras ? t.paras.length : 0)).join('|') + (Dict.ready ? '+' : '-'); }
function textFreq() {
  const sig = textSig();
  if (freqCache && freqCache.sig === sig) return freqCache.m;
  const m = new Map(); let low = '';
  for (const t of S.texts) for (const p of t.paras || []) { low += p.toLowerCase() + '\n'; for (const w of p.match(WORD_RE) || []) { const k = keyFor(w); m.set(k, (m.get(k) || 0) + 1); } }
  freqCache = {sig, m, low, ph: new Map()};
  return m;
}
function phraseCount(k) {
  textFreq(); const c = freqCache.ph; if (c.has(k)) return c.get(k);
  let n = 0, i = 0; const s = freqCache.low;
  while ((i = s.indexOf(k, i)) !== -1) { n++; i += k.length; }
  c.set(k, n); return n;
}
function renderWords() {
  const f = $('#wordFilter').value; const q = fold($('#wordSearch').value.trim());
  const src = f === 'phrases' ? [...S.phrases.values()] : f === 'hard' ? [...S.hard.values()].filter(h => h.on).map(h => ({...(S.words.get(h.k) || {k: h.k, s: 1, t: ''}), d: h.d})) : [...S.words.values()];
  const keep = r => f === 'phrases' ? r.s > 0 : f === 'hard' ? true : f === 'known' ? r.s === KNOWN : f === 'names' ? r.s === IGNORED : r.s >= 1 && r.s <= 4;
  const sort = $('#wordSort').value, ph = f === 'phrases';
  let list = src.filter(r => keep(r) && (!q || fold(r.k).includes(q))).sort((a, b) => (b.d || 0) - (a.d || 0));
  let hint = () => '';
  if (sort === 'texts') {
    const fr = textFreq(); const n = r => ph ? phraseCount(r.k) : (fr.get(r.k) || 0);
    const c = new Map(list.map(r => [r.k, n(r)]));
    list.sort((a, b) => c.get(b.k) - c.get(a.k));
    hint = r => c.get(r.k) ? c.get(r.k).toLocaleString() + '×' : '';
  } else if (sort === 'spanish') {
    // a phrase is as common as its rarest word; words missing from the list (like "la") are skipped
    const rk = r => { if (!ph) return rankOf(r.k); const rs = r.k.split(' ').map(w => Math.min(rankOf(w), rankOf(keyFor(w)))).filter(x => x < 1e9); return rs.length ? Math.max(...rs) : 1e9; };
    const c = new Map(list.map(r => [r.k, rk(r)]));
    list.sort((a, b) => c.get(a.k) - c.get(b.k));
    hint = r => c.get(r.k) < 1e9 ? '#' + (c.get(r.k) + 1).toLocaleString() : '';
  }
  const lab = s => f === 'phrases' ? 'saved' : f === 'hard' ? 'hard' : s === IGNORED ? 'name' : isKnown(s) ? '✓ known' : 'not known';
  const cls = s => f === 'hard' ? 'shb' : s >= 1 && s <= 4 ? 'sl' : '';
  const from = r => { if (f !== 'hard') return ''; const h = S.hard.get(r.k); if (!h || !h.ti) return ''; const there = S.texts.some(t => t.fp === h.b); return there ? `<button class="from" data-hardgo="${esc(r.k)}">${esc(h.ti)} ›</button>` : `<span class="from gone">${esc(h.ti)} (removed)</span>`; };
  $('#wordList').innerHTML = list.slice(0, 400).map(r => `<li><span class="k" data-wk="${esc(r.k)}" data-ph="${f === 'phrases' ? 1 : ''}">${esc(r.k)}</span><span class="g">${esc(r.t || (f === 'phrases' ? (lookupPhrase(r.k.split(' ')) || {defs: [['', '']]}).defs[0][1] : shortGloss(r.k)))}</span>${hint(r) ? `<span class="n">${hint(r)}</span>` : ''}${from(r)}<span class="b ${cls(r.s)}">${lab(r.s)}</span></li>`).join('')
    + (list.length > 400 ? `<li class="note">and ${list.length - 400} more. Search to find one.</li>` : '')
    + (!list.length ? '<li class="note">No words here yet.</li>' : '');
}
function wordSheet(k, isPhrase) {
  const rec = (isPhrase ? S.phrases : S.words).get(k); const s = rec ? rec.s : 0;
  const defs = isPhrase ? (lookupPhrase(k.split(' ')) || {}).defs : defsFor(k);
  const sh = $('#sheet');
  sh.innerHTML = `<div><div class="sh-head"><div class="sh-word">${esc(k)}</div><button id="say">Listen</button><button id="shClose">✕</button></div>${defsHtml(defs)}
   <input id="note" placeholder="Your own meaning or note (optional)" value="${esc(rec && rec.t || '')}">
   <div class="status two">${(isPhrase ? [[1, 'Save phrase', 'b1', s > 0], [0, 'Not saved', '', s === 0]] : [[KNOWN, '✓ I know it', 'bk', isKnown(s)], [1, 'Not known yet', 'b1', !isKnown(s)]]).map(([v, l, c, on]) => `<button class="${c}${on ? ' on' : ''}" data-st="${v}">${l}</button>`).join('')}</div>
   <div class="row">${!isPhrase && isHard(k) ? '<button id="unhard" class="bh on">No longer hard</button>' : ''}<button id="forget">Reset to new</button></div></div>`;
  sh.classList.remove('mini'); document.body.classList.remove('sheetMini');
  sh.dataset.key = k; sh.dataset.phrase = isPhrase ? '1' : ''; sh.hidden = false;
}

/* ---------------- modal (import forms, backup) ---------------- */
function modal(html) { const m = $('#modal'); m.innerHTML = '<div>' + html + '</div>'; m.hidden = false; $('#scrim').hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#scrim').hidden = true; }
let progEl = null;
function progress(msg) { if (progEl) progEl.textContent = msg; }
async function runImport(fn) {
  modal('<div class="sh-head"><div class="sh-word">Importing…</div></div><p id="prog" class="note">Starting…</p>');
  progEl = $('#prog');
  try { await fn(); closeModal(); }
  catch (e) { console.error(e); modal(`<div class="sh-head"><div class="sh-word">Import failed</div><button data-close>✕</button></div><p class="err">${esc(e.message || e)}</p><button class="primary wide" data-close>OK</button>`); }
  progEl = null;
}
function backupModal() {
  const c = counts();
  modal(`<div class="sh-head"><div class="sh-word">Back up</div><button data-close>✕</button></div>
  <p class="note">The backup file holds your ${c.known} known words, ${c.learning} not-known words, saved phrases, and also your books, reading positions and bookmarks. Save one now and then to Files or iCloud Drive.</p>
  <div class="row"><button id="expBtn" class="primary">Save backup file</button></div>
  <h2>Restore</h2>
  <div class="row"><button id="impBtn">Restore from a backup</button></div>
  <p class="note">Restoring adds the books and known words from the file. It never removes words you already know.</p>
  <input type="file" id="restoreInput" accept=".json,application/json" hidden>
  <p id="bkMsg" class="note"></p>`);
}
async function exportBackup() {
  const texts = await Store.all('texts');
  const data = {app: 'lector', v: 2, at: new Date().toISOString(), words: [...S.words.values()], phrases: [...S.phrases.values()], lemmaPick: picksList(), progress: [...S.progress.values()], hard: [...S.hard.values()], settings: S.settings, texts};
  const blob = new Blob([JSON.stringify(data)], {type: 'application/json'}); const name = `lector-backup-${new Date().toISOString().slice(0, 10)}.json`;
  try {
    const file = new File([blob], name, {type: 'application/json'});
    if (navigator.canShare && navigator.canShare({files: [file]})) { await navigator.share({files: [file], title: name}); $('#bkMsg') && ($('#bkMsg').textContent = 'Backup ready: ' + name); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  $('#bkMsg') && ($('#bkMsg').textContent = 'Backup saved as ' + name);
}
async function restoreBackup(file, mode) {
  const d = JSON.parse(await file.text()); if (d.app !== 'lector') throw new Error('That is not a Lector backup file.');
  let words = d.words || [], phrases = d.phrases || [];
  words = words.map(r => ({...r, x: 0})); phrases = phrases.map(r => ({...r, x: 0})); // a backup can add words, never un-know them
  await mergeIn(words, phrases, d.lemmaPick || [], d.progress || [], (d.hard || []).filter(h => h.on));
  let books = 0;
  if (d.texts && d.texts.length) {
    const have = new Set((await Store.all('texts')).map(t => t.fp || t.k));
    for (const t of d.texts) { upgradeText(t); if (!have.has(t.fp) && !have.has(t.k)) { await Store.put('texts', t); books++; } }
  }
  await refreshLibrary(); Sync.soon();
  const bk = books ? ` and added ${books} book${books > 1 ? 's' : ''}` : '';
  return `Restored ${words.length} words${bk}. Nothing you already know was removed.`;
}

/* ---------------- merge (used by restore and sync): adds only, newest note wins ---------------- */
const picksList = () => [...S.lemmaPick].map(([a, b]) => [a, b, S.pickD.get(a) || 0]);
async function mergeIn(words, phrases, picks, progress = [], hard = [], lib = []) {
  let changed = 0, localNewer = false;
  // Add-only: a known word or saved phrase is never lost in a merge. The only exception is a newer
  // "Not known yet" / "Reset" that you tapped yourself on some device (marked x).
  const one = async (map, store, list, kept) => {
    const seen = new Set(); const put = [];
    for (const r of list) {
      if (!r || !r.k) continue; seen.add(r.k);
      const mine = map.get(r.k); const rd = r.d || 0, md = mine ? mine.d || 0 : -1, rs = r.s || 0;
      let theirs;
      if (!mine) theirs = true;
      else if (kept(rs) !== kept(mine.s)) theirs = kept(rs) ? !(mine.x && md > rd) : !!(r.x && rd > md);
      else theirs = rd > md || (rd === md && (rs > mine.s || (rs === mine.s && (r.t || '') > (mine.t || ''))));
      if (theirs) { const v = {k: r.k, s: rs, t: r.t || '', d: rd}; if (r.x && !kept(rs)) v.x = 1; map.set(r.k, v); put.push(v); }
      else if (md > rd || mine.s !== rs || (mine.t || '') !== (r.t || '')) localNewer = true;
    }
    for (const k of map.keys()) if (!seen.has(k)) localNewer = true;
    if (put.length) { await Store.putMany(store, put); changed += put.length; }
  };
  await one(S.words, 'words', words, isKnown); await one(S.phrases, 'phrases', phrases, v => v > 0);
  // which dictionary word a spelling belongs to (older files have no date)
  let pickChanged = false; const seenP = new Set();
  for (const [a, b, d0] of picks) {
    if (!a || !b) continue; seenP.add(a); const d = d0 || 0;
    const mb = S.lemmaPick.get(a), md = S.lemmaPick.has(a) ? S.pickD.get(a) || 0 : -1;
    if (mb === undefined || d > md || (d === md && b !== mb && b > mb)) { if (mb !== b || md !== d) { S.lemmaPick.set(a, b); S.pickD.set(a, d); pickChanged = true; } }
    else if (md > d || mb !== b) localNewer = true;
  }
  for (const a of S.lemmaPick.keys()) if (!seenP.has(a)) localNewer = true;
  if (pickChanged) { await Store.put('meta', {k: 'lemmaPick', v: picksList()}); changed++; }
  // reading positions and bookmarks, per book fingerprint
  let progChanged = false; const seenB = new Set();
  for (const r of progress) {
    if (!r || !r.k) continue; seenB.add(r.k); const mine = S.progress.get(r.k);
    if (!mine || (r.d || 0) > (mine.d || 0)) { S.progress.set(r.k, r); progChanged = true; }
    else if ((mine.d || 0) > (r.d || 0)) localNewer = true;
  }
  for (const k of S.progress.keys()) if (!seenB.has(k)) localNewer = true;
  if (progChanged) {
    await Store.put('meta', {k: 'progress', v: [...S.progress.values()]});
    if (!$('#libraryView').hidden) renderLibrary();
  }
  // hard words: newest change wins; they are only switched off by your own tap on "No longer hard"
  let hardChanged = false; const seenH = new Set();
  for (const r of hard) {
    if (!r || !r.k) continue; seenH.add(r.k); const mine = S.hard.get(r.k);
    if (!mine || (r.d || 0) > (mine.d || 0)) { S.hard.set(r.k, r); hardChanged = true; }
    else if ((mine.d || 0) > (r.d || 0)) localNewer = true;
  }
  for (const k of S.hard.keys()) if (!seenH.has(k)) localNewer = true;
  if (hardChanged) { await Store.put('meta', {k: 'hard', v: [...S.hard.values()]}); changed++; }
  // library list: only ever grows
  let libChanged = false; const seenL = new Set();
  const recat = [];
  for (const r of lib) {
    if (!r || !r.k) continue; seenL.add(r.k); const mine = S.lib.get(r.k);
    if (!mine) { const v = {k: r.k, ti: r.ti || '', d: r.d || 0}; if (r.cd) { v.c = r.c || ''; v.cd = r.cd; } S.lib.set(r.k, v); libChanged = true; if (r.cd) recat.push(v); }
    else if ((r.cd || 0) > (mine.cd || 0)) { mine.c = r.c || ''; mine.cd = r.cd; libChanged = true; recat.push(mine); } // newest category choice wins
    else if ((mine.cd || 0) > (r.cd || 0)) localNewer = true;
  }
  for (const k of S.lib.keys()) if (!seenL.has(k)) localNewer = true;
  if (recat.length) { // move the matching items on this device too
    const byKey = new Map(recat.map(e => [e.k, e]));
    for (const t of await Store.all('texts')) { const e = byKey.get(libKey(t)); if (!e) continue; const c = CATS.includes(e.c) ? e.c : undefined; if (t.cat !== c) { if (c) t.cat = c; else delete t.cat; await Store.put('texts', t); } }
    await refreshLibrary();
  }
  if (libChanged) { await Store.put('meta', {k: 'lib', v: [...S.lib.values()]}); setTimeout(fetchLibrary, 0); }
  if (changed) { keyCache.clear(); if (S.cur && !$('#readerView').hidden) { S.tokens.forEach(t => t.k = keyFor(t.w)); refreshColours(); } }
  return {changed: changed + (progChanged ? 1 : 0), localNewer};
}

/* ---------------- sync between devices through a private GitHub gist ---------------- */
const Sync = {
  FILE: 'lector-words.json', DESC: 'Lector word sync (keep this, the app uses it)',
  token: '', gistId: '', last: 0, busy: false, again: false, timer: null, err: '',
  async load() { const m = await Store.get('meta', 'sync'); if (m) Object.assign(this, {token: m.token || '', gistId: m.gistId || '', last: m.last || 0}); },
  async save() { await Store.put('meta', {k: 'sync', token: this.token, gistId: this.gistId, last: this.last}); },
  on() { return !!this.token; },
  soon(ms = 8000) { if (!this.on()) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), ms); },
  async api(path, opt = {}) {
    const r = await fetch('https://api.github.com' + path, {...opt, cache: 'no-store', headers: {'Authorization': 'Bearer ' + this.token, 'Accept': 'application/vnd.github+json', ...(opt.body ? {'Content-Type': 'application/json'} : {})}});
    if (r.status === 401) throw new Error('GitHub did not accept the sync code. It may have been typed wrong or expired.');
    if (r.status === 403 || r.status === 404) throw new Error('The sync code is missing the "gist" permission (GitHub said ' + r.status + ').');
    if (!r.ok) throw new Error('GitHub error ' + r.status);
    return r.json();
  },
  async findGist() {
    for (let p = 1; p <= 10; p++) {
      const list = await this.api('/gists?per_page=100&page=' + p);
      const g = list.find(g => g.files && g.files[this.FILE]); if (g) return g.id;
      if (list.length < 100) break;
    }
    return '';
  },
  pack() {
    const arr = m => [...m.values()].map(r => r.x ? [r.k, r.s, r.t || '', r.d || 0, 1] : [r.k, r.s, r.t || '', r.d || 0]);
    return JSON.stringify({app: 'lector', v: 1, at: new Date().toISOString(), w: arr(S.words), p: arr(S.phrases), lp: picksList(), b: [...S.progress.values()], h: [...S.hard.values()], l: [...S.lib.values()]});
  },
  async run() {
    if (!this.on()) return;
    if (this.busy) { this.again = true; return; }
    if (navigator.onLine === false) { this.err = 'Offline. Will sync when you are back online.'; this.show(); return; }
    this.busy = true; this.err = ''; this.show('Syncing…');
    try {
      if (!this.gistId) this.gistId = await this.findGist();
      let res = {changed: 0, localNewer: true};
      if (this.gistId) {
        const g = await this.api('/gists/' + this.gistId); const f = g.files[this.FILE];
        if (!f) throw new Error('The sync file is missing from your gist.');
        const txt = f.truncated ? await (await fetch(f.raw_url, {cache: 'no-store'})).text() : f.content;
        const d = JSON.parse(txt || '{}'); const un = a => (a || []).map(([k, s, t, dd, x]) => ({k, s, t, d: dd, x}));
        res = await mergeIn(un(d.w), un(d.p), d.lp || [], d.b || [], d.h || [], d.l || []);
      }
      if (!this.gistId) { const g = await this.api('/gists', {method: 'POST', body: JSON.stringify({description: this.DESC, public: false, files: {[this.FILE]: {content: this.pack()}}})}); this.gistId = g.id; }
      else if (res.localNewer) {
        await this.api('/gists/' + this.gistId, {method: 'PATCH', body: JSON.stringify({files: {[this.FILE]: {content: this.pack()}}})});
        // another device may have saved at the same moment and overwritten us: check again shortly
        if (!this.verifying) { this.verifying = true; setTimeout(() => { this.verifying = false; this.run(); }, 20000); }
      }
      this.last = Date.now(); await this.save();
      if (res.changed && !$('#libraryView').hidden) renderLibrary();
      if (res.changed && !$('#wordsView').hidden) renderWords();
    } catch (e) { this.err = e.message || String(e); }
    this.busy = false; this.show();
    if (this.again) { this.again = false; this.soon(1500); }
  },
  label() {
    if (!this.on()) return 'Sync: off';
    if (this.busy) return 'Syncing…';
    if (this.err) return 'Sync: problem';
    if (!this.last) return 'Sync: on';
    const m = Math.round((Date.now() - this.last) / 60000);
    return 'Synced ' + (m < 1 ? 'just now' : m < 60 ? m + ' min ago' : new Date(this.last).toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'}));
  },
  show() {
    const b = $('#syncBtn'); if (b) b.textContent = this.label();
    const st = $('#syncState'); if (st) st.innerHTML = this.err ? '<span class="err">' + esc(this.err) + '</span>' : esc(this.label());
  }
};
const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=Lector%20sync';
function syncModal() {
  if (!Sync.on()) return modal(`<div class="sh-head"><div class="sh-word">Sync your words</div><button data-close>✕</button></div>
  <p class="note">Keep your known words the same on your iPhone, iPad and Mac. They are stored in a private file on your GitHub account. Do this once on each device.</p>
  <ol class="steps">
   <li><a href="${TOKEN_URL}" target="_blank" rel="noopener">Open GitHub to make a sync code</a>. Sign in if asked.</li>
   <li>Set <b>Expiration</b> to <b>No expiration</b>. Leave only <b>gist</b> ticked. Tap <b>Generate token</b> at the bottom.</li>
   <li>Copy the code that starts with <b>ghp_</b> and paste it below. Save it somewhere safe too (for example in Notes), because you will paste the same code on your other device.</li>
  </ol>
  <form id="syncForm" class="form"><label for="syncTok">Sync code</label><input id="syncTok" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="ghp_…" required><button class="primary wide" style="margin-top:10px">Turn on sync</button></form>
  <p id="syncState" class="note"></p>`);
  modal(`<div class="sh-head"><div class="sh-word">Sync is on</div><button data-close>✕</button></div>
  <p class="note">Your words sync automatically a few seconds after each change, and whenever you open the app. Reading progress and books stay on each device.</p>
  <p id="syncState" class="note"></p>
  <div class="row"><button id="syncNow" class="primary">Sync now</button><button id="syncOff">Turn off on this device</button></div>`);
  Sync.show();
}

/* ---------------- toast ---------------- */
let toastT, toastFn;
function toast(m, actLabel, fn, ms) {
  const t = $('#toast'); t.innerHTML = esc(m) + (actLabel ? ` <button id="toastAct">${esc(actLabel)}</button>` : ''); t.hidden = false; toastFn = fn || null;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms || (actLabel ? 7000 : 2600));
}

/* ---------------- events ---------------- */
let longFired = false;
function showQuick() {
  const b = $('#quickBtn'); if (b) { b.classList.toggle('on', S.settings.quick); b.setAttribute('aria-pressed', S.settings.quick); }
}
function wire() {
  const fi = $('#fileInput');
  document.addEventListener('click', async e => {
    const t = e.target.closest('button, [data-open], .w, [data-wk], a'); if (!t) return;
    if (t.matches('[data-close]')) return closeModal();
    if (t.dataset.imp) {
      const kind = t.dataset.imp;
      if (kind === 'pdf' || kind === 'epub' || kind === 'txt' || kind === 'docx') {
        fi.accept = kind === 'pdf' ? '.pdf,application/pdf' : kind === 'epub' ? '.epub,application/epub+zip' : kind === 'docx' ? '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document' : '.txt,text/plain';
        fi.dataset.kind = kind; fi.value = ''; fi.click(); return;
      }
      if (kind === 'web') return modal(`<div class="sh-head"><div class="sh-word">Import a web page</div><button data-close>✕</button></div><form id="webForm" class="form"><label for="webUrl">Page address</label><input id="webUrl" type="url" inputmode="url" placeholder="https://elpais.com/…" required autocapitalize="off"><p class="note">Needs internet while importing. After that the article is saved for offline reading.</p><button class="primary wide">Import</button></form>`);
      if (kind === 'paste') return modal(`<div class="sh-head"><div class="sh-word">Paste text</div><button data-close>✕</button></div><form id="pasteForm" class="form"><label for="pTitle">Title</label><input id="pTitle" placeholder="My article"><label for="pText">Spanish text</label><textarea id="pText" rows="9" required></textarea><button class="primary wide" style="margin-top:10px">Add to library</button></form>`);
    }
    if (t.dataset.shelf) return addFromShelf(t.dataset.shelf, t);
    if (t.dataset.lv) { shelfLv = t.dataset.lv; try { localStorage.setItem('shelfLv', shelfLv); } catch (e) {} return renderShelf(); }
    if (t.dataset.open) return openText(t.dataset.open);
    if (t.dataset.cat) { libCat = t.dataset.cat; try { localStorage.setItem('libCat', libCat); } catch (e) {} return renderLibrary(); }
    if (t.dataset.move) return catModal(t.dataset.move);
    if (t.dataset.setcat) return setCat(t.dataset.id, t.dataset.setcat);
    if (t.dataset.del) {
      if (t.dataset.armed) { const gone = S.texts.find(x => x.k === t.dataset.del); const lk = gone && libKey(gone); if (lk) { libHidden.add(lk); await saveHidden(); } await Store.del('texts', t.dataset.del); return refreshLibrary(); }
      t.dataset.armed = '1'; t.textContent = 'Tap again to delete'; setTimeout(() => { if (t.isConnected) { delete t.dataset.armed; t.textContent = 'Delete'; } }, 3000); return;
    }
    if (t.classList.contains('w')) {
      if (longFired) { longFired = false; return; }
      const i = +t.dataset.i; if (S.settings.quick) return quickTap(i);
      // double-click / double-tap a word = mark it known (the first tap already opened it)
      const now = Date.now();
      // a double-tap, or a second tap on the word whose meaning is open = mark it known (Undo in the toast)
      const again = S.sel && S.sel.a === i && S.sel.b === i && !$('#sheet').hidden;
      if ((lastTap && lastTap.i === i && now - lastTap.t < 400) || again) { const lt = lastTap && lastTap.i === i ? lastTap : null; lastTap = null; return dblKnown(i, lt ? lt.prev : (S.words.get(S.tokens[i].k) ? {...S.words.get(S.tokens[i].k)} : null)); }
      const k0 = S.tokens[i] && S.tokens[i].k; lastTap = {i, t: now, prev: k0 && S.words.get(k0) ? {...S.words.get(k0)} : null};
      return onTap(i);
    }
    if (t.dataset.wk !== undefined) return wordSheet(t.dataset.wk, !!t.dataset.ph);
    if (t.dataset.gopara !== undefined) { closeModal(); return gotoPara(+t.dataset.gopara); }
    if (t.dataset.toc) return tocModal(t.dataset.toc);
    if (t.dataset.unmark !== undefined) { const c = S.cur; c.marks.splice(+t.dataset.unmark, 1); showMark(); await Store.put('texts', c); saveProgress(c, true); return tocModal('bm'); }
    switch (t.id) {
      case 'backBtn': if (!$('#readerView').hidden) S.cur = null; show('libraryView'); return refreshLibrary();
      case 'prevBtn': return gotoPage(S.pageIdx - 1);
      case 'nextBtn': return gotoPage(S.pageIdx + 1);
      case 'doneBtn': closeModal(); return finishPage();
      case 'dictNames': S.settings.dictNames = S.settings.dictNames === false; await Store.put('meta', {k: 'settings', v: S.settings}); refreshColours(); toast(S.settings.dictNames ? 'Words not in the dictionary are treated as names' : 'Words not in the dictionary are coloured'); return tocModal($('#modal').dataset.tab);
      case 'fsUp': case 'fsDown': S.settings.fs = Math.max(15, Math.min(32, S.settings.fs + (t.id === 'fsUp' ? 2 : -2))); $('#page').style.setProperty('--fs', S.settings.fs + 'px'); toast('Text size ' + S.settings.fs); return Store.put('meta', {k: 'settings', v: S.settings});
      case 'statBtn':
      case 'wordsBtn': show('wordsView'); $('#barTitle').textContent = 'Your words'; return renderWords();
      case 'backupBtn': return backupModal();
      case 'expBtn': return exportBackup();
      case 'impBtn': $('#restoreInput').dataset.mode = 'add'; return $('#restoreInput').click();
      case 'tocBtn': closeSheet(); return tocModal();
      case 'markBtn': return toggleMark();
      case 'pgGo': { const n = +$('#pgNum').value; closeModal(); return gotoPage(Math.round(n) - 1); }
      case 'bulkBtn': return bulkKnown();
      case 'toastAct': $('#toast').hidden = true; if (toastFn) { const f = toastFn; toastFn = null; return f(); } return;
      case 'quickBtn': S.settings.quick = !S.settings.quick; Store.put('meta', {k: 'settings', v: S.settings}); closeSheet(); toast(S.settings.quick ? 'Quick mark on: tap = known, hold = meaning' : 'Quick mark off'); return showQuick();
      case 'syncBtn': return syncModal();
      case 'syncNow': return Sync.run();
      case 'syncOff': if (t.dataset.armed) { Sync.token = ''; Sync.gistId = ''; Sync.last = 0; Sync.err = ''; await Sync.save(); Sync.show(); return syncModal(); } t.dataset.armed = '1'; t.textContent = 'Tap again to turn off'; return;
      case 'shClose': return closeSheet();
      case 'shExpand': return setSheetBig(true);
      case 'shShrink': return setSheetBig(false);
      case 'say': { const sh = $('#sheet'); return speak(S.sel ? phraseText() : sh.dataset.key); }
      case 'sentSay': return speak(sentenceAround(S.sel.a));
      case 'sentTr': return translateOnline(sentenceAround(S.sel.a), $('#sentEn'));
      case 'forget': { const sh = $('#sheet'); await setStatus(sh.dataset.key, 0, !!sh.dataset.phrase); closeSheet(); return renderWords(); }
    }
    if (t.id === 'unsavePh') { const k = $('#sheet').dataset.key; await setStatus(k, 0, true); refreshColours(); return renderSheet(); }
    if (t.id === 'knowEach') return knowEachWord();
    if (t.id === 'hardBtn') return toggleHard();
    if (t.id === 'libRetry') { libFailed.clear(); return fetchLibrary(); }
    if (t.id === 'unhard') { const k = $('#sheet').dataset.key; await setHard(k, false); renderWords(); return wordSheet(k, false); }
    if (t.dataset.hardgo) return openHard(t.dataset.hardgo);
    if (t.dataset.lemma) { // user picked which word this form belongs to
      const low = S.tokens[S.sel.a].w.toLowerCase().normalize('NFC'); S.lemmaPick.set(low, t.dataset.lemma); S.pickD.set(low, Date.now());
      await Store.put('meta', {k: 'lemmaPick', v: picksList()}); Sync.soon();
      S.tokens.forEach(x => { if (x.w.toLowerCase().normalize('NFC') === low) x.k = t.dataset.lemma; });
      refreshColours(); return renderSheet();
    }
    if (t.dataset.st) {
      const sh = $('#sheet'); const k = sh.dataset.key; const ph = !!sh.dataset.phrase; const v = +t.dataset.st;
      if (!ph) { if (v === KNOWN) { if (!S.session.has(k)) S.session.set(k, statusOf(k)); } else S.session.delete(k); } // marked known this session = yellow
      await setStatus(k, v, ph);
      if (!$('#readerView').hidden) { refreshColours(); renderSheet(); }
      else { renderWords(); wordSheet(k, ph); }
      return;
    }
  });
  document.addEventListener('change', async e => {
    if (e.target.id === 'note') { const sh = $('#sheet'); await setNote(sh.dataset.key, e.target.value.trim(), !!sh.dataset.phrase); if (!$('#readerView').hidden) refreshColours(); }
    if (e.target.id === 'fileInput' && e.target.files[0]) {
      const f = e.target.files[0]; const kind = /\.epub$/i.test(f.name) ? 'epub' : /\.pdf$/i.test(f.name) ? 'pdf' : /\.docx$/i.test(f.name) ? 'docx' : e.target.dataset.kind;
      runImport(() => kind === 'pdf' ? importPDF(f) : kind === 'epub' ? importEPUB(f) : kind === 'docx' ? importDOCX(f) : f.text().then(tx => importPlain(f.name.replace(/\.\w+$/, ''), tx, 'Text')));
    }
    if (e.target.id === 'restoreInput' && e.target.files[0]) {
      try { $('#bkMsg').textContent = 'Restoring…'; $('#bkMsg').textContent = await restoreBackup(e.target.files[0], e.target.dataset.mode); e.target.value = ''; } catch (err) { $('#bkMsg').innerHTML = '<span class="err">' + esc(err.message) + '</span>'; }
    }
    if (e.target.id === 'wordFilter' || e.target.id === 'wordSort') renderWords();
  });
  $('#wordSearch').addEventListener('input', renderWords);
  let findT = null;
  document.addEventListener('input', e => {
    if (e.target.id === 'pgSlider') { $('#pgNum').value = e.target.value; }
    if (e.target.id === 'findQ') { clearTimeout(findT); findT = setTimeout(() => findInBook(e.target.value), 250); }
  });
  let scrT = null; document.addEventListener('scroll', () => { clearTimeout(scrT); scrT = setTimeout(onScrollSave, 400); }, {passive: true, capture: true});
  document.addEventListener('submit', e => {
    e.preventDefault();
    if (e.target.id === 'findForm') { findInBook($('#findQ').value); return; }
    if (e.target.id === 'webForm') { const u = $('#webUrl').value.trim(); runImport(() => importWeb(u)); }
    if (e.target.id === 'syncForm') {
      const tok = $('#syncTok').value.trim();
      if (!/^(ghp_|github_pat_)\w{20,}/.test(tok)) { $('#syncState').innerHTML = '<span class="err">That does not look like a GitHub code. It should start with ghp_</span>'; return; }
      Sync.token = tok; Sync.gistId = ''; Sync.save().then(() => Sync.run()).then(() => { if (Sync.err) { $('#syncState').innerHTML = '<span class="err">' + esc(Sync.err) + '</span>'; Sync.token = ''; Sync.save(); } else { toast('Sync is on'); syncModal(); } });
      return;
    }
    if (e.target.id === 'pasteForm') { const ti = $('#pTitle').value.trim(), tx = $('#pText').value; runImport(() => importPlain(ti || tx.trim().split(/\s+/).slice(0, 6).join(' '), tx, 'Pasted')); }
  });
  $('#scrim').addEventListener('click', closeModal);
  // keyboard (Mac): Q toggles Quick mark while reading
  document.addEventListener('keydown', e => {
    if (!e.metaKey && !e.ctrlKey && e.key && e.key.length === 1) document.body.classList.add('haskb'); // a keyboard is attached (e.g. iPad): show the hotkey letters
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
    if ((e.key === 'q' || e.key === 'Q') && !$('#readerView').hidden) { e.preventDefault(); const qb = $('#quickBtn'); if (qb) qb.click(); }
    // A: mark the word in the open meaning panel as known and close the panel
    if ((e.key === 'a' || e.key === 'A') && !$('#readerView').hidden && !$('#sheet').hidden) {
      if ($('#sheet').dataset.phrase) { e.preventDefault(); knowEachWord(); }
      else { const kb = $('#sheet [data-st="' + KNOWN + '"]'); if (kb) { e.preventDefault(); kb.click(); } }
    }
    if ((e.key === 'e' || e.key === 'E') && !$('#readerView').hidden && !$('#sheet').hidden && !$('#sheet').dataset.phrase) { e.preventDefault(); toggleHard(); }
    if ((e.key === 'n' || e.key === 'N') && !$('#readerView').hidden && !$('#sheet').hidden && !$('#sheet').dataset.phrase) { const nb = $('#sheet [data-st="' + IGNORED + '"]'); if (nb) { e.preventDefault(); nb.click(); } }
    if ((e.key === 'p' || e.key === 'P') && !$('#readerView').hidden && !$('#sheet').hidden && $('#sheet').dataset.phrase) { const pb = $('#sheet [data-st="1"]'); if (pb) { e.preventDefault(); pb.click(); } }
  });
  // Select a phrase by dragging across words. Mouse: press and drag. Touch: hold a word, then drag.
  // Holding a word without dragging opens its meaning (useful in Quick mark mode, where a tap marks it known).
  let lpT = null, lpX = 0, lpY = 0, drag = null;
  const pg = $('#page');
  const wordAt = (x, y) => { const el = document.elementFromPoint(x, y); const w = el && el.closest && el.closest('#page .w'); return w ? +w.dataset.i : null; };
  const showDrag = () => { S.sel = {a: Math.min(drag.a, drag.cur), b: Math.max(drag.a, drag.cur)}; markSel(); };
  pg.addEventListener('pointerdown', e => {
    const w = e.target.closest('.w'); if (!w || (e.pointerType === 'mouse' && e.button !== 0)) return;
    lpX = e.clientX; lpY = e.clientY; clearTimeout(lpT); longFired = false;
    drag = {a: +w.dataset.i, cur: +w.dataset.i, touch: e.pointerType !== 'mouse', active: false};
    if (drag.touch) lpT = setTimeout(() => { if (!drag) return; drag.active = true; longFired = true; try { navigator.vibrate && navigator.vibrate(8); } catch (x) {} showDrag(); }, 380);
  });
  pg.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.abs(e.clientX - lpX) + Math.abs(e.clientY - lpY) < 8) return;
      if (drag.touch) { clearTimeout(lpT); drag = null; return; } // a finger moving straight away is scrolling
      drag.active = true; longFired = true;
    }
    const i = wordAt(e.clientX, e.clientY);
    if (i != null && S.tokens[i] && S.tokens[i].p === S.tokens[drag.a].p && Math.abs(i - drag.a) < 16 && i !== drag.cur) { drag.cur = i; showDrag(); }
  });
  const endDrag = () => {
    clearTimeout(lpT); const d = drag; drag = null;
    if (!d || !d.active) return;
    const a = Math.min(d.a, d.cur), b = Math.max(d.a, d.cur);
    if (a === b) { S.sel = null; onTap(a); } else { if (dictBusy()) return; S.sel = {a, b}; markSel(); renderSheet(); }
  };
  pg.addEventListener('pointerup', endDrag);
  pg.addEventListener('pointercancel', () => { clearTimeout(lpT); if (drag && drag.active) endDrag(); drag = null; });
  // while a touch selection is running, stop the page from scrolling
  pg.addEventListener('touchmove', e => { if (drag && drag.active) e.preventDefault(); }, {passive: false});
  pg.addEventListener('contextmenu', e => e.preventDefault());

  /* Swipe to turn pages, like a book app on iPhone: swipe left = next page, right = previous. The page follows the finger
     and the neighbouring page slides in beside it; let go past a third of the screen, or flick, to turn. A mostly vertical
     move scrolls the text as before; holding a word to select a phrase, and touches that start at the very edge of the
     screen (Safari's back swipe), are left alone. With Reduce Motion on, a swipe turns the page without the slide. */
  const rv = RV(); const chap = $('#chapNow');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let sw = null, anim = null, noClickUntil = 0, curX = 0;
  const peek = document.createElement('div'); peek.className = 'peek'; peek.setAttribute('aria-hidden', 'true'); peek.hidden = true;
  peek.innerHTML = '<div class="chapnow"></div><article class="page" lang="es"></article>'; document.body.appendChild(peek);
  const setX = (x, ms, ease) => {
    curX = x; const tr = ms ? `transform ${ms}ms ${ease || 'cubic-bezier(.25,.8,.3,1)'}` : 'none';
    for (const el of [chap, pg, peek]) { el.style.transition = tr; el.style.transform = x ? `translate3d(${x}px,0,0)` : ''; }
  };
  const showPeek = dir => { // draw the page that would come next, just off screen on that side
    const idx = S.pageIdx + dir; peek.dataset.dir = dir;
    if (idx < 0 || idx >= S.cur.pages.length) { peek.hidden = true; return false; }
    const {html, toks} = pageHtml(idx); const art = peek.lastChild; art.style.setProperty('--fs', S.settings.fs + 'px'); art.innerHTML = html; markPhrases(art, toks);
    const ch = chapterAt(S.cur, S.cur.pages[idx][0]); peek.firstChild.textContent = ch ? ch.title : '';
    const r = rv.getBoundingClientRect(), c = chap.getBoundingClientRect(); const padT = parseFloat(getComputedStyle(rv).paddingTop) || 0;
    // fixed on screen where the page's top line sits after turning (scrolled to the top), one screen width to the side
    Object.assign(peek.style, {top: (r.top + padT) + 'px', left: (c.left - curX + dir * r.width) + 'px', width: c.width + 'px', height: Math.max(0, r.height - padT) + 'px'});
    peek.hidden = false; return true;
  };
  const finish = () => { // end a running slide straight away (a new swipe or a button press arrived)
    if (!anim) return; const a = anim; anim = null; clearTimeout(a.t);
    setX(0); peek.hidden = true; if (a.dir) gotoPage(S.pageIdx + a.dir);
  };
  const settle = (dir, from, v) => { // dir 0 = spring back
    const W = rv.clientWidth; const to = dir ? -dir * W : 0; const dist = Math.abs(to - from);
    const ms = Math.round(Math.max(140, Math.min(320, dist / Math.max(Math.abs(v), 1.6))));
    anim = {dir, t: setTimeout(finish, ms + 40)}; setX(to, ms);
  };
  rv.addEventListener('touchstart', e => {
    finish();
    if (e.touches.length !== 1 || !S.cur || e.target.closest('.pageNav')) { sw = null; return; }
    const t = e.touches[0]; const edge = 22;
    if (t.clientX < edge || t.clientX > innerWidth - edge) { sw = null; return; } // leave Safari's back / forward swipe alone
    sw = {x: t.clientX, y: t.clientY, dx: 0, mode: '', pts: [{x: t.clientX, t: e.timeStamp}]};
  }, {passive: true});
  rv.addEventListener('touchmove', e => {
    if (!sw) return; if (e.touches.length !== 1) { if (sw.mode === 'h') settle(0, sw.dx, 0); sw = null; return; }
    const t = e.touches[0]; const dx = t.clientX - sw.x, dy = t.clientY - sw.y;
    if (!sw.mode) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (drag && drag.active) { sw = null; return; } // a phrase selection is running
      if (Math.abs(dx) < Math.abs(dy) * 1.2) { sw = null; return; } // vertical: normal scrolling
      sw.mode = 'h'; sw.x = t.clientX; clearTimeout(lpT); drag = null; // start from here so the page doesn't jump
      sw.dir = dx < 0 ? 1 : -1; sw.can = calm.matches ? false : showPeek(sw.dir);
    }
    e.preventDefault();
    const d = t.clientX - sw.x; sw.dx = d;
    sw.pts.push({x: t.clientX, t: e.timeStamp}); if (sw.pts.length > 6) sw.pts.shift();
    if (calm.matches) return;
    const dir = d < 0 ? 1 : -1;
    if (dir !== sw.dir && d !== 0) { sw.dir = dir; sw.can = showPeek(dir); }
    setX(sw.can ? d : d * 0.25); // at the first or last page it only gives a little
  }, {passive: false});
  const swEnd = e => {
    const s = sw; sw = null; if (!s || s.mode !== 'h') return;
    noClickUntil = Date.now() + 400;
    const p = s.pts, a = p[0], b = p[p.length - 1]; const v = b.t > a.t ? (b.x - a.x) / (b.t - a.t) : 0; // px per ms
    const W = rv.clientWidth; const dir = s.dx < 0 ? 1 : -1;
    const ok = S.pageIdx + dir >= 0 && S.pageIdx + dir < S.cur.pages.length;
    const go = ok && e.type === 'touchend' && (Math.abs(s.dx) > W / 3 || (Math.abs(v) > 0.35 && Math.sign(v) === Math.sign(s.dx) && Math.abs(s.dx) > 24));
    if (calm.matches) { if (go) gotoPage(S.pageIdx + dir); return; }
    settle(go ? dir : 0, s.dx, v);
  };
  rv.addEventListener('touchend', swEnd); rv.addEventListener('touchcancel', swEnd);
  // a swipe is not a tap: don't let it open a word
  rv.addEventListener('click', e => { if (Date.now() < noClickUntil && !e.target.closest('.pageNav')) { e.stopPropagation(); e.preventDefault(); } }, true);
  for (const id of ['prevBtn', 'nextBtn']) $('#' + id).addEventListener('pointerdown', finish);
}
async function bulkKnown() {
  if (dictBusy()) return;
  const ws = $('#bulkText').value.split(/[\s,;]+/).map(w => w.trim()).filter(w => /\p{L}/u.test(w));
  const now = Date.now(); const recs = [], ks = [], prev = [];
  for (const w of ws) { const k = keyFor(w); if (ks.includes(k)) continue; ks.push(k); prev.push(S.words.get(k) ? {...S.words.get(k)} : null); const r = S.words.get(k) || {k, t: ''}; r.s = KNOWN; r.d = now; S.words.set(k, r); recs.push(r); }
  await Store.putMany('words', recs); Sync.soon(); $('#bulkText').value = ''; toast(`${recs.length} words marked known`, 'Undo', () => undoMark(ks, prev)); renderWords();
}

/* ---------------- sample text so the first open is not empty ---------------- */
const SAMPLE = {title: 'Muestra: Un café en Madrid', paras: [
  '§ Un café en Madrid',
  'Cada mañana, Lucía sale de casa a las ocho y camina hasta un pequeño café que está en la esquina de su calle. El dueño se llama Andrés y siempre la saluda con una sonrisa. «¿Lo de siempre?», le pregunta, y ella asiente mientras busca una mesa junto a la ventana.',
  'Le gusta mirar a la gente que pasa. Hay estudiantes que corren porque llegan tarde, ancianos que pasean despacio con sus perros y turistas que miran el mapa sin entender nada. Lucía piensa que cada persona tiene una historia, y a veces se las inventa mientras toma el café.',
  'Aquel martes, sin embargo, ocurrió algo diferente. Un hombre mayor se sentó frente a ella y, sin decir una palabra, dejó un libro viejo sobre la mesa. Tenía las tapas gastadas y olía a polvo. Cuando Lucía levantó la vista para preguntarle qué quería, el hombre ya se había ido.',
  'Abrió el libro con cuidado. En la primera página alguien había escrito a mano: «Para quien sepa leer entre líneas». Lucía sonrió. No sabía todavía que aquel libro iba a cambiarle la vida.',
  '§ Don Quijote de la Mancha (Cervantes, 1605)',
  'En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo de los de lanza en astillero, adarga antigua, rocín flaco y galgo corredor. Una olla de algo más vaca que carnero, salpicón las más noches, duelos y quebrantos los sábados, lentejas los viernes, algún palomino de añadidura los domingos, consumían las tres partes de su hacienda.'
]};

/* ---------------- boot ---------------- */
async function boot() {
  await Store.open();
  const [ws, ps, meta] = await Promise.all([Store.all('words'), Store.all('phrases'), Store.all('meta')]);
  ws.forEach(r => S.words.set(r.k, r)); ps.forEach(r => S.phrases.set(r.k, r));
  for (const m of meta) { if (m.k === 'settings') Object.assign(S.settings, m.v); if (m.k === 'lemmaPick') m.v.forEach(([a, b, d]) => { S.lemmaPick.set(a, b); S.pickD.set(a, d || 0); }); if (m.k === 'progress') m.v.forEach(r => S.progress.set(r.k, r)); if (m.k === 'hard') m.v.forEach(r => S.hard.set(r.k, r)); if (m.k === 'lib') m.v.forEach(r => S.lib.set(r.k, r)); if (m.k === 'libHidden') libHidden = new Set(m.v); }
  await Sync.load();
  $('#appVer').textContent = 'Lector v' + VERSION;
  wire();
  await refreshLibrary();
  loadShelf().then(async () => { await backfillLib(); fetchLibrary(); });
  Sync.show();
  if (Sync.on()) Sync.run();
  window.addEventListener('online', () => { Sync.soon(500); setTimeout(fetchLibrary, 1500); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Sync.soon(300); else { if (S.cur && !$('#readerView').hidden) { onScrollSave(); saveProgress(S.cur, true); } if (Sync.timer) { clearTimeout(Sync.timer); Sync.run(); } } });
  setInterval(() => { if (document.visibilityState === 'visible') { Sync.show(); Sync.soon(0); } }, 120000);
  if (!S.texts.length && !meta.some(m => m.k === 'seeded')) {
    const paras = splitLong(SAMPLE.paras);
    await Store.put('texts', {k: 'sample', title: SAMPLE.title, source: 'Sample', added: Date.now(), paras, pages: paginate(paras, 400), page: 0});
    await Store.put('meta', {k: 'seeded', v: 1}); await refreshLibrary();
  }
  if (!Store.db) $('#dictStatus').innerHTML = '<span class="err">This browser is not letting the app save data, so your words will be lost when you close it.</span>';
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadSW = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(reg => { setInterval(() => reg.update().catch(() => {}), 30 * 60000); }).catch(() => {});
    // a new version finished installing: offer to switch to it now
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW) toast('Lector has been updated.', 'Reload', () => location.reload(), 60000); });
  }
  // on iPhone, Safari and the Home Screen app keep separate data: nudge towards the icon
  const iOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (iOS && !navigator.standalone && !window.matchMedia('(display-mode: standalone)').matches) {
    $('#installNote').hidden = false;
    $('#installNote').innerHTML = 'Tip: on iPhone or iPad, add Lector to your Home Screen (Share button, then <b>Add to Home Screen</b>) and always open it from that icon. Safari and the icon keep separate words and books.';
  }
  loadDict();
}
boot();
window.__lector = {S, Dict, candidates, keyFor, Sync};
})();
