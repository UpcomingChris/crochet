import { db, onOtherWindowSaved } from './db.js';
import { tidy } from './tidy.js';
import { merge3 } from './merge.js';
import * as od from './sync.js';

/* =========================================================
   Helpers
   ========================================================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = d => d ? new Date(d.length === 10 ? d + 'T12:00' : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const fmtMonth = m => new Date(m + '-15').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
let CUR = '£';
const money = n => {
  if (n === null || n === undefined || n === '' || isNaN(n)) return '—';
  const t = Math.abs(+n).toFixed(2);
  return (n < 0 && +t ? '−' : '') + CUR + t;
};
const num = v => (v === '' || v === null || v === undefined || isNaN(+v)) ? null : Math.round(+v * 100) / 100;
const splitTags = v => [...new Set(String(v || '').split(/[,\s]+/).map(t => t.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))];
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sum = (arr, f) => arr.reduce((t, x) => t + (f(x) || 0), 0);
const empty = msg => `<div class="empty">${msg}</div>`;
const icon = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const fmtMins = m => { if (!m) return '—'; const h = Math.floor(m / 60), r = m % 60; return [h && plural(h, 'hour'), r && plural(r, 'minute')].filter(Boolean).join(' '); };
const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
// a PDF pattern can hold several PDFs (older patterns kept just one in fileId)
const pdfList = s => s?.type !== 'pdf' ? [] : (s.fileIds?.length ? s.fileIds : (s.fileId ? [s.fileId] : []));
const patternFiles = p => [...pdfList(p.source), ...(p.source?.type === 'image' ? p.source.fileIds || [] : []), p.thumb, ...(p.photos || [])].filter(Boolean);

const PAT_STATUS = { want: 'Want to make', progress: 'In progress', finished: 'Finished', frogged: 'Frogged' };
const DIFF = { '': 'Not sure', easy: 'Easy', medium: 'Medium', hard: 'Hard' };
const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';

function hideToast() {
  clearTimeout(toast._t);
  $('#toast').classList.remove('show');
  const f = toast._gone; toast._gone = null;
  f?.();
}
function toast(msg, ms = 4000, { button, run, gone } = {}) {
  hideToast();
  const t = $('#toast'), b = $('button', t);
  $('span', t).textContent = msg;
  b.hidden = !button;
  b.textContent = button || '';
  b.onclick = () => { toast._gone = null; hideToast(); run?.(); };
  toast._gone = gone || null;
  t.classList.add('show');
  toast._t = setTimeout(hideToast, ms);
}

/* ---------- undo ----------
   Does something straight away and offers Undo for ten seconds. `files` are only really deleted once Undo has gone. */
let pendingUndo = null;
function forgetUndo() { pendingUndo = null; hideToast(); }
async function withUndo(msg, doIt, undo, files = []) {
  hideToast(); // an earlier Undo is settled first
  await doIt();
  await rerender();
  const mine = pendingUndo = { files };
  toast(msg, 10000, {
    button: 'Undo',
    run: async () => { pendingUndo = null; await undo(); await rerender(); toast('Put back'); },
    gone: async () => {
      if (pendingUndo !== mine) return;
      pendingUndo = null;
      for (const f of files) await deleteFile(f).catch(() => {});
    },
  });
}
const saveError = e => e?.name === 'QuotaExceededError'
  ? 'This device is full, so that didn’t save. Free up some space, then try again.'
  : 'That didn’t save. Please try again. If it keeps happening, close the app and open it again.';
window.addEventListener('save-failed', e => { console.error(e.detail); toast(saveError(e.detail), 8000); });

function opts(map, sel) {
  return Object.entries(map).map(([k, v]) => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

/* =========================================================
   Data (kept in memory, saved to IndexedDB)
   ========================================================= */
const S = { patterns: [], items: [], sellers: [], settings: { currency: '£' } };

function sortAll() {
  S.patterns.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  S.items.sort((a, b) => (b.created || 0) - (a.created || 0));
  S.sellers.sort((a, b) => a.name.localeCompare(b.name));
}
async function load() {
  [S.patterns, S.items, S.sellers] = await Promise.all(['patterns', 'items', 'sellers'].map(s => db.all(s)));
  const st = await db.get('meta', 'settings');
  if (st) S.settings = { ...S.settings, ...st };
  applySettings();
  // tidy-up for tags typed with spaces before spaces were allowed as separators ("unicorn kids" -> "unicorn", "kids")
  for (const p of S.patterns) {
    if ((p.tags || []).some(t => /[\s,]/.test(t))) { p.tags = splitTags(p.tags.join(' ')); await db.put('patterns', p); }
  }
  sortAll();
}
function applySettings() {
  CUR = S.settings.currency || '£';
  document.documentElement.dataset.text = S.settings.text || 'm';
}
async function saveSettings(change) {
  Object.assign(S.settings, change);
  applySettings();
  await db.put('meta', { ...S.settings, id: 'settings' });
}
// The object that was saved is also the one kept in memory, so an open page can never hold an out-of-date copy.
let askedPersist = false;
async function save(store, ...objs) {
  if (!askedPersist) { askedPersist = true; navigator.storage?.persist?.().catch(() => {}); } // ask the browser not to clear the app's data
  await db.putMany(store, objs);
  for (const o of objs) {
    const k = S[store].findIndex(x => x.id === o.id);
    if (k < 0) S[store].push(o); else S[store][k] = o;
  }
  sortAll();
  return objs[0];
}
// change a copy, and only keep the change if it really saved
const update = (store, obj, change) => { const c = structuredClone(obj); change(c); return save(store, c); };
async function remove(store, id) { await db.del(store, id); S[store] = S[store].filter(x => x.id !== id); }
const byId = (list, id) => id ? S[list].find(x => x.id === id) : null;
const activeSellers = () => S.sellers.filter(s => !s.archived);
const sellerName = id => byId('sellers', id)?.name || '';

/* ---------- files (PDFs, photos) ---------- */
const urlCache = {};
async function fileUrl(id) {
  if (!id) return '';
  if (urlCache[id]) return urlCache[id];
  const f = await od.getFile(id);
  if (!f) return '';
  return (urlCache[id] ||= URL.createObjectURL(f.blob));
}
async function shrinkImage(file, max) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5e6) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // see-through pictures would turn black
    g.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(b => r(b || file), 'image/jpeg', 0.85));
  } catch { return file; }
}
async function storeFile(file, maxPx, extra = {}) {
  const blob = maxPx ? await shrinkImage(file, maxPx) : file;
  const id = uid();
  await db.put('files', { id, blob, name: file.name, type: blob.type || file.type, size: blob.size, added: Date.now(), ...extra });
  return id;
}
// saves the pictures that can be opened, and says which can't
async function storePhotos(files) {
  const ids = [], bad = [];
  for (const f of files) {
    try { (await createImageBitmap(f)).close(); } catch { bad.push(f.name); continue; }
    ids.push(await storeFile(f, 1600));
  }
  if (bad.length) toast(`Couldn’t open ${bad.join(', ')}. Choose a JPG or PNG picture.`, 7000);
  return ids;
}
const isPdf = async f => (await f.slice(0, 1024).text()).includes('%PDF');
async function sha256(blob) {
  const h = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// small cover picture: first page of a PDF, or a shrunk copy of a picture
async function makeThumb(file) {
  try {
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name)) return await storeFile(file, 480, { kind: 'thumb' });
    const pdfjs = await loadPdfJs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    try {
      const page = await doc.getPage(1);
      const vp = page.getViewport({ scale: 480 / page.getViewport({ scale: 1 }).width });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
      return await storeFile(new File([blob], 'cover.jpg', { type: 'image/jpeg' }), 0, { kind: 'thumb' });
    } finally { doc.destroy(); }
  } catch (e) { console.warn('No cover for', file.name, e); return null; }
}
async function deleteFile(id) {
  if (!id) return;
  await db.del('files', id);
  if (urlCache[id]) { URL.revokeObjectURL(urlCache[id]); delete urlCache[id]; }
}
async function hydrate(root = document) {
  for (const img of $$('img[data-file]', root)) {
    if (img.src) continue;
    const u = await fileUrl(img.dataset.file);
    if (u) img.src = u;
  }
}

/* =========================================================
   Modals
   ========================================================= */
// check(fd, form): return a message to stop and show it.  save({fd, form}): the box stays open, with everything typed,
// until this works (return false to stay open).  guard: ask before throwing away something typed.
const openBoxes = [];
function openModal(title, body, { ok = 'Save', danger = false, onOpen, wide = false, check, save: doSave, guard = false, cancel = 'Cancel' } = {}) {
  return new Promise(res => {
    const d = document.createElement('dialog');
    d.className = 'modal' + (wide ? ' wide' : '');
    d.innerHTML = `<form novalidate><h2>${esc(title)}</h2><div class="modal-body">${body}</div>
      <p class="modal-error" role="alert" hidden></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>${esc(cancel)}</button>
      ${ok ? `<button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(ok)}</button>` : ''}</div></form>`;
    document.body.append(d);
    const f = d.querySelector('form');
    const err = d.querySelector('.modal-error'), okBtn = d.querySelector('[type=submit]');
    let busy = false, typed = false;
    const box = { get blocked() { return busy || (guard && typed); } };
    const done = v => { openBoxes.splice(openBoxes.indexOf(box), 1); d.close(); d.remove(); res(v); };
    const showErr = m => { err.textContent = m || ''; err.hidden = !m; };
    box.close = done;
    box.tryClose = async () => {
      if (busy) return;
      if (guard && typed && !await openModal('Throw away what you’ve typed?', '<p>It hasn’t been saved yet.</p>', { ok: 'Throw it away', cancel: 'Keep editing', danger: true })) return;
      done(null);
    };
    d.forceClose = () => done(null);
    openBoxes.push(box);
    f.addEventListener('input', () => { typed = true; showErr(''); });
    f.addEventListener('change', () => { typed = true; showErr(''); });
    d.querySelector('[data-close]').onclick = box.tryClose;
    d.addEventListener('cancel', e => { if (e.target !== d) return; e.preventDefault(); box.tryClose(); });
    f.onsubmit = async e => {
      e.preventDefault();
      if (busy) return;
      for (const el of f.querySelectorAll('input[required]:not([type=file]), textarea[required]')) if (!el.value.trim()) el.value = ''; // only spaces counts as empty
      if (!f.checkValidity()) { f.reportValidity(); return; }
      const label = okBtn.textContent;
      busy = true; okBtn.disabled = true; showErr('');
      try {
        const r = { fd: new FormData(f), form: f };
        const problem = await check?.(r.fd, f);
        if (problem) { showErr(problem); return; }
        if (doSave) {
          okBtn.textContent = 'Saving…';
          if (await doSave(r) === false) return;
        }
        done(r);
      } catch (ex) { console.error(ex); showErr(saveError(ex)); } finally { busy = false; okBtn.disabled = false; okBtn.textContent = label; }
    };
    onOpen?.(f);
    d.showModal();
    setTimeout(() => f.querySelector('.modal-body input:not([type=checkbox]):not([type=radio]):not([type=file]), .modal-body textarea')?.focus(), 30);
  });
}
// a short list of things to do; gives back the one picked
async function sheet(title, actions) {
  let pick = null;
  await openModal(title, `<div class="stack sheet">${actions.map(([k, label, bad]) => `<button type="button" class="btn ${bad ? 'danger-text' : ''}" data-pick="${k}">${esc(label)}</button>`).join('')}</div>`, {
    ok: '', cancel: 'Close',
    onOpen: f => f.addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) { pick = b.dataset.pick; f.closest('dialog').forceClose(); } }),
  });
  return pick;
}
const confirmBox = (title, msg, ok = 'Delete') => openModal(title, `<p>${msg}</p>`, { ok, danger: true }).then(Boolean);

function lightbox(fileId, { onDelete } = {}) {
  const d = document.createElement('dialog');
  d.className = 'lightbox';
  d.innerHTML = `<img data-file="${fileId}" alt=""><div class="btn-row">
    <button class="btn primary" data-close>Close</button>${onDelete ? '<button class="btn" data-del>Delete photo</button>' : ''}</div>`;
  document.body.append(d);
  hydrate(d);
  const close = () => { d.close(); d.remove(); };
  d.addEventListener('click', async e => {
    if (e.target === d || e.target.closest('[data-close]')) return close();
    if (e.target.closest('[data-del]')) {
      close();
      onDelete();
    }
  });
  d.addEventListener('cancel', close);
  d.showModal();
}

/* =========================================================
   Router
   ========================================================= */
const view = $('#view');
let current = { name: '', id: '' };
let renderNo = 0; // goes up each time a page is drawn, so slow work from an older page can tell it's out of date
let shownHash = '';
const routes = {};

/* top bar: page title, with Settings on the main pages, or Back and More on the others */
let topMoreFn = null, topParent = '#/home';
function setTop({ title, back, more }) {
  document.title = title === 'Crochet Tracker' ? title : `${title} – Crochet Tracker`;
  $('#topTitle').textContent = title;
  topParent = back || '#/home';
  topMoreFn = more || null;
  $('#topBack').hidden = !back; $('#topBack').href = topParent;
  $('#topMore').hidden = !more;
  $('#topSettings').hidden = !!back;
}
$('#topMore').onclick = () => topMoreFn?.();

/* how deep we are, so Back returns to the page she came from, at the place she'd scrolled to */
history.scrollRestoration = 'manual';
let depth = history.state?.d ?? 0;
const scrollMem = {};
history.replaceState({ d: depth }, '');
$('#topBack').onclick = e => { e.preventDefault(); if (depth > 0) history.back(); else goTo(topParent); };
// leave a page for good (its pattern or plushie has gone), without leaving it behind in Back
function goTo(hash) { goTo.replaced = true; location.replace(hash); }

