'use strict';
// Static search for the Corpus of Soviet Romani.
// Data (made by build_corpus.py): data/meta.json, data/vocab.json,
// data/sentdoc.json, data/p/N.json (postings), data/s/N.json (sentences).
// Transliteration: translit.js.

const DATA = 'data/';
const PAGE = 50;
const MAX_SLOTS = 3;
const MAX_DOWNLOAD = 100000;   // larger tables would make the browser slow
let META, V, SENTDOC, FORM_ID;
const cache = {p: {}, s: {}};
let lastHits = [], page = 0;
let SCRIPT = 'cyr';
try { SCRIPT = localStorage.getItem('script') || 'cyr'; } catch (e) { /* storage not available */ }

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

async function getJSON(path) {
  const r = await fetch(DATA + path);
  if (!r.ok) throw new Error(path + ': ' + r.status);
  return r.json();
}
function shard(kind, n) {
  if (!cache[kind][n]) cache[kind][n] = getJSON(`${kind}/${n}.json`);
  return cache[kind][n];
}
async function sentence(id) {
  const per = META.sentencesPerShard;
  return (await shard('s', Math.floor(id / per)))[id % per];
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
}
// text in the chosen script (Russian passages stay Cyrillic)
function show(s, aside = false) { return SCRIPT === 'lat' && !aside ? translit(s) : s; }
function showParts(s) { return SCRIPT === 'lat' ? s.split(/([-=.])/).map(x => /[-=.]/.test(x) ? x : translit(x)).join('') : s; }

// ---------- start -----------------------------------------------------------
async function init() {
  [META, V, SENTDOC] = await Promise.all([getJSON('meta.json'), getJSON('vocab.json'), getJSON('sentdoc.json')]);
  FORM_ID = new Map(V.forms.map((f, i) => [f, i]));
  const st = META.stats;
  $('#stats').textContent = `${st.texts} texts · ${st.romaniTokens.toLocaleString('en')} Romani tokens · ` +
    `${(100 * st.analysedShare).toFixed(1)}% with a morphological analysis · built ${st.built}`;
  const tags = new Set();
  V.gramms.forEach(g => g.split(',').forEach(t => t && tags.add(t)));
  $('#tagList').innerHTML = [...tags].sort().map(t => `<code class="tag">${esc(t)}</code>`).join(' ');
  $('#tagList').addEventListener('click', e => {
    if (!e.target.classList.contains('tag')) return;
    const inp = $$('.gramm').at(-1);
    inp.value = inp.value ? inp.value + ',' + e.target.textContent : e.target.textContent;
  });
  $('#trTable').innerHTML = 'абвгґдеёжзийклмнопрстуфхцчшщыьэюя'.split('')
    .map(c => `<code>${c} ${esc(translit(c))}</code>`).join(' ') +
    ' · after consonants: <code>я ʼa</code> <code>ё ʼo</code> <code>ю ʼu</code> <code>е ʼe</code> · <code>кх kh</code> <code>пх ph</code> <code>тх th</code> <code>чх čh</code>';
  if (!META.readable) $('#order').value = 'random';
  setScript(SCRIPT, false);
  addSlot();
  $('#search').disabled = false;
  readHash();
}

function setScript(s, rerender = true) {
  SCRIPT = s;
  try { localStorage.setItem('script', s); } catch (e) { /* ignore */ }
  $$('#script button').forEach(b => b.classList.toggle('on', b.dataset.script === s));
  if (rerender && lastHits.length) { showSummary(); showPage(); }
  if (rerender && !$('#reader').hidden) openReader(READER_DOC, READER_HIT);
}

function addSlot() {
  const n = $$('.slot').length;
  if (n >= MAX_SLOTS) return;
  const el = $('#slotTemplate').content.firstElementChild.cloneNode(true);
  if (n > 0) $('.dist', el).hidden = false;
  $('#slots').append(el);
}
function removeSlot() {
  const s = $$('.slot');
  if (s.length > 1) s.at(-1).remove();
}

// ---------- matching words ----------------------------------------------------
// A pattern typed in Latin letters is compared with the transliteration.
function pattern(s, allowLatin = true) {
  s = s.trim();
  if (!s) return null;
  const lat = allowLatin && hasLatin(s);
  let rx;
  if (s.length > 2 && s.startsWith('/') && s.endsWith('/')) rx = new RegExp(lat ? looseLatin(s.slice(1, -1)) : s.slice(1, -1), 'iu');
  else {
    const body = (lat ? looseLatin(s) : s).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    rx = new RegExp('^' + body + '$', 'iu');
  }
  return {rx, lat};
}
let FORMS_LAT, LEMMAS_LAT;
function latForm(i) { FORMS_LAT ??= V.forms.map(f => looseLatin(translit(f))); return FORMS_LAT[i]; }
function latLemma(i) { LEMMAS_LAT ??= V.lemmas.map(f => looseLatin(translit(f))); return LEMMAS_LAT[i]; }

