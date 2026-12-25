// OneDrive sync. Off until CLIENT_ID is filled in (from the app's registration with Microsoft).
// Everything goes in this app's own folder in OneDrive; the app can't see any other files.
//   data.json     every pattern, plushie, seller and sale, plus a list of the uploaded files
//   files/<id>    PDFs and photos. These never change once uploaded
import { db } from './db.js';
import { merge3, same } from './merge.js';

const CLIENT_ID = '';
const SCOPE = 'openid profile offline_access Files.ReadWrite.AppFolder';
const STORES = ['patterns', 'items', 'sellers'];
const testUrl = location.hostname === '127.0.0.1' && localStorage.getItem('sync-test'); // a stand-in OneDrive, for testing on this PC only
const CFG = testUrl ? { id: 'test', auth: testUrl + '/auth', graph: testUrl + '/graph' }
  : { id: CLIENT_ID, auth: 'https://login.microsoftonline.com/consumers/oauth2/v2.0', graph: 'https://graph.microsoft.com/v1.0' };
const ROOT = '/me/drive/special/approot:/';
const HOME = location.origin + location.pathname.replace(/index\.html$/, '');

const K_AUTH = 'crochet-od', K_LOGIN = 'crochet-od-login', K_SILENT = 'crochet-od-silent';
const readKey = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const writeKey = (k, v) => v ? localStorage.setItem(k, JSON.stringify(v)) : localStorage.removeItem(k);

let app = null;       // { busy(), incoming(changes), refs(rec), changed(), gotFiles() }
let uploaded = null;  // id -> details, for files known to be in OneDrive
let extra = {};       // uploaded, but not yet in data.json's list
const wait = ms => new Promise(r => setTimeout(r, ms));

export const status = { state: 'off', text: '', lastSaved: 0 };  // state: off, ok, working, offline, retry, signin, error
const setStatus = (state, text = '') => { status.state = state; status.text = text; app?.changed(); };
export const available = () => !!CFG.id;
export const connected = () => available() && !!readKey(K_AUTH);
export const accountName = () => readKey(K_AUTH)?.name || '';

class SyncError extends Error { constructor(kind, msg) { super(msg || kind); this.kind = kind; } }

/* ---------- signing in ---------- */
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));

export async function connect({ silent = false } = {}) {
  const verifier = random(), state = random();
  writeKey(K_LOGIN, { verifier, state, hash: location.hash, silent, t: Date.now() });
  const q = new URLSearchParams({ client_id: CFG.id, response_type: 'code', redirect_uri: HOME, response_mode: 'query', scope: SCOPE, state,
    code_challenge: b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))), code_challenge_method: 'S256' });
  if (silent) { q.set('prompt', 'none'); if (accountName()) q.set('login_hint', accountName()); } else q.set('prompt', 'select_account');
  location.assign(`${CFG.auth}/authorize?${q}`);
  return new Promise(() => {}); // the page is leaving
}

async function tokens(params) {
  let r;
  try { r = await fetch(`${CFG.auth}/token`, { method: 'POST', body: new URLSearchParams({ client_id: CFG.id, scope: SCOPE, ...params }) }); } catch { throw new SyncError('offline'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new SyncError(d.error === 'invalid_grant' || d.error === 'interaction_required' ? 'signin' : 'error', d.error_description);
  const old = readKey(K_AUTH) || {};
  let name = old.name || '';
  try { name = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(d.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))).preferred_username || name; } catch { /* no name given */ }
  writeKey(K_AUTH, { access: d.access_token, exp: Date.now() + (d.expires_in - 120) * 1000, refresh: d.refresh_token || old.refresh, name });
  return d.access_token;
}

// Coming back from Microsoft's sign-in page. Returns 'connected', 'cancelled', 'failed' or nothing.
export async function handleReturn() {
  const q = new URLSearchParams(location.search), login = readKey(K_LOGIN);
  if (!q.has('state') || !(q.has('code') || q.has('error'))) return;
  writeKey(K_LOGIN, null);
  history.replaceState(history.state, '', HOME + (login?.hash || '#/home'));
  if (!login || login.state !== q.get('state') || Date.now() - login.t > 36e5) return 'failed';
  if (q.has('error')) return login.silent ? undefined : q.get('error') === 'access_denied' ? 'cancelled' : 'failed';
  try { await tokens({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: HOME, code_verifier: login.verifier }); } catch (e) { console.warn(e); return login.silent ? undefined : 'failed'; }
  return login.silent ? undefined : 'connected';
}

async function getToken(fresh) {
  const a = readKey(K_AUTH);
  if (!a) throw new SyncError('signin');
  if (!fresh && a.access && a.exp > Date.now()) return a.access;
  return tokens({ grant_type: 'refresh_token', refresh_token: a.refresh });
}

export async function disconnect() {
  for (const k of [K_AUTH, K_LOGIN, K_SILENT]) writeKey(k, null);
  uploaded = null; extra = {};
  await db.del('meta', 'sync');
  setStatus('off');
}