async function route(keepScroll = false) {
  const mine = ++renderNo;
  shownHash = location.hash;
  const [, asked = 'home', id] = (location.hash || '#/home').split('/');
  const name = Object.hasOwn(routes, asked) ? asked : 'home';
  const fn = routes[name];
  const tab = { pattern: 'patterns', item: 'items', seller: 'sellers' }[name] || name;
  $$('.tabs a').forEach(a => { a.classList.toggle('active', a.dataset.tab === tab); if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.body.dataset.page = name;
  document.body.classList.remove('two');
  const y = window.scrollY;
  flushView?.();
  viewerCleanup?.(); viewerCleanup = null;
  current = { name, id };
  keepAwake();
  view.onclick = view.onchange = view.oninput = view.onsubmit = null;
  await fn(id);
  if (mine !== renderNo) return;
  hydrate(view);
  window.scrollTo(0, keepScroll ? y : 0);
}
const rerender = () => route(true);
window.addEventListener('hashchange', async () => {
  // Back was pressed with a box open: close the box, but never lose something half typed
  if (openBoxes.some(b => b.blocked)) {
    history.pushState({ d: depth }, '', shownHash || '#/home');
    return openBoxes.at(-1).tryClose();
  }
  [...openBoxes].reverse().forEach(b => b.close(null));
  $$('dialog.lightbox').forEach(d => d.remove());
  scrollMem[shownHash] = window.scrollY;
  const wentBack = history.state?.d !== undefined && history.state.d < depth;
  if (history.state?.d === undefined) history.replaceState({ d: goTo.replaced ? depth : depth + 1 }, '');
  goTo.replaced = false;
  depth = history.state.d;
  const hash = location.hash;
  await route();
  if (wentBack && location.hash === hash) window.scrollTo(0, scrollMem[hash] || 0);
});
// the app is open in two windows: pick up what the other one saved when coming back to this one
let otherSaved = false;
onOtherWindowSaved(() => { otherSaved = true; });
const catchUp = async () => {
  if (!otherSaved || openBoxes.length || $('dialog[open]') || document.visibilityState === 'hidden' || $('.note-add textarea')?.value) return;
  otherSaved = false;
  await load(); rerender();
};
window.addEventListener('focus', catchUp);
document.addEventListener('visibilitychange', catchUp);

function notFound() {
  setTop({ title: 'Not here', back: '#/home' });
  view.innerHTML = empty('This has been deleted. <a href="#/home">Go to the Home page</a>');
}

/* =========================================================
   HOME
   ========================================================= */
const byRecent = (a, b) => (b.worked || b.created || 0) - (a.worked || a.created || 0);
const rowWords = p => p.counter?.row ? `You’re on row ${p.counter.row}` : 'Not started counting yet';
const patThumbId = p => p.photos?.[0] || p.thumb || (p.source?.type === 'image' ? p.source.fileIds?.[0] : null);
const cover = (id, ic) => id ? `<img data-file="${id}" alt="">` : icon(ic);

// everyone who has sold something and not paid for it yet (id null = sold by the maker, buyer hasn't paid)
function owedList() {
  const ids = [...new Set(S.items.filter(i => i.status === 'sold' && !i.paid).map(i => i.sellerId || null))];
  return ids.map(id => {
    const its = S.items.filter(i => i.status === 'sold' && !i.paid && (i.sellerId || null) === id);
    return { id, name: id ? sellerName(id) || 'A past seller' : '', items: its, amount: sum(its, i => calc(i).toMe) };
  }).filter(o => o.amount > 0).sort((a, b) => b.amount - a.amount);
}
const owedTitle = o => o.id ? `${esc(o.name)} owes you` : 'Still to be paid for ones you sold';

function backupStrip() {
  if (['signin', 'error'].includes(od.status.state)) return `<section class="safe"><h2>OneDrive needs a look</h2><p>${esc(od.status.text)}</p>
    <div class="btn-row"><button class="btn primary" data-act="${od.status.state === 'signin' ? 'odconnect">Sign in' : 'odrun">Try again'}</button></div></section>`;
  if (od.connected()) return '';
  const all = [...S.patterns, ...S.items, ...S.sellers], now = Date.now(), DAY = 864e5, last = S.settings.lastBackup || 0;
  if (!all.length || (S.settings.backupLater || 0) > now) return '';
  const due = last ? now - last > 14 * DAY && all.some(x => (x.updated || 0) > last) : all.some(x => now - (x.created || now) > 2 * DAY);
  if (!due) return '';
  return `<section class="safe"><h2>Keep a safe copy</h2>
    <p>${last ? `You last saved a copy on ${fmtDate(new Date(last).toISOString())}.` : 'Your notes, plushies and sales are only on this device.'}</p>
    <div class="btn-row"><button class="btn primary" data-act="backup">Save a copy now</button><button class="btn ghost" data-act="backuplater">Remind me next week</button></div></section>`;
}

routes.home = async function viewHome() {
  setTop({ title: 'Crochet Tracker' });
  const [now, ...others] = S.patterns.filter(p => p.status === 'progress').sort(byRecent);
  const owed = owedList();
  view.innerHTML = `<div class="cols ${owed.length ? 'three stack-right' : ''}"><section>${now ? `
      <h2>Carry on with</h2>
      <div class="carry"><a class="cover" href="#/pattern/${now.id}" tabindex="-1" aria-hidden="true">${cover(patThumbId(now), 'book')}</a>
        <div><h3>${esc(now.title)}</h3><p class="muted">${rowWords(now)}</p></div>
        <a class="btn primary big" href="#/pattern/${now.id}">Carry on</a></div>
      ${others.length ? `<h2>Also on the go</h2><ul class="rows">${others.slice(0, 5).map(patRow).join('')}</ul>
        ${others.length > 5 ? `<button class="link" data-act="allgoing">See all ${others.length + 1}</button>` : ''}` : ''}`
    : S.patterns.length ? '<h2>Nothing on the go yet</h2><p>Open a pattern and press <b>Next row</b> when you start. It will be waiting for you here.</p>'
      : `<h2>Welcome</h2><p>Start by adding a pattern. It can be a PDF, photos, a web page, or typed in.</p>
        <div class="stack" style="margin-top:1rem"><button class="btn primary big" data-act="addpattern">Add a pattern</button><button class="btn big" data-act="import">Bring in a whole folder</button></div>`}
    </section><section class="gap-phone">${backupStrip()}<h2>What would you like to do?</h2>
      <ul class="rows">
        <li><a class="row" href="#/patterns">${icon('book')}<span class="row-name">Find a pattern</span></a></li>
        <li><button class="row" data-act="finished">${icon('bear')}<span class="row-name">I’ve finished a plushie</span></button></li>
        <li><button class="row" data-act="sold">${icon('pound')}<span class="row-name">A plushie has sold</span></button></li>
      </ul></section>
    ${owed.length ? `<section class="owes"><h2 class="wide-only">Money to come</h2>${owed.map(o => `<a class="owe" href="${o.id ? '#/seller/' + o.id : '#/money'}"><span>${owedTitle(o)}</span><b>${money(o.amount)}</b></a>`).join('')}</section>` : ''}</div>`;
  view.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'addpattern') return addPattern();
    if (act === 'import') return chooseImport();
    if (act === 'finished') return addItem();
    if (act === 'sold') return pickSold();
    if (act === 'allgoing') { Object.assign(patF, { q: '', tag: '', status: 'progress' }); location.hash = '#/patterns'; }
    if (act === 'odconnect') return od.connect();
    if (act === 'odrun') return od.run();
    if (act === 'backup') { await downloadBackup(); return rerender(); }
    if (act === 'backuplater') { await saveSettings({ backupLater: Date.now() + 7 * 864e5 }); return rerender(); }
  };
};
const patRow = p => `<li><a class="row" href="#/pattern/${p.id}"><span class="mini">${cover(patThumbId(p), 'book')}</span>
  <span class="row-main"><span class="row-name">${esc(p.title)}</span><small>${rowWords(p)}</small></span></a></li>`;

// "A plushie has sold": choose which one, then fill in the sale
async function pickSold() {
  const its = S.items.filter(i => i.status !== 'sold').sort((a, b) => (a.status === 'seller' ? 0 : 1) - (b.status === 'seller' ? 0 : 1) || a.name.localeCompare(b.name));
  if (!its.length) {
    if (await openModal('No plushies to sell yet', '<p>Add the plushie first, then you can mark it as sold.</p>', { ok: 'Add a plushie' })) addItem();
    return;
  }
  let chosen = null;
  await openModal('Which one sold?', `${its.length > 6 ? '<label>Search<input type="search" data-q autocomplete="off"></label>' : ''}
    <ul class="rows">${its.map(i => `<li data-name="${esc([i.name, i.colours, sellerName(i.sellerId)].join(' ').toLowerCase())}"><button type="button" class="row" data-pick="${i.id}"><span class="mini">${cover(i.photos?.[0], 'bear')}</span>
      <span class="row-main"><span class="row-name">${esc(i.name)}</span><small>${[esc(i.colours), itemStatusText(i)].filter(Boolean).join('<br>')}</small></span><span class="row-end">${i.askingPrice == null ? '' : money(i.askingPrice)}</span></button></li>`).join('')}</ul>`, {
    ok: '',
    onOpen: f => {
      hydrate(f);
      f.querySelector('[data-q]')?.addEventListener('input', e => { const q = e.target.value.trim().toLowerCase(); $$('[data-name]', f).forEach(li => { li.hidden = !li.dataset.name.includes(q); }); });
      f.addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) { chosen = b.dataset.pick; f.closest('dialog').forceClose(); } });
    },
  });
  const i = byId('items', chosen);
  if (i && await sellItem(i)) location.hash = '#/item/' + i.id;
}

/* =========================================================
   PATTERNS – list
   ========================================================= */
const patF = { q: '', status: 'all', tag: '', sort: 'name' };

function patCard(p) {
  const line = p.status === 'progress' ? `<b>In progress</b>${p.counter?.row ? `, row ${p.counter.row}` : ''}` : p.status === 'want' ? esc(p.designer) : `<b>${PAT_STATUS[p.status] || ''}</b>`;
  return `<a class="card" href="#/pattern/${p.id}"><div class="cover">${cover(patThumbId(p), 'book')}</div><h3>${esc(p.title)}</h3>${line ? `<p>${line}</p>` : ''}</a>`;
}
const segHtml = (list, on) => `<div class="seg" role="group" aria-label="Show">${list.map(([k, v, n]) => `<button data-status="${k}" class="${on === k ? 'on' : ''}" aria-pressed="${on === k}">${v}${n === undefined ? '' : ` <span class="n">(${n})</span>`}</button>`).join('')}</div>`;
const showingLine = (n, all) => n === all ? '' : `<span>Showing ${n} of ${all}.</span><button class="link" data-act="clear">Show all</button>`;

routes.patterns = async function viewPatterns() {
  setTop({ title: 'Patterns' });
  const count = {};
  S.patterns.forEach(p => (p.tags || []).forEach(t => { count[t] = (count[t] || 0) + 1; }));
  const tags = Object.keys(count).sort();
  if (patF.tag && !count[patF.tag]) patF.tag = '';
  const nOf = k => S.patterns.filter(p => p.status === k).length;
  if (patF.status === 'frogged' && !nOf('frogged')) patF.status = 'all';
  view.innerHTML = `
    <div class="btn-row pair"><button class="btn primary" data-act="add">Add a pattern</button><button class="btn" data-act="import">Bring in a folder</button></div>
    ${S.patterns.length ? `<div class="filters"><input type="search" id="q" placeholder="Search your patterns" aria-label="Search your patterns" value="${esc(patF.q)}">
      ${tags.length ? `<select data-f="tag" aria-label="Kind of pattern"><option value="">Every kind</option>${tags.map(t => `<option value="${esc(t)}" ${patF.tag === t ? 'selected' : ''}>${esc(t[0].toUpperCase() + t.slice(1))} (${count[t]})</option>`).join('')}</select>` : ''}
      <select data-f="sort" aria-label="Order">${opts({ name: 'A to Z', recent: 'Last used first', added: 'Newest first' }, patF.sort)}</select></div>
    ${segHtml([['all', 'All', S.patterns.length], ['want', 'To make', nOf('want')], ['progress', 'In progress', nOf('progress')], ['finished', 'Finished', nOf('finished')], ...(nOf('frogged') ? [['frogged', 'Frogged', nOf('frogged')]] : [])], patF.status)}` : ''}
    <div class="showing" id="showing" aria-live="polite"></div><div class="grid" id="patList"></div>`;
  const list = $('#patList');
  const draw = () => {
    const words = patF.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const ps = S.patterns.filter(p => {
      if ((patF.status !== 'all' && p.status !== patF.status) || (patF.tag && !(p.tags || []).includes(patF.tag))) return false;
      const text = [p.title, p.designer, ...(p.tags || []), ...(p.notes || []).map(n => n.text)].join(' ').toLowerCase();
      return words.every(w => text.includes(w));
    });
    if (patF.sort === 'recent') ps.sort(byRecent);
    if (patF.sort === 'added') ps.sort((a, b) => (b.created || 0) - (a.created || 0));
    $('#showing').innerHTML = showingLine(ps.length, S.patterns.length);
    list.innerHTML = ps.length ? ps.map(patCard).join('') : empty(S.patterns.length ? 'No patterns match that.' : 'You haven’t added any patterns yet.');
    hydrate(list);
  };
  draw();
  if ($('#q')) $('#q').oninput = e => { patF.q = e.target.value; draw(); };
  view.onchange = e => { if (e.target.dataset.f) { patF[e.target.dataset.f] = e.target.value; draw(); } };
  view.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'add') return addPattern();
    if (b.dataset.act === 'import') return chooseImport();
    if (b.dataset.act === 'clear') { Object.assign(patF, { q: '', status: 'all', tag: '' }); return rerender(); }
    if (b.dataset.status) { patF.status = b.dataset.status; return rerender(); }
  };
};

