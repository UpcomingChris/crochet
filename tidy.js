// Turns messy pattern file names into a tidy title, designer and tags.
// e.g. "008_ENG_MiniOctopus_TwoCatsAmigurumi_261026_212706 copy.pdf" -> "Mini Octopus" by "Two Cats Amigurumi"

const DESIGNERS = {
  hugurumitoys: 'Hugurumi Toys', thecrochetcode: 'The Crochet Code', allfromjade: 'All From Jade',
  crochetsbyliza: 'Crochets By Liza', twocatsamigurumi: 'Two Cats Amigurumi', greenfrogcrochet: 'Green Frog Crochet',
  weewoollywonderfuls: 'Wee Woolly Wonderfuls', hookcrochetco: 'Hook Crochet Co', thestitchstudioca: 'The Stitch Studio',
  plushcrochetpattern: 'Plush Crochet Pattern', crochetbythaly: 'Crochet by Thaly', twinstarhooks: 'Twin Star Hooks',
  happyhookie: 'Happy Hookie', karemix: 'Karemix', mrscrowlet: 'Mrs Crowlet', lyralunedesigns: 'Lyra Lune Designs',
  pearlystitch: 'Pearly Stitch', jennscraftycreations: 'Jenn’s Crafty Creations', redmillscrochet: 'Red Mills Crochet',
  mottenwolfcrafts: 'Mottenwolf Crafts', wondercrochet: 'Wonder Crochet', oakandmarlow: 'Oak and Marlow',
  yarnsociety: 'Yarn Society', charlenejamescollection: 'Charlene James Collection', lilcrochetedthings: 'Lil Crocheted Things',
  snugglebeanscrochet: 'Snuggle Beans Crochet', snugglebeans: 'Snuggle Beans Crochet', alextastudio: 'Alexta Studio',
  faithscuddlycreationsllc: 'Faith’s Cuddly Creations', annahhaakt: 'Annah Haakt', cutevilletoys: 'Cuteville Toys',
  tanaticrochet: 'Tanati Crochet',
};
const DESIGNER_KEYS = Object.keys(DESIGNERS).sort((a, b) => b.length - a.length);
const PREFIX_CODES = [[/^SBC(?=[A-Z])/, 'SBC'], [/^MA(?=[A-Z][a-z])/, 'MA'], [/^SCCS(?=[A-Z])/, '']];

// word found in the name -> tag
const TAG_WORDS = {
  bunny: 'bunny', bunnies: 'bunny', bunbun: 'bunny', rabbit: 'bunny',
  bear: 'bear', bears: 'bear', teddy: 'bear', teddies: 'bear',
  dragon: 'dragon', dragons: 'dragon', dino: 'dinosaur', dinosaur: 'dinosaur', stego: 'dinosaur', triceratops: 'dinosaur', strawbasaur: 'dinosaur',
  octopus: 'octopus', cat: 'cat', cats: 'cat', kitty: 'cat', kitties: 'cat', kitten: 'cat', mew: 'cat',
  dog: 'dog', pup: 'dog', pups: 'dog', puppy: 'dog', puppies: 'dog', fox: 'fox', wolf: 'wolf',
  frog: 'frog', froggies: 'frog', penguin: 'penguin', penguins: 'penguin', duck: 'duck', duckies: 'duck', quackers: 'duck',
  goose: 'goose', chick: 'chicken', chicks: 'chicken', chicken: 'chicken', cow: 'cow', pig: 'pig', sheep: 'sheep',
  elephant: 'elephant', elephants: 'elephant', unicorn: 'unicorn', horse: 'horse', mouse: 'mouse', mice: 'mouse',
  owl: 'owl', axolotl: 'axolotl', fish: 'fish', clownfish: 'fish', shark: 'shark', turtle: 'turtle', snake: 'snake',
  squirrel: 'squirrel', deer: 'deer', reindeer: 'reindeer', raccoon: 'raccoon', possum: 'possum', skunk: 'skunk',
  hedgehog: 'hedgehog', otter: 'otter', seagull: 'bird', robin: 'bird', hippo: 'hippo', lizard: 'lizard',
  chameleon: 'lizard', spider: 'spider', caterpillar: 'caterpillar', seahorse: 'seahorse', dolphin: 'dolphin',
  capy: 'capybara', capybara: 'capybara', sloth: 'sloth', mermaid: 'mermaid', gnome: 'gnome', nessie: 'dinosaur',
  christmas: 'christmas', santa: 'christmas', gingerbread: 'christmas', snowman: 'christmas', advent: 'christmas', xmas: 'christmas',
  halloween: 'halloween', ghost: 'halloween', spooky: 'halloween', pumpkin: 'halloween', frightening: 'halloween', terrors: 'halloween',
  flower: 'flowers', flowers: 'flowers', rose: 'flowers', daisy: 'flowers', daffodil: 'flowers', sunflower: 'flowers',
  posies: 'flowers', bouquet: 'flowers', sunbouquet: 'flowers',
  keychain: 'keychain', lovey: 'lovey', bundle: 'bundle', pack: 'bundle', collection: 'bundle',
  sweater: 'wearable', jacket: 'wearable', earmuffs: 'wearable', blanket: 'blanket', pillow: 'home',
  bee: 'bee', bees: 'bee', bumblebee: 'bee', stingray: 'stingray', turtles: 'turtle', strawberry: 'food', strawberries: 'food', avocado: 'food', cupcake: 'food',
  teapot: 'teapot', koala: 'koala', lion: 'lion', tiger: 'tiger', monkey: 'monkey', giraffe: 'giraffe', whale: 'whale', jellyfish: 'jellyfish', butterfly: 'butterfly',
  snail: 'snail', panda: 'panda', llama: 'llama', alpaca: 'llama', kangaroo: 'kangaroo', highland: 'cow', mushroom: 'mushroom', cactus: 'cactus', doll: 'doll', bat: 'bat', badger: 'badger',
  charizard: 'pokemon', snorlax: 'pokemon', mosslax: 'pokemon', sylveon: 'pokemon', mini: 'mini',
};
const SMALL = new Set(['the', 'and', 'of', 'in', 'with', 'a', 'an', 'on', 'for', 'to', 'by']);

