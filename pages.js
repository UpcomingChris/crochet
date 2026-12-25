// Reads saved web pages, saved Instagram posts, and the lists of posts in an Instagram download.
import { tagsIn, poorName } from './tidy.js';

const POST = /instagram\.com\/(?:([\w.]+)\/)?(?:p|reel|reels|tv)\/([\w-]+)/i;
const postKey = u => POST.exec(u || '')?.[2] || '';
const cleanUrl = u => { try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) return ''; if (/instagram\.com$/i.test(x.hostname)) x.search = ''; x.hash = ''; return x.href; } catch { return ''; } };
const DATE = /\b(\d{4}-\d\d-\d\d|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? \d{4}|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4})\b/i;
const squeeze = s => (s || '').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// a short name out of a long caption
export function titleFrom(caption) {
  for (const line of (caption || '').split('\n')) {
    let s = line.replace(/https?:\/\/\S+/g, ' ').replace(/[#@][\p{L}\p{N}_.]+/gu, ' ')
      .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1f3fb}-\u{1f3ff}\ufe0f\u200d\u20e3]/gu, ' ').replace(/\s+/g, ' ').replace(/^[\s\W_]+(?=[\p{L}\p{N}])/u, '').trim();
    s = s.replace(/^((new|free|crochet|amigurumi|pattern|patterns|alert|post)\b[\s:!,.–—-]*)+(?=\S)/i, m => /pattern/i.test(m) ? '' : m);
    if ((s.match(/\p{L}/gu) || []).length < 4 || /^(free|new|crochet|amigurumi|patterns?|\W)+$/i.test(s)) continue;
    const stop = s.search(/[.!?:](\s|$)| [-–—|•] /);
    if (stop >= 10) s = s.slice(0, stop);
    if (s.length > 60) s = s.slice(0, 60).replace(/\s+\S*$/, '') + '…';
    return s.replace(/[\s,;:!.\-–—]+$/, '');
  }
  return '';
}

function readable(root) {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'NAV', 'HEADER', 'FOOTER', 'ASIDE', 'FORM', 'SVG', 'BUTTON', 'IFRAME', 'TEMPLATE', 'SELECT', 'TEXTAREA']);
  const BLOCK = /^(P|DIV|SECTION|ARTICLE|LI|UL|OL|H[1-6]|TR|TABLE|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|DT|DD|MAIN)$/;
  let s = '';
  (function walk(el) {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += el.closest('pre') ? n.data : n.data.replace(/\s+/g, ' ');
      else if (n.nodeType === 1 && !SKIP.has(n.tagName.toUpperCase()) && !/comment|share|related|cookie|newsletter|sidebar|advert/i.test(`${n.id} ${n.getAttribute('class') || ''}`)) {
        if (n.tagName === 'BR') { s += '\n'; continue; }
        const b = BLOCK.test(n.tagName);
        if (b) s += '\n';
        if (n.tagName === 'LI') s += '• ';
        walk(n);
        if (n.tagName === 'TD' || n.tagName === 'TH') s += '  ';
        if (b) s += /^(P|H[1-6]|UL|OL|TABLE)$/.test(n.tagName) ? '\n\n' : '\n';
      }
    }
  })(root);
  return squeeze(s);
}