/* ---------- pattern form ---------- */
function patternForm(p = {}) {
  const src = p.source || { type: 'pdf' };
  return `
  <label>Name<input name="title" required value="${esc(p.title)}" placeholder="e.g. Little Bunny"></label>
  <fieldset><legend>What kind of pattern is it?</legend><div class="choice">
    ${[['pdf', 'PDF'], ['image', 'Photos'], ['link', 'Web page'], ['text', 'Typed'], ['none', 'Add later']].map(([k, v]) =>
      `<label><input type="radio" name="stype" value="${k}" ${src.type === k ? 'checked' : ''}>${v}</label>`).join('')}
  </div></fieldset>
  <div data-for="pdf"><label>Choose the PDF<input type="file" name="pdf" accept="application/pdf,.pdf" multiple></label>
    <p class="hint">${pdfList(src).length ? `Leave empty to keep the current ${plural(pdfList(src).length, 'PDF')}.` : 'Pick several if the pattern comes in parts.'}</p></div>
  <div data-for="image"><label>Choose the photos<input type="file" name="images" accept="image/*" multiple></label>
    <p class="hint">${src.type === 'image' && src.fileIds?.length ? `Leave empty to keep the current ${plural(src.fileIds.length, 'page')}.` : 'You can pick several photos for a multi-page pattern.'}</p></div>
  <div data-for="link"><label>Web address<input name="url" inputmode="url" autocapitalize="off" value="${esc(src.url)}" placeholder="e.g. www.ravelry.com/patterns/…"></label></div>
  <div data-for="text"><label>Pattern text<textarea name="text" rows="8" placeholder="Paste or type the pattern here">${esc(src.text)}</textarea></label></div>
  <label>Designer or shop<input name="designer" value="${esc(p.designer)}" placeholder="Leave empty if you’re not sure"></label>
  <div class="row2">
    <label>Where are you up to?<select name="status">${opts(PAT_STATUS, p.status || 'want')}</select></label>
    <label>Difficulty<select name="difficulty">${opts(DIFF, p.difficulty || '')}</select></label>
  </div>
  <label>Kind of pattern<input name="tags" value="${esc((p.tags || []).join(' '))}" placeholder="e.g. bunny easter gift"></label>
  <p class="hint">A few words that help you find it later.</p>`;
}
function wireSourceToggle(f) {
  const upd = () => {
    const t = f.querySelector('[name=stype]:checked')?.value || 'none';
    $$('[data-for]', f).forEach(d => { d.hidden = d.dataset.for !== t; $$('input, textarea', d).forEach(i => { i.disabled = d.hidden; }); });
  };
  f.addEventListener('change', e => { if (e.target.name === 'stype') upd(); });
  if (!f.querySelector('[name=stype]:checked')) f.querySelector('[name=stype][value=pdf]').checked = true;
  upd();
}
const webAddress = v => {
  let t = String(v || '').trim();
  if (!t) return '';
  if (!/^[a-z][a-z\d+.-]*:/i.test(t)) t = 'https://' + t;
  try { const u = new URL(t); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href : ''; } catch { return ''; }
};
const checkPatternForm = old => async fd => {
  const type = fd.get('stype'), src = old?.source || {};
  if (type === 'pdf') {
    const fs = fd.getAll('pdf').filter(f => f && f.name);
    if (!fs.length && !pdfList(src).length) return 'Choose the PDF file, or pick “Add later” if you don’t have it yet.';
    for (const f of fs) if (!await isPdf(f)) return `“${f.name}” isn’t a PDF, or it’s damaged. Choose a different file.`;
  }
  if (type === 'image') {
    const fs = fd.getAll('images').filter(f => f && f.name);
    if (!fs.length && !(src.type === 'image' && src.fileIds?.length)) return 'Choose the photos, or pick “Add later” if you don’t have them yet.';
    for (const f of fs) try { (await createImageBitmap(f)).close(); } catch { return `“${f.name}” can’t be opened as a picture. Choose a JPG or PNG.`; }
  }
  if (type === 'link' && !webAddress(fd.get('url'))) return 'That web address doesn’t look right. It should be something like www.ravelry.com/patterns';
  if (type === 'text' && !fd.get('text').trim()) return 'Type or paste the pattern, or pick “Add later”.';
};
// true if saving the form would throw away the pattern that's there now
const losesPattern = (p, fd) => {
  const s = p.source || {}, type = fd.get('stype');
  if (!hasPatternContent(s)) return false;
  if (s.type !== type) return true;
  return fd.getAll(type === 'pdf' ? 'pdf' : 'images').some(f => f && f.size);
};
async function savePattern(p, fd) {
  const c = structuredClone(p);
  const added = [];
  try {
    const old = await applyPatternForm(c, fd, added);
    await save('patterns', c);
    for (const id of old) await deleteFile(id); // the old files only go once the new version is safely saved
  } catch (e) { for (const id of added) await deleteFile(id).catch(() => {}); throw e; }
}
async function applyPatternForm(p, fd, added) {
  const store = async (...a) => { const id = await storeFile(...a); added.push(id); return id; };
  const drop = [];
  p.title = fd.get('title').trim();
  p.designer = fd.get('designer').trim();
  p.status = fd.get('status');
  p.difficulty = fd.get('difficulty');
  p.tags = splitTags(fd.get('tags'));
  const type = fd.get('stype') || 'none';
  const old = p.source || { type: 'none' };
  const src = { type };
  let newFirst = null;
  if (type === 'pdf') {
    const fs = fd.getAll('pdf').filter(f => f && f.size);
    if (fs.length) { src.fileIds = []; for (const f of fs) src.fileIds.push(await store(f, 0, { kind: 'pattern' })); newFirst = fs[0]; }
    else src.fileIds = pdfList(old);
  }
  if (type === 'image') {
    const fs = fd.getAll('images').filter(f => f && f.size);
    src.fileIds = old.type === 'image' && !fs.length ? old.fileIds : [];
    for (const f of fs) src.fileIds.push(await store(f, 2400));
    if (fs.length) newFirst = fs[0];
  }
  if (type === 'link') src.url = webAddress(fd.get('url'));
  if (type === 'text') src.text = fd.get('text');
  const oldFiles = [old.fileId, ...(old.fileIds || [])].filter(Boolean);
  const newFiles = [...(src.fileIds || [])].filter(Boolean);
  for (const id of oldFiles) if (!newFiles.includes(id)) drop.push(id);
  if (JSON.stringify(old) !== JSON.stringify(src)) p.view = {}; // new pattern file: start the reading place again
  if (newFirst || !newFiles.length) {
    if (p.thumb) drop.push(p.thumb);
    p.thumb = newFirst ? await makeThumb(newFirst) : null;
    if (p.thumb) added.push(p.thumb);
  }
  p.source = src;
  return drop;
}
async function addPattern() {
  const p = { id: uid(), created: Date.now(), status: 'want', notes: [], photos: [], counter: { row: 0 }, view: {} };
  const r = await openModal('Add a pattern', patternForm(), { onOpen: wireSourceToggle, guard: true, check: checkPatternForm(p), save: ({ fd }) => savePattern(p, fd) });
  if (r) location.hash = '#/pattern/' + p.id;
}

/* =========================================================
   PATTERN – detail (viewer, counters, notes, photos)
   ========================================================= */
function notesHtml(p) {
  const ns = [...p.notes].sort((a, b) => b.date - a.date);
  return ns.map(n => `<div class="note">
    <div class="note-head">${n.row !== null && n.row !== undefined ? `<b>Row ${n.row}</b>, ` : ''}${new Date(n.date).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
    <div class="pre">${esc(n.text)}</div>
    <button class="link" data-note-edit="${n.id}">Change</button><button class="link" data-note-del="${n.id}">Delete</button></div>`).join('') || '<p class="muted">No notes yet.</p>';
}
function photosHtml(list) {
  return list.map((f, k) => `<button class="photo" data-photo="${f}" aria-label="Photo ${k + 1}, press to see it bigger"><img data-file="${f}" alt=""></button>`).join('') +
    '<label class="photo add">Add a photo<input type="file" accept="image/*" multiple data-act="addphoto" class="sr"></label>';
}
function hasPatternContent(s) {
  return pdfList(s).length || (s.type === 'image' && s.fileIds?.length) || (s.type === 'text' && s.text?.trim());
}
function viewerShell(p) {
  const s = p.source || { type: 'none' };
  if (s.type === 'link' && webAddress(s.url)) return `<div class="viewer-empty"><p>This pattern is on a website.</p>
    <a class="btn primary" href="${esc(webAddress(s.url))}" target="_blank" rel="noopener">Open the website</a><p class="hint">${esc(s.url)}</p></div>`;
  if (!hasPatternContent(s)) return '<div class="viewer-empty"><p>The pattern itself isn’t in the app yet.</p><button class="btn primary" data-act="edit">Add the pattern</button></div>';
  return `<div class="tools"><button class="btn" data-act="zoomout">Smaller</button><button class="btn" data-act="zoomin">Bigger</button>
      <button class="btn" data-act="hlup">Bar up</button><button class="btn" data-act="hldown">Bar down</button></div>
    <div class="viewer" id="viewer" tabindex="0" aria-label="Pattern"><div class="viewer-content" id="vcontent">
      ${s.type === 'text' ? `<pre class="pattern-text">${esc(s.text)}</pre>` : '<div class="loading">Opening your pattern…</div>'}
      <div class="hl-bar" id="hl" ${p.view.hlOff ? 'hidden' : ''}><span class="hl-grip" aria-hidden="true">⇕</span></div>
    </div></div>
    <p class="hint">Tap a line to move the yellow bar to it.</p>`;
}

let pdfjsPromise;
function loadPdfJs() {
  return (pdfjsPromise ||= import(PDFJS_URL + 'pdf.min.mjs').then(m => {
    m.GlobalWorkerOptions.workerSrc = PDFJS_URL + 'pdf.worker.min.mjs';
    return m;
  }).catch(e => { pdfjsPromise = null; throw e; }));
}

let viewerCleanup = null; // frees the open PDF when leaving the pattern page
let flushView = null; // saves the reading place right away if the app is closed or hidden
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushView?.(); });
window.addEventListener('pagehide', () => flushView?.());

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const HL_SIZES = [26, 40, 60];

async function mountViewer(p, isCurrent) {
  const s = p.source;
  const vc = $('#vcontent');
  if (!vc) return;
  const viewer = $('#viewer');
  const hl = $('#hl');
  const loading = vc.querySelector('.loading');

  const applyZoom = () => {
    const z = p.view.zoom || 1;
    if (s.type === 'text') { vc.style.width = '100%'; vc.style.fontSize = z + 'em'; }
    else vc.style.width = (z * 100) + '%';
  };
  applyZoom();

  if (s.type === 'image') {
    const urls = await Promise.all(s.fileIds.map(fileUrl));
    for (const u of urls) {
      const im = document.createElement('img');
      im.className = 'page'; im.alt = ''; im.src = u;
      vc.insertBefore(im, loading);
      await (im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; }));
    }
    loading.remove();
  }
  let redrawPages = () => {};
  if (s.type === 'pdf') {
    // Pages are laid out at once (right size, blank), but only drawn when near the screen,
    // and wiped again when far away, so big bundles don't run a phone out of memory.
    const docs = [];
    const io = new IntersectionObserver(entries => {
      for (const e of entries) e.isIntersecting ? drawPage(e.target) : wipePage(e.target);
    }, { root: viewer, rootMargin: '1200px 0px' });
    const drawPage = el => {
      if (el._task || el.firstChild) return;
      const z = p.view.zoom || 1;
      const target = Math.min(3000, Math.max(800, viewer.clientWidth * z * (window.devicePixelRatio || 1) * 1.25));
      const vp = el._page.getViewport({ scale: target / el._page.getViewport({ scale: 1 }).width });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      el.append(c);
      el._task = el._page.render({ canvasContext: c.getContext('2d'), viewport: vp });
      el._task.promise.catch(() => {}).finally(() => { el._task = null; });
    };
    const wipePage = el => { el._task?.cancel(); el._task = null; el.replaceChildren(); };
    redrawPages = () => $$('.pdf-page', vc).forEach(el => { if (el.firstChild) { wipePage(el); drawPage(el); } });
    viewerCleanup = () => { io.disconnect(); docs.forEach(d => d.destroy()); };
    const say = html => loading.insertAdjacentHTML('beforebegin', `<div class="viewer-empty muted">${html}</div>`);
    try {
      const pdfjs = await loadPdfJs();
      const ids = pdfList(s);
      for (let k = 0; k < ids.length; k++) {
        if (!isCurrent()) return;
        const f = await od.getFile(ids[k]);
        if (!isCurrent()) return;
        if (ids.length > 1) loading.insertAdjacentHTML('beforebegin', `<div class="pdf-divider">Part ${k + 1}${f ? ' · ' + esc(f.name) : ''}</div>`);
        if (!f) { say(od.connected() ? 'This PDF isn’t on this device yet. Check you’re on the internet, then open the pattern again. If you’ve only just added it, give the other device a few minutes to finish saving.' : 'This PDF isn’t on this device. Press <b>More</b>, then <b>Change details</b> to add it again.'); continue; }
        loading.textContent = `Opening ${f.name}…`;
        let doc;
        try { doc = await pdfjs.getDocument({ data: new Uint8Array(await f.blob.arrayBuffer()) }).promise; } catch (err) {
          console.error(err);
          say(err?.name === 'PasswordException' ? `“${esc(f.name)}” needs a password. Press <b>More</b>, then open the PDF in its own window to type it.`
            : `“${esc(f.name)}” is damaged and can’t be opened. Press <b>More</b>, then <b>Change details</b> to add a fresh copy.`);
          continue;
        }
        if (!isCurrent()) { doc.destroy(); return; }
        docs.push(doc);
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const v1 = page.getViewport({ scale: 1 });
          const el = document.createElement('div');
          el.className = 'page pdf-page';
          el.style.aspectRatio = `${v1.width} / ${v1.height}`;
          el._page = page;
          vc.insertBefore(el, loading);
          io.observe(el);
        }
      }
      loading.remove();
    } catch (err) {
      console.error(err);
      loading.innerHTML = 'This PDF can’t be shown here yet. The first time, you need to be on the internet.<br>For now, press <b>More</b> and open the PDF in its own window.';
      return;
    }
  }
  if (!isCurrent() || !vc.offsetHeight) return;

  /* highlighter bar: position kept as a fraction of the pattern's height, so zoom doesn't lose it */
  let saveT;
  const freeViewer = viewerCleanup;
  viewerCleanup = () => { clearTimeout(saveT); flushView = null; freeViewer?.(); };
  const saveView = () => {
    clearTimeout(saveT);
    flushView = () => {
      clearTimeout(saveT); flushView = null;
      const live = byId('patterns', p.id); // the newest copy, or nothing if it's been deleted
      if (live) { live.view = p.view; live.worked = Date.now(); db.put('patterns', live).catch(() => {}); }
    };
    saveT = setTimeout(() => flushView?.(), 400);
  };
  // typed patterns have even lines, so the bar fits a line exactly
  const lines = () => {
    if (s.type !== 'text') return null;
    const c = getComputedStyle(vc.querySelector('.pattern-text'));
    return { h: parseFloat(c.lineHeight), pad: parseFloat(c.paddingTop) };
  };
  const snap = t => { const l = lines(); return l ? l.pad + Math.max(0, Math.round((t - l.pad) / l.h)) * l.h : t; };
  const placeHl = () => {
    const l = lines();
    hl.style.height = (l ? l.h * (p.view.hlS === 2 ? 2 : 1) : HL_SIZES[p.view.hlS ?? 1] * (p.view.zoom || 1)) + 'px';
    hl.style.top = snap((p.view.hl ?? 0) * vc.offsetHeight) + 'px';
  };
  const moveHlTo = top => {
    const t = snap(Math.max(0, Math.min(vc.offsetHeight - hl.offsetHeight, top)));
    p.view.hl = t / vc.offsetHeight;
    hl.style.top = t + 'px';
    // keep the bar on screen
    const vt = viewer.scrollTop, vh = viewer.clientHeight;
    if (t < vt + 20 || t + hl.offsetHeight > vt + vh - 20) viewer.scrollTop = t - vh / 3;
  };
  placeHl();
  viewer.scrollTop = (p.view.scroll || 0) * viewer.scrollHeight;
  viewer.scrollLeft = (p.view.scrollX || 0) * viewer.scrollWidth;

  vc.addEventListener('click', e => {
    if (p.view.hlOff || e.target.closest('.hl-bar')) return;
    const r = vc.getBoundingClientRect();
    moveHlTo(e.clientY - r.top - hl.offsetHeight / 2);
    saveView();
  });
  hl.addEventListener('pointerdown', e => {
    e.preventDefault();
    hl.setPointerCapture(e.pointerId);
    const startY = e.clientY, startTop = hl.offsetTop;
    const move = ev => {
      const t = snap(Math.max(0, Math.min(vc.offsetHeight - hl.offsetHeight, startTop + ev.clientY - startY)));
      hl.style.top = t + 'px';
      p.view.hl = t / vc.offsetHeight;
    };
    const up = () => { hl.removeEventListener('pointermove', move); hl.removeEventListener('pointerup', up); hl.removeEventListener('pointercancel', up); saveView(); };
    hl.addEventListener('pointermove', move);
    hl.addEventListener('pointerup', up);
    hl.addEventListener('pointercancel', up);
  });
  viewer.addEventListener('scroll', () => {
    if (!viewer.clientHeight) return; // hidden behind the Notes tab
    if (Math.abs(viewer.scrollTop - (p.view.scroll || 0) * viewer.scrollHeight) < 2 && Math.abs(viewer.scrollLeft - (p.view.scrollX || 0) * viewer.scrollWidth) < 2) return;
    p.view.scroll = viewer.scrollTop / viewer.scrollHeight;
    p.view.scrollX = viewer.scrollLeft / viewer.scrollWidth;
    saveView();
  }, { passive: true });

  return {
    zoom(dir) {
      const z = p.view.zoom || 1;
      const i = ZOOMS.indexOf(z) === -1 ? 2 : ZOOMS.indexOf(z);
      const nz = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))];
      const frac = viewer.scrollTop / viewer.scrollHeight;
      p.view.zoom = nz;
      applyZoom(); placeHl();
      viewer.scrollTop = frac * viewer.scrollHeight;
      redrawPages(); // sharper drawing at the new zoom
      if (nz === z) toast(dir > 0 ? 'That’s as big as it goes' : 'That’s as small as it goes');
      saveView();
    },
    shown() { placeHl(); viewer.scrollTop = (p.view.scroll || 0) * viewer.scrollHeight; viewer.scrollLeft = (p.view.scrollX || 0) * viewer.scrollWidth; },
    nudge(dir) { const l = lines(); moveHlTo(hl.offsetTop + dir * (l ? l.h : hl.offsetHeight * 0.9)); saveView(); },
    size() { p.view.hlS = lines() ? (p.view.hlS === 2 ? 1 : 2) : ((p.view.hlS ?? 1) + 1) % HL_SIZES.length; placeHl(); saveView(); },
    toggle() { p.view.hlOff = !p.view.hlOff; hl.hidden = p.view.hlOff; if (!p.view.hlOff) placeHl(); saveView(); },
  };
}
/* ---------- keep the screen on while following a pattern ---------- */
let wake = null, wakeBusy = false;
async function keepAwake() {
  const want = current.name === 'pattern' && S.settings.awake !== false && document.visibilityState === 'visible';
  if (wakeBusy || !('wakeLock' in navigator)) return;
  wakeBusy = true;
  try {
    if (want && (!wake || wake.released)) wake = await navigator.wakeLock.request('screen');
    else if (!want && wake) { const w = wake; wake = null; await w.release(); }
  } catch { wake = null; /* battery saver can refuse it */ } finally { wakeBusy = false; }
}
document.addEventListener('visibilitychange', keepAwake);