const NO_SUBSTRING = new Set(['advent', 'rose', 'pack', 'mini', 'robin', 'horse', 'collection', 'bundle']);
const squash = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const loose = key => new RegExp('(by[\\s_-]*)?[\\s_(-]*' + key.split('').join('[\\s_.\\-]*') + '[\\s_)]*', 'i');

// kinds of pattern mentioned in a piece of writing (whole words only)
export function tagsIn(text) {
  const words = new Set((text || '').toLowerCase().split(/[^a-z]+/)), tags = new Set();
  for (const [w, t] of Object.entries(TAG_WORDS)) if (words.has(w) && !['pack', 'collection'].includes(w)) tags.add(t);
  if (/no[\s_-]*sew/i.test(text)) tags.add('no-sew');
  return [...tags].sort().slice(0, 6);
}
// a file name that says nothing about what's inside: IMG_2041, 448201933_n, scan 3, 7f3a9c...
export function poorName(name) {
  if (/^screen[\s_-]?shot/i.test(name)) return true;
  const n = name.replace(/\.\w{2,5}$/, '');
  if (/^[\da-f-]{16,}$/i.test(n) || (/^\S{12,}$/.test(n) && (n.match(/\d(?=[a-z])|[a-z](?=\d)/gi) || []).length > 3)) return true;
  const rest = n.replace(/screen\s?shot|whats\s?app|instagram/gi, ' ').split(/[^\p{L}]+|(?<=\p{Ll})(?=\p{Lu})/u)
    .filter(w => w.length > 2 && !/^(img|image|images|photo|photos|picture|pictures|pasted|snip|capture|untitled|document|doc|scan|scanned|dsc|dscn|pxl|pic|pdf|file|download|downloaded|copy|pattern|patterns|crochet|page|new|final|eng|english|post|reel|story|video|the|web|index|temp|unnamed|unknown|attachment|resized|edited|original|jpg|png|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/i.test(w));
  return !rest.length;
}

export function tidy(filename) {
  let s = filename.replace(/(\.(pdf|png|jpe?g|webp|heic))+$/i, '');
  const original = s;

  // "copy", "(1)", trailing " 2"
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/\s+copy$/i, '').replace(/\s*\(\d+\)$/, '').replace(/(\bpart|\bpt)?\s+\d$/i, (all, p) => p ? all : '').trim(); }
  // phone/download timestamps and dates
  s = s.replace(/[_\s-]*\d{6,8}(?:_\d{1,6})*(?=$|[_\s-])/g, '');
  s = s.replace(/[_\s-]*\d{1,2}\.\d{1,2}\.\d{2,4}/g, '');

  // multi-part markers: P1Name, PartOne1Name, NameP2, NamePart2, NamePartTwo1-1
  let part = null;
  let m = s.match(/^(P\d+|Part\s*(?:One|Two|Three|Four|\d+)\d*)(?=[A-Z])/);
  if (m) { part = m[1]; s = s.slice(m[0].length); }
  else if ((m = s.match(/[\s_-]*(P\d+)$/))) { part = m[1]; s = s.slice(0, m.index); }
  else if ((m = s.match(/[\s_-]*(Part\s*(?:One|Two|Three|Four|\d+)[\w-]*)$/i))) { part = m[1]; s = s.slice(0, m.index); }

  // designer
  let designer = '';
  const sq = squash(s);
  for (const k of DESIGNER_KEYS) {
    if (sq.includes(k)) { designer = DESIGNERS[k]; s = s.replace(loose(k), ' '); break; }
  }
  for (const [re, name] of PREFIX_CODES) {
    if (re.test(s)) { s = s.replace(re, ''); if (!designer && name) designer = name; }
  }

  // leading number codes like "008_" and "16_"
  s = s.replace(/^\d{1,3}_/, '');
  s = s.replace(/^PDF(?=[A-Z])/, '');
  // words glued together that we never want
  s = s.replace(/web\s*pdf/ig, ' ').replace(/printer[\s_-]*friendly/ig, ' ')
    .replace(/amigurumi[\s_]*crochet[\s_]*pattern/ig, ' ').replace(/crochet[\s_-]*pattern/ig, ' ')
    .replace(/pattern(?!s)/ig, ' ').replace(/compressed/ig, ' ').replace(/[\s_-]min$/i, ' ');
  // hyphens between words become spaces (but keep "no-sew")
  s = s.replace(/no[\s_-]*sew/ig, 'NOSEWX').replace(/no[\s_-]*low[\s_-]*sew/ig, 'NOLOWSEWX').replace(/-/g, ' ');
  // split glued words: "CashtheMarketCow" -> "Cash the Market Cow", "PUMPKINwithLEAVES" -> "PUMPKIN with LEAVES"
  s = s.replace(/([a-z])(the|and)(?=[A-Z])/g, '$1 $2 ');
  s = s.replace(/([A-Z]{2,})(with|and|the|of)(?=[A-Z])/g, '$1 $2 ');
  s = s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([A-Z])/g, '$1 $2');
  s = s.replace(/[_.()]+/g, ' ');
  s = s.replace(/(\d+)\s*in\s*(\d+)/ig, ' $1-in-$2 ').replace(/(\d+)\s*to\s*(\d+)/ig, ' $1 to $2 ');
  // noise words
  s = s.replace(/\bin english\b/ig, ' ');
  s = s.replace(/(^|\s)(final|comp|pdf|eng?|english|us|usaterms|official|updated|full|printer|zip|v\d+|env\d+|amigurumi)(?=\s|$)/ig, ' ');
  s = s.replace(/final$/i, '').replace(/\s+by$/i, '').replace(/by$/, '');
  s = s.replace(/^crochet\s+/i, '');
  s = s.replace(/\s+/g, ' ').trim();
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/\s\d$/, '').trim(); }

  // Title Case: fix ALL CAPS and all lowercase words, keep small words lower, drop repeated words
  const out = [];
  s.split(' ').filter(Boolean).forEach((w, i) => {
    const lw = w.toLowerCase();
    if (out.length && out[out.length - 1].toLowerCase() === lw) return;
    if (i > 0 && SMALL.has(lw)) return out.push(lw);
    if (w === lw || (w === w.toUpperCase() && /[A-Z]{3,}/.test(w))) return out.push(lw.charAt(0).toUpperCase() + lw.slice(1));
    out.push(w);
  });
  let title = out.join(' ')
    .replace(/Nosewx|NOSEWX/g, 'No-Sew').replace(/Nolowsewx|NOLOWSEWX/g, 'No/Low-Sew');
  if (!title) title = original;

  // tags from words in the title and the raw name
  const words = new Set([...title.toLowerCase().split(/[^a-z]+/), ...original.toLowerCase().split(/[^a-z]+/)]);
  const rawSq = squash(original);
  const tags = new Set();
  for (const [w, t] of Object.entries(TAG_WORDS)) {
    if (words.has(w) || (w.length >= 5 && !NO_SUBSTRING.has(w) && rawSq.includes(w))) tags.add(t);
  }
  if (/no[\s_-]*sew/i.test(original)) tags.add('no-sew');
  if (/\d+\s*in\s*\d+|bundle|pack/i.test(original)) tags.add('bundle');

  return { title, designer, tags: [...tags].sort(), part, groupKey: part ? squash(s) : null };
}
