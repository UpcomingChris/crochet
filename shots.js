// Phone screenshots of posts (Instagram, Facebook, Threads...): finds the picture inside the screenshot, and reads who posted it.
// The reading is done on this device by Tesseract (downloaded once, about 7 MB). No picture is sent anywhere.

const CDN = 'https://cdn.jsdelivr.net/npm/';
const APPS = 'Instagram|Facebook|Threads|Pinterest|TikTok|Etsy|Ravelry|Chrome|Messenger|WhatsApp|YouTube|Gallery|Samsung Internet';
// "Screenshot_20250508_111140_Instagram.jpg" -> when it was taken, and the app
export function shotInfo(name) {
  if (!/screen[\s_-]?shot/i.test(name)) return null;
  const m = /(20\d\d)-?(\d\d)-?(\d\d)(?:[\s_-]+(?:at\s*)?(\d\d)[-.:]?(\d\d)[-.:]?(\d\d))?/i.exec(name);
  return { at: m ? new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime() : 0, timed: !!m?.[4], app: new RegExp(`[_\\s-](${APPS})\\b`, 'i').exec(name)?.[1] || '' };
}

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
// Where the post's picture is: the tallest stretch of the screenshot that isn't plain background. null if it isn't a tall screenshot, or it can't tell.
export function findPost(bmp) {
  if (bmp.height / bmp.width < 1.5) return null;
  const w = 180, h = Math.round(bmp.height * w / bmp.width), c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, at = (x, y) => (y * w + x) * 4;
  const tally = {};
  for (let y = Math.round(h * 0.04); y < h * 0.11; y++) for (let x = 0; x < w; x++) { const i = at(x, y), k = (d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4); (tally[k] ||= [0, 0, 0, 0]); tally[k][0]++; for (let j = 0; j < 3; j++) tally[k][j + 1] += d[i + j]; }
  const [n, ...sums] = Object.values(tally).sort((a, b) => b[0] - a[0])[0], bg = sums.map(s => s / n);
  if (n < w * h * 0.07 * 0.4) return null; // no plain bar at the top, so this isn't an app's page
  const differs = i => Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2])) > 28;
  const part = (len, count) => { let best = null, from = -1, gap = 0; for (let i = 0; i <= len; i++) { const on = i < len && count(i); if (on) { if (from < 0) from = i; gap = 0; } else if (from >= 0 && (++gap > 5 || i === len)) { const to = i - gap + 1; if (!best || to - from > best[1] - best[0]) best = [from, to]; from = -1; gap = 0; } } return best; };
  const rows = part(h, y => { let c = 0; for (let x = 0; x < w; x++) c += differs(at(x, y)); return c > w * 0.55; });
  if (!rows || rows[1] - rows[0] < h * 0.18 || rows[1] - rows[0] > h * 0.93) return null;
  const cols = part(w, x => { let c = 0; for (let y = rows[0]; y < rows[1]; y++) c += differs(at(x, y)); return c > (rows[1] - rows[0]) * 0.3; }) || [0, w];
  const k = bmp.width / w, x = cols[1] - cols[0] > w * 0.5 ? cols : [0, w];
  return { x: Math.round(x[0] * k), y: Math.round((rows[0] + 0.5) * k), w: Math.round((x[1] - x[0]) * k), h: Math.round((rows[1] - rows[0] - 1) * k), dark: bg[0] + bg[1] + bg[2] < 380 };
}

/* ---------- reading ---------- */
let reader = null, idle = 0;
async function getReader() {
  clearTimeout(idle);
  idle = setTimeout(async () => { const r = reader; reader = null; (await r?.catch(() => null))?.terminate(); }, 60000); // don't keep the memory
  return (reader ||= (async () => {
    const T = (await import(CDN + 'tesseract.js@6.0.1/dist/tesseract.esm.min.js')).default;
    return T.createWorker('eng', 1, { workerPath: CDN + 'tesseract.js@6.0.1/dist/worker.min.js', corePath: CDN + 'tesseract.js-core@6.0.0', langPath: CDN + '@tesseract.js-data/eng@1.0.0/4.0.0_best_int' });
  })().catch(e => { reader = null; throw e; }));
}
export async function readPart(bmp, r, { dark = false, mode = '11', to = 1080 } = {}) {
  const w = await getReader(), k = Math.min(5, Math.max(1, to / r.w)), c = canvas(r.w * k, r.h * k), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.filter = dark ? 'grayscale(1) invert(1) contrast(1.3)' : 'grayscale(1)';
  g.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  await w.setParameters({ tessedit_pageseg_mode: mode });
  return (await w.recognize(c)).data.text;
}