function rowbarHtml(p) {
  const c2 = p.counter2;
  return `<div class="rowbar"><div class="rowbar-in">
      <button class="btn" data-act="minus" aria-label="Back one row">−</button>
      <button class="rowno" data-act="setrow" title="Press to type a row number"><small>Row</small><b id="rowVal">${p.counter.row}</b></button>
      <button class="btn primary" data-act="plus">Next row</button></div>
    ${c2 ? `<div class="rowbar-in second"><button class="btn" data-act="minus2" aria-label="Take one off ${esc(c2.label)}">−</button>
      <button class="rowno" data-act="setrow2" title="Press to change the name or number"><small>${esc(c2.label)}</small><b id="rowVal2">${c2.n}</b></button>
      <button class="btn" data-act="plus2">Add one</button></div>` : ''}</div>`;
}

let patPane = 'pattern';
const noteDrafts = {}; // half-written notes survive leaving the page
routes.pattern = async function viewPattern(id) {
  const p = byId('patterns', id);
  if (!p) return notFound();
  p.counter ||= { row: 0 }; p.view ||= {}; p.notes ||= []; p.photos ||= [];
  if (viewPattern.last !== id) { patPane = 'pattern'; viewPattern.last = id; }
  const made = S.items.filter(i => i.patternId === p.id);
  const src = p.source || { type: 'none' };
  document.body.classList.toggle('two', !!p.counter2);
  const pane = (k, title, html) => `<section class="pane ${patPane === k ? 'on' : ''}" data-pane="${k}"><h2>${title}</h2>${html}</section>`;
  view.innerHTML = `
    <div class="seg pane-tabs" role="group" aria-label="Show">${[['pattern', 'Pattern'], ['notes', `Notes <span id="noteCount">(${p.notes.length})</span>`], ['photos', 'Photos'], ['about', 'About']].map(([k, v]) =>
      `<button data-tabpane="${k}" class="${patPane === k ? 'on' : ''}" aria-pressed="${patPane === k}">${v}</button>`).join('')}</div>
    <div class="pattern-cols">
      <section class="pane ${patPane === 'pattern' ? 'on' : ''}" data-pane="pattern">${viewerShell(p)}</section>
      <aside>
        ${pane('notes', 'Notes', `<form class="note-add stack"><textarea name="text" rows="3" placeholder="Write a note about this pattern" aria-label="New note">${esc(noteDrafts[id])}</textarea>
          <label class="check"><input type="checkbox" name="pin"> <span>This is about row <span class="pinrow">${p.counter.row}</span></span></label>
          <button class="btn primary">Save note</button></form><div id="notes">${notesHtml(p)}</div>`)}
        ${pane('photos', 'Photos', `<div class="photos" id="photos">${photosHtml(p.photos)}</div>`)}
        ${pane('about', 'About', `<label>Where are you up to?<select data-act="status">${opts(PAT_STATUS, p.status)}</select></label>
          <dl class="details">${p.designer ? dd('Designer', esc(p.designer)) : ''}${p.difficulty ? dd('Difficulty', DIFF[p.difficulty]) : ''}${(p.tags || []).length ? dd('Kind', p.tags.map(esc).join(', ')) : ''}</dl>
          <h2 class="gap">Plushies made from this</h2>${made.length ? `<ul class="rows">${made.map(i => itemRow(i)).join('')}</ul>` : ''}
          <button class="btn gap-s" data-act="logitem">I’ve finished one of these</button>`)}
      </aside>
    </div>${rowbarHtml(p)}`;

  const mine = renderNo;
  const isCurrent = () => mine === renderNo;
  const viewerCtl = mountViewer(p, isCurrent);
  keepAwake();
  const refreshNotes = () => { $('#notes').innerHTML = notesHtml(p); $('#noteCount').textContent = `(${p.notes.length})`; };
  const refreshPhotos = () => { $('#photos').innerHTML = photosHtml(p.photos); hydrate($('#photos')); };
  const buzz = () => { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(12); };
  const setRow = n => {
    const up = n > p.counter.row;
    p.counter.row = Math.min(99999, Math.max(0, n));
    p.worked = Date.now();
    $('#rowVal').textContent = p.counter.row;
    $('.pinrow').textContent = p.counter.row;
    if (up && p.status === 'want') { p.status = 'progress'; $('[data-act=status]').value = 'progress'; toast('Started. You’ll find it on the Home page.'); }
    buzz();
    db.put('patterns', p).catch(() => {});
  };
  const setN = n => { p.counter2.n = Math.min(99999, Math.max(0, n)); $('#rowVal2').textContent = p.counter2.n; p.worked = Date.now(); buzz(); db.put('patterns', p).catch(() => {}); };
  const editPattern = async () => {
    flushView?.();
    const r = await openModal('Change pattern details', patternForm(p), {
      onOpen: wireSourceToggle, guard: true, check: checkPatternForm(p),
      save: async ({ fd }) => {
        if (losesPattern(p, fd) && !await confirmBox('Replace the pattern?', 'The pattern saved here now will be removed from the app. Your notes, photos and row count stay.', 'Replace it')) return false;
        await savePattern(p, fd);
      },
    });
    if (r) rerender();
  };
  const more = async () => {
    const pdfs = pdfList(src), on = hasPatternContent(src);
    const pick = await sheet(p.title, [
      ['edit', 'Change details'],
      ['second', p.counter2 ? 'Remove the second counter' : 'Add a second counter'],
      ...(p.counter.row ? [['zero', 'Start again from row 0']] : []),
      ...(on ? [['hltoggle', p.view.hlOff ? 'Show the yellow bar' : 'Hide the yellow bar'], ...(p.view.hlOff ? [] : [['hlsize', 'Change the size of the yellow bar']])] : []),
      ...pdfs.map((_, k) => ['pdf' + k, pdfs.length > 1 ? `Open part ${k + 1} in its own window` : 'Open the PDF in its own window']),
      ['delete', 'Delete this pattern', true],
    ]);
    if (!pick) return;
    if (pick === 'edit') return editPattern();
    if (pick === 'second') {
      if (p.counter2) {
        const old = p.counter2;
        return withUndo('Second counter removed', () => update('patterns', p, c => { delete c.counter2; }), () => update('patterns', byId('patterns', id), c => { c.counter2 = old; }));
      }
      const r = await openModal('Add a second counter', '<p>Handy for counting repeats while the main counter counts rows.</p><label>What are you counting?<input name="label" required maxlength="20" value="Repeats"></label>', { ok: 'Add it' });
      if (r) { await update('patterns', p, c => { c.counter2 = { label: r.fd.get('label').trim(), n: 0 }; }); rerender(); }
      return;
    }
    if (pick === 'zero') {
      const was = p.counter.row, put = n => update('patterns', byId('patterns', id), c => { c.counter.row = n; });
      return withUndo('Back to row 0', () => put(0), () => put(was));
    }
    if (pick.startsWith('pdf')) {
      const w = window.open('', '_blank'); // opened straight away, or phones block it
      const u = await fileUrl(pdfs[+pick.slice(3)]);
      if (u && w) w.location = u; else { w?.close(); toast(u ? 'Your browser stopped the PDF opening' : 'That PDF isn’t on this device'); }
      return;
    }
    if (pick === 'delete') {
      if (!await confirmBox('Delete this pattern?', `“${esc(p.title)}” will go, with its notes and photos. Plushies you made from it stay.`)) return;
      const gone = byId('patterns', id);
      viewerCleanup?.(); viewerCleanup = null;
      goTo('#/patterns');
      return withUndo('Pattern deleted', () => remove('patterns', id), () => save('patterns', gone), patternFiles(gone));
    }
    const ctl = await viewerCtl;
    if (pick === 'hlsize') ctl?.size();
    if (pick === 'hltoggle') ctl?.toggle();
  };
  setTop({ title: p.title, back: '#/patterns', more });

  view.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'plus') return setRow(p.counter.row + 1);
    if (act === 'minus') return setRow(p.counter.row - 1);
    if (act === 'plus2') return setN(p.counter2.n + 1);
    if (act === 'minus2') return setN(p.counter2.n - 1);
    if (act === 'setrow') {
      const r = await openModal('Which row are you on?', `<label>Row number<input type="number" name="row" min="0" max="99999" required inputmode="numeric" value="${p.counter.row}"></label>`, { ok: 'Save' });
      if (r) setRow(parseInt(r.fd.get('row'), 10) || 0);
      return;
    }
    if (act === 'setrow2') {
      const r = await openModal('Second counter', `<label>What are you counting?<input name="label" required maxlength="20" value="${esc(p.counter2.label)}"></label>
        <label>Number<input type="number" name="n" min="0" max="99999" required inputmode="numeric" value="${p.counter2.n}"></label>`);
      if (r) { p.counter2.label = r.fd.get('label').trim(); $('.second .rowno small').textContent = p.counter2.label; setN(parseInt(r.fd.get('n'), 10) || 0); }
      return;
    }
    if (b.dataset.tabpane) {
      patPane = b.dataset.tabpane;
      $$('.pane', view).forEach(x => x.classList.toggle('on', x.dataset.pane === patPane));
      $$('.pane-tabs button', view).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
      window.scrollTo(0, 0);
      if (patPane === 'pattern') (await viewerCtl)?.shown();
      return;
    }
    if (act === 'edit') return editPattern();
    if (act === 'logitem') return addItem({ patternId: p.id, name: p.title });
    if (['zoomin', 'zoomout', 'hlup', 'hldown'].includes(act)) {
      const ctl = await viewerCtl;
      if (!ctl) return toast('The pattern hasn’t opened yet');
      if (act === 'zoomin') return ctl.zoom(1);
      if (act === 'zoomout') return ctl.zoom(-1);
      if (p.view.hlOff) ctl.toggle();
      return ctl.nudge(act === 'hlup' ? -1 : 1);
    }
    if (b.dataset.noteDel) {
      const n = p.notes.find(x => x.id === b.dataset.noteDel);
      return withUndo('Note deleted', () => update('patterns', p, c => { c.notes = c.notes.filter(x => x.id !== n.id); }), () => update('patterns', byId('patterns', id), c => { c.notes.push(n); }));
    }
    if (b.dataset.noteEdit) {
      const n = p.notes.find(x => x.id === b.dataset.noteEdit);
      const r = await openModal('Change note', `<label>Note<textarea name="text" rows="5" required>${esc(n.text)}</textarea></label>
        <label>About row<input type="number" name="row" min="0" inputmode="numeric" value="${n.row ?? ''}" placeholder="Leave empty if it’s not about a row"></label>`, { guard: true });
      if (!r) return;
      n.text = r.fd.get('text').trim();
      n.row = r.fd.get('row') === '' ? null : parseInt(r.fd.get('row'), 10);
      await save('patterns', p); refreshNotes();
      return;
    }
    if (b.dataset.photo) {
      const fid = b.dataset.photo;
      lightbox(fid, { onDelete: () => withUndo('Photo deleted', () => update('patterns', p, c => { c.photos = c.photos.filter(x => x !== fid); }), () => update('patterns', byId('patterns', id), c => { c.photos.push(fid); }), [fid]) });
    }
  };
  view.onchange = async e => {
    if (e.target.dataset.act === 'status') {
      p.status = e.target.value;
      p.worked = Date.now();
      await save('patterns', p);
      toast(`Moved to “${PAT_STATUS[p.status]}”`);
    }
    if (e.target.dataset.act === 'addphoto') {
      const fs = [...e.target.files];
      if (!fs.length) return;
      const ids = await storePhotos(fs);
      if (!ids.length) return refreshPhotos();
      p.photos.push(...ids);
      await save('patterns', p);
      if (!isCurrent()) return;
      refreshPhotos();
      if (ids.length === fs.length) toast(plural(ids.length, 'photo') + ' added');
    }
  };
  view.oninput = e => { if (e.target.closest('.note-add') && e.target.name === 'text') noteDrafts[id] = e.target.value; };
  view.onsubmit = async e => {
    if (!e.target.matches('.note-add')) return;
    e.preventDefault();
    const form = e.target, fd = new FormData(form), text = fd.get('text').trim();
    if (!text) { toast('Write your note first'); return form.text.focus(); }
    const note = { id: uid(), date: Date.now(), text, row: fd.get('pin') ? p.counter.row : null };
    p.notes.push(note);
    try { await save('patterns', p); } catch { p.notes = p.notes.filter(n => n !== note); return; } // the words stay in the box
    delete noteDrafts[id];
    if (!isCurrent()) return;
    form.text.value = ''; form.pin.checked = false;
    refreshNotes();
    toast('Note saved');
  };
};

/* =========================================================
   PLUSHIES – shared bits
   ========================================================= */