function tagTest(s) {
  s = s.trim();
  if (!s) return null;
  const parts = s.split(/[,\s]+/).filter(Boolean).map(p => {
    const neg = p.startsWith('-') && p.length > 1;
    return {neg, alts: (neg ? p.slice(1) : p).split('|')};
  });
  return tags => parts.every(p => p.neg ? !p.alts.some(a => tags.has(a)) : p.alts.some(a => tags.has(a)));
}
const TAGSETS = [];
function tagset(g) { return TAGSETS[g] || (TAGSETS[g] = new Set(V.gramms[g].split(','))); }

function readSlot(el) {
  const v = c => $('.' + c, el).value;
  return {
    wf: pattern(v('wf')), lemma: pattern(v('lemma')), gramm: tagTest(v('gramm')),
    gloss: pattern(v('gloss'), false), trans: v('trans').trim().toLowerCase(),
    dmin: parseInt($('.dmin', el).value || '1'), dmax: parseInt($('.dmax', el).value || '1'),
    raw: ['wf', 'lemma', 'gramm', 'gloss', 'trans'].map(v)
  };
}
function anaOk(a, q) {
  const [l, g, gloss, parts, tr, te] = V.anas[a];
  if (q.lemma && !q.lemma.rx.test(q.lemma.lat ? latLemma(l) : V.lemmas[l])) return false;
  if (q.gramm && !q.gramm(tagset(g))) return false;
  if (q.gloss && !(q.gloss.rx.test(gloss) || gloss.split(/[-=.]/).some(x => q.gloss.rx.test(x)))) return false;
  if (q.trans && !(V.trans[tr].toLowerCase().includes(q.trans) || V.trans[te].toLowerCase().includes(q.trans))) return false;
  return true;
}
function matchingForms(q) {
  const anaCond = q.lemma || q.gramm || q.gloss || q.trans;
  const out = [];
  for (let i = 0; i < V.forms.length; i++) {
    if (q.wf && !q.wf.rx.test(q.wf.lat ? latForm(i) : V.forms[i])) continue;
    if (anaCond && !V.formAnas[i].some(a => anaOk(a, q))) continue;
    out.push(i);
  }
  return out;
}

// ---------- search -------------------------------------------------------------
async function slotHits(q) {
  const forms = matchingForms(q);
  const shards = [...new Set(forms.map(f => V.shard[f]))];
  const loaded = await Promise.all(shards.map(n => shard('p', n)));
  const byShard = new Map(shards.map((n, i) => [n, loaded[i]]));
  const hits = [];   // flat: s, p, form
  for (const f of forms) {
    const post = byShard.get(V.shard[f])[f];
    if (!post) continue;
    for (let k = 0; k < post.length; k += 2) {
      let s = post[k], p = post[k + 1];
      if (p < 0) continue;   // speaker labels and Russian passages are skipped
      hits.push(s, p, f);
    }
  }
  return hits;
}

// the same "random" order every time for the same query, so that pages stay put
function seededShuffle(arr, seedText) {
  let h = 2166136261;
  for (const c of seedText) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
}

let SUMMARY = {};
async function search(ev) {
  ev?.preventDefault();
  const slots = $$('.slot').map(readSlot);
  if (slots.every(q => !q.wf && !q.lemma && !q.gramm && !q.gloss && !q.trans)) {
    $('#summary').textContent = 'Please fill in at least one field.';
    return;
  }
  writeHash(slots);
  $('#summary').textContent = 'Searching…';
  $('#results').innerHTML = ''; $('#pager').innerHTML = '';
  const t0 = performance.now();
  try {
    const res = await Promise.all(slots.map(q => slotHits(q)));
    // combine: a chain of words, each at the given distance from the previous one
    let chains = [];
    for (let k = 0; k < res[0].length; k += 3) chains.push([res[0][k], [res[0][k + 1]], res[0][k + 2]]);
    for (let i = 1; i < slots.length; i++) {
      const pos = new Map(), h = res[i];
      for (let k = 0; k < h.length; k += 3) {
        if (!pos.has(h[k])) pos.set(h[k], new Set());
        pos.get(h[k]).add(h[k + 1]);
      }
      const {dmin, dmax} = slots[i], next = [];
      for (const [s, ps, f] of chains) {
        const set = pos.get(s);
        if (!set) continue;
        const last = ps.at(-1);
        for (let d = dmin; d <= dmax; d++) {
          if (d !== 0 && set.has(last + d) && !ps.includes(last + d)) next.push([s, [...ps, last + d], f]);
        }
      }
      chains = next;
    }
    chains.sort((a, b) => a[0] - b[0] || a[1][0] - b[1][0]);
    if ($('#order').value === 'random') seededShuffle(chains, location.hash);
    lastHits = chains;
  } catch (e) {
    $('#summary').textContent = 'Error: ' + e.message;
    return;
  }
  SUMMARY = {ms: Math.round(performance.now() - t0), oneSlot: slots.length === 1};
  showSummary();
  page = 0;
  showPage();
}