const COMMON = /^(follow|following|post|posts|like|liked|likes|comment|comments|share|shares|send|save|more|less|reels?|search|explore|home|crochet|amigurumi|patterns?|original|audio|others|view|reply|translation|followers|suggested|sponsored|instagram|facebook|threads)$/;
const lineList = t => t.split('\n').map(l => l.trim()).filter(l => /[a-z]{3}/i.test(l));
const handleIn = l => {
  l = l.replace(/[|(]*\s*\bfollow(ing)?\b.*$/i, '').replace(/\s+and\s+(\d+ others?|[\w.]+).*$/i, '').trim();
  const m = /^(?:\S{1,3}\s+)*@?([a-z\d][a-z\d._]{3,29})(?:\s+\S{1,2})*$/.exec(l); // the odd marks in front are the little round photo
  return m && /[a-z]{3}/.test(m[1]) && !COMMON.test(m[1]) ? m[1].replace(/[._]+$/, '') : '';
};
// "Design and pattern by @softwee.crochet" / "Free pattern @chancecrochett" / "Pattern by Jo Makes"
export function designerIn(text) {
  const at = /(?:pattern|design(?:ed)?|made|created)\s*(?:by|from|:)?\s*:?\s*@\s?([a-z\d][\w.]{2,29})(?:[ ]([a-z][a-z\d]{3,14})(?=\s*(?:[.…]{2,}|\n|$)))?/i.exec(text);
  // the dot or line in the middle of a name is easily lost, so two words are shown as a name instead of an address
  if (at) return at[2] ? [at[1], at[2]].map(w => w[0].toUpperCase() + w.slice(1)).join(' ') : '@' + at[1].replace(/[._]+$/, '');
  const by = /(?:pattern|design(?:ed)?)\s+by\s+((?:[A-Z][\w’'&.]+\s?){1,4})/.exec(text);
  return by ? by[1].trim() : '';
}
// Who posted it, who designed it, and what the post says. The pattern's own words aren't used: small print is misread too easily.
export async function readShot(bmp, post, wantCover = true) {
  const out = { account: '', designer: '', caption: '' }, H = bmp.height, W = bmp.width;
  const from = Math.round(H * 0.04), below = post.y + post.h;
  const top = post.y - from > H * 0.05 ? lineList(await readPart(bmp, { x: 0, y: from, w: W, h: post.y - from }, { dark: post.dark })) : [];
  const end = Math.min(H * 0.95, below + H * 0.32), bottomText = end - below > H * 0.04 ? await readPart(bmp, { x: 0, y: below, w: W, h: Math.round(end - below) }, { dark: post.dark }) : '';
  const bottom = lineList(bottomText);
  out.account = top.slice(1).map(handleIn).filter(Boolean).at(-1) || (bottom.filter(l => /\bfollow(ing)?\b|\band \d+ others?\b/i.test(l)).map(handleIn).find(Boolean)) || bottom.map(handleIn).find(Boolean) || '';
  out.designer = designerIn(bottomText);
  const words = bottom.filter(l => !handleIn(l) && !/^\W*(liked by|follow)|\band (\d+ others?|[\w.]+)$|\bfollow(ing)?\b/i.test(l) && l.split(/\s+/).filter(x => /^[\p{L}’'-]{3,}[,.!:]?$/u.test(x)).length > 1);
  out.caption = (words[0] || '').replace(/^\W+/, '').replace(new RegExp('^' + (out.account || '\0').replace(/\W/g, '.') + '\\s+'), '');
  if (!out.designer && wantCover) out.designer = designerIn(await readPart(bmp, post, { to: 1350 }));
  return out;
}