function calc(i) {
  const sold = +i.soldPrice || 0, cut = +i.cutAmount || 0, mat = +i.materialsCost || 0;
  const made = sold - cut - mat;
  return { sold, cut, mat, toMe: sold - cut, made, perHour: i.minutes ? made / (i.minutes / 60) : null };
}
function sellerCut(s, price) {
  if (!s || !price) return 0;
  if (s.cutType === 'percent') return Math.min(price, Math.round(price * (+s.cutValue || 0)) / 100);
  if (s.cutType === 'fixed') return Math.min(price, +s.cutValue || 0);
  return 0;
}
function cutRuleText(s) {
  if (s.cutType === 'percent') return `${esc(s.name)} keeps ${s.cutValue}% of each sale.`;
  if (s.cutType === 'fixed') return `${esc(s.name)} keeps ${money(s.cutValue)} per sale.`;
  return `${esc(s.name)} doesn’t keep any of the money.`;
}
function itemStatusText(i) {
  if (i.status === 'sold') return `Sold ${fmtDate(i.soldDate)}${i.sellerId ? ' by ' + esc(sellerName(i.sellerId)) : ''}`;
  if (i.status === 'seller') return `With ${esc(sellerName(i.sellerId) || 'seller')}`;
  return 'At home with you';
}
const itemPrice = i => i.status === 'sold' ? money(i.soldPrice) : i.askingPrice == null ? '' : money(i.askingPrice);
const unpaidItem = i => i.status === 'sold' && !i.paid && calc(i).toMe > 0;
const itemRow = (i, extra = '', sub = '') => `<li><a class="row" href="#/item/${i.id}"><span class="mini">${cover(i.photos?.[0], 'bear')}</span>
  <span class="row-main"><span class="row-name">${esc(i.name)}</span><small>${sub || itemStatusText(i)}</small></span>
  ${sub ? '' : `<span class="row-end">${itemPrice(i)}${unpaidItem(i) ? '<small class="danger-text">Not paid</small>' : ''}</span>`}</a>${extra}</li>`;
function itemCard(i) {
  const where = i.status === 'seller' ? 'With ' + esc(sellerName(i.sellerId)) : i.status === 'sold' ? 'Sold' : 'At home';
  return `<a class="card" href="#/item/${i.id}"><div class="cover">${cover(i.photos?.[0], 'bear')}</div>
    <h3>${esc(i.name)}</h3><p>${[`<b>${itemPrice(i)}</b>`, where].filter(x => x !== '<b></b>').join(' ')}${unpaidItem(i) ? '<br><b class="danger-text">Not paid yet</b>' : ''}</p></a>`;
}
function addHist(i, date, text) { (i.history ||= []).push({ date, text, at: Date.now() }); }

/* ---------- plushie form ---------- */
const yarnRow = (y = {}) => `<div class="yarn-row">
  <input name="y_brand" placeholder="Brand" value="${esc(y.brand)}" aria-label="Yarn brand">
  <input name="y_colour" placeholder="Colour" value="${esc(y.colour)}" aria-label="Yarn colour">
  <input name="y_weight" placeholder="Type, e.g. DK" value="${esc(y.weight)}" aria-label="Yarn weight">
  <button type="button" class="link" data-del-yarn aria-label="Remove this yarn">Remove</button></div>`;