function showSummary() {
  const docs = new Set(lastHits.map(h => SENTDOC[h[0]]));
  let html = `<b>${lastHits.length.toLocaleString('en')}</b> hits in <b>${docs.size}</b> texts <span class="muted">(${SUMMARY.ms} ms)</span>`;
  if (SUMMARY.oneSlot && lastHits.length) {
    const c = new Map();
    for (const h of lastHits) c.set(h[2], (c.get(h[2]) || 0) + 1);
    const top = [...c].sort((a, b) => b[1] - a[1]).slice(0, 30);
    html += `<div class="forms">Word forms: ` + top.map(([f, n]) => `<span>${esc(show(V.forms[f]))} <span class="muted">${n}</span></span>`).join(' · ') +
      (c.size > 30 ? ` · <span class="muted">and ${c.size - 30} more</span>` : '') + `</div>`;
  }
  if (lastHits.length) {
    html += `<div class="dl">Download hits with analyses:
      <select id="dlCount"><option value="1000">first 1,000</option><option value="10000">first 10,000</option><option value="all">${lastHits.length > MAX_DOWNLOAD ? 'first ' + MAX_DOWNLOAD.toLocaleString('en') : 'all ' + lastHits.length.toLocaleString('en')}</option></select>
      <button type="button" id="dlButton">download table</button> <span id="dlStatus" class="muted"></span></div>`;
  }
  $('#summary').innerHTML = html;
}

// ---------- results -------------------------------------------------------------
function tokens(sent, hit = new Set()) {
  const [doc, words, glue, label, paren] = sent;
  const aside = new Set([...label, ...paren]);
  return words.map((w, i) => ({
    glue: esc(glue[i]),
    html: `<span class="w${hit.has(i) ? ' hit' : ''}${aside.has(i) ? ' aside' : ''}" data-f="${esc(w.toLowerCase())}">${esc(show(w, aside.has(i)))}</span>`
  }));
}
function sentenceHTML(sent, hit) {
  return tokens(sent, hit).map(t => t.glue + t.html).join('') + esc(sent[2][sent[1].length]);
}

async function showPage() {
  const part = lastHits.slice(page * PAGE, (page + 1) * PAGE);
  const sents = await Promise.all(part.map(h => sentence(h[0])));
  const rows = part.map(([s, ps], k) => {
    const sent = sents[k], tk = tokens(sent, new Set(ps));
    const a = ps[0], b = ps.at(-1);
    let left = '', mid = '', right = '';
    tk.forEach((t, i) => {
      if (i < a) left += t.glue + t.html;
      else if (i === a) { left += t.glue; mid += t.html; }
      else if (i <= b) mid += t.glue + t.html;
      else right += t.glue + t.html;
    });
    right += esc(sent[2][sent[1].length]);
    const d = META.docs[sent[0]];
    const src = [d['автор'], d['название'], d['год']].filter(Boolean).map(esc).join(', ');
    const tools = META.readable ? `<button type="button" class="ctx" data-s="${s}" title="sentences around">⋯</button>
        <button type="button" class="txt" data-d="${sent[0]}" data-s="${s}" title="read the text">text</button>` : '';
    return `<div class="hitrow" data-s="${s}"><div class="kwic"><span class="left"><span>${left}</span></span><span class="mid">${mid}</span><span class="right">${right}</span></div>
      <div class="src" title="${esc(d['выходные данные'] || '')}">${src}</div><div class="tools">${tools}</div>
      <div class="context" hidden></div></div>`;
  });
  $('#results').innerHTML = rows.join('');
  const pages = Math.ceil(lastHits.length / PAGE);
  $('#pager').innerHTML = pages > 1 ?
    `<button ${page === 0 ? 'disabled' : ''} data-go="-1">← previous</button> page ${page + 1} of ${pages} <button ${page >= pages - 1 ? 'disabled' : ''} data-go="1">next →</button>` : '';
}

