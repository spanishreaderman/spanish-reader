/* Lector: offline Spanish reader. Plain JS, no build step. */
(() => {
'use strict';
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
    if (S.cur) renderPage();
  } catch (e) {
    st.innerHTML = '<span class="err">The dictionary could not load (' + esc(e.message) + '). Word colours still work; translations need the dictionary.</span>';
  }
}
const rankOf = w => Dict.rank.has(w) ? Dict.rank.get(w) : 1e9;
const FORM_OF = /\b(plural|feminine|masculine|singular|form|inflection|participle|gerund|diminutive|augmentative|superlative|spelling)\b[^"]* of "?[^"]+"?$/i;
function isOnlyFormOf(entry) { return entry.every(p => p.slice(1).every(g => FORM_OF.test(g))); }
const stripAcc = s => s.replace(/[áéíóú]/g, c => 'aeiou'['áéíóú'.indexOf(c)]);
function lemmasOf(w) {
  const out = [];
  const own = Dict.dict && Dict.dict[w];
  const fl = Dict.forms.get(w); const from = fl ? (typeof fl === 'string' ? [fl] : fl) : [];
  if (own && !isOnlyFormOf(own)) out.push(w);
  for (const l of from) if (!out.includes(l)) out.push(l);
  out.sort((a, b) => rankOf(a) - rankOf(b));
  if (!out.length && own) out.push(w);
  return out;
}
function candidates(raw) {
  const w = raw.toLowerCase().normalize('NFC').replace(/’/g, "'");
  if (!Dict.ready) return [w];
  let c = lemmasOf(w);
  if (!c.length) { // clitic pronouns attached to verbs: dámelo, decirte, comiéndoselo
    let base = w;
    for (let i = 0; i < 3 && !c.length; i++) {
      const m = /^(.{2,}?)(nos|los|las|les|me|te|se|os|lo|la|le)$/.exec(base);
      if (!m) break; base = m[1];
      for (const b of [base, stripAcc(base)]) { c = lemmasOf(b).filter(l => /(ar|er|ir|ír)(se)?$/.test(l)); if (c.length) break; }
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
  const r = map.get(k) || {k, t: ''}; r.s = s; r.d = Date.now(); map.set(k, r); await Store.put(store, r); Sync.soon();
}
async function setNote(k, t, isPhrase) {
  const map = isPhrase ? S.phrases : S.words; const store = isPhrase ? 'phrases' : 'words';
  const r = map.get(k) || {k, s: isPhrase ? 1 : 0}; r.t = t; r.d = Date.now(); map.set(k, r); await Store.put(store, r); Sync.soon();
}

/* ---------------- text model ---------------- */
function splitLong(paras) { // keep paragraphs manageable for paging
  const out = [];
  for (let p of paras) {
    p = p.replace(/\s+/g, ' ').trim(); if (!p) continue;
    const words = p.split(' ');
    if (words.length <= 220) { out.push(p); continue; }
    const sents = p.match(/[^.!?…]+[.!?…»”"]*\s*/g) || [p]; let buf = '';
    for (const s of sents) { if ((buf + s).split(' ').length > 180 && buf) { out.push(buf.trim()); buf = ''; } buf += s; }
    if (buf.trim()) out.push(buf.trim());
  }
  return out;
}
function paginate(paras, target = 260) {
  const pages = []; let cur = [], n = 0;
  paras.forEach((p, i) => { const c = p.split(' ').length; if (n + c > target && cur.length) { pages.push(cur); cur = []; n = 0; } cur.push(i); n += c; });
  if (cur.length) pages.push(cur);
  return pages.map(a => [a[0], a[a.length - 1] + 1]);
}
async function addText(title, paras, source) {
  paras = splitLong(paras);
  if (!paras.join('').match(WORD_RE)) throw new Error('No readable text was found. If this is a scanned PDF (photos of pages), it has no text layer to read yet.');
  const id = 't' + Date.now().toString(36);
  const t = {k: id, title: (title || 'Untitled').slice(0, 140), source: source || '', added: Date.now(), paras, pages: paginate(paras), page: 0};
  await Store.put('texts', t);
  await refreshLibrary();
  openText(id);
}

/* ---------------- importers ---------------- */
async function importPDF(file) {
  if (!window.pdfjsLib) throw new Error('PDF reader did not load.');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const pdf = await pdfjsLib.getDocument({data: await file.arrayBuffer()}).promise;
  const paras = []; let para = '';
  const endSent = /[.!?…:»”"]$/;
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
    const clean = lines.map(l => ({...l, t: l.t.replace(/\s+/g, ' ').trim()})).filter(l => l.t && !/^\d{1,4}$/.test(l.t));
    const gaps = []; for (let i = 1; i < clean.length; i++) gaps.push(Math.abs(clean[i - 1].y - clean[i].y));
    const med = gaps.length ? gaps.slice().sort((a, b) => a - b)[gaps.length >> 1] : 12;
    const lens = clean.map(l => l.t.length).sort((a, b) => a - b); const medLen = lens.length ? lens[lens.length >> 1] : 60;
    const minX = Math.min(...clean.map(l => l.x));
    clean.forEach((l, i) => {
      const gap = i ? Math.abs(clean[i - 1].y - l.y) : 0;
      const prev = i ? clean[i - 1] : null;
      const brk = i && (gap > med * 1.45 || (prev.t.length < medLen * 0.7 && endSent.test(prev.t)) || (l.x - minX > 12 && endSent.test(prev.t)));
      if (brk && para) { paras.push(para); para = ''; }
      if (para.endsWith('-') && /^[a-záéíóúñü]/.test(l.t)) para = para.slice(0, -1) + l.t;
      else para = para ? para + ' ' + l.t : l.t;
    });
    if (para && endSent.test(para) ) { paras.push(para); para = ''; }
  }
  if (para) paras.push(para);
  let title = file.name.replace(/\.pdf$/i, '');
  try { const md = await pdf.getMetadata(); if (md.info && md.info.Title && md.info.Title.trim().length > 2) title = md.info.Title.trim(); } catch (e) {}
  return addText(title, paras, 'PDF');
}
async function importEPUB(file) {
  if (!window.JSZip) throw new Error('EPUB reader did not load.');
  const zip = await JSZip.loadAsync(file);
  const read = p => { const f = zip.file(p) || zip.file(decodeURIComponent(p)); return f ? f.async('text') : Promise.resolve(null); };
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const cont = xml(await read('META-INF/container.xml'));
  const opfPath = cont.querySelector('rootfile').getAttribute('full-path');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = xml(await read(opfPath));
  const man = {}; opf.querySelectorAll('manifest > item').forEach(i => man[i.getAttribute('id')] = i.getAttribute('href'));
  const titleEl = opf.getElementsByTagNameNS('*', 'title')[0];
  const title = (titleEl && titleEl.textContent.trim()) || file.name.replace(/\.epub$/i, '');
  const spine = [...opf.querySelectorAll('spine > itemref')].map(i => man[i.getAttribute('idref')]).filter(Boolean);
  const paras = []; const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,dd,dt,pre,td,div';
  for (let i = 0; i < spine.length; i++) {
    progress('Reading chapter ' + (i + 1) + ' of ' + spine.length);
    const href = resolvePath(base, spine[i].split('#')[0]);
    const html = await read(href); if (!html) continue;
    let doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body || doc.documentElement;
    body.querySelectorAll('script,style,nav').forEach(n => n.remove());
    const blocks = [...body.querySelectorAll(BLOCK)].filter(el => !el.querySelector(BLOCK));
    if (!blocks.length) { const t = body.textContent.trim(); if (t) paras.push(t); continue; }
    for (const b of blocks) { const t = b.textContent.replace(/\s+/g, ' ').trim(); if (t) paras.push(/^h\d$/i.test(b.localName) ? '§ ' + t : t); }
  }
  return addText(title, paras, 'EPUB');
}
function resolvePath(base, rel) {
  const parts = (base + rel).split('/'); const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.') out.push(p); }
  return out.join('/');
}
async function importWeb(url) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let text = null, title = url.replace(/^https?:\/\//, '').slice(0, 60);
  try { // reader service turns the page into clean text (needs internet)
    const r = await fetch('https://r.jina.ai/' + url, {headers: {'Accept': 'text/plain'}});
    if (r.ok) text = await r.text();
  } catch (e) {}
  if (text) {
    const tm = /^Title:\s*(.+)$/m.exec(text); if (tm) title = tm[1].trim();
    const body = text.split(/^Markdown Content:\s*$/m)[1] || text;
    const paras = body.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '')
      .split(/\n\s*\n/).map(p => p.replace(/^#+\s*/, '§ ').replace(/\n/g, ' ').trim())
      .filter(p => p && (p.startsWith('§') || p.split(' ').length >= 6) && !/^[=\-|\s]+$/.test(p));
    return addText(title, paras, url);
  }
  let html = null;
  try { const r = await fetch(url); if (r.ok) html = await r.text(); } catch (e) {}
  if (!html) throw new Error('That page could not be fetched. You need internet to import a web page, and some sites block it. You can copy the article text and use Paste text instead.');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  title = (doc.querySelector('title') || {}).textContent || title;
  const root = doc.querySelector('article') || doc.querySelector('main') || doc.body;
  const paras = [...root.querySelectorAll('p,h1,h2,h3')].map(e => (/^h/i.test(e.tagName) ? '§ ' : '') + e.textContent.trim()).filter(p => p.split(' ').length >= 4 || p.startsWith('§'));
  return addText(title.trim(), paras, url);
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
  closeSheet(); window.scrollTo(0, 0);
}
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
function renderLibrary() {
  $('#barTitle').textContent = 'Lector';
  const c = counts();
  $('#stats').innerHTML = `<div class="stat known"><b>${c.known.toLocaleString()}</b><span>Known words</span></div><div class="stat"><b>${c.learning.toLocaleString()}</b><span>Not known yet</span></div><div class="stat"><b>${c.phrases.toLocaleString()}</b><span>Phrases</span></div>`;
  const ul = $('#libList');
  if (!S.texts.length) { ul.innerHTML = '<li class="note">Nothing here yet. Import a PDF, EPUB or web page above.</li>'; return; }
  ul.innerHTML = S.texts.map(t => {
    const pct = t.pages.length ? Math.round(100 * (t.page + (t.done ? 1 : 0)) / t.pages.length) : 0;
    const kp = t.knownPct != null ? ` · ${t.knownPct}% of words known` : '';
    return `<li><div class="t" data-open="${esc(t.k)}"><b>${esc(t.title)}</b><span>${esc(t.source && t.source.startsWith('http') ? 'Web' : t.source || 'Text')} · page ${t.page + 1} of ${t.pages.length}${kp}</span><div class="meter"><i style="width:${pct}%"></i></div></div><button class="del" data-del="${esc(t.k)}" aria-label="Delete">Delete</button></li>`;
  }).join('');
}
async function openText(id) {
  const t = await Store.get('texts', id); if (!t) return;
  S.cur = t; S.pageIdx = Math.min(t.page || 0, t.pages.length - 1);
  t.opened = Date.now(); Store.put('texts', t);
  show('readerView');
  $('#barTitle').textContent = t.title;
  $('#barRight').innerHTML = '<button id="quickBtn" aria-pressed="false">Quick ✓</button><button id="fsDown" aria-label="Smaller text">A−</button><button id="fsUp" aria-label="Larger text">A+</button>';
  renderPage(); showQuick();
}
function renderPage() {
  const t = S.cur; if (!t) return;
  const [a, b] = t.pages[S.pageIdx];
  const toks = []; let html = '';
  for (let pi = a; pi < b; pi++) {
    let p = t.paras[pi]; const head = p.startsWith('§ '); if (head) p = p.slice(2);
    let last = 0, inner = '';
    for (const m of p.matchAll(WORD_RE)) {
      inner += esc(p.slice(last, m.index));
      const i = toks.length; const k = keyFor(m[0]);
      // a capitalised word in the middle of a sentence is almost always a name: leave it uncoloured
      const before = p.slice(0, m.index).replace(/[\s«"“‘(—–-]+$/, '');
      const name = /^\p{Lu}/u.test(m[0]) && before !== '' && !/[.!?¡¿…:;]$/.test(before);
      toks.push({w: m[0], k, p: pi, o: m.index, name});
      inner += `<span class="w${cls(k, name)}" data-i="${i}">${esc(m[0])}</span>`;
      last = m.index + m[0].length;
    }
    inner += esc(p.slice(last));
    html += head ? `<h3>${inner}</h3>` : `<p>${inner}</p>`;
  }
  S.tokens = toks;
  const pg = $('#page'); pg.style.setProperty('--fs', S.settings.fs + 'px'); pg.innerHTML = html;
  markPhrases();
  $('#pageNum').textContent = `Page ${S.pageIdx + 1} of ${t.pages.length}`;
  $('#prevBtn').disabled = S.pageIdx === 0;
  $('#nextBtn').disabled = S.pageIdx >= t.pages.length - 1;
  updateDoneBtn();
}
function markPhrases() {
  if (!S.phrases.size) return;
  const T = S.tokens; const spans = $('#page').querySelectorAll('.w');
  for (let i = 0; i < T.length; i++) {
    let s = T[i].w.toLowerCase();
    for (let j = i + 1; j < Math.min(T.length, i + 7) && T[j].p === T[i].p; j++) {
      s += ' ' + T[j].w.toLowerCase(); const r = S.phrases.get(s);
      if (r && r.s >= 1 && r.s <= 4) for (let x = i; x <= j; x++) spans[x].classList.add('ph');
    }
  }
}
function cls(k, name) { const s = statusOf(k); if (S.session.has(k)) return ' sy'; if (isKnown(s)) return ''; if (s === 0) return name ? '' : ' s0'; return ' sl'; }
function newOnPage() { const ks = new Set(); for (const t of S.tokens) if (!t.name && statusOf(t.k) === 0) ks.add(t.k); return ks; }
function updateDoneBtn() {
  const n = newOnPage().size; const last = S.pageIdx >= S.cur.pages.length - 1;
  $('#doneBtn').textContent = n ? `Finish page: mark ${n} blue word${n > 1 ? 's' : ''} as known${last ? '' : ' and go on'}` : (last ? 'Finish book' : 'Next page ›');
}
function refreshColours() {
  const spans = $('#page').querySelectorAll('.w');
  S.tokens.forEach((t, i) => { const el = spans[i]; el.classList.remove('s0','sl','sy','ph'); const c = cls(t.k, t.name).trim(); if (c) el.classList.add(c); });
  markPhrases(); if (S.sel) markSel(); updateDoneBtn();
}
async function gotoPage(i) {
  const t = S.cur; S.pageIdx = Math.max(0, Math.min(t.pages.length - 1, i)); t.page = S.pageIdx;
  await Store.put('texts', t); closeSheet(); renderPage(); window.scrollTo(0, 0);
}
async function undoMark(ks, prev) { // put words back exactly as they were before a bulk mark
  const now = Date.now(); const recs = ks.map((k, i) => { const r = prev[i] ? {...prev[i], d: now} : {k, s: 0, t: '', d: now}; S.words.set(k, r); return r; });
  await Store.putMany('words', recs); Sync.soon();
  if (S.cur && !$('#readerView').hidden) refreshColours(); if (!$('#wordsView').hidden) renderWords(); if (!$('#libraryView').hidden) renderLibrary();
  toast('Undone');
}
async function finishPage() {
  const ks = [...newOnPage()];
  const now = Date.now(); const prev = ks.map(k => S.words.get(k) ? {...S.words.get(k)} : null);
  const recs = ks.map(k => { const r = S.words.get(k) || {k, t: ''}; r.s = KNOWN; r.d = now; S.words.set(k, r); return r; });
  const fromPage = S.pageIdx;
  if (recs.length) { await Store.putMany('words', recs); Sync.soon(); }
  const t = S.cur; const uniq = new Set(S.tokens.map(x => x.k));
  let kn = 0; uniq.forEach(k => { if (statusOf(k) === KNOWN || statusOf(k) === IGNORED) kn++; });
  t.knownPct = Math.round(100 * kn / Math.max(1, uniq.size));
  const last = S.pageIdx >= t.pages.length - 1;
  if (recs.length) toast(`${last ? 'Finished! ' : ''}${recs.length} word${recs.length > 1 ? 's' : ''} marked known`, 'Undo', async () => {
    await undoMark(ks, prev); if (S.cur === t) gotoPage(fromPage);
  });
  if (S.pageIdx < t.pages.length - 1) gotoPage(S.pageIdx + 1);
  else { t.done = true; await Store.put('texts', t); refreshColours(); if (!recs.length) toast('Finished. ¡Bien hecho!'); }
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
  const t = S.tokens[i]; const s = statusOf(t.k);
  if (S.session.has(t.k)) { const prev = S.session.get(t.k); S.session.delete(t.k); await setStatus(t.k, prev); } // second tap undoes
  else { S.session.set(t.k, s); await setStatus(t.k, KNOWN); }
  refreshColours();
}
async function onTap(i) {
  if (S.sel && S.sel.a === i && S.sel.b === i) { closeSheet(); return; }
  S.sel = {a: i, b: i}; markSel();
  if (!S.session.has(S.tokens[i].k)) S.session.set(S.tokens[i].k, statusOf(S.tokens[i].k));
  const k = S.tokens[i].k;
  if (statusOf(k) === 0 && !S.tokens[i].name) { await setStatus(k, 1); refreshColours(); } // looked up = not known; Finish page will leave it blue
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
function renderSheet() {
  const sh = $('#sheet'); const one = S.sel.a === S.sel.b; const tok = S.tokens[S.sel.a];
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
    body = hit ? `<div class="sh-lemma">dictionary entry: <b>${esc(hit.key)}</b></div>` + defsHtml(hit.defs)
      : '<div class="note">Word by word:</div><ul class="defs">' + words.map(w => { const kk = keyFor(w); return `<li><b>${esc(w)}</b> ${esc(shortGloss(kk) || '?')}</li>`; }).join('') + '</ul>';
  }
  const rec = (isPhrase ? S.phrases : S.words).get(k);
  const levels = isPhrase ? [[1, 'Save phrase', 'b1', s > 0], [0, 'Not saved', '', s === 0]] : [[KNOWN, '✓ I know it', 'bk', isKnown(s)], [1, 'Not known yet', 'b1', !isKnown(s)]];
  sh.innerHTML = `<div>
   <div class="sh-head"><div class="sh-word">${esc(one ? tok.w : phraseText())}</div><button id="say" aria-label="Listen">Listen</button><button id="shClose" aria-label="Close">✕</button></div>
   ${body}
   <input id="note" placeholder="Your own meaning or note (optional)" value="${esc(rec && rec.t || '')}" autocomplete="off">
   <div class="status two" role="group" aria-label="Do you know it">${levels.map(([v, l, c, on]) => `<button class="${c}${on ? ' on' : ''}" data-st="${v}">${l}</button>`).join('')}</div>
   <div class="note">${isPhrase ? 'Saved phrases are underlined wherever they appear.' : 'Words you tap turn yellow for this reading session. Words marked not known stay that way when you finish the page.'}</div>
   <div class="row"><button id="extL">‹ Add word</button><button id="extR">Add word ›</button>${isPhrase ? '<button id="selReset">Single word</button>' : ''}</div>
   <div class="sentence"><div class="es">${esc(sentenceAround(S.sel.a))}</div><div class="en" id="sentEn"></div><div class="row"><button id="sentTr">Translate sentence (online)</button><button id="sentSay">Listen</button></div></div>
  </div>`;
  sh.dataset.key = k; sh.dataset.phrase = isPhrase ? '1' : '';
  sh.hidden = false;
  // keep selection visible above the sheet
  const el = $('#page').querySelectorAll('.w')[S.sel.a];
  if (el) { const r = el.getBoundingClientRect(); const top = window.innerHeight - sh.offsetHeight; if (r.bottom > top - 10) window.scrollBy({top: r.bottom - top + 40, behavior: 'smooth'}); }
}
function closeSheet() { $('#sheet').hidden = true; S.sel = null; if (!$('#readerView').hidden) markSel(); }
function speak(text) {
  try {
    speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'es-ES'; u.rate = 0.9;
    const v = speechSynthesis.getVoices().find(v => /^es[-_]/i.test(v.lang)); if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) { toast('Speech is not available here'); }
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
function renderWords() {
  const f = $('#wordFilter').value; const q = $('#wordSearch').value.trim().toLowerCase();
  const src = f === 'phrases' ? [...S.phrases.values()] : [...S.words.values()];
  const keep = r => f === 'phrases' ? r.s > 0 : f === 'known' ? isKnown(r.s) : r.s >= 1 && r.s <= 4;
  const list = src.filter(r => keep(r) && (!q || r.k.includes(q))).sort((a, b) => (b.d || 0) - (a.d || 0));
  const lab = s => f === 'phrases' ? 'saved' : isKnown(s) ? '✓ known' : 'not known';
  const cls = s => s >= 1 && s <= 4 ? 'sl' : '';
  $('#wordList').innerHTML = list.slice(0, 400).map(r => `<li><span class="k" data-wk="${esc(r.k)}" data-ph="${f === 'phrases' ? 1 : ''}">${esc(r.k)}</span><span class="g">${esc(r.t || (f === 'phrases' ? (lookupPhrase(r.k.split(' ')) || {defs: [['', '']]}).defs[0][1] : shortGloss(r.k)))}</span><span class="b ${cls(r.s)}">${lab(r.s)}</span></li>`).join('')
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
   <div class="row"><button id="forget">Reset to new</button></div></div>`;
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
  modal(`<div class="sh-head"><div class="sh-word">Back up your words</div><button data-close>✕</button></div>
  <p class="note">Your ${c.known} known words, ${c.learning} not-known words and saved phrases live only on this device. Save a backup file now and then (to Files or iCloud Drive) so you never lose them.</p>
  <div class="row"><button id="expBtn" class="primary">Save backup file</button><button id="impBtn">Restore from file</button></div>
  <input type="file" id="restoreInput" accept=".json,application/json" hidden>
  <p id="bkMsg" class="note"></p>`);
}
async function exportBackup() {
  const data = {app: 'lector', v: 1, at: new Date().toISOString(), words: [...S.words.values()], phrases: [...S.phrases.values()], lemmaPick: [...S.lemmaPick], settings: S.settings};
  const blob = new Blob([JSON.stringify(data)], {type: 'application/json'}); const name = `lector-words-${new Date().toISOString().slice(0, 10)}.json`;
  try {
    const file = new File([blob], name, {type: 'application/json'});
    if (navigator.canShare && navigator.canShare({files: [file]})) { await navigator.share({files: [file], title: name}); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  $('#bkMsg') && ($('#bkMsg').textContent = 'Backup saved as ' + name);
}
async function restoreBackup(file) {
  const d = JSON.parse(await file.text()); if (d.app !== 'lector') throw new Error('That is not a Lector backup file.');
  await mergeIn(d.words || [], d.phrases || [], d.lemmaPick || []);
  renderLibrary(); Sync.soon(); return (d.words || []).length;
}


/* ---------------- merge (used by restore and sync): newest change wins per word ---------------- */
async function mergeIn(words, phrases, picks) {
  let changed = 0, localNewer = false;
  const one = async (map, store, list) => {
    const seen = new Set(); const put = [];
    for (const r of list) {
      if (!r || !r.k) continue; seen.add(r.k);
      const mine = map.get(r.k);
      if (!mine || (r.d || 0) > (mine.d || 0)) { const v = {k: r.k, s: r.s || 0, t: r.t || '', d: r.d || 0}; map.set(r.k, v); put.push(v); }
      else if ((mine.d || 0) > (r.d || 0) || mine.s !== r.s || (mine.t || '') !== (r.t || '')) localNewer = true;
    }
    for (const k of map.keys()) if (!seen.has(k)) localNewer = true;
    if (put.length) { await Store.putMany(store, put); changed += put.length; }
  };
  await one(S.words, 'words', words); await one(S.phrases, 'phrases', phrases);
  let pickChanged = false;
  for (const [a, b] of picks) if (!S.lemmaPick.has(a)) { S.lemmaPick.set(a, b); pickChanged = true; }
  if (S.lemmaPick.size > picks.length) localNewer = true;
  if (pickChanged) { await Store.put('meta', {k: 'lemmaPick', v: [...S.lemmaPick]}); changed++; }
  if (changed) { keyCache.clear(); if (S.cur && !$('#readerView').hidden) { S.tokens.forEach(t => t.k = keyFor(t.w)); refreshColours(); } }
  return {changed, localNewer};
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
    const arr = m => [...m.values()].map(r => [r.k, r.s, r.t || '', r.d || 0]);
    return JSON.stringify({app: 'lector', v: 1, at: new Date().toISOString(), w: arr(S.words), p: arr(S.phrases), lp: [...S.lemmaPick]});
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
        const d = JSON.parse(txt || '{}'); const un = a => (a || []).map(([k, s, t, dd]) => ({k, s, t, d: dd}));
        res = await mergeIn(un(d.w), un(d.p), d.lp || []);
      }
      if (!this.gistId) { const g = await this.api('/gists', {method: 'POST', body: JSON.stringify({description: this.DESC, public: false, files: {[this.FILE]: {content: this.pack()}}})}); this.gistId = g.id; }
      else if (res.localNewer) await this.api('/gists/' + this.gistId, {method: 'PATCH', body: JSON.stringify({files: {[this.FILE]: {content: this.pack()}}})});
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
  <p class="note">Keep your known words the same on your iPhone and your Mac. They are stored in a private file on your GitHub account. Do this once on each device.</p>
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
function toast(m, actLabel, fn) {
  const t = $('#toast'); t.innerHTML = esc(m) + (actLabel ? ` <button id="toastAct">${esc(actLabel)}</button>` : ''); t.hidden = false; toastFn = fn || null;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, actLabel ? 7000 : 2600);
}

/* ---------------- events ---------------- */
let longFired = false;
function showQuick() {
  const b = $('#quickBtn'); if (b) { b.classList.toggle('on', S.settings.quick); b.setAttribute('aria-pressed', S.settings.quick); }
  const n = $('#quickNote'); if (n) n.hidden = !S.settings.quick;
}
function wire() {
  const fi = $('#fileInput');
  document.addEventListener('click', async e => {
    const t = e.target.closest('button, [data-open], .w, [data-wk], a'); if (!t) return;
    if (t.matches('[data-close]')) return closeModal();
    if (t.dataset.imp) {
      const kind = t.dataset.imp;
      if (kind === 'pdf' || kind === 'epub' || kind === 'txt') {
        fi.accept = kind === 'pdf' ? '.pdf,application/pdf' : kind === 'epub' ? '.epub,application/epub+zip' : '.txt,text/plain';
        fi.dataset.kind = kind; fi.value = ''; fi.click(); return;
      }
      if (kind === 'web') return modal(`<div class="sh-head"><div class="sh-word">Import a web page</div><button data-close>✕</button></div><form id="webForm" class="form"><label for="webUrl">Page address</label><input id="webUrl" type="url" inputmode="url" placeholder="https://elpais.com/…" required autocapitalize="off"><p class="note">Needs internet while importing. After that the article is saved for offline reading.</p><button class="primary wide">Import</button></form>`);
      if (kind === 'paste') return modal(`<div class="sh-head"><div class="sh-word">Paste text</div><button data-close>✕</button></div><form id="pasteForm" class="form"><label for="pTitle">Title</label><input id="pTitle" placeholder="My article"><label for="pText">Spanish text</label><textarea id="pText" rows="9" required></textarea><button class="primary wide" style="margin-top:10px">Add to library</button></form>`);
    }
    if (t.dataset.open) return openText(t.dataset.open);
    if (t.dataset.del) {
      if (t.dataset.armed) { await Store.del('texts', t.dataset.del); return refreshLibrary(); }
      t.dataset.armed = '1'; t.textContent = 'Tap again to delete'; setTimeout(() => { if (t.isConnected) { delete t.dataset.armed; t.textContent = 'Delete'; } }, 3000); return;
    }
    if (t.classList.contains('w')) { if (longFired) { longFired = false; return; } return S.settings.quick ? quickTap(+t.dataset.i) : onTap(+t.dataset.i); }
    if (t.dataset.wk !== undefined) return wordSheet(t.dataset.wk, !!t.dataset.ph);
    switch (t.id) {
      case 'backBtn': if (!$('#readerView').hidden) S.cur = null; show('libraryView'); return refreshLibrary();
      case 'prevBtn': return gotoPage(S.pageIdx - 1);
      case 'nextBtn': return gotoPage(S.pageIdx + 1);
      case 'doneBtn': return finishPage();
      case 'fsUp': case 'fsDown': S.settings.fs = Math.max(15, Math.min(32, S.settings.fs + (t.id === 'fsUp' ? 2 : -2))); $('#page').style.setProperty('--fs', S.settings.fs + 'px'); return Store.put('meta', {k: 'settings', v: S.settings});
      case 'wordsBtn': show('wordsView'); $('#barTitle').textContent = 'Your words'; return renderWords();
      case 'backupBtn': return backupModal();
      case 'expBtn': return exportBackup();
      case 'impBtn': return $('#restoreInput').click();
      case 'bulkBtn': return bulkKnown();
      case 'toastAct': $('#toast').hidden = true; if (toastFn) { const f = toastFn; toastFn = null; return f(); } return;
      case 'quickBtn': S.settings.quick = !S.settings.quick; Store.put('meta', {k: 'settings', v: S.settings}); closeSheet(); return showQuick();
      case 'syncBtn': return syncModal();
      case 'syncNow': return Sync.run();
      case 'syncOff': if (t.dataset.armed) { Sync.token = ''; Sync.gistId = ''; Sync.last = 0; Sync.err = ''; await Sync.save(); Sync.show(); return syncModal(); } t.dataset.armed = '1'; t.textContent = 'Tap again to turn off'; return;
      case 'shClose': return closeSheet();
      case 'say': { const sh = $('#sheet'); return speak(S.sel ? phraseText() : sh.dataset.key); }
      case 'sentSay': return speak(sentenceAround(S.sel.a));
      case 'sentTr': return translateOnline(sentenceAround(S.sel.a), $('#sentEn'));
      case 'extL': if (S.sel.a > 0 && S.tokens[S.sel.a - 1].p === S.tokens[S.sel.a].p) S.sel.a--; markSel(); return renderSheet();
      case 'extR': if (S.sel.b < S.tokens.length - 1 && S.tokens[S.sel.b + 1].p === S.tokens[S.sel.b].p && S.sel.b - S.sel.a < 7) S.sel.b++; markSel(); return renderSheet();
      case 'selReset': S.sel.b = S.sel.a; markSel(); return renderSheet();
      case 'forget': { const sh = $('#sheet'); await setStatus(sh.dataset.key, 0, !!sh.dataset.phrase); closeSheet(); return renderWords(); }
    }
    if (t.dataset.lemma) { // user picked which word this form belongs to
      const low = S.tokens[S.sel.a].w.toLowerCase(); S.lemmaPick.set(low, t.dataset.lemma);
      await Store.put('meta', {k: 'lemmaPick', v: [...S.lemmaPick]}); Sync.soon();
      S.tokens.forEach(x => { if (x.w.toLowerCase() === low) x.k = t.dataset.lemma; });
      refreshColours(); return renderSheet();
    }
    if (t.dataset.st) {
      const sh = $('#sheet'); const k = sh.dataset.key; const ph = !!sh.dataset.phrase; const v = +t.dataset.st;
      await setStatus(k, v, ph);
      if (!$('#readerView').hidden) { refreshColours(); if (isKnown(v)) { closeSheet(); } else renderSheet(); }
      else { renderWords(); wordSheet(k, ph); }
      return;
    }
  });
  document.addEventListener('change', async e => {
    if (e.target.id === 'note') { const sh = $('#sheet'); await setNote(sh.dataset.key, e.target.value.trim(), !!sh.dataset.phrase); if (!$('#readerView').hidden) refreshColours(); }
    if (e.target.id === 'fileInput' && e.target.files[0]) {
      const f = e.target.files[0]; const kind = /\.epub$/i.test(f.name) ? 'epub' : /\.pdf$/i.test(f.name) ? 'pdf' : e.target.dataset.kind;
      runImport(() => kind === 'pdf' ? importPDF(f) : kind === 'epub' ? importEPUB(f) : f.text().then(tx => importPlain(f.name.replace(/\.\w+$/, ''), tx, 'Text')));
    }
    if (e.target.id === 'restoreInput' && e.target.files[0]) {
      try { const n = await restoreBackup(e.target.files[0]); $('#bkMsg').textContent = `Restored ${n} words.`; } catch (err) { $('#bkMsg').innerHTML = '<span class="err">' + esc(err.message) + '</span>'; }
    }
    if (e.target.id === 'wordFilter') renderWords();
  });
  $('#wordSearch').addEventListener('input', renderWords);
  document.addEventListener('submit', e => {
    e.preventDefault();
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
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
    if ((e.key === 'q' || e.key === 'Q') && !$('#readerView').hidden) { e.preventDefault(); const qb = $('#quickBtn'); if (qb) qb.click(); toast(S.settings.quick ? 'Quick mark on' : 'Quick mark off'); }
  });
  // hold a word to translate it (useful in quick mode, where a tap marks it known)
  let lpT = null, lpX = 0, lpY = 0;
  const pg = $('#page');
  pg.addEventListener('pointerdown', e => { const w = e.target.closest('.w'); if (!w) return; lpX = e.clientX; lpY = e.clientY; clearTimeout(lpT); longFired = false;
    lpT = setTimeout(() => { longFired = true; onTap(+w.dataset.i); }, 480); });
  const cancel = () => clearTimeout(lpT);
  pg.addEventListener('pointerup', cancel); pg.addEventListener('pointercancel', cancel);
  pg.addEventListener('pointermove', e => { if (Math.abs(e.clientX - lpX) + Math.abs(e.clientY - lpY) > 10) cancel(); });
  pg.addEventListener('contextmenu', e => e.preventDefault());
}
async function bulkKnown() {
  const ws = $('#bulkText').value.split(/[\s,;]+/).map(w => w.trim()).filter(w => /\p{L}/u.test(w));
  const now = Date.now(); const recs = [];
  for (const w of ws) { const k = keyFor(w); const r = S.words.get(k) || {k, t: ''}; r.s = KNOWN; r.d = now; S.words.set(k, r); recs.push(r); }
  await Store.putMany('words', recs); Sync.soon(); $('#bulkText').value = ''; toast(`${recs.length} words marked known`); renderWords();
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
  for (const m of meta) { if (m.k === 'settings') Object.assign(S.settings, m.v); if (m.k === 'lemmaPick') m.v.forEach(([a, b]) => S.lemmaPick.set(a, b)); }
  await Sync.load();
  wire();
  await refreshLibrary();
  Sync.show();
  if (Sync.on()) Sync.run();
  window.addEventListener('online', () => Sync.soon(500));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Sync.soon(300); else if (Sync.timer) { clearTimeout(Sync.timer); Sync.run(); } });
  setInterval(() => { if (document.visibilityState === 'visible') { Sync.show(); Sync.soon(0); } }, 120000);
  if (!S.texts.length && !meta.some(m => m.k === 'seeded')) {
    const paras = splitLong(SAMPLE.paras);
    await Store.put('texts', {k: 'sample', title: SAMPLE.title, source: 'Sample', added: Date.now(), paras, pages: paginate(paras, 400), page: 0});
    await Store.put('meta', {k: 'seeded', v: 1}); await refreshLibrary();
  }
  if (!Store.db) $('#dictStatus').innerHTML = '<span class="err">This browser is not letting the app save data, so your words will be lost when you close it.</span>';
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  loadDict();
}
boot();
window.__lector = {S, Dict, candidates, keyFor, Sync};
})();
