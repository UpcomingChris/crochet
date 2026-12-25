// Joins two copies of the same thing (this device's and OneDrive's), using the last copy both agreed on
// to tell "added here" from "deleted there". Used by sync.js.
const sorted = (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().filter(n => x[n] !== undefined).map(n => [n, x[n]])) : x;
export const same = (a, b) => a === b || JSON.stringify(a ?? null, sorted) === JSON.stringify(b ?? null, sorted);

const LISTS = ['notes', 'photos', 'history'];
// details that only make sense together, so they always come from the same copy
const TOGETHER = [['status', 'sellerId', 'givenDate', 'soldPrice', 'soldDate', 'cutAmount', 'paid', 'paidDate'], ['source', 'thumb'], ['cutType', 'cutValue']];
const keyOf = x => typeof x === 'string' ? x : x.id ?? `${x.at}|${x.text}`;

// a is the newer copy: where both changed the same entry, a's is kept
function joinLists(base, a, b) {
  const map = l => new Map((l || []).map(x => [keyOf(x), x]));
  const B = map(base), A = map(a), O = map(b), out = [];
  for (const [k, x] of A) {
    if (O.has(k)) out.push(B.has(k) && same(x, B.get(k)) ? O.get(k) : x);
    else if (!B.has(k) || !same(x, B.get(k))) out.push(x); // new or changed here: keep. Unchanged here and gone there: it was deleted
  }
  for (const [k, x] of O) if (!A.has(k) && (!B.has(k) || !same(x, B.get(k)))) out.push(x);
  return out;
}

export function merge3(base, mine, theirs) {
  if (!mine) return theirs;
  if (!theirs || same(mine, theirs)) return mine;
  if (base && same(mine, base)) return theirs;
  if (base && same(theirs, base)) return mine;
  const [a, b] = (mine.updated || 0) >= (theirs.updated || 0) ? [mine, theirs] : [theirs, mine];
  if (a.deleted || b.deleted) return a;
  const old = base && !base.deleted ? base : null, out = {}, keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const isItem = 'askingPrice' in a || 'sellerId' in a;
  const groupOf = k => TOGETHER.find(g => g.includes(k) && (k !== 'status' || isItem)) || [k];
  for (const k of keys) {
    if (LISTS.includes(k) && Array.isArray(a[k] ?? b[k])) { out[k] = joinLists(old?.[k], a[k], b[k]); continue; }
    const g = groupOf(k), from = old && g.every(n => same(a[n], old[n])) ? b : a;
    if (from[k] !== undefined) out[k] = from[k];
  }
  out.updated = Math.max(a.updated || 0, b.updated || 0);
  return out;
}