async function sized(file) { try { const b = await createImageBitmap(file), r = Math.min(b.width, b.height); b.close(); return r; } catch { return 0; } }
async function picturesIn(imgs, find, most) {
  const out = [], seen = new Set();
  for (const im of imgs) {
    if (out.length >= most) break;
    const src = im.getAttribute('src') || im.getAttribute('data-src') || '';
    if (!src || seen.has(src)) continue;
    seen.add(src);
    let f = null;
    if (/^data:image\/(?!svg)/i.test(src)) { try { const b = await (await fetch(src)).blob(); f = new File([b], 'picture.' + b.type.split('/')[1], { type: b.type }); } catch { /* not a real picture */ } } else if (!/^(https?:)?\/\//i.test(src)) f = find(src);
    if (f && await sized(f) >= 250) out.push(f); // smaller ones are faces and buttons
  }
  return out;
}

// find(address) gives back a file from the same folder. Returns a list of { title, designer, tags, url, caption, text, pictures, when, insta }
export async function readPage(file, find = () => null) {
  const html = await file.text(), doc = new DOMParser().parseFromString(html, 'text/html'); // this never runs the page or loads anything
  const meta = (...names) => { for (const n of names) { const v = doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.getAttribute('content'); if (v?.trim()) return v.trim(); } return ''; };
  const savedFrom = /<!--\s*saved from url=\(\d+\)(\S+)\s*-->/i.exec(html.slice(0, 5000))?.[1] || '';
  const single = /<!--[\s\S]{0,40}SingleFile[\s\S]{0,200}?url:\s*(\S+)/i.exec(html.slice(0, 5000))?.[1] || '';
  const url = cleanUrl(savedFrom || single || doc.querySelector('link[rel=canonical]')?.getAttribute('href') || meta('og:url'));
  if (!url && !meta('og:title')) { const l = await postList(doc, find); if (l) return l; }

  if (/(^|\.)instagram\.com$/i.test(url ? new URL(url).hostname : '')) {
    const heads = [meta('og:title'), meta('twitter:title'), doc.title, meta('og:description', 'description')];
    let caption = '', user = POST.exec(url)?.[1] || '';
    for (const h of heads) {
      const m = /(?:on Instagram|\d{4}):\s*[“"]([\s\S]*?)[”"]?\.?\s*$/i.exec(h);
      if (m && m[1].length > caption.length) caption = m[1];
      user ||= /\(@([\w.]+)\)/.exec(h)?.[1] || /-\s*([\w.]+) on [A-Z][a-z]+ \d/.exec(h)?.[1] || '';
    }
    const raw = /"caption":\s*\{[^{}]*?"text":\s*"((?:[^"\\]|\\.)*)"/.exec(html)?.[1];
    if (raw) try { const t = JSON.parse(`"${raw}"`); if (t.length > caption.length) caption = t; } catch { /* leave it */ }
    const h1 = doc.querySelector('article h1, main h1'), shown = h1 ? readable(h1) : '';
    if (shown.length > caption.length) caption = shown;
    user ||= /^\/?(?:https?:\/\/(?:www\.)?instagram\.com\/)?([\w.]+)\/?$/.exec(doc.querySelector('article header a[href], main header a[href]')?.getAttribute('href') || '')?.[1] || '';
    const spot = doc.querySelector('article'), pictures = await picturesIn((spot || doc).querySelectorAll('img'), find, spot ? 10 : 1);
    if (!caption && !pictures.length && !postKey(url)) return []; // a profile or a sign-in page
    return [post({ url, caption, user, pictures, when: DATE.exec(heads[3])?.[1] || doc.querySelector('time')?.getAttribute('datetime')?.slice(0, 10) || '' })];
  }

  const root = doc.querySelector('article') || doc.querySelector('main, [role=main]') || doc.body, text = readable(root);
  const pictures = await picturesIn(root.querySelectorAll('img'), find, 12);
  if (text.length < 40 && !url && !pictures.length) return [];
  const site = meta('og:site_name') || (url ? new URL(url).hostname.replace(/^www\./, '') : '');
  let title = squeeze(meta('og:title') || doc.querySelector('h1')?.textContent || doc.title).replace(/\n/g, ' ');
  const cut = title.split(/\s+[|–—•-]\s+/);
  if (cut.length > 1 && cut[0].length > 5) title = cut[0];
  title ||= titleFrom(text);
  return [{ title, designer: meta('author', 'article:author').replace(/^https?:.*/, '') || site, tags: tagsIn(title), url, caption: '', text, pictures, when: '', insta: false }];
}

function post({ url = '', caption = '', user = '', pictures = [], when = '' }) {
  caption = squeeze(caption);
  const day = when && !isNaN(new Date(when)) ? new Date(when).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const name = titleFrom(caption);
  return { title: name || `Instagram post${user ? ' by ' + user : ''}${day ? `, ${day}` : ''}`, unnamed: !name, designer: user ? '@' + user : '', tags: tagsIn(caption), url, caption, text: '', pictures, when: day, insta: true };
}