// the hit's sentence with two sentences before and after it, from the same text
async function toggleContext(btn) {
  const row = btn.closest('.hitrow'), box = $('.context', row);
  if (!box.hidden) { box.hidden = true; return; }
  const s = +btn.dataset.s, d = META.docs[SENTDOC[s]];
  const ids = [];
  for (let i = Math.max(d.s0, s - 2); i <= Math.min(d.s1, s + 2); i++) ids.push(i);
  const sents = await Promise.all(ids.map(sentence));
  const hit = lastHits.find(h => h[0] === s);
  box.innerHTML = sents.map((st, k) => `<p class="${ids[k] === s ? 'here' : ''}">${sentenceHTML(st, ids[k] === s && hit ? new Set(hit[1]) : new Set())}</p>`).join('');
  box.hidden = false;
}

// ---------- reading a whole text --------------------------------------------------
let READER_DOC = null, READER_HIT = null;
async function openReader(docId, hitSent) {
  READER_DOC = docId; READER_HIT = hitSent;
  const d = META.docs[docId];
  $('#rtitle').innerHTML = `<b>${esc(d['название'] || '')}</b> <span class="muted">${esc(d['выходные данные'] || '')}</span>`;
  $('#rbody').innerHTML = '<p class="muted">Loading…</p>';
  $('#reader').hidden = false;
  document.body.classList.add('reading');
  const ids = [];
  for (let i = d.s0; i <= d.s1; i++) ids.push(i);
  const sents = await Promise.all(ids.map(sentence));
  const hit = lastHits.find(h => h[0] === hitSent);
  let html = '', para = '';
  sents.forEach((st, k) => {
    if (st[5] && para) { html += `<p>${para}</p>`; para = ''; }
    const here = ids[k] === hitSent;
    para += (para ? ' ' : '') + `<span class="${here ? 'here' : ''}" ${here ? 'id="rhere"' : ''}>${sentenceHTML(st, here && hit ? new Set(hit[1]) : new Set())}</span>`;
  });
  html += `<p>${para}</p>`;
  $('#rbody').innerHTML = html;
  $('#rhere')?.scrollIntoView({block: 'center'});
}
function closeReader() {
  $('#reader').hidden = true;
  document.body.classList.remove('reading');
}

// ---------- downloading hits ------------------------------------------------------
// A tab-separated table (opens in Excel, LibreOffice, R, Python) with the
// context, the analyses of the hit words and the source of each hit.
function analysesOf(word) {
  const f = FORM_ID.get(word.toLowerCase());
  const anas = f === undefined ? [] : V.formAnas[f];
  const col = k => anas.map(a => {
    const [l, g, gloss, parts, tr, te] = V.anas[a];
    return [V.lemmas[l], V.gramms[g], parts, gloss, V.trans[tr], V.trans[te]][k];
  }).join(' | ');
  return [0, 1, 2, 3, 4, 5].map(col);
}
function cell(s) { return String(s ?? '').replace(/[\t\r\n]+/g, ' ').trim(); }