function itemForm(i = {}) {
  const yarns = i.yarns?.length ? i.yarns : [{}];
  return `
  <label>Name<input name="name" required value="${esc(i.name)}" placeholder="e.g. Pink bunny"></label>
  <label>Which pattern did you use?<select name="patternId"><option value="">None of these</option>
    ${S.patterns.map(p => `<option value="${p.id}" ${i.patternId === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select></label>
  ${i.id ? '' : '<label>Photos<input type="file" name="photos" accept="image/*" multiple></label>'}
  <label>Colours<input name="colours" value="${esc(i.colours)}" placeholder="e.g. pastel pink, cream, black eyes"></label>
  <fieldset><legend>Yarn used</legend><div class="yarn-rows">${yarns.map(yarnRow).join('')}</div>
    <button type="button" class="btn" data-add-yarn>Add another yarn</button></fieldset>
  <div class="row2">
    <label>Hook size<input name="hook" value="${esc(i.hook)}" placeholder="e.g. 3.5mm"></label>
    <label>Date finished<input type="date" name="finished" value="${esc(i.finished || today())}"></label>
  </div>
  <label>Time taken to make
    <div class="time-row">
      <input name="hrs" type="number" min="0" step="1" inputmode="numeric" value="${i.minutes ? Math.floor(i.minutes / 60) : ''}" aria-label="Hours"><span>hours</span>
      <input name="mins" type="number" min="0" max="59" step="1" inputmode="numeric" value="${i.minutes ? i.minutes % 60 : ''}" aria-label="Minutes"><span>minutes</span>
    </div></label>
  <div class="row2">
    <label>Yarn and materials cost (${CUR})<input name="materialsCost" type="number" step="0.01" min="0" inputmode="decimal" value="${i.materialsCost ?? ''}"></label>
    <label>Price to ask for (${CUR})<input name="askingPrice" type="number" step="0.01" min="0" inputmode="decimal" value="${i.askingPrice ?? ''}"></label>
  </div>
  <p class="hint" style="margin:-.4rem 0 1rem">Only the name is needed. You can fill in the rest later.</p>
  <label>Notes<textarea name="notes" rows="2">${esc(i.notes)}</textarea></label>`;
}
function wireYarns(f) {
  f.addEventListener('click', e => {
    if (e.target.closest('[data-add-yarn]')) f.querySelector('.yarn-rows').insertAdjacentHTML('beforeend', yarnRow());
    const d = e.target.closest('[data-del-yarn]');
    if (d) d.closest('.yarn-row').remove();
  });
}
function readItemForm(i, fd) {
  i.name = fd.get('name').trim();
  i.patternId = fd.get('patternId') || null;
  i.colours = fd.get('colours').trim();
  const b = fd.getAll('y_brand'), c = fd.getAll('y_colour'), w = fd.getAll('y_weight');
  i.yarns = b.map((_, k) => ({ brand: b[k].trim(), colour: c[k].trim(), weight: w[k].trim() })).filter(y => y.brand || y.colour || y.weight);
  i.hook = fd.get('hook').trim();
  i.finished = fd.get('finished');
  const hrs = parseInt(fd.get('hrs'), 10) || 0, mins = parseInt(fd.get('mins'), 10) || 0;
  i.minutes = hrs * 60 + mins || null;
  i.materialsCost = num(fd.get('materialsCost'));
  i.askingPrice = num(fd.get('askingPrice'));
  i.notes = fd.get('notes').trim();
}
async function addItem(preset = {}, title = 'Add a finished plushie') {
  const id = uid();
  const r = await openModal(title, itemForm(preset), {
    onOpen: wireYarns, guard: true,
    save: async ({ fd }) => {
      const i = { id, created: Date.now(), status: 'home', sellerId: null, photos: [], history: [] };
      readItemForm(i, fd);
      addHist(i, i.finished || today(), 'Finished');
      try {
        i.photos = await storePhotos(fd.getAll('photos').filter(f => f && f.size));
        await save('items', i);
      } catch (e) { for (const f of i.photos) await deleteFile(f).catch(() => {}); throw e; }
    },
  });
  if (r) location.hash = '#/item/' + id;
}

/* ---------- plushie actions (used on several pages) ---------- */
async function giveItems(items, presetSellerId) {
  const single = items.length === 1 ? items[0] : null;
  const choices = activeSellers().filter(s => !single || s.id !== single.sellerId);
  const r = await openModal(single ? `Give “${single.name}” to…` : `Give ${items.length} plushies to…`, `
    <label>Seller<select name="sellerId">${choices.map(s => `<option value="${s.id}" ${s.id === presetSellerId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
      <option value="__new" ${choices.length ? '' : 'selected'}>Someone new</option></select></label>
    <label data-new>Their name<input name="newName"></label>
    <label>Date<input type="date" name="date" value="${today()}"></label>`, {
    ok: 'Give',
    onOpen: f => { const upd = () => { const isNew = f.sellerId.value === '__new'; f.querySelector('[data-new]').hidden = !isNew; f.newName.required = isNew; }; f.sellerId.onchange = upd; upd(); },
  });
  if (!r) return false;
  let sid = r.fd.get('sellerId');
  if (sid === '__new') {
    const s = { id: uid(), created: Date.now(), name: r.fd.get('newName').trim(), cutType: 'none', cutValue: null };
    await save('sellers', s);
    sid = s.id;
  }
  const date = r.fd.get('date') || today();
  await save('items', ...items.map(x => {
    const i = structuredClone(x);
    const from = i.status === 'seller' ? sellerName(i.sellerId) : null;
    i.status = 'seller'; i.sellerId = sid; i.givenDate = date;
    addHist(i, date, from ? `Moved from ${from} to ${sellerName(sid)}` : `Given to ${sellerName(sid)}`);
    return i;
  }));
  toast(`Given to ${sellerName(sid)}`);
  return true;
}
async function sellItem(i, editing = false) {
  const s = byId('sellers', i.sellerId);
  const price = editing ? i.soldPrice : (i.askingPrice ?? '');
  const cut = editing ? (i.cutAmount ?? 0) : sellerCut(s, +price);
  const r = await openModal(editing ? `Change the sale of ${i.name}` : `${i.name} has sold`, `
    <label>Sold for (${CUR})<input name="price" type="number" step="0.01" min="0" inputmode="decimal" required value="${price === '' || price == null ? '' : (+price).toFixed(2)}"></label>
    <label>Date sold<input type="date" name="date" value="${esc(editing ? i.soldDate : today())}"></label>
    ${s ? `<label>How much does ${esc(s.name)} keep? (${CUR})<input name="cut" type="number" step="0.01" min="0" inputmode="decimal" value="${(+cut || 0).toFixed(2)}"></label>
      <p class="hint">${cutRuleText(s)} You can change it for this sale.</p>` : ''}
    <label class="check"><input type="checkbox" name="paid" ${i.paid || (!s && !editing) ? 'checked' : ''}> I’ve been paid for it</label>`, {
    ok: editing ? 'Save' : 'Mark as sold',
    check: fd => s && num(fd.get('cut')) > num(fd.get('price')) ? `${s.name} can’t keep more than the plushie sold for.` : '',
    onOpen: f => { if (s && !editing) f.price.addEventListener('input', () => { f.cut.value = (sellerCut(s, +f.price.value) || 0).toFixed(2); }); },
  });
  if (!r) return false;
  i = structuredClone(i);
  i.status = 'sold';
  i.soldPrice = num(r.fd.get('price')) ?? 0;
  i.soldDate = r.fd.get('date') || today();
  i.cutAmount = s ? (num(r.fd.get('cut')) ?? 0) : 0;
  const paid = !!r.fd.get('paid');
  if (paid && !i.paid) i.paidDate = today();
  i.paid = paid;
  if (!editing) addHist(i, i.soldDate, `Sold${s ? ' by ' + s.name : ' by me'} for ${money(i.soldPrice)}`);
  else addHist(i, today(), `Sale details changed (${money(i.soldPrice)})`);
  await save('items', i);
  toast(editing ? 'Sale updated' : 'Marked as sold. Well done!');
  return true;
}
async function setPaid(i, paid) {
  await update('items', i, c => {
    c.paid = paid;
    c.paidDate = paid ? today() : null;
    addHist(c, today(), paid ? 'You were paid' : 'Marked as not paid');
  });
  toast(paid ? 'Marked as paid' : 'Marked as not paid');
}

/* =========================================================
   PLUSHIES – list
   ========================================================= */
const itemF = { status: 'all', seller: '', q: '' };
routes.items = async function viewItems() {
  setTop({ title: 'Plushies' });
  const c = k => S.items.filter(i => i.status === k).length;
  const who = S.sellers.filter(s => S.items.some(i => i.sellerId === s.id));
  if (itemF.seller && !who.some(s => s.id === itemF.seller)) itemF.seller = '';
  view.innerHTML = `
    <button class="btn primary main-add" data-act="add">Add a finished plushie</button>
    ${S.items.length ? `<div class="filters"><input type="search" id="q" placeholder="Search name, colour or yarn" aria-label="Search your plushies" value="${esc(itemF.q)}">
      ${who.length ? `<select data-act="seller" aria-label="Seller"><option value="">Every seller</option>${who.map(s => `<option value="${s.id}" ${itemF.seller === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : ''}</div>
    ${segHtml([['all', 'All', S.items.length], ['home', 'With me', c('home')], ['seller', 'With sellers', c('seller')], ['sold', 'Sold', c('sold')]], itemF.status)}` : ''}
    <div class="showing" id="showing" aria-live="polite"></div><div class="grid items" id="itemList"></div>`;
  const list = $('#itemList');
  const draw = () => {
    const words = itemF.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const its = S.items.filter(i => {
      if ((itemF.status !== 'all' && i.status !== itemF.status) || (itemF.seller && i.sellerId !== itemF.seller)) return false;
      const text = [i.name, i.colours, i.notes, ...(i.yarns || []).map(y => `${y.brand} ${y.colour} ${y.weight}`)].join(' ').toLowerCase();
      return words.every(w => text.includes(w));
    });
    $('#showing').innerHTML = showingLine(its.length, S.items.length);
    list.innerHTML = its.length ? its.map(itemCard).join('') : empty(S.items.length ? 'No plushies match that.' : 'When you finish a plushie, add it here to keep track of who has it and what it sells for.');
    hydrate(list);
  };
  draw();
  if ($('#q')) $('#q').oninput = e => { itemF.q = e.target.value; draw(); };
  view.onchange = e => { if (e.target.dataset.act === 'seller') { itemF.seller = e.target.value; draw(); } };
  view.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'add') return addItem();
    if (b.dataset.act === 'clear') { Object.assign(itemF, { q: '', status: 'all', seller: '' }); return rerender(); }
    if (b.dataset.status) { itemF.status = b.dataset.status; rerender(); }
  };
};

/* =========================================================
   PLUSHIE – detail
   ========================================================= */
const dd = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
function tagHtml(i) {
  const s = byId('sellers', i.sellerId);
  if (i.status === 'home') return `<div class="tag"><p class="price">${i.askingPrice == null ? 'No price yet' : money(i.askingPrice)}</p><p>At home with you</p></div>
    <div class="stack"><button class="btn primary big" data-act="give">Give it to a seller</button><button class="btn big" data-act="sell">I sold it myself</button></div>`;
  if (i.status === 'seller') return `<div class="tag"><p class="price">${i.askingPrice == null ? 'No price yet' : money(i.askingPrice)}</p><p>With ${esc(s?.name || 'a seller')} since ${fmtDate(i.givenDate)}</p></div>
    <div class="stack"><button class="btn primary big" data-act="sell">It’s been sold</button><button class="btn big" data-act="takeback">${esc(s?.name || 'The seller')} gave it back</button></div>`;
  const c = calc(i), owes = !i.paid && c.toMe > 0;
  return `<div class="tag"><p class="price">${money(c.sold)}</p><p>Sold ${s ? `by ${esc(s.name)} ` : ''}on ${fmtDate(i.soldDate)}</p>
      <p>${i.paid ? `<b class="good-text">You’ve been paid</b>` : owes ? `<b class="danger-text">${s ? `${esc(s.name)} owes you ${money(c.toMe)}` : 'Not paid for yet'}</b>` : ''}</p></div>
    ${owes ? '<button class="btn primary big" data-act="paid">I’ve been paid</button>' : ''}
    <div class="sum gap-s"><div><span>Sold for</span><span>${money(c.sold)}</span></div>
      ${c.cut ? `<div><span>${esc(s?.name || 'Seller')} kept</span><span>− ${money(c.cut)}</span></div>` : ''}
      ${c.mat ? `<div><span>Yarn and materials</span><span>− ${money(c.mat)}</span></div>` : ''}
      <div class="total ${c.made < 0 ? 'loss' : ''}"><span>You made</span><span>${money(c.made)}</span></div></div>
    ${c.perHour !== null ? `<p class="hint">That’s ${money(c.perHour)} an hour, for ${fmtMins(i.minutes)}.</p>` : ''}`;
}

routes.item = async function viewItem(id) {
  const i = byId('items', id);
  if (!i) return notFound();
  i.photos ||= [];
  const pat = byId('patterns', i.patternId);
  const yarn = (i.yarns || []).map(y => esc([y.brand, y.colour, y.weight].filter(Boolean).join(', '))).join('<br>');
  const facts = [['Pattern', pat ? `<a href="#/pattern/${pat.id}">${esc(pat.title)}</a>` : ''], ['Colours', esc(i.colours)], ['Yarn', yarn], ['Hook', esc(i.hook)], ['Finished', fmtDate(i.finished)],
    ['Time taken', i.minutes ? fmtMins(i.minutes) : ''], ['Materials', i.materialsCost ? money(i.materialsCost) : ''], ['Notes', i.notes ? `<span class="pre">${esc(i.notes)}</span>` : '']].filter(f => f[1]);
  view.innerHTML = `<div class="cols item three stack-right">
      <section class="photos hero" id="photos">${photosHtml(i.photos)}</section>
      <section>${tagHtml(i)}</section>
      <section class="facts"><dl class="details">${facts.map(f => dd(...f)).join('')}</dl>
        <button class="btn gap-s" data-act="edit">Change details</button>
        <details><summary>What’s happened to it</summary><ul class="history">
          ${(i.history || []).slice().reverse().map(h => `<li><span class="muted">${fmtDate(h.date)}</span><br>${esc(h.text)}</li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul></details>
      </section></div>`;

  const edit = async () => {
    if (await openModal('Change plushie details', itemForm(i), { onOpen: wireYarns, guard: true, save: ({ fd }) => update('items', i, c => readItemForm(c, fd)) })) rerender();
  };
  const more = async () => {
    const pick = await sheet(i.name, [
      ['edit', 'Change details'],
      ['another', 'Make another like this'],
      ...(i.status === 'seller' ? [['give', 'Move to a different seller']] : []),
      ...(i.status === 'sold' ? [['editsale', 'Change the sale'], ...(i.paid ? [['unpaid', 'Mark as not paid']] : []), ['unsell', 'It wasn’t sold after all']] : []),
      ['delete', 'Delete this plushie', true],
    ]);
    if (pick === 'edit') return edit();
    if (pick === 'another') return addItem({ name: i.name, patternId: i.patternId, colours: i.colours, yarns: i.yarns, hook: i.hook, minutes: i.minutes, materialsCost: i.materialsCost, askingPrice: i.askingPrice, notes: i.notes }, 'Another ' + i.name);
    if (pick === 'give') { if (await giveItems([i])) rerender(); return; }
    if (pick === 'editsale') { if (await sellItem(i, true)) rerender(); return; }
    if (pick === 'unpaid') { await setPaid(i, false); return rerender(); }
    if (pick === 'unsell') {
      const s = byId('sellers', i.sellerId), back = s && !s.archived;
      if (!await confirmBox('Undo this sale?', `The sale will be removed, and the plushie goes back to being with ${back ? esc(s.name) : 'you'}.`, 'Undo sale')) return;
      await update('items', i, c => {
        c.status = back ? 'seller' : 'home';
        if (!back) c.sellerId = null;
        c.soldPrice = c.soldDate = c.cutAmount = c.paidDate = null; c.paid = false;
        addHist(c, today(), 'Sale undone');
      });
      toast('Sale undone'); return rerender();
    }
    if (pick === 'delete') {
      if (!await confirmBox('Delete this plushie?', `“${esc(i.name)}” will go, with its photos${i.status === 'sold' ? ' and its sale. That changes your money totals' : ''}.`)) return;
      goTo('#/items');
      return withUndo('Plushie deleted', () => remove('items', id), () => save('items', i), i.photos);
    }
  };
  setTop({ title: i.name, back: '#/items', more });

  view.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'edit') return edit();
    if (act === 'give') { if (await giveItems([i])) rerender(); return; }
    if (act === 'sell') { if (await sellItem(i)) rerender(); return; }
    if (act === 'paid') { await setPaid(i, true); return rerender(); }
    if (act === 'takeback') {
      const from = sellerName(i.sellerId);
      return withUndo('Back with you', () => update('items', i, c => { c.status = 'home'; c.sellerId = null; c.givenDate = null; addHist(c, today(), `Given back by ${from}`); }), () => save('items', i));
    }
    if (b.dataset.photo) {
      const fid = b.dataset.photo;
      lightbox(fid, { onDelete: () => withUndo('Photo deleted', () => update('items', i, c => { c.photos = c.photos.filter(x => x !== fid); }), () => update('items', byId('items', id), c => { c.photos.push(fid); }), [fid]) });
    }
  };
  view.onchange = async e => {
    if (e.target.dataset.act !== 'addphoto') return;
    const fs = [...e.target.files];
    if (!fs.length) return;
    const ids = await storePhotos(fs);
    if (ids.length) await update('items', i, c => { c.photos.push(...ids); });
    rerender();
  };
};

/* =========================================================
   SELLERS
   ========================================================= */
function sellerStats(sid) {
  const its = S.items.filter(i => i.sellerId === sid);
  const holding = its.filter(i => i.status === 'seller');
  const sold = its.filter(i => i.status === 'sold').sort((a, b) => (b.soldDate || '').localeCompare(a.soldDate || ''));
  return {
    holding, sold,
    holdingValue: sum(holding, i => +i.askingPrice),
    soldTotal: sum(sold, i => calc(i).sold),
    made: sum(sold, i => calc(i).made),
    owed: sum(sold.filter(i => !i.paid), i => calc(i).toMe),
  };
}
function sellerForm(s = {}) {
  return `
  <label>Name<input name="name" required value="${esc(s.name)}" placeholder="e.g. Sarah"></label>
  <label>Phone number, or where they sell<input name="contact" value="${esc(s.contact)}"></label>
  <fieldset><legend>Do they keep some of the money from each sale?</legend><div class="choice">
    ${[['none', 'No'], ['percent', 'A percentage'], ['fixed', 'A fixed amount']].map(([k, v]) =>
      `<label><input type="radio" name="cutType" value="${k}" ${(s.cutType || 'none') === k ? 'checked' : ''}>${v}</label>`).join('')}
  </div></fieldset>
  <label data-cut>How much<input name="cutValue" type="number" step="0.01" min="0" inputmode="decimal" value="${s.cutValue ?? ''}"></label>
  <label>Notes<textarea name="notes" rows="2">${esc(s.notes)}</textarea></label>`;
}
function wireSellerForm(f) {
  const upd = () => {
    const t = f.querySelector('[name=cutType]:checked')?.value;
    const lab = f.querySelector('[data-cut]');
    lab.hidden = t === 'none';
    f.cutValue.disabled = t === 'none'; f.cutValue.required = t !== 'none';
    if (t === 'percent') f.cutValue.max = 100; else f.cutValue.removeAttribute('max');
    lab.firstChild.textContent = t === 'percent' ? 'Percentage they keep (%)' : `Amount they keep per sale (${CUR})`;
  };
  f.addEventListener('change', upd);
  upd();
}
function readSellerForm(s, fd) {
  s.name = fd.get('name').trim();
  s.contact = fd.get('contact').trim();
  s.cutType = fd.get('cutType') || 'none';
  s.cutValue = s.cutType === 'none' ? null : num(fd.get('cutValue'));
  s.notes = fd.get('notes').trim();
}
const sameName = s => fd => activeSellers().some(x => x.id !== s.id && x.name.toLowerCase() === fd.get('name').trim().toLowerCase()) ? 'You already have a seller with that name.' : '';
async function addSeller() {
  const s = { id: uid(), created: Date.now() };
  const r = await openModal('Add a seller', sellerForm(), { onOpen: wireSellerForm, guard: true, check: sameName(s), save: ({ fd }) => { readSellerForm(s, fd); return save('sellers', s); } });
  if (r) location.hash = '#/seller/' + s.id;
}
routes.sellers = async function viewSellers() {
  setTop({ title: 'Sellers' });
  const list = activeSellers();
  view.innerHTML = `<button class="btn primary main-add" data-act="add">Add a seller</button>
    ${list.length ? `<ul class="rows gap">${list.map(s => {
      const st = sellerStats(s.id);
      return `<li><a class="row" href="#/seller/${s.id}">${icon('people')}<span class="row-main"><span class="row-name">${esc(s.name)}</span><small>Has ${plural(st.holding.length, 'plushie')} now. Sold ${st.sold.length} so far.</small></span>
        ${st.owed > 0 ? `<span class="row-end"><small>Owes you</small>${money(st.owed)}</span>` : ''}</a></li>`;
    }).join('')}</ul>` : empty('Add the people who sell plushies for you. Then you can see who has what, and who owes you money.')}`;
  view.onclick = e => { if (e.target.closest('[data-act=add]')) addSeller(); };
};

// Tick which sales have been paid for: a seller might only pay for some of them
async function markPaid(o) {
  const r = await openModal(o.id ? `What has ${o.name} paid for?` : 'Which ones have been paid for?', `<div class="pick-list">${o.items.map(i => `<label class="check"><input type="checkbox" name="ids" value="${i.id}" checked>
      <span class="row-main">${esc(i.name)}<small class="hint"> sold ${fmtDate(i.soldDate)}</small></span><b class="num">${money(calc(i).toMe)}</b></label>`).join('')}</div>`, {
    ok: 'Paid',
    onOpen: f => {
      const upd = () => { const t = sum(o.items.filter(i => f.querySelector(`[value="${i.id}"]`).checked), i => calc(i).toMe); f.querySelector('[type=submit]').textContent = `I’ve been paid ${money(t)}`; };
      f.addEventListener('change', upd); upd();
    },
    check: fd => fd.getAll('ids').length ? '' : 'Tick at least one plushie.',
  });
  if (!r) return;
  const before = r.fd.getAll('ids').map(x => byId('items', x));
  return withUndo('Marked as paid', () => save('items', ...before.map(x => { const i = structuredClone(x); i.paid = true; i.paidDate = today(); addHist(i, today(), 'You were paid'); return i; })), () => save('items', ...before));
}

routes.seller = async function viewSeller(id) {
  const s = byId('sellers', id);
  if (!s) return notFound();
  const st = sellerStats(s.id);
  const atHome = S.items.filter(i => i.status === 'home');
  view.innerHTML = `<div class="cols three stack-right"><section>
      ${st.owed > 0 ? `<div class="owed"><p>${esc(s.name)} owes you</p><p class="price">${money(st.owed)}</p><button class="btn primary big" data-act="paid">${esc(s.name)} has paid me</button></div>` : ''}
      <h2>${esc(s.name)} has ${plural(st.holding.length, 'plushie')} now</h2>
      ${st.holding.length ? `<p class="muted">Worth ${money(st.holdingValue)} if they all sell.</p><ul class="rows gap-s">${st.holding.map(i => itemRow(i, `<button class="btn" data-sell="${i.id}" aria-label="${esc(i.name)} has sold">Sold</button>`, [itemPrice(i), i.givenDate ? `since ${fmtDate(i.givenDate)}` : ''].filter(Boolean).join(', ') || ' ')).join('')}</ul>` : ''}
      <button class="btn big gap-s ${st.owed > 0 ? '' : 'primary'}" data-act="give">Give plushies to ${esc(s.name)}</button>
    </section><section class="gap-phone">
      <h2>Sold so far</h2>
      ${st.sold.length ? `<p class="muted">${plural(st.sold.length, 'plushie')} for ${money(st.soldTotal)}. You made ${money(st.made)}.</p><ul class="rows gap-s">${st.sold.map(i => itemRow(i)).join('')}</ul>` : '<p class="muted">Nothing sold yet.</p>'}
    </section><section class="gap-stack"><h2>About ${esc(s.name)}</h2><p>${cutRuleText(s)}</p>${s.contact ? `<p class="pre">${esc(s.contact)}</p>` : ''}${s.notes ? `<p class="pre">${esc(s.notes)}</p>` : ''}
    </section></div>`;

  setTop({ title: s.name, back: '#/sellers', more: async () => {
    const pick = await sheet(s.name, [['edit', 'Change details'], ['delete', 'Remove this seller', true]]);
    if (pick === 'edit') {
      if (await openModal('Change seller details', sellerForm(s), { onOpen: wireSellerForm, guard: true, check: sameName(s), save: ({ fd }) => update('sellers', s, c => readSellerForm(c, fd)) })) rerender();
    }
    if (pick === 'delete') {
      if (st.holding.length) return openModal('You can’t remove them yet', `<p>${esc(s.name)} still has ${plural(st.holding.length, 'plushie')}. Mark them as sold or given back first.</p>`, { ok: '', cancel: 'OK' });
      if (st.owed > 0) return openModal('You can’t remove them yet', `<p>${esc(s.name)} still owes you ${money(st.owed)}. Once you’ve been paid, press <b>${esc(s.name)} has paid me</b>.</p>`, { ok: '', cancel: 'OK' });
      if (!await confirmBox('Remove this seller?', `${esc(s.name)} will go from your list.${st.sold.length ? ` Their ${plural(st.sold.length, 'past sale')} will stay on the Money page.` : ''}`, 'Remove')) return;
      goTo('#/sellers');
      return withUndo('Seller removed', () => st.sold.length ? update('sellers', s, c => { c.archived = true; }) : remove('sellers', s.id), () => save('sellers', s)); // past sales keep the name
    }
  } });

  view.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.sell) { if (await sellItem(byId('items', b.dataset.sell))) rerender(); return; }
    if (b.dataset.act === 'paid') return markPaid(owedList().find(o => o.id === s.id));
    if (b.dataset.act !== 'give') return;
    if (!atHome.length) {
      if (await openModal('No plushies at home', '<p>All your plushies are sold or with someone already.</p>', { ok: 'Add a plushie' })) addItem();
      return;
    }
    const r = await openModal(`Give plushies to ${s.name}`, `<p>Tick the ones you’re handing over.</p><div class="pick-list">
      ${atHome.map(i => `<label class="check"><input type="checkbox" name="ids" value="${i.id}"><span class="row-main">${esc(i.name)}${i.colours ? `<small class="hint"> ${esc(i.colours)}</small>` : ''}</span><b class="num">${i.askingPrice == null ? '' : money(i.askingPrice)}</b></label>`).join('')}</div>
      <label>Date<input type="date" name="date" value="${today()}"></label>`, { ok: 'Give', check: fd => fd.getAll('ids').length ? '' : 'Tick at least one plushie.' });
    if (!r) return;
    const date = r.fd.get('date') || today(), before = r.fd.getAll('ids').map(x => byId('items', x));
    return withUndo(`${plural(before.length, 'plushie')} given to ${s.name}`, () => save('items', ...before.map(x => {
      const i = structuredClone(x);
      i.status = 'seller'; i.sellerId = s.id; i.givenDate = date;
      addHist(i, date, `Given to ${s.name}`);
      return i;
    })), () => save('items', ...before));
  };
};

/* =========================================================
   MONEY
   ========================================================= */
const monF = { seller: '', month: '' };
routes.money = async function viewMoney() {
  setTop({ title: 'Money' });
  const allSold = S.items.filter(i => i.status === 'sold');
  const months = [...new Set(allSold.filter(i => i.soldDate).map(i => i.soldDate.slice(0, 7)))].sort().reverse();
  if (monF.month && !months.includes(monF.month)) monF.month = '';
  const who = S.sellers.filter(s => allSold.some(i => i.sellerId === s.id));
  if (monF.seller && monF.seller !== '__me' && !who.some(s => s.id === monF.seller)) monF.seller = '';
  const sold = allSold.filter(i => (!monF.seller || (monF.seller === '__me' ? !i.sellerId : i.sellerId === monF.seller)) && (!monF.month || i.soldDate?.startsWith(monF.month)))
    .sort((a, b) => (b.soldDate || '').localeCompare(a.soldDate || ''));
  const T = { sold: sum(sold, i => calc(i).sold), cut: sum(sold, i => calc(i).cut), mat: sum(sold, i => calc(i).mat), made: sum(sold, i => calc(i).made) };
  const timed = sold.filter(i => i.minutes);
  const perHour = timed.length ? sum(timed, i => calc(i).made) / (sum(timed, i => i.minutes) / 60) : null;
  const out = S.items.filter(i => i.status === 'seller'), home = S.items.filter(i => i.status === 'home');
  const owed = owedList();

  view.innerHTML = `<div class="cols ${allSold.length ? 'three stack-left' : ''}"><section>
      ${owed.map((o, k) => `<div class="owed"><p>${owedTitle(o)}</p><p class="price">${money(o.amount)}</p><p class="muted">For ${plural(o.items.length, 'plushie')} sold</p>
        <button class="btn primary big" data-paid="${k}">${o.id ? `${esc(o.name)} has paid me` : 'I’ve been paid'}</button></div>`).join('')
        || `<div class="owed"><h2>${allSold.length ? 'Nobody owes you anything' : 'No sales yet'}</h2><p class="muted">${allSold.length ? 'You’ve been paid for everything that’s sold.' : 'When a plushie sells, open it and press “It’s been sold”. The money will show here.'}</p></div>`}
    </section><section>${allSold.length ? `<h2>What you’ve made</h2>
      <div class="filters"><select data-f="month" aria-label="When"><option value="">Since you started</option>${months.map(m => `<option value="${m}" ${monF.month === m ? 'selected' : ''}>${fmtMonth(m)}</option>`).join('')}</select>
        ${who.length ? `<select data-f="seller" aria-label="Who sold them"><option value="">Everyone’s sales</option>${who.map(s => `<option value="${s.id}" ${monF.seller === s.id ? 'selected' : ''}>${esc(s.name)}’s sales</option>`).join('')}
          <option value="__me" ${monF.seller === '__me' ? 'selected' : ''}>Ones you sold</option></select>` : ''}</div>
      <div class="sum"><div><span>${plural(sold.length, 'plushie')} sold for</span><span>${money(T.sold)}</span></div>
        <div><span>Sellers kept</span><span>− ${money(T.cut)}</span></div><div><span>Yarn and materials</span><span>− ${money(T.mat)}</span></div>
        <div class="total ${T.made < 0 ? 'loss' : ''}"><span>You made</span><span>${money(T.made)}</span></div></div>
      ${perHour !== null ? `<p class="hint">About ${money(perHour)} an hour, going by the ${timed.length === 1 ? 'one' : timed.length} you timed.</p>` : ''}` : ''}
      ${out.length || home.length ? `<h2 class="gap">Still to sell</h2><dl class="details"><dt>With sellers</dt><dd>${plural(out.length, 'plushie')}, worth ${money(sum(out, i => +i.askingPrice))}</dd><dt>With you</dt><dd>${plural(home.length, 'plushie')}, worth ${money(sum(home, i => +i.askingPrice))}</dd></dl>` : ''}
    </section><section class="gap-phone">
      ${allSold.length ? `<h2>Every sale</h2>${sold.length ? `<ul class="rows">${sold.map(i => itemRow(i)).join('')}</ul><button class="btn gap-s" data-act="csv">Save as a spreadsheet</button>` : '<p class="muted">No sales for that choice.</p>'}` : ''}
    </section></div>`;

  view.onchange = e => { if (e.target.dataset.f) { monF[e.target.dataset.f] = e.target.value; rerender(); } };
  view.onclick = async e => {
    const b = e.target.closest('button');
    if (b?.dataset.paid) return markPaid(owed[+b.dataset.paid]);
    if (b?.dataset.act !== 'csv') return;
    const q = v => { let t = String(v ?? ''); if (/^[=+\-@]/.test(t) && isNaN(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; }; // names starting with = would run as sums in Excel
    const rows = [['Date sold', 'Plushie', 'Seller', 'Colours', 'Sold for', 'Seller kept', 'Materials', 'You made', 'Time (hours)', 'Per hour', 'Paid'].map(q).join(',')];
    for (const i of sold) {
      const c = calc(i);
      rows.push([i.soldDate, i.name, i.sellerId ? sellerName(i.sellerId) : 'Me', i.colours, c.sold.toFixed(2), c.cut.toFixed(2), c.mat.toFixed(2), c.made.toFixed(2),
        i.minutes ? (i.minutes / 60).toFixed(2) : '', c.perHour !== null ? c.perHour.toFixed(2) : '', i.paid ? 'Yes' : 'No'].map(q).join(','));
    }
    const done = await saveFile(new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv' }), `plushie-sales-${monF.month || 'all'}.csv`);
    if (done) toast(done);
  };
};

/* =========================================================
   IMPORT many patterns from a folder
   ========================================================= */
function progressBox(title) {
  const d = document.createElement('dialog');
  d.className = 'modal';
  d.innerHTML = `<form><h2>${esc(title)}</h2><div class="modal-body"><p class="prog-text">Starting…</p>
    <div class="progress"><div></div></div><p class="hint prog-sub"></p></div>
    <div class="modal-actions"><button type="button" class="btn ghost" data-stop>Stop</button></div></form>`;
  document.body.append(d);
  d.addEventListener('cancel', e => e.preventDefault());
  d.showModal();
  const box = {
    stopped: false,
    set(i, n, text, sub = '') {
      d.querySelector('.prog-text').textContent = text;
      d.querySelector('.progress div').style.width = (n ? Math.round(i / n * 100) : 0) + '%';
      d.querySelector('.prog-sub').textContent = sub;
    },
    close() { d.close(); d.remove(); },
  };
  d.querySelector('[data-stop]').onclick = () => { box.stopped = true; d.querySelector('[data-stop]').textContent = 'Stopping…'; };
  return box;
}

const IMPORTABLE = /\.(pdf|png|jpe?g|webp)$/i;
const partLabel = p => p.replace(/^P(?=\d)/, 'Part ').replace(/^Part\s*/i, 'Part ');

function chooseImport() {
  return openModal('Bring in patterns', `
    <p>Pick the folder your patterns are in. You’ll see a list of what was found before anything is added.</p>
    <p class="hint">Your folder isn’t changed. If you’re asked “Upload files to this site?”, say yes. The files stay on this device.</p>
    <div class="stack" style="margin-top:1rem">
      <label class="btn primary big">Choose a folder<input type="file" webkitdirectory multiple class="sr" data-imp></label>
      <label class="btn big">Choose some files<input type="file" accept="application/pdf,.pdf,image/*" multiple class="sr" data-imp></label>
    </div>`, {
    ok: '',
    onOpen: f => f.addEventListener('change', e => {
      if (!e.target.matches('[data-imp]') || !e.target.files.length) return;
      const files = [...e.target.files];
      f.closest('dialog').forceClose();
      importPatterns(files);
    }),
  });
}

async function importPatterns(fileList) {
  const files = [...fileList].filter(f => IMPORTABLE.test(f.name) && f.size > 0);
  if (!files.length) return toast('No PDFs or pictures found there');
  navigator.storage?.persist?.().catch(() => {}); // ask the browser never to clear this app's storage

  /* 1. find exact copies (in the folder, and patterns already in the app) */
  const prog = progressBox('Checking your patterns…');
  const owner = {};
  for (const p of S.patterns) for (const id of [...pdfList(p.source), ...(p.source?.type === 'image' ? p.source.fileIds || [] : [])]) owner[id] = p.title;
  const existing = (await db.rawAll('files')).filter(f => owner[f.id]);
  const sizeCount = {};
  for (const f of files) sizeCount[f.size] = (sizeCount[f.size] || 0) + 1;
  for (const f of existing) { const sz = f.size ?? f.blob.size; sizeCount[sz] = (sizeCount[sz] || 0) + 1; }
  const messy = n => (/ copy\./i.test(n) ? 2 : 0) + (/\(\d+\)/.test(n) ? 1 : 0);
  // of identical copies, keep the cleanest name ("copy"/"(1)" lose), then the most descriptive (longest)
  files.sort((a, b) => messy(a.name) - messy(b.name) || b.name.length - a.name.length || a.name.localeCompare(b.name));
  const seen = new Map();
  for (const f of existing) {
    const sz = f.size ?? f.blob.size;
    if (sizeCount[sz] < 2) continue;
    if (!f.hash) { f.hash = await sha256(f.blob); f.size = sz; await db.put('files', f); }
    seen.set(f.hash, `already in the app as “${owner[f.id]}”`);
  }
  const items = [];
  for (let k = 0; k < files.length; k++) {
    if (prog.stopped) { prog.close(); return; }
    const f = files[k];
    let hash = null, dupOf = null;
    if (sizeCount[f.size] > 1) {
      prog.set(k, files.length, `Looking for copies… ${k + 1} of ${files.length}`, f.name);
      hash = await sha256(f);
      if (seen.has(hash)) dupOf = seen.get(hash);
      else seen.set(hash, `same file as “${f.name}”`);
    }
    items.push({ file: f, hash, dupOf, t: tidy(f.name) });
  }
  prog.close();

  /* 2. join multi-part patterns, tidy names */
  const rows = [];
  const groups = new Map();
  for (const it of items) if (!it.dupOf && it.t.groupKey) { if (!groups.has(it.t.groupKey)) groups.set(it.t.groupKey, []); groups.get(it.t.groupKey).push(it); }
  const grouped = new Set();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
    list.forEach(x => grouped.add(x));
    rows.push({ files: list.map(x => x.file), hashes: list.map(x => x.hash), title: list[0].t.title, designer: list[0].t.designer,
      tags: [...new Set(list.flatMap(x => x.t.tags))], note: `${list.length} parts joined into one pattern`, checked: true });
  }
  for (const it of items) {
    if (grouped.has(it)) continue;
    const t = it.t;
    rows.push({ files: [it.file], hashes: [it.hash], title: t.title + (t.part && !it.dupOf ? ` (${partLabel(t.part)})` : ''), designer: t.designer,
      tags: t.tags, note: it.dupOf ? `Exact copy – ${it.dupOf}` : '', checked: !it.dupOf, dup: !!it.dupOf });
  }
  // same name, different file: number them so they can be told apart
  const have = new Set(S.patterns.map(p => p.title.toLowerCase()));
  const count = {};
  rows.sort((a, b) => (a.dup ? 1 : 0) - (b.dup ? 1 : 0) || a.title.localeCompare(b.title));
  for (const r of rows) {
    if (r.dup) continue;
    const key = r.title.toLowerCase();
    count[key] = (count[key] || 0) + 1;
    if (count[key] > 1) { r.title += ' ' + count[key]; r.note = 'Same name as another pattern but a different file – check if you need both'; }
    else if (have.has(key)) r.note = 'You already have a pattern with this name (different file)';
  }

  /* 3. let the user check the list */
  const nDup = rows.filter(r => r.dup).length;
  const copies = `${nDup} exact ${nDup === 1 ? 'copy' : 'copies'}`;
  const r = await openModal('Check your patterns', `
    <p>${plural(rows.length - nDup, 'pattern')} to add${nDup ? `, ${copies} left out` : ''}. Change any names you like, then press the pink button.</p>
    ${nDup ? `<label class="check"><input type="checkbox" data-showdup> Show the ${copies} too</label>` : ''}
    <div class="imp-list">${rows.map((row, i) => `
      <div class="imp-row${row.dup ? ' dup' : ''}" data-i="${i}" ${row.dup ? 'hidden' : ''}>
        <input type="checkbox" class="imp-check" ${row.checked ? 'checked' : ''} aria-label="Import this">
        <div class="imp-fields">
          <input data-f="title" value="${esc(row.title)}" aria-label="Name">
          <div class="row2"><input data-f="designer" value="${esc(row.designer)}" placeholder="Designer" aria-label="Designer">
            <input data-f="tags" value="${esc(row.tags.join(' '))}" placeholder="Kind, e.g. bunny" aria-label="Kind of pattern"></div>
          <div class="hint">${row.files.map(f => `${esc(f.name)} <span class="muted">(${fmtSize(f.size)})</span>`).join('<br>')}
            ${row.note ? `<br><b class="${row.dup ? 'muted' : 'warn-text'}">${esc(row.note)}</b>` : ''}</div>
        </div>
      </div>`).join('')}</div>`, {
    ok: 'Add', wide: true, guard: true,
    onOpen: f => {
      const btn = f.querySelector('[type=submit]');
      const upd = () => { const n = $$('.imp-check', f).filter(c => c.checked).length; btn.textContent = `Add ${plural(n, 'pattern')}`; btn.disabled = !n; };
      f.addEventListener('change', e => {
        if (e.target.matches('[data-showdup]')) $$('.imp-row.dup', f).forEach(el => { el.hidden = !e.target.checked; });
        upd();
      });
      upd();
    },
  });
  if (!r) return;
  const chosen = [];
  $$('.imp-row', r.form).forEach(el => {
    if (!el.querySelector('.imp-check').checked) return;
    const row = rows[+el.dataset.i];
    row.title = el.querySelector('[data-f=title]').value.trim() || row.files[0].name;
    row.designer = el.querySelector('[data-f=designer]').value.trim();
    row.tags = splitTags(el.querySelector('[data-f=tags]').value);
    chosen.push(row);
  });

  /* 4. save them */
  const prog2 = progressBox('Adding your patterns…');
  let added = 0;
  const failed = [];
  let full = false;
  for (let n = 0; n < chosen.length; n++) {
    if (prog2.stopped) break;
    const row = chosen[n];
    prog2.set(n, chosen.length, `Adding ${n + 1} of ${chosen.length}`, row.title);
    try {
      const isImg = row.files.every(f => !/\.pdf$/i.test(f.name));
      const ids = [];
      for (let j = 0; j < row.files.length; j++) ids.push(await storeFile(row.files[j], isImg ? 2400 : 0, { kind: 'pattern', hash: row.hashes[j] || undefined }));
      const thumb = await makeThumb(row.files[0]);
      await db.put('patterns', {
        id: uid(), created: Date.now(), title: row.title, designer: row.designer, tags: row.tags, status: 'want', difficulty: '',
        notes: [], photos: [], counter: { row: 0 }, view: {}, thumb,
        source: { type: isImg ? 'image' : 'pdf', fileIds: ids }, importedFrom: row.files.map(f => f.name),
      });
      added++;
    } catch (e) {
      console.error(e);
      failed.push(row.title);
      if (e?.name === 'QuotaExceededError') { full = true; break; }
    }
  }
  const stopped = prog2.stopped;
  prog2.close();
  await load();
  await openModal('All done', `<p>${plural(added, 'pattern')} added.</p>
    ${failed.length ? `<p class="danger-text">Couldn’t add: ${failed.map(esc).join(', ')}</p>` : ''}
    ${full ? '<p class="danger-text">This device ran out of storage space.</p>' : ''}
    ${stopped || full ? '<p>Choose the same folder again to add the rest. Ones you already have are left out.</p>' : ''}`, { ok: 'See your patterns', cancel: 'Close' });
  location.hash = '#/patterns';
  rerender();
}

/* =========================================================
   SETTINGS + BACKUP
   ========================================================= */
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// iPhones and iPads: home screen apps can't be relied on to download, so offer the phone's own Share sheet instead
const isApple = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (!isApple || !navigator.canShare?.({ files: [file] })) { downloadBlob(blob, name); return 'Saved to your Downloads folder'; }
  hideToast();
  const r = await openModal('Your copy is ready', '<p>Press <b>Save it</b>, then choose <b>Save to Files</b>. You can email it to yourself instead if you like.</p>', {
    ok: 'Save it',
    save: async () => {
      try { await navigator.share({ files: [file] }); } catch (e) {
        if (e?.name === 'AbortError') return false; // the Share sheet was closed: leave the box open to try again
        downloadBlob(blob, name);
      }
    },
  });
  return r ? 'Your copy is saved' : '';
}
const blobToDataUrl = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });

// Checks a backup from start to finish before anything on this device is touched.
async function readBackup(file) {
  const d = JSON.parse(await file.text());
  if (d?.app !== 'crochet-tracker') throw new Error('not a backup');
  const goodId = v => v && typeof v.id === 'string' && /^[\w-]+$/.test(v.id);
  const list = (v, ok) => { if (!Array.isArray(v) || !v.every(x => goodId(x) && ok(x))) throw new Error('damaged list'); return v; };
  const ids = v => v === undefined || v === null || (Array.isArray(v) && v.every(x => typeof x === 'string' && /^[\w-]+$/.test(x)));
  const out = {
    exported: d.exported,
    patterns: list(d.patterns, p => typeof p.title === 'string' && (!p.status || p.status in PAT_STATUS) && ids(p.photos) && ids(p.source?.fileIds) && ids([p.thumb, p.source?.fileId].filter(Boolean))),
    items: list(d.items, i => typeof i.name === 'string' && ['home', 'seller', 'sold'].includes(i.status) && ids(i.photos)),
    sellers: list(d.sellers, s => typeof s.name === 'string'),
    settings: { currency: ['£', '€', '$'].includes(d.settings?.currency) ? d.settings.currency : '£' },
    files: [],
  };
  for (const f of list(d.files || [], x => /^data:/.test(x.data))) {
    const blob = await (await fetch(f.data)).blob();
    out.files.push({ id: f.id, blob, name: f.name, type: f.type, size: blob.size, added: f.added, kind: f.kind });
  }
  return out;
}

async function downloadBackup() {
  toast('Getting your copy ready…', 60000);
  const skip = new Set(S.patterns.flatMap(p => pdfList(p.source)));
  const files = [];
  for (const f of await db.rawAll('files')) {
    if (skip.has(f.id) || f.kind === 'pattern' && /pdf/i.test(f.type)) continue;
    files.push({ id: f.id, name: f.name, type: f.type, added: f.added, kind: f.kind, data: await blobToDataUrl(f.blob) });
  }
  const now = Date.now();
  const data = { app: 'crochet-tracker', version: 2, exported: now, settings: S.settings,
    patterns: await db.all('patterns'), items: await db.all('items'), sellers: await db.all('sellers'), files };
  const done = await saveFile(new Blob([JSON.stringify(data)], { type: 'application/json' }), `crochet-backup-${today()}.json`);
  if (!done) return;
  await saveSettings({ lastBackup: now, backupLater: 0 });
  toast(done, 6000);
}

/* ---------- OneDrive ---------- */
function oneDriveHtml() {
  if (!od.connected()) return `<p>Keeps everything safe in your OneDrive, and the same on your phone and laptop. Sign in once on each one.</p>
    <p class="hint">The app gets a folder of its own. It can’t see your other files.</p>
    <div class="btn-row"><button class="btn primary" data-act="odconnect">Sign in to OneDrive</button></div>`;
  const s = od.status, mins = Math.round((Date.now() - s.lastSaved) / 60000);
  const line = s.state === 'ok' ? `Everything is saved. Last checked ${mins < 1 ? 'just now' : plural(mins, 'minute') + ' ago'}.` : s.text;
  return `<p>${od.accountName() ? `Saving to OneDrive as <b>${esc(od.accountName())}</b>.` : 'Saving to your OneDrive.'}</p>
    <p class="${['error', 'signin'].includes(s.state) ? 'danger-text' : 'hint'}">${esc(line)}</p>
    <div class="btn-row">${s.state === 'signin' ? '<button class="btn primary" data-act="odconnect">Sign in again</button>' : '<button class="btn primary" data-act="odrun">Save now</button>'}<button class="btn" data-act="odstop">Stop using OneDrive</button></div>`;
}
let redrawWanted = false;
const isTyping = () => !!document.activeElement?.closest('#view input:not([type=checkbox]):not([type=radio]), #view textarea, #view select');
const redrawSoon = () => { if (isTyping() || $('dialog[open]') || pendingUndo) redrawWanted = true; else { redrawWanted = false; rerender(); } };
document.addEventListener('focusout', () => setTimeout(() => { if (redrawWanted) redrawSoon(); }, 300));
const syncHooks = {
  busy: () => !!$('dialog[open]') || !!pendingUndo,
  refs: patternOrItem => patternOrItem.source || patternOrItem.counter ? patternFiles(patternOrItem) : patternOrItem.photos || [],
  // puts in what came from OneDrive, on top of anything changed here in the meantime
  async incoming(changes) {
    const out = {};
    for (const { store, id, used, merged } of changes) {
      const now = S[store].find(x => x.id === id);
      if (!now && used && !used.deleted) continue; // deleted here a moment ago
      const val = structuredClone(now ? merge3(used, now, merged) : merged);
      if (val.deleted) S[store] = S[store].filter(x => x.id !== id);
      else if (now) { for (const k of Object.keys(now)) delete now[k]; Object.assign(now, val); } // same object, so an open page has the new copy too
      else S[store].push(val);
      (out[store] ||= []).push(val.deleted ? val : now || val);
    }
    sortAll();
    for (const [store, list] of Object.entries(out)) await db.quietPut(store, list);
    redrawSoon();
  },
  gotFiles: () => hydrate(view),
  changed() {
    const box = $('#odBox');
    if (box) box.innerHTML = oneDriveHtml();
    const bad = ['signin', 'error'].includes(od.status.state);
    if (current.name === 'home' && bad !== !!syncHooks.shown) redrawSoon();
    syncHooks.shown = bad;
  },
};

routes.settings = async function viewSettings() {
  setTop({ title: 'Settings', back: '#/home' });
  let usage = '';
  const mine = renderNo;
  try { const e = await navigator.storage?.estimate(); if (e) usage = `The app is using ${fmtSize(e.usage)} on this device.`; } catch { /* not supported */ }
  if (mine !== renderNo) return; // already moved to another page
  const last = S.settings.lastBackup;
  view.innerHTML = `
    <section class="setting"><h2>Text size</h2><div class="choice">${[['m', 'Normal'], ['l', 'Bigger'], ['xl', 'Biggest']].map(([k, v]) =>
      `<label><input type="radio" name="text" value="${k}" ${(S.settings.text || 'm') === k ? 'checked' : ''}>${v}</label>`).join('')}</div></section>
    ${'wakeLock' in navigator ? `<section class="setting"><h2>Screen</h2><label class="check"><input type="checkbox" data-act="awake" ${S.settings.awake === false ? '' : 'checked'}> Keep the screen on while I’m following a pattern</label></section>` : ''}
    ${od.available() ? `<section class="setting"><h2>OneDrive</h2><div id="odBox">${oneDriveHtml()}</div></section>` : ''}
    <section class="setting"><h2>Safe copy</h2>
      <p>Saves your notes, row counts, photos, plushies, sellers and sales in one file. Your pattern PDFs aren’t in it, because they’re too big, so keep your original PDF folder.</p>
      <p class="hint">${last ? `Last saved on ${fmtDate(new Date(last).toISOString())}.` : 'You haven’t saved a copy yet.'} ${usage}</p>
      <div class="btn-row"><button class="btn primary" data-act="export">Save a copy now</button>
      <label class="btn">Bring back a saved copy<input type="file" accept=".json,application/json" class="sr" data-act="import"></label></div></section>
    <section class="setting"><h2>Bring in patterns</h2><p>Add a whole folder of PDFs and pictures in one go.</p><div class="btn-row"><button class="btn" data-act="importmany">Choose patterns</button></div></section>
    <section class="setting"><h2>Money</h2><label>Currency<select data-act="currency">${opts({ '£': '£ Pound', '€': '€ Euro', '$': '$ Dollar' }, CUR)}</select></label></section>
    <section class="setting"><details><summary>Delete everything and start again</summary>
      <p>Removes every pattern, note, photo, plushie, seller and sale from this device. You can’t undo it, so save a copy first. Your original PDF folder isn’t touched.</p>
      <p style="margin:1rem 0"><button class="btn danger" data-act="reset">Delete everything</button></p></details></section>`;

  view.onchange = async e => {
    if (e.target.name === 'text') return saveSettings({ text: e.target.value });
    const act = e.target.dataset.act;
    if (act === 'awake') return saveSettings({ awake: e.target.checked });
    if (act === 'currency') { await saveSettings({ currency: e.target.value }); toast('Prices now show in ' + CUR); }
    if (act === 'import') {
      const f = e.target.files[0];
      if (!f) return;
      let data;
      try { data = await readBackup(f); } catch (err) { console.warn(err); e.target.value = ''; return toast('That file isn’t a saved copy from this app, or it’s damaged. Nothing was changed.', 7000); }
      if (!await confirmBox('Bring back this copy?', `It has ${plural(data.patterns.length, 'pattern')} and ${plural(data.items.length, 'plushie')}, saved on ${fmtDate(new Date(data.exported).toISOString())}. ${od.connected() ? 'Anything newer that’s already in OneDrive but not in this copy will stay.' : `It replaces what’s in the app now (${plural(S.patterns.length, 'pattern')} and ${plural(S.items.length, 'plushie')}).`} Pattern PDFs already on this device are kept.`, 'Bring it back')) { e.target.value = ''; return; }
      forgetUndo();
      data.settings = { ...S.settings, currency: data.settings.currency };
      await db.restore(data);
      Object.keys(urlCache).forEach(k => { URL.revokeObjectURL(urlCache[k]); delete urlCache[k]; });
      await load(); toast('Your saved copy is back');
      location.hash = '#/home';
    }
  };
  view.onclick = async e => {
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'odconnect') return od.connect();
    if (act === 'odrun') return od.run();
    if (act === 'odstop') {
      if (await openModal('Stop using OneDrive here?', '<p>Everything stays on this device and in OneDrive, but they won’t be kept the same any more. You can sign in again later.</p>', { ok: 'Stop using it' })) { await od.disconnect(); rerender(); }
      return;
    }
    if (act === 'importmany') return chooseImport();
    if (act === 'export') { await downloadBackup(); if (mine === renderNo) rerender(); return; }
    if (act !== 'reset') return;
    const r = await openModal('Delete everything?', `
      <p>This deletes <b>${plural(S.patterns.length, 'pattern')}, ${plural(S.items.length, 'plushie')} and ${plural(activeSellers().length, 'seller')}</b>, with all their notes, photos and sales. You can’t undo it.</p>${od.connected() ? '<p>This also signs the app out of OneDrive on this device. The copy in OneDrive stays, and comes back if you sign in again.</p>' : ''}
      <label>Type RESET to go ahead<input name="confirm" autocomplete="off" autocapitalize="characters" required></label>`,
      { ok: 'Delete everything', danger: true, check: fd => fd.get('confirm').trim().toUpperCase() === 'RESET' ? '' : 'Type the word RESET to go ahead.' });
    if (!r) return;
    forgetUndo();
    if (od.connected()) await od.disconnect();
    await db.clearAll();
    Object.keys(urlCache).forEach(k => { URL.revokeObjectURL(urlCache[k]); delete urlCache[k]; });
    Object.assign(patF, { q: '', status: 'all', tag: '', sort: 'name' });
    Object.assign(itemF, { status: 'all', seller: '', q: '' });
    Object.assign(monF, { seller: '', month: '' });
    S.settings = { currency: '£' };
    await load();
    toast('Everything has been deleted');
    location.hash = '#/home';
  };
};

// Files nobody uses any more (say the app was closed while Undo was showing). A day's grace, in case another window is mid-save.
async function sweepFiles() {
  const used = new Set([...S.patterns.flatMap(patternFiles), ...S.items.flatMap(i => i.photos || [])]);
  for (const f of await db.rawAll('files')) if (f.added && Date.now() - f.added > 864e5 && !used.has(f.id) && !pendingUndo?.files.includes(f.id)) await deleteFile(f.id);
}

/* =========================================================
   Start
   ========================================================= */
(async () => {
  try { await load(); } catch (e) {
    console.error(e);
    view.innerHTML = empty('The app can’t open its saved patterns in this window.<br>Close it and open it again. If you’re in a private window, use a normal one.');
    return;
  }
  const back = await od.handleReturn().catch(() => 'failed');
  await route();
  if (back) toast({ connected: 'Signed in to OneDrive', cancelled: 'Not signed in. Nothing has changed.', failed: 'Signing in didn’t work. Please try again.' }[back], 6000);
  od.start(syncHooks).catch(console.error);
  setTimeout(() => sweepFiles().catch(() => {}), 5000);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
