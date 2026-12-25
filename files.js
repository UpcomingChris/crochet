// Works out what a file really is by looking inside it (names can be wrong), and reads the words and pictures out of Word files.

const ascii = (b, from = 0, to = b.length) => String.fromCharCode(...b.subarray(from, to));
const extOf = name => (/\.([a-z0-9]{1,8})$/i.exec(name || '')?.[1] || '').toLowerCase();

/* ---------- zip files (a .docx is one) ---------- */
async function zipList(file) {
  const from = Math.max(0, file.size - 65557), tail = new Uint8Array(await file.slice(from).arrayBuffer());
  let k = tail.length - 22;
  while (k >= 0 && !(tail[k] === 0x50 && tail[k + 1] === 0x4b && tail[k + 2] === 5 && tail[k + 3] === 6)) k--;
  if (k < 0) return null; // cut short or damaged
  const end = new DataView(tail.buffer, k), size = end.getUint32(12, true), at = end.getUint32(16, true);
  const dir = new Uint8Array(await file.slice(at, at + size).arrayBuffer()), v = new DataView(dir.buffer), out = new Map();
  for (let i = 0; i + 46 <= dir.length && v.getUint32(i, true) === 0x02014b50;) {
    const n = v.getUint16(i + 28, true), name = new TextDecoder().decode(dir.subarray(i + 46, i + 46 + n));
    out.set(name, { method: v.getUint16(i + 10, true), csize: v.getUint32(i + 20, true), at: v.getUint32(i + 42, true) });
    i += 46 + n + v.getUint16(i + 30, true) + v.getUint16(i + 32, true);
  }
  return out;
}
async function zipRead(file, e, max = 40e6) {
  const h = new DataView(await file.slice(e.at, e.at + 30).arrayBuffer());
  const start = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), raw = file.slice(start, start + e.csize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error('unknown zip method');
  const r = raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts = [];
  for (let got = 0; ;) {
    const { done, value } = await r.read();
    if (done) return new Blob(parts);
    if ((got += value.length) > max) { r.cancel(); throw new Error('too big once unpacked'); }
    parts.push(value);
  }
}