async function downloadHits() {
  const choice = $('#dlCount').value;
  const hits = lastHits.slice(0, choice === 'all' ? MAX_DOWNLOAD : +choice);
  const status = $('#dlStatus');
  const fields = META.fields.filter(f => f.type !== 'cite').map(f => f.name);
  const head = ['n', 'left context', 'hit', 'right context', 'hit (Latin)', 'lemma', 'tags', 'segmentation',
    'gloss', 'translation (ru)', 'translation (en)', 'Russian passage', ...fields, 'reference'];
  const lines = [head.join('\t')];
  const STEP = 2000;
  for (let k = 0; k < hits.length; k += STEP) {
    status.textContent = `preparing… ${Math.round(100 * k / hits.length)}%`;
    const part = hits.slice(k, k + STEP);
    const sents = await Promise.all(part.map(h => sentence(h[0])));
    part.forEach(([s, ps], i) => {
      const [doc, words, glue, label, paren] = sents[i];
      const aside = new Set([...label, ...paren]);
      const a = ps[0], b = ps.at(-1);
      let left = '', mid = '', right = '';
      words.forEach((w, j) => {
        if (j < a) left += glue[j] + w;
        else if (j === a) { left += glue[j]; mid += w; }
        else if (j <= b) mid += glue[j] + w;
        else right += glue[j] + w;
      });
      right += glue[words.length];
      // several hit words (a sequence query): their analyses are separated by " ‖ "
      const an = ps.map(p => analysesOf(words[p]));
      const join = c => an.map(x => x[c]).join(' ‖ ');
      const d = META.docs[doc];
      lines.push([k + i + 1, left, mid, right, ps.map(p => translit(words[p])).join(' '),
        join(0), join(1), join(2), join(3), join(4), join(5), ps.some(p => aside.has(p)) ? 'yes' : '',
        ...fields.map(f => Array.isArray(d[f]) ? d[f].join(' / ') : d[f]), d['выходные данные']].map(cell).join('\t'));
    });
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n') + '\r\n'], {type: 'text/tab-separated-values;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `soviet-romani-hits-${new Date().toISOString().slice(0, 10)}.tsv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  status.textContent = `${hits.length.toLocaleString('en')} hits downloaded`;
}

// ---------- word popup ---------------------------------------------------------
function showPopup(el) {
  const f = FORM_ID.get(el.dataset.f);
  const pop = $('#popup');
  const anas = f === undefined ? [] : V.formAnas[f];
  pop.innerHTML = `<div class="pf">${esc(el.textContent)}${SCRIPT === 'lat' ? ` <span class="muted">${esc(el.dataset.f)}</span>` : ''}</div>` + (anas.length ? anas.map(a => {
    const [l, g, gloss, parts, tr, te] = V.anas[a];
    return `<div class="ana"><b>${esc(show(V.lemmas[l]))}</b> <span class="gr">${esc(V.gramms[g])}</span><br>
      <span class="parts">${esc(showParts(parts))}</span> <span class="gl">${esc(gloss)}</span><br>
      <span class="muted">${esc(V.trans[tr])}${V.trans[te] ? ' · ' + esc(V.trans[te]) : ''}</span></div>`;
  }).join('') : '<div class="muted">no analysis</div>');
  const r = el.getBoundingClientRect();
  pop.hidden = false;
  const inReader = !!el.closest('#reader');
  pop.style.position = inReader ? 'fixed' : 'absolute';
  const sx = inReader ? 0 : window.scrollX, sy = inReader ? 0 : window.scrollY;
  pop.style.left = Math.max(8, Math.min(sx + r.left, sx + document.documentElement.clientWidth - pop.offsetWidth - 8)) + 'px';
  pop.style.top = (sy + r.bottom + 4) + 'px';
}

// ---------- query in the address bar, so it can be shared ---------------------
function writeHash(slots) {
  const q = slots.map((s, i) => [...s.raw, i ? $$('.dmin')[i].value : '', i ? $$('.dmax')[i].value : '']);
  history.replaceState(null, '', '#' + encodeURIComponent(JSON.stringify({q, o: $('#order').value})));
}
function readHash() {
  if (location.hash.length < 2) return;
  try {
    const {q, o} = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    while ($$('.slot').length < q.length) addSlot();
    q.forEach((vals, i) => {
      const el = $$('.slot')[i];
      ['wf', 'lemma', 'gramm', 'gloss', 'trans'].forEach((c, k) => $('.' + c, el).value = vals[k] || '');
      if (i) { $('.dmin', el).value = vals[5] || 1; $('.dmax', el).value = vals[6] || 1; }
    });
    if (o) $('#order').value = o;
    search();
  } catch (e) { /* ignore a broken link */ }
}

// ---------- events -------------------------------------------------------------
$('#query').addEventListener('submit', search);
$('#addSlot').addEventListener('click', addSlot);
$('#removeSlot').addEventListener('click', removeSlot);
$('#script').addEventListener('click', e => { if (e.target.dataset.script) setScript(e.target.dataset.script); });
$('#rclose').addEventListener('click', closeReader);
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeReader(); $('#popup').hidden = true; } });
$('#pager').addEventListener('click', e => {
  const go = e.target.dataset.go;
  if (!go) return;
  page += +go;
  showPage();
  window.scrollTo({top: $('#summary').offsetTop, behavior: 'smooth'});
});
document.addEventListener('click', e => {
  const t = e.target;
  if (t.classList.contains('w')) showPopup(t);
  else if (t.classList.contains('ctx')) toggleContext(t);
  else if (t.classList.contains('txt')) openReader(+t.dataset.d, +t.dataset.s);
  else if (t.id === 'dlButton') downloadHits();
  else if (!t.closest('#popup')) $('#popup').hidden = true;
});
init().catch(e => { $('#stats').textContent = 'Could not load the index: ' + e.message; });