// "Download your information" from Instagram: one page listing lots of posts. null if this isn't one.
async function postList(doc, find) {
  const links = [...doc.querySelectorAll('a[href]')].filter(a => postKey(a.getAttribute('href')));
  const local = [...doc.querySelectorAll('img[src], video[src]')].filter(i => !/^(https?:|data:|\/\/)/i.test(i.getAttribute('src')) && /(^|\/)media\//.test(i.getAttribute('src')));
  if (!links.length && !local.length) return null;
  const idOf = el => el.matches('a') ? postKey(el.getAttribute('href')) : '';
  const marks = new Set([...links, ...local]), order = [...doc.querySelectorAll('a[href], img[src], video[src]')].filter(e => marks.has(e));
  const seenBlock = new Set(), seenPost = new Set(), out = [];
  for (const el of order) {
    // the biggest part of the page that's only about this post
    let box = el.closest('.uiBoxWhite');
    if (!box || new Set([...box.querySelectorAll('a[href]')].map(idOf).filter(Boolean)).size > 1) {
      box = el;
      const me = idOf(el);
      while (box.parentElement && box.parentElement !== doc.body && box.parentElement.tagName !== 'MAIN') {
        let other = false;
        for (const x of box.parentElement.querySelectorAll('a[href], img[src], video[src]')) if (marks.has(x) && !box.contains(x) && (!me || idOf(x) !== me)) { other = true; break; }
        if (other) break;
        box = box.parentElement;
      }
    }
    if (seenBlock.has(box)) continue;
    seenBlock.add(box);
    const link = [...box.querySelectorAll('a[href]'), ...(box.matches('a[href]') ? [box] : [])].find(a => idOf(a)), url = cleanUrl(link?.getAttribute('href'));
    if (url && seenPost.has(postKey(url))) continue;
    if (url) seenPost.add(postKey(url));
    const bits = [];
    (function walk(n) { for (const c of n.childNodes) if (c.nodeType === 3) { if (c.data.trim()) bits.push(c.data.trim()); } else if (c.nodeType === 1) { if (/^(H[1-6]|P)$/.test(c.tagName) || (c.childNodes.length && [...c.childNodes].every(x => x.nodeType === 3 || x.tagName === 'BR'))) { const t = readable(c); if (t) bits.push(t); } else walk(c); } })(box);
    let user = POST.exec(url)?.[1] || '', caption = '', when = '';
    bits.forEach((t, i) => {
      if (/^(username|author|owner|account)$/i.test(t)) user ||= bits[i + 1] || '';
      if (/^https?:/i.test(t) || /^(saved on|added on|added time|creation time|caption|name|url|href|title|media|owner|username|author|account|collection|liked on)$/i.test(t)) return;
      const d = DATE.exec(t);
      if (d && t.length < 45) { when ||= d[1]; return; }
      if (/^@?[a-z0-9._]{3,30}$/.test(t) && !/\s/.test(t) && !/^\d+$/.test(t)) { user ||= t.replace(/^@/, ''); return; }
      if (t !== user && t.length > caption.length) caption = t;
    });
    const pictures = await picturesIn(box.querySelectorAll('img'), find, 10);
    if (!url && !pictures.length) continue;
    out.push(post({ url, caption, user, pictures, when }));
  }
  return out;
}

/* ---------- names from inside a PDF ---------- */
const GENERIC = /^(crochet|amigurumi|pattern|free|pdf|by|the|english|version|digital|download|instant|a|and|us|uk|terms|materials|abbreviations|introduction|copyright)$/i;
const useful = t => t.split(/[^\p{L}]+/u).filter(w => w.length > 2 && !GENERIC.test(w)).length > 0;
export function pdfWords(info, items) {
  // lines, with how big their letters are
  const lines = [];
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height, y = it.transform[5], x = it.transform[4], last = lines.at(-1);
    if (last && Math.abs(last.y - y) < size * 0.4 && Math.abs(last.size - size) < size * 0.3) { last.text += (x - last.end > size * 0.2 ? ' ' : '') + it.str; last.end = x + it.width; } else lines.push({ text: it.str, size, y, end: x + it.width });
  }
  for (const l of lines) { l.text = l.text.replace(/\s+/g, ' ').trim(); if (/^(\S ){3,}\S$/.test(l.text)) l.text = l.text.replace(/ /g, ''); }
  let title = (info?.Title || '').replace(/^Microsoft Word - /i, '').replace(/\.(docx?|pdf|indd|pages|cdr|ai)$/i, '').trim();
  if (!title || title.length > 90 || /untitled|^slide|presentation|document\d*$/i.test(title) || poorName(title) || !useful(title)) {
    title = '';
    const words = lines.filter(l => (l.text.match(/\p{L}/gu) || []).length > 2), big = Math.max(0, ...words.filter(l => useful(l.text)).map(l => l.size));
    const at = words.findIndex(l => l.size === big && useful(l.text));
    if (at >= 0) {
      const near = words.slice(at, at + 3), end = near.findIndex(l => l.size < big * 0.85);
      title = near.slice(0, end < 0 ? 3 : end).map(l => l.text).join(' ');
      if (title.length > 80) title = words[at].text.slice(0, 80);
    }
  }
  const all = lines.map(l => l.text).join('\n');
  const who = /(?:pattern|design(?:ed)?|created|crochet|made|written)\s+by:?\s*@?([\p{L}][\p{L}\d’'&._ ]{2,38})/iu.exec(all)?.[1] || /^by:?\s+@?([\p{L}][\p{L}\d’'&._ ]{2,38})$/imu.exec(all)?.[1]
    || /(?:©|\(c\)|copyright)\s*(?:\d{4})?\s*(?:by\s+)?([\p{Lu}][\p{L}\d’'&._ ]{2,38})/u.exec(all)?.[1] || /(?:^|\s)(@[a-z][\w.]{2,29})/i.exec(all)?.[1] || '';
  return { title, designer: who.split('\n')[0].replace(/\s+(all rights.*|\d{4}.*|on (etsy|instagram|ravelry).*)$/i, '').replace(/[\s.]+$/, '').trim() };
}