/* ---------- what is it? ---------- */
// kind: pdf, image, photo (a kind of picture that needs turning into a JPG), word, text, link, or one of the ones that can't be used
export async function identify(file) {
  const ext = extOf(file.name);
  if (!file.size) return { kind: 'empty' };
  let b;
  try { b = new Uint8Array(await file.slice(0, 4096).arrayBuffer()); } catch { return { kind: 'unreadable' }; } // often a folder
  const head = ascii(b, 0, 1024), is = (...x) => x.every((n, i) => b[i] === n);
  if (head.includes('%PDF')) return { kind: 'pdf' };
  if (is(0x89, 0x50, 0x4e, 0x47) || is(0xff, 0xd8, 0xff) || head.startsWith('GIF8') || (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP')) return { kind: 'image' };
  if (head.slice(4, 8) === 'ftyp') return { kind: /^(hei|hev|mif|msf|avi[fs])/.test(head.slice(8, 12)) ? 'photo' : 'video' };
  if (head.startsWith('BM') && ext === 'bmp') return { kind: 'photo' };
  if (is(0x50, 0x4b, 3, 4)) {
    const z = await zipList(file).catch(() => null);
    if (!z) return { kind: 'damaged' };
    if (z.has('word/document.xml')) return { kind: 'word' };
    const names = [...z.keys()], any = re => names.some(n => re.test(n));
    if (any(/^xl\//)) return { kind: 'excel' };
    if (any(/^ppt\//)) return { kind: 'powerpoint' };
    if (ext === 'pages' || any(/^Index\/Document\.iwa$/)) return { kind: 'pages' };
    if (z.has('mimetype')) return { kind: any(/^META-INF\/container\.xml$/) ? 'ebook' : 'otherdoc' };
    return { kind: 'zip' };
  }
  if (is(0xd0, 0xcf, 0x11, 0xe0)) { // Office files from before 2007, and ones with a password
    const all = new TextDecoder('latin1').decode(await file.slice(0, 60e6).arrayBuffer()), has = w => all.includes([...w].join('\0'));
    return { kind: has('EncryptedPackage') ? 'locked' : has('WordDocument') ? 'oldword' : has('PowerPoint Document') ? 'powerpoint' : has('Workbook') ? 'excel' : 'unknown' };
  }
  if (head.startsWith('{\\rtf')) return { kind: 'otherdoc' };
  if (is(0x52, 0x61, 0x72, 0x21) || is(0x37, 0x7a, 0xbc, 0xaf)) return { kind: 'zip' };
  if (/^\ufeff?\s*(<!--[\s\S]*?-->\s*)*(<!doctype html|<html)/i.test(new TextDecoder().decode(b)) || (/^html?$/.test(ext) && file.size < 60e6)) return { kind: 'webpage' };
  if (/^MIME-Version:|^From: <Saved by/im.test(head)) return { kind: 'mht' };
  if (file.size > 2e6) return { kind: 'unknown' };
  const text = await readText(file, ext);

  if (text === null) return { kind: 'unknown' };
  const url = /^\[InternetShortcut\]/i.test(text) && /^URL=(\S+)/im.exec(text)?.[1];
  if (url) return { kind: 'link', url };

  if (/^\s*<(\?xml|svg)/i.test(text)) return { kind: 'unknown' };
  return text.trim() ? { kind: 'text', text } : { kind: 'empty' };
}
async function readText(file, ext) {
  const b = new Uint8Array(await file.arrayBuffer());
  const wide = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : null;
  let t;
  try { t = new TextDecoder(wide || 'utf-8', { fatal: true }).decode(b); } catch {
    if (!['txt', 'text', 'md'].includes(ext)) return null;
    t = new TextDecoder('windows-1252').decode(b); // older Notepad files
  }
  return /[\0-\x08\x0e-\x1a]/.test(t) ? null : t.replace(/\r\n?/g, '\n');
}

export const KIND_NAMES = { pdf: 'PDF', image: 'Photo', photo: 'Photo', word: 'Word document', text: 'Text file', link: 'Web link', webpage: 'saved web page' };
const asPdf = 'Save it as a PDF, then add the PDF here.';
export function whyNot(kind, name) {
  const n = `“${name}”`;
  return {
    empty: `${n} is empty.`,
    unreadable: `${n} can’t be read. If it’s a folder, open it and add the files inside.`,
    damaged: `${n} is damaged or didn’t finish downloading. Try downloading it again.`,
    photo: `${n} is a kind of photo this device can’t open. Save it as a JPG, then add that.`,
    badimage: `${n} is a picture, but it’s damaged and won’t open.`,
    oldword: `${n} is an older Word file, which the app can’t read. Open it in Word, choose Save as, pick PDF, then add the PDF here.`,
    locked: `${n} has a password on it, so the app can’t open it. Open it in Word, save it as a PDF, then add the PDF here.`,
    badword: `${n} is a Word document, but the app couldn’t read it. ${asPdf}`,
    noword: `${n} is a Word document with nothing in it that the app can use. ${asPdf}`,
    excel: `${n} is an Excel spreadsheet. ${asPdf}`,
    powerpoint: `${n} is a PowerPoint file. ${asPdf}`,
    pages: `${n} is a Pages document. ${asPdf}`,
    otherdoc: `${n} is a document the app can’t read. ${asPdf}`,
    ebook: `${n} is an e-book, which the app can’t read. ${asPdf}`,
    zip: `${n} is a zip folder. Open it, then add the pattern from inside it.`,
    webpage: `${n} is a saved web page, but there’s no pattern or post in it that the app can use.`,
    mht: `${n} is a kind of saved web page the app can’t read. Open it, print it to a PDF, then add the PDF.`,
    video: `${n} is a video or sound file. The app takes PDFs, photos, Word and text files.`,
  }[kind] || `The app can’t tell what ${n} is. It takes PDFs, photos, Word and text files.`;
}

/* ---------- Word ---------- */
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const kid = (el, name) => el && [...el.children].find(c => c.localName === name);
const val = el => el?.getAttributeNS(W, 'val') ?? null;
const letters = n => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + (n - 1) % 26) + s; return s; };
const roman = n => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']].reduce((s, [v, t]) => { while (n >= v) { s += t; n -= v; } return s; }, '');
const FORMATS = { lowerLetter: letters, upperLetter: n => letters(n).toUpperCase(), lowerRoman: roman, upperRoman: n => roman(n).toUpperCase(), decimalZero: n => String(n).padStart(2, '0') };

// Word works out list numbers as it goes and doesn't store them, so "Round 1, Round 2" lists have to be counted here
function numberer(numbering, styles) {
  const lists = {}, nums = {}, styleNum = {}, counts = {};
  for (const a of numbering?.getElementsByTagNameNS(W, 'abstractNum') || []) {
    const lv = lists[a.getAttributeNS(W, 'abstractNumId')] = {};
    for (const l of a.getElementsByTagNameNS(W, 'lvl')) lv[l.getAttributeNS(W, 'ilvl')] = { start: +(val(kid(l, 'start')) ?? 1), fmt: val(kid(l, 'numFmt')) || 'decimal', text: val(kid(l, 'lvlText')) ?? '' };
  }
  for (const n of numbering?.getElementsByTagNameNS(W, 'num') || []) {
    const id = n.getAttributeNS(W, 'numId'), base = val(kid(n, 'abstractNumId')), start = {};
    for (const o of n.getElementsByTagNameNS(W, 'lvlOverride')) { const s = val(kid(o, 'startOverride')); if (s !== null) start[o.getAttributeNS(W, 'ilvl')] = +s; }
    nums[id] = { base, start };
  }
  const read = pPr => { const n = kid(pPr, 'numPr'); return n && { id: val(kid(n, 'numId')), lvl: val(kid(n, 'ilvl')) }; };
  const parents = {};
  for (const s of styles?.getElementsByTagNameNS(W, 'style') || []) { const id = s.getAttributeNS(W, 'styleId'); styleNum[id] = read(kid(s, 'pPr')); parents[id] = val(kid(s, 'basedOn')); }
  const seen = new Set();
  return pPr => {
    let own = read(pPr), st = val(kid(pPr, 'pStyle')), from = null;
    for (let i = 0; st && !from && i < 20; i++) { from = styleNum[st]; st = parents[st]; }
    const id = own?.id ?? from?.id, lvl = +(own?.lvl ?? from?.lvl ?? 0), num = nums[id], levels = lists[num?.base];
    if (!id || id === '0' || !levels?.[lvl]) return '';
    const c = counts[num.base] ||= {};
    if (!seen.has(id)) { seen.add(id); for (const l in num.start) c[l] = num.start[l] - 1; } // a list told to start again
    c[lvl] = (c[lvl] ?? levels[lvl].start - 1) + 1;
    for (const l of Object.keys(c)) if (+l > lvl) delete c[l];
    const pad = '  '.repeat(lvl), L = levels[lvl];
    if (L.fmt === 'bullet') return pad + '• ';
    if (L.fmt === 'none') return pad;
    return pad + L.text.replace(/%(\d)/g, (_, d) => { const l = levels[d - 1], n = c[d - 1] ?? l?.start ?? 1; return FORMATS[l?.fmt]?.(n) ?? n; }) + ' ';
  };
}

const PIC_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
// gives back { text, pictures: [File], missed: how many pictures couldn't be used, tables }
export async function readWord(file) {
  const z = await zipList(file);
  const xml = async name => {
    if (!z.has(name)) return null;
    const d = new DOMParser().parseFromString(await (await zipRead(file, z.get(name))).text(), 'application/xml');
    if (d.getElementsByTagName('parsererror').length) throw new Error('bad xml in ' + name);
    return d;
  };
  const [doc, rels, numbering, styles] = await Promise.all(['word/document.xml', 'word/_rels/document.xml.rels', 'word/numbering.xml', 'word/styles.xml'].map(xml));
  const target = {};
  for (const r of rels?.getElementsByTagName('Relationship') || []) if (r.getAttribute('TargetMode') !== 'External') target[r.getAttribute('Id')] = r.getAttribute('Target');
  const number = numberer(numbering, styles), wanted = [];
  let tables = 0;

  // one paragraph: its own words, then any text boxes sitting in it
  function para(p) {
    let s = '';
    const boxes = [];
    (function walk(el) {
      for (const c of el.children) {
        const n = c.localName;
        if (n === 'Fallback' || n === 'pPr' || n === 'rPr' || n === 'del' || n === 'moveFrom') continue; // a second copy for old versions, settings, or deleted words
        if (n === 't') s += c.textContent;
        else if (n === 'tab') s += '\t';
        else if (n === 'br' || n === 'cr') s += '\n';
        else if (n === 'noBreakHyphen') s += '-';
        else if (n === 'txbxContent') boxes.push(...blocks(c));
        else {
          const pic = n === 'blip' ? c.getAttributeNS(R, 'embed') : n === 'imagedata' ? c.getAttributeNS(R, 'id') : null;
          if (pic && target[pic]) wanted.push(target[pic]);
          walk(c);
        }
      }
    })(p);
    const lead = s.trim() ? number(kid(p, 'pPr')) : '';
    return [lead + s.replace(/[ \t]+$/gm, ''), ...boxes];
  }
  function blocks(el) {
    const out = [];
    for (const c of el.children) {
      const n = c.localName;
      if (n === 'p') out.push(...para(c));
      else if (n === 'tbl') {
        tables++;
        out.push('');
        for (const r of c.children) if (r.localName === 'tr') {
          const cells = [...r.children].flatMap(x => x.localName === 'tc' ? [x] : x.localName === 'sdt' ? [...x.getElementsByTagNameNS(W, 'tc')] : []);
          out.push(cells.map(x => blocks(x).join(' ').replace(/\s+/g, ' ').trim()).join(' | '));
        }
        out.push('');
      } else if (['sdt', 'sdtContent', 'ins', 'moveTo', 'customXml', 'smartTag'].includes(n)) out.push(...blocks(c));
    }
    return out;
  }
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  const text = (body ? blocks(body) : []).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
  const pictures = [];
  let missed = 0;
  for (const t of new Set(wanted)) {
    const path = t.startsWith('/') ? t.slice(1) : 'word/' + t.replace(/^\.\//, ''), type = PIC_TYPES[extOf(path)], e = z.get(path);
    if (!type || !e) { missed++; continue; }
    try { pictures.push(new File([await zipRead(file, e)], path.split('/').pop(), { type })); } catch { missed++; }
  }
  return { text, pictures, missed, tables };
}