/* ---------- talking to OneDrive ---------- */
async function api(path, { method = 'GET', body, headers = {}, ok = [] } = {}) {
  for (let go = 0; ; go++) {
    const token = await getToken(go > 0 && api.stale);
    api.stale = false;
    let r;
    try { r = await fetch(CFG.graph + path, { method, body, headers: { ...headers, Authorization: 'Bearer ' + token } }); } catch { throw new SyncError('offline'); }
    if (r.ok || ok.includes(r.status)) return r;
    if (r.status === 401 && go < 1) { api.stale = true; continue; }
    if (r.status === 401) throw new SyncError('signin');
    if (r.status === 507) throw new SyncError('full');
    if ([429, 500, 502, 503, 504].includes(r.status) && go < 3) { await wait(Math.min(30, +r.headers.get('Retry-After') || 2 ** go) * 1000); continue; }
    throw new SyncError('error', `${method} ${path}: ${r.status}`);
  }
}
async function download(path) { // null if it isn't there
  const r = await api(`${ROOT}${path}`, { ok: [404] });
  if (r.status === 404) return null;
  const info = await r.json();
  let f;
  try { f = await fetch(info['@microsoft.graph.downloadUrl']); } catch { throw new SyncError('offline'); }
  if (!f.ok) throw new SyncError('error', `download ${path}: ${f.status}`);
  return { etag: info.eTag, file: f };
}

/* ---------- patterns, plushies, sellers and sales ---------- */
const goodId = s => typeof s === 'string' && /^[\w-]+$/.test(s);
const okIds = v => v == null || (Array.isArray(v) && v.every(goodId));
const okRec = r => goodId(r?.id) && typeof r.updated === 'number' && okIds(r.photos) && okIds(r.source?.fileIds) && okIds([r.thumb, r.source?.fileId].filter(Boolean));
function readData(d) {
  if (d?.app !== 'crochet-tracker' || !STORES.every(s => Array.isArray(d[s]) && d[s].every(okRec)) || !d.files || !Object.keys(d.files).every(goodId)) throw new SyncError('damaged');
  if (d.v > 1) throw new SyncError('old');
  return { ...Object.fromEntries(STORES.map(s => [s, Object.fromEntries(d[s].map(r => [r.id, r]))])), files: d.files };
}
const blank = () => ({ patterns: {}, items: {}, sellers: {}, files: {} });

// Brings in what's new in OneDrive, then sends what's new here. Nothing is overwritten if OneDrive changed in between: it starts again.
async function syncRecords() {
  for (let go = 0; go < 6; go++) {
    if (app.busy()) throw new SyncError('later');
    const saved = await db.get('meta', 'sync') || { id: 'sync', etag: null, base: blank() };
    const head = await api(`${ROOT}data.json?$select=id,eTag`, { ok: [404] });
    let etag = head.status === 404 ? null : (await head.json()).eTag, theirs = saved.base;
    if (!etag) theirs = blank();
    else if (etag !== saved.etag) {
      const d = await download('data.json');
      if (!d) continue;
      let json;
      try { json = JSON.parse(await d.file.text()); } catch { throw new SyncError('damaged'); }
      theirs = readData(json); etag = d.etag;
    }
    const base = saved.base, next = blank(), changes = [];
    next.files = { ...theirs.files, ...extra };
    let send = !etag || Object.keys(extra).some(id => !theirs.files[id]);
    for (const s of STORES) {
      const mine = Object.fromEntries((await db.rawAll(s)).map(r => [r.id, r]));
      for (const id of new Set([...Object.keys(mine), ...Object.keys(theirs[s])])) {
        const m = merge3(base[s][id], mine[id], theirs[s][id]);
        next[s][id] = m;
        if (!same(m, mine[id])) changes.push({ store: s, id, used: mine[id], merged: m });
        if (!same(m, theirs[s][id])) send = true;
      }
    }
    if (app.busy()) throw new SyncError('later');
    if (changes.length) await app.incoming(changes);
    uploaded = next.files;
    if (etag !== saved.etag || changes.length) await db.quietPut('meta', [{ id: 'sync', etag, base: theirs }]);
    if (!send) return next;
    const body = JSON.stringify({ app: 'crochet-tracker', v: 1, saved: Date.now(), ...Object.fromEntries(STORES.map(s => [s, Object.values(next[s])])), files: next.files });
    const r = await api(`${ROOT}data.json:/content${etag ? '' : '?@microsoft.graph.conflictBehavior=fail'}`, { method: 'PUT', body, headers: { 'Content-Type': 'application/json', ...(etag ? { 'If-Match': etag } : {}) }, ok: [409, 412] });
    if (!r.ok) { await wait(200 + Math.random() * 800); continue; } // the other device saved first
    await db.quietPut('meta', [{ id: 'sync', etag: (await r.json()).eTag, base: next }]);
    extra = {};
    return next;
  }
  throw new SyncError('error', 'OneDrive kept changing');
}

/* ---------- PDFs and photos ---------- */
const refsOf = data => [...new Set(['patterns', 'items'].flatMap(s => Object.values(data[s]).filter(r => !r.deleted).flatMap(r => app.refs(r))))];
async function pool(list, n, fn) { const q = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }

async function sendFiles(data) {
  const here = new Set(await db.keys('files'));
  const todo = refsOf(data).filter(id => !data.files[id] && here.has(id));
  let done = 0;
  while (todo.length) {
    setStatus('working', `Saving files to OneDrive: ${done} of ${done + todo.length}`);
    await pool(todo.splice(0, 8), 2, async id => {
      const f = await db.get('files', id);
      done++;
      if (!f) return;
      if (f.blob.size > 245e6) { console.warn('Too big for OneDrive upload', f.name); return; }
      await api(`${ROOT}files/${id}:/content`, { method: 'PUT', body: f.blob, headers: { 'Content-Type': 'application/octet-stream' } });
      extra[id] = { name: f.name, type: f.type || f.blob.type, size: f.blob.size, kind: f.kind, hash: f.hash, added: f.added };
    });
    await syncRecords(); // also picks up anything typed while the files were going
  }
}

const getting = {};
// a PDF or photo: from this device, or fetched from OneDrive the first time it's needed
export async function getFile(id) {
  const f = await db.get('files', id);
  if (f || !connected()) return f;
  uploaded ||= (await db.get('meta', 'sync'))?.base.files || {};
  const about = uploaded[id];
  if (!about) return null;
  return getting[id] ||= (async () => {
    try {
      const d = await download('files/' + id);
      if (!d) return null;
      const raw = await d.file.blob();
      if (about.size && raw.size !== about.size) throw new SyncError('error', 'file came down incomplete');
      const rec = { id, name: about.name, type: about.type, size: raw.size, kind: about.kind, hash: about.hash, added: about.added, blob: new Blob([raw], { type: about.type }) };
      await db.quietPut('files', [rec]).catch(e => console.warn('No room to keep', about.name, e)); // still show it, even if this device is full
      return rec;
    } catch (e) { console.warn(e); return null; } finally { delete getting[id]; }
  })();
}
// covers and photos are small, so they're kept on every device
async function fetchPictures(data) {
  const here = new Set(await db.keys('files'));
  const want = [...new Set(['patterns', 'items'].flatMap(s => Object.values(data[s]).filter(r => !r.deleted).flatMap(r => [r.thumb, ...(r.photos || [])])))].filter(id => id && data.files[id] && !here.has(id));
  if (!want.length) return;
  await pool(want, 4, getFile);
  app.gotFiles();
}

/* ---------- when to sync ---------- */
const WORDS = {
  offline: 'No internet just now. Your work is safe on this device and will be saved to OneDrive later.',
  signin: 'Sign in to OneDrive again to carry on saving there.',
  full: 'Your OneDrive is full, so new things aren’t being saved there.',
  damaged: 'The copy in OneDrive can’t be read, so nothing was changed. Your work is still safe on this device.',
  old: 'Close the app and open it again to get the newest version. Then OneDrive can carry on.',
  error: 'OneDrive didn’t answer properly. The app will try again.',
};
let fails = 0, running = false, again = false, timer = 0, first = 0;
export async function run() {
  if (!app || !connected()) return;
  if (running) { again = true; return; }
  running = true; again = false; clearTimeout(timer); first = 0;
  const go = async () => {
    try {
      if (status.state !== 'ok') setStatus('working', 'Checking OneDrive…');
      const data = await syncRecords();
      await sendFiles(data);
      status.lastSaved = Date.now();
      fails = 0;
      setStatus('ok');
      fetchPictures(data).catch(() => {});
    } catch (e) {
      const kind = e instanceof SyncError ? e.kind : 'error';
      if (kind === 'later') { again = true; return; }
      if (!(e instanceof SyncError) || kind === 'error') console.error(e);
      // one bad answer is nothing to worry anyone about: say so on the Home page only when it keeps happening
      if (connected()) setStatus(kind === 'offline' || kind === 'signin' ? kind : kind === 'error' && ++fails < 3 ? 'retry' : 'error', WORDS[kind]);
    }
  };
  try {
    if (navigator.locks) await navigator.locks.request('crochet-sync', { ifAvailable: true }, l => l ? go() : undefined); // only one window at a time
    else await go();
  } finally { running = false; if (again) soon(4000); }
}
// a few seconds after the last change, but never more than half a minute after the first
export function soon(ms = 6000) {
  if (!connected()) return;
  first ||= Date.now();
  clearTimeout(timer);
  timer = setTimeout(run, Math.max(0, Math.min(ms, first + 30000 - Date.now())));
}
export async function start(hooks) {
  app = hooks;
  if (!connected()) return;
  setStatus('working', 'Checking OneDrive…');

  window.addEventListener('db-saved', () => soon());
  window.addEventListener('online', () => run());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' ? first : true) run(); });
  setInterval(() => { if (document.visibilityState === 'visible') run(); }, 90000);
  await run();
  // Microsoft makes web apps renew the sign-in every day. Try to do it without bothering her, but only once in a while.
  if (status.state === 'signin' && navigator.onLine && !app.busy() && Date.now() - (readKey(K_SILENT) || 0) > 6 * 36e5) { writeKey(K_SILENT, Date.now()); return connect({ silent: true }); }
}
