'use strict';
/**
 * Stage 2 (and the content half of stage 4) - the checklist.
 *
 * Every rule is a named, individually explainable check with the threat it
 * speaks to (scam, virus or malware). A check returns:
 *   fail  - adds its points to that threat
 *   warn  - adds (fewer) points
 *   pass  - checked and fine; may carry negative points as a trust signal
 *   skip  - not applicable, or needs research this scan didn't include
 * `extra` lets one finding contribute to a second threat.
 */
const L = require('./lists');
const config = require('../../config');
const { analyze, entropy, hostWords, levenshtein, isRealWords, ordinaryWords, isUserContent, decodeLabel, scriptsOf, shownVersusReal } = require('./url');
const { LINK_CHECKS, aboutPage, forwarded } = require('./link-checks');
// Words that make an address look trustworthy, long enough that one letter off is never an ordinary word (U54).
const TRUST_WORDS = ['support', 'account', 'security', 'service', 'billing', 'customer', 'recovery', 'password', 'verification', 'helpdesk'];

const reported = new Set();

// A name nobody would type: letters with almost no vowels that make no words ("wsdqmoc", "yvgfnnhfjw02").
function mash(seg) {
  const s = String(seg).toLowerCase().replace(/\d+/g, '');
  // Six letters or more with five consonants in a row: "tvshows", "xhtml" and "schwab" are ordinary.
  if (!/^[a-z]{6,16}$/.test(s) || !/[bcdfghjklmnpqrstvwxyz]{5}/.test(s)) return false;
  return (s.match(/[aeiou]/g) || []).length / s.length < 0.2 && !isRealWords(s);
}

// The name as people see it: an international name (xn--mnchen-3ya is münchen) is judged by its letters, not by the
// hyphens and digits of its encoding. U02 already weighs the encoding itself.
const shownName = (p) => decodeLabel(p.sld) || p.sld;
// The fixed shapes Vercel and Netlify give every preview deployment ("<site>-git-<branch>-<team>", "<site>-<9 characters>-<team>",
// "deploy-preview-12--<site>"): long, hyphenated and numbered by the platform, so those shapes say nothing about the page.
const previewName = (p) => (p.hosting === 'vercel.app' && (/-git-/.test(p.sld) || /-(?=[a-z]*\d)[a-z0-9]{9}-[a-z0-9-]+$/.test(p.sld)))
  || (p.hosting === 'netlify.app' && /^deploy-preview-\d+--/.test(p.sld));

// "Latin", "Latin and Cyrillic", "Latin, Cyrillic and Greek".
const andList = (list) => (list.length > 2 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list.join(' and '));
const fail = (points, detail, extra) => ({ status: 'fail', points, detail, extra });
const warn = (points, detail, extra) => ({ status: 'warn', points, detail, extra });
const pass = (detail, points = 0) => ({ status: 'pass', points, detail });
const skip = (detail) => ({ status: 'skip', points: 0, detail });

// The words of a search result's title or query (ctx.hint), and neighbouring words joined ("One Drive" -> onedrive).
function hintWords(text) {
  const w = String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const set = new Set(w);
  for (let i = 0; i + 1 < w.length; i++) set.add(w[i] + w[i + 1]);
  return set;
}

const CREDENTIAL_WORDS = ['verify', 'verification', 'validate', 'secure', 'security', 'account', 'signin', 'login', 'logon', 'auth', 'update', 'unlock', 'suspended', 'recovery', 'recover', 'confirm', 'support', 'helpdesk', 'billing', 'invoice', 'password',
  'bank', 'banking', 'onlinebanking', 'online', 'webmail', 'mailbox', 'quota', 'owa', 'reactivate', 'deactivate', 'deactivation', 'expired', 'session', 'urgent', 'notice', 'required', 'action', 'immediately', 'attention',
  'payroll', 'salary', 'benefits', 'w2', 'enrollment', 'hr', 'docs', 'document', 'documents', 'fileshare', 'sharefile', 'portal', 'sso', 'adfs', 'authenticate', 'authentication'];
// Section names shared platforms put in their own addresses (docs.google.com/document/..., drive/file): the platform
// chose them, not whoever made the page, so they say nothing about the page.
const DEV_WORDS = new Set(['docs', 'document', 'documents', 'auth']);
const PLATFORM_WORDS = new Set(['docs', 'document', 'documents', 'drive', 'file', 'forms', 'sites', 'view', 'edit']);
const authorWords = (p, words) => (L.PATH_HOSTING.includes(p.host) ? new Set([...words].filter((w) => !PLATFORM_WORDS.has(w))) : words);
const MONEY_WORDS = ['free', 'gift', 'giftcard', 'giveaway', 'bonus', 'prize', 'winner', 'reward', 'claim', 'refund', 'cashback', 'lottery', 'survey', 'loyalty', 'win', 'robux', 'vbucks'];
const CRYPTO_WORDS = ['btc', 'eth', 'bitcoin', 'ethereum', 'crypto', 'giveaway', 'airdrop', 'presale', 'wallet', 'walletconnect', 'restore', 'seed', 'staking', 'doubler', 'elon', 'dapp', 'defi', 'sync', 'rectify', 'mint', 'nft', 'swap', 'bridge', 'kyc', 'ledger', 'trezor', 'metamask', 'phantom'];
const SHOP_WORDS = ['outlet', 'clearance', 'liquidation', 'closingdown', 'sale', 'off', 'discount', 'cheap', 'wholesale'];
// U24's points for a one-letter-off copy of a popular site that is not a protected brand (url.popularCopy), beside a
// throwaway ending or a young registration: as much as a brand's short-name look-alike. Alone it scores nothing.
const POPULAR_COPY = 36;

// A brand whose name is a few initials (DPD, Absa) shares them with many other bodies: Denver's police (dpd.denvergov.org),
// a biosafety association (absa.org), a university group. Its letters on another address only lean on the brand next
// to a lure: bait words, a cheap bulk ending or free hosting, or (planted in front, see U23) one of the brand's own endings.
const INITIALS_BAIT = new Set([...CREDENTIAL_WORDS, ...TRUST_WORDS, ...MONEY_WORDS, ...CRYPTO_WORDS, ...L.DELIVERY_WORDS, 'fee', 'fees', 'pay', 'payment', 'track', 'my', 'official', 'app']);
const initialsOnly = (brand, p) => brand.initials && !L.RISKY_TLDS[p.suffix.split('.').pop()] && !p.hosting
  && ![...hostWords(p.host)].some((w) => INITIALS_BAIT.has(w));

// Brands whose name was in everyday use first and still is: a word, a place or a surname that businesses with no tie to
// the brand take for themselves (a steam railway, the city of Santander, a Norton family firm). Read by hand, and left
// out when in doubt. Not here, though they are words too: names that today nearly always mean the company (amazon,
// telegram, discord, adobe, tesla, kraken, nike, outlook, workday, laposte, correos), and crypto wallets (ledger,
// phantom, exodus, uphold).
const EVERYDAY_BRANDS = new Set(['apple', 'blockchain', 'chase', 'desjardins', 'medicare', 'norton', 'oakley', 'robinhood', 'santander',
  'steam', 'stripe', 'wise', 'zoom']);
// Beside such a name, words that ask for a sign-in or money, or that name what the brand's own service hands out.
const LEANS_ON_BRAND = [...CREDENTIAL_WORDS, ...TRUST_WORDS, ...MONEY_WORDS, ...CRYPTO_WORDS, ...SHOP_WORDS, ...L.TECH_SUPPORT_WORDS,
  'authenticat', 'verif', 'authoriz', 'credential', 'passcode', 'code', 'token', 'access', 'member', 'client', 'activat', 'renew',
  'pay', 'payment', 'bill', 'cash', 'money', 'credit', 'debit', 'card', 'loan', 'fund', 'transfer', 'deposit', 'withdraw', 'finance', 'financial', 'invest', 'trade', 'trading', 'exchange', 'coin',
  'download', 'install', 'setup', 'meeting', 'invite', 'join', 'find', 'locate', 'device', 'repair', 'phone', 'help', 'care', 'team', 'app', 'official', 'store', 'shop', 'mail', 'cloud', 'center', 'centre',
  // The same in Spanish, Portuguese, French, Italian and German: half of these names are a Spanish or French word.
  'pago', 'pagament', 'paiement', 'zahlung', 'cuenta', 'conta', 'compte', 'konto', 'acces', 'acceso', 'acesso', 'clave', 'segur', 'sicher', 'verific', 'banco', 'banca', 'banque',
  'tarjeta', 'cartao', 'carte', 'factura', 'fatura', 'soporte', 'suporte', 'ayuda', 'ajuda', 'multa', 'envio', 'colis', 'paquete', 'suivi', 'livraison', 'aduana', 'correo'];
// Inside a longer run of letters only the longer ones count ("hr" is in "chrome"), and "pay" and "app" at either end
// of it; as a word of their own, all do.
const leans = (text) => String(text).toLowerCase().split(/[^a-z]+/).some((w) => w && (/^(pay|app)|(pay|app)s?$/.test(w) || LEANS_ON_BRAND.some((b) => w === b || (b.length >= 4 && w.includes(b)))));
// Companies that hold or move people's money.
const MONEY_BRANDS = new Set(['paypal', 'venmo', 'zelle', 'cashapp', 'stripe', 'wise', 'revolut', 'chase', 'wellsfargo', 'bankofamerica', 'citibank',
  'capitalone', 'americanexpress', 'amex', 'usaa', 'truist', 'absa', 'santander', 'hsbc', 'barclays', 'natwest', 'lloyds', 'mastercard', 'interac',
  'mercadopago', 'navyfederal', 'monzo', 'desjardins', 'scotiabank', 'tdbank', 'commbank', 'westpac', 'schwab', 'etrade', 'axisbank']);
// Joined to one of those names, the words for money on its way to or from you, or for getting in and calling: what only
// the company itself does. Not words for a subject or a product ("money", "credit", "loan", "finance", "settlement"):
// guides, lenders and law firms are named that way.
const MOVES_MONEY = ['payment', 'payout', 'transfer', 'deposit', 'withdraw', 'cashout', 'checkout', 'remittance', 'signon', 'passcode', 'hotline'];
// An everyday word counts only in front ("wisepayouts"): behind, it is the word ("paymentwise", as in "moneywise").
const movesMoney = (token, before, after) => MONEY_BRANDS.has(token)
  && MOVES_MONEY.some((w) => after.includes(w) || (before.includes(w) && !EVERYDAY_BRANDS.has(token)));
// In front of a brand and too short to belong to another word: one letter, which is how copies are made ("splaystation"),
// or two that are read as a word, a country or a prefix ("atonedrive" is "at OneDrive", "defacebook").
const SHORT_FRONT = /^([a-z]|ad|an|at|be|by|ca|co|de|do|eu|go|hi|id|in|is|it|me|my|no|of|on|or|re|so|to|tv|uk|un|up|us|we)$/;

/**
 * Is the brand at `at` in this run of letters only the place where two words meet? One word of four letters or more
 * begins before it and ends inside it, the next begins there and reaches its end, and what is left on both sides is
 * words too. One meeting place, not two: enough short words in a row can spell any brand ("chin", "stag", "rams").
 */
function madeByJoin(flat, at, token) {
  const words = ordinaryWords();
  const end = at + token.length;
  const rest = (s) => !s || isRealWords(s);
  for (let cut = at + 1; cut < end; cut++) {
    let left = false;
    for (let i = 0; i < at && !left; i++) left = cut - i >= 4 && words.has(flat.slice(i, cut)) && rest(flat.slice(0, i));
    if (!left) continue;
    for (let j = Math.max(end, cut + 4); j <= flat.length; j++) if (words.has(flat.slice(cut, j)) && rest(flat.slice(j))) return true;
  }
  return false;
}

/**
 * Is the brand only a part of one longer ordinary word ("purchase", "pinstripe", "interactive"), with nothing but words
 * around it? The plural is not such a word: "stripes" is how a copy is written too. Never with a second brand in the
 * name: only one brand is judged, and the other may be the borrowed one.
 */
function insideWord(flat, token) {
  const words = ordinaryWords();
  const at = flat.indexOf(token);
  if (at < 0 || flat.indexOf(token, at + 1) >= 0) return false;
  if (L.PROTECTED_BRANDS.some((b) => b.token !== token && b.token.length >= 4 && flat.includes(b.token))) return false;
  const rest = (s) => !s || isRealWords(s);
  for (let i = 0; i <= at; i++) {
    for (let j = at + token.length; j <= flat.length; j++) {
      const w = flat.slice(i, j);
      if (w !== token && w !== `${token}s` && words.has(w) && rest(flat.slice(0, i)) && rest(flat.slice(j))) return true;
    }
  }
  return false;
}

/**
 * Why a brand's name in this domain may be no brand at all, or null. Such a name is a note while nothing else in the
 * scan speaks against the address (runChecklist decides, once every other check has answered); beside any second sign
 * it is the borrowed name it always was.
 */
function otherReading(brand, p) {
  const token = brand.token;
  const sld = p.sld.toLowerCase();
  if (!/^[a-z-]+$/.test(sld) || p.hosting || leans(`${p.subdomains.join('.')}/${p.path}${p.query}`)) return null;
  // A second brand's name in it: then it is about the brands.
  const flat = sld.replace(/-/g, '');
  const at = flat.indexOf(token);
  if (at < 0) return null;
  const before = flat.slice(0, at);
  const after = flat.slice(at + token.length);
  if (L.PROTECTED_BRANDS.some((b) => b.token !== token && b.token.length >= 4 && [before, after].some((s) => s.includes(b.token)))) return null;
  if ([before, after, p.suffix].some(leans)) return null;

  // Made by accident where two words meet ("stonedrive" is stone and drive): the name reads as ordinary words, and
  // the brand starts in the middle of one. Never when it starts the name or stands behind a hyphen or a word of its
  // own, where a person reads the brand first ("myonedrive", "facebooksmarket").
  const startsPart = sld.split('-').reduce((o, part) => ({ n: o.n + part.length, hit: o.hit || o.n === at }), { n: 0, hit: false }).hit;
  if (!startsPart && !SHORT_FRONT.test(before) && !isRealWords(before) && isRealWords(sld) && madeByJoin(flat, at, token)) {
    return `The letters of "${token}" only meet across the ordinary words of ${sld}: a different name unless other signs say otherwise`;
  }
  // An everyday word, place or surname. What stands beside it has to read as a word in some language: one or two
  // letters or a string of consonants is how copies are numbered ("appleuk", "steamxq"), and so are hyphens.
  const wordy = (s) => !s || (s.length >= 3 && /[aeiouy]/.test(s) && !/[bcdfghjklmnpqrstvwxz]{5}/.test(s));
  if (EVERYDAY_BRANDS.has(token) && !sld.includes('-') && wordy(before) && wordy(after)) {
    return `"${token}" is also an everyday word or name: ${p.registrable} may be a different name unless other signs say otherwise`;
  }
  return null;
}

/** A domain that is one plain name: no hyphens, no digits, nothing in front of it. */
// A number standing as its own word before or after ordinary words (1password, 23andme, hotel24): a name, not a
// letter swapped for a digit (paypa1, micros0ft).
const numberWord = (name) => {
  const m = /^(?:\d+([a-z]+)|([a-z]+)\d+)$/.exec(name);
  return Boolean(m) && isRealWords(m[1] || m[2]);
};
const plainName = (p) => !p.isIp && !p.sld.includes('-') && (!/\d/.test(p.sld) || numberWord(p.sld)) && !p.subdomains.filter((s) => s !== 'www').length;

/**
 * Bait wording scores by how it is combined. One plain word that IS the whole
 * domain (support.com, wallet.com, invoice.com) is a business name, not a
 * lure, and gets a fraction; a lure is that word next to a brand, another
 * bait word, hyphens or digits.
 */
function keywordScore(words, list, cap, p) {
  const hits = list.filter((w) => words.has(w));
  let points = Math.min(cap, hits.reduce((sum, w) => sum + (L.HOST_KEYWORDS[w] || 8), 0));
  if (p && plainName(p) && /^(com|org|net|co\.uk|gov|edu|io)$/.test(p.suffix)) points = Math.min(points, 10);
  return { hits, points };
}

// A known scam that copied this site's name: the same plain name on another ending (zoominfo.lol copying zoominfo.com),
// or this name with parts added (ap2-zoominfo.com). The site with the plain name is the one being imitated.
function copiedFrom(p, scamHost) {
  if (/[-\d]/.test(p.sld) || p.sld.length < 5) return false;
  const their = analyze(`https://${scamHost}`);
  return Boolean(their && their.registrable !== p.registrable && their.sld.replace(/[-\d]/g, '').includes(p.sld));
}

// A bucket or page name no person chose ("5uq7g34ayvu29t8gc6nk", "czpq_ac9ty7vziox4nslwio9fezt.html"): letters and
// digits mixed at random. Throwaway phishing pages are uploaded under names like these, one per campaign.
const randomish = (s) => s.length >= 16 && (s.match(/\d/g) || []).length >= 3 && (s.match(/[a-z]/g) || []).length >= 6 && entropy(s.replace(/[-_]/g, '')) > 3.5;
const generatedName = (p) => randomish(p.host.split('.')[0]) || randomish((p.path.split('/').pop() || '').toLowerCase().replace(/\.html?$/, ''));

// Default host names of rented servers (Contabo, AWS EC2, Hetzner, Linode, OVH, Hostinger).
const VPS_NAME = /^(vmi\d+\.contaboserver\.net|ec2-\d+-\d+-\d+-\d+\.([a-z0-9-]+\.)?compute(-1)?\.amazonaws\.com|static\.\d+\.\d+\.\d+\.\d+\.clients\.your-server\.de|li\d+-\d+\.members\.linode\.com|\d+-\d+-\d+-\d+\.ip\.linodeusercontent\.com|vps-[0-9a-f]{6,}\.vps\.ovh\.net|srv\d+\.hstgr\.cloud)$/;

// A page that came back blank is no page: there was nothing on it to read.
const page = (ctx) => {
  const pg = ctx.research && ctx.research.http && ctx.research.http.page;
  return pg && (pg.htmlLower || pg.text || '').trim() ? pg : null;
};
const needsResearch = (ctx) => (ctx.research ? null : skip(ctx.researchSkipReason || 'Research is not part of this scan'));

// U24's word-alike note, settled by registration age (lite research, which the desktop app runs). A name held this
// long is its own site's; one this new that asks for a password is read as a look-alike. Measured by
// scripts/evaluate-modes.js ("word-alike names and registration age"), which prints both sides of each line.
const WORDLIKE_SETTLED_DAYS = 2 * 365;
const WORDLIKE_NEW_DAYS = 180;

/* ======================================================================
   URL checks - run on every scan, every plan
   ====================================================================== */

const URL_CHECKS = [
  { id: 'U01', group: 'Address', threat: 'scam', title: 'Uses a real domain name, not a raw IP address',
    run: ({ p }) => {
      if (!p.isIp) return pass('Uses a domain name');
      const login = CREDENTIAL_WORDS.some((w) => p.path.toLowerCase().includes(w));
      return fail(login ? 40 : 22, login ? 'A login page on a bare IP address: no real service signs people in this way' : 'The link points at a bare IP address, which legitimate sites almost never do', { malware: 12 });
    } },

  { id: 'U02', group: 'Address', threat: 'scam', title: 'No look-alike international characters (punycode)',
    run: ({ p, brand }) => {
      const labels = p.host.split('.').filter((l) => l.startsWith('xn--'));
      if (!labels.length) return pass('Plain characters only');
      const names = labels.map(decodeLabel);
      // A label that does not decode to a name is a disguise of its own: its letters cannot be shown or judged.
      if (names.some((n) => !n)) return fail(30, 'Punycode domain: characters may imitate a different alphabet');
      // Latin letters with Cyrillic, Greek or another alphabet inside one name (Unicode's highly restrictive
      // profile, UTS 39): honest names keep to one, or to Latin beside Chinese, Japanese or Korean.
      const mixed = names.map(scriptsOf).find((s) => s.mixed);
      if (mixed) return fail(30, `Mixes ${andList(mixed.list)} letters in one name`);
      const written = andList([...new Set(names.flatMap((n) => scriptsOf(n).list))]);
      // Drawn to read as a brand: U24 names the brand, and the points are its own.
      if (brand.idn) return pass(`Written in ${written} letters; the look-alike check names the brand they copy`);
      return pass(`An international name, written in ${written} letters`);
    } },

  { id: 'U03', group: 'Address', threat: 'scam', title: 'Destination is not hidden behind an "@"',
    run: ({ p }) => {
      if (!p.hasUserinfo) return pass('No hidden destination');
      const before = (/^[a-z]+:\/\/([^/@]*)@/i.exec(p.url) || [])[1] || '';
      if (!/\./.test(before)) return fail(24, 'Everything before "@" is ignored by the browser: the real destination is hidden');
      const decoyWords = hostWords(before);
      const decoyBrand = L.PROTECTED_BRANDS.find((b) => decoyWords.has(b.token));
      return fail(decoyBrand ? 40 : 32, `"${before.slice(0, 40)}" is a decoy${decoyBrand ? ` posing as ${decoyBrand.domains[0]}` : ''}: everything before "@" is ignored and the real site is ${p.host}`);
    } },

  { id: 'U04', group: 'Address', threat: 'scam', title: 'Reasonable subdomain depth',
    run: ({ p }) => (p.subdomains.length >= 4 ? fail(12, `${p.subdomains.length} levels of subdomains`) : pass(`${p.subdomains.length} subdomain level(s)`)) },

  { id: 'U05', group: 'Address', threat: 'scam', title: 'Domain name is not unusually long',
    run: ({ p }) => (!p.isIp && !previewName(p) && p.sld.length > 25 ? warn(8, `${p.sld.length}-character name`) : pass('Normal length')) },

  { id: 'U06', group: 'Address', threat: 'scam', title: 'Domain is not stuffed with hyphens',
    run: ({ p }) => {
      const n = previewName(p) ? 0 : (shownName(p).match(/-/g) || []).length;
      if (n >= 3) return fail(12, `${n} hyphens in the domain name`);
      if (n === 2) return warn(5, 'Two hyphens in the domain name');
      return pass('Few or no hyphens');
    } },

  { id: 'U07', group: 'Address', threat: 'scam', title: 'No digits disguised inside words',
    run: ({ p }) => (!p.isIp && /[a-z]\d|\d[a-z]/.test(shownName(p)) && !/^[a-z]{1,4}\d{1,3}$/.test(shownName(p)) && !shownName(p).split('-').every((s) => !/\d/.test(s) || numberWord(s)) ? warn(6, 'Digits mixed into the name (e.g. "0" for "o")') : pass('No mixed digits')) },

  { id: 'U08', group: 'Address', threat: 'scam', title: 'Served on a standard port',
    run: ({ p }) => (p.port && !['80', '443'].includes(p.port) ? fail(8, `Uses port ${p.port}`, { malware: 8 }) : pass('Standard port')) },

  { id: 'U09', group: 'Address', threat: 'scam', title: 'Uses an encrypted (HTTPS) connection',
    run: ({ p }) => (p.scheme === 'http' ? warn(8, 'Unencrypted HTTP: anything you type can be read in transit') : pass('HTTPS')) },

  { id: 'U10', group: 'Address', threat: 'scam', title: 'Top-level domain is not heavily abused',
    run: ({ p }) => {
      const risk = L.RISKY_TLDS[p.suffix];
      return risk ? fail(Math.round(risk * 0.9), `.${p.suffix} has a very high share of scam registrations`, { malware: Math.round(risk * 0.3) }) : pass(p.suffix ? `.${p.suffix}` : 'n/a');
    } },

  { id: 'U11', group: 'Address', threat: 'malware', title: 'Name is not machine-generated gibberish',
    run: ({ p }) => {
      if (p.isIp || p.sld.length < 12) return pass('Short or readable name');
      const e = entropy(p.sld.replace(/-/g, ''));
      const consonants = /[bcdfghjklmnpqrstvwxz]{5,}/.test(p.sld);
      return e > 3.5 && consonants ? fail(16, 'Random-looking name typical of generated malware domains', { scam: 6 }) : pass('Readable name');
    } },

  // The shape of a link (its length, its encoded or signed parameters) says nothing on a well-known site: a Discord
  // attachment, a signed download from Google or Amazon, a Teams invite are long by design. Elsewhere it is a faint sign.
  { id: 'U12', group: 'Address', threat: 'scam', title: 'Link is not excessively long',
    run: ({ p, knowledge }) => (knowledge.wellKnown ? pass('A well-known site, where long links are normal') : p.url.length > 180 ? warn(5, `${p.url.length}-character link`) : pass('Normal length')) },

  { id: 'U13', group: 'Address', threat: 'scam', title: 'No heavily encoded parameters',
    run: ({ p, knowledge }) => (knowledge.wellKnown ? pass('A well-known site, where encoded parameters are normal') : (p.query.match(/%[0-9a-f]{2}/gi) || []).length > 12 ? warn(8, 'Query string is heavily percent-encoded') : pass('Readable parameters')) },

  { id: 'U14', group: 'Downloads', threat: 'virus', title: 'Link does not download a program',
    run: ({ p }) => {
      if (!L.EXECUTABLE_EXT.has(p.ext)) return pass('Not an executable download');
      // ".../review/www.chase.com": a web address in a path, not an old DOS program.
      const last = p.path.split('/').filter(Boolean).pop() || '';
      if (p.ext === 'com' && /^www\.|^[a-z0-9-]+\.[a-z0-9.-]+\.com$/i.test(last)) return pass('A web address in the path, not a program');
      // A program served from a raw IP, a heavily abused ending or a throwaway
      // host is far more likely to be malicious than one from an established site.
      const shadyHost = p.isIp || Boolean(L.RISKY_TLDS[p.suffix]) || Boolean(p.hosting) || L.DYNAMIC_DNS.some((d) => p.host.endsWith('.' + d));
      return shadyHost
        ? fail(42, `Downloads a .${p.ext} program from ${p.isIp ? 'a bare IP address' : `a .${p.suffix} address`}`, { malware: 12 })
        : fail(30, `Downloads a .${p.ext} file, which runs code on your computer`, { malware: 12 });
    } },

  { id: 'U15', group: 'Downloads', threat: 'virus', title: 'No disguised double file extension',
    run: ({ p }) => {
      const e = p.exts;
      if (e.length >= 2 && L.DOC_EXT.has(e[e.length - 2]) && (L.EXECUTABLE_EXT.has(e[e.length - 1]) || L.ARCHIVE_EXT.has(e[e.length - 1]))) {
        return fail(45, `"${p.file}" pretends to be a .${e[e.length - 2]} but is a .${e[e.length - 1]}`);
      }
      return pass('No double extension');
    } },

  { id: 'U16', group: 'Downloads', threat: 'virus', title: 'Not a macro-enabled Office document',
    run: ({ p }) => (L.MACRO_DOC_EXT.has(p.ext) ? fail(18, `.${p.ext} documents can run macros`) : pass('No macro document')) },

  { id: 'U17', group: 'Downloads', threat: 'virus', title: 'Not a compressed archive download',
    run: ({ p }) => (L.ARCHIVE_EXT.has(p.ext) ? warn(6, `.${p.ext} archives are a common way to smuggle malware past filters`) : pass('Not an archive')) },

  { id: 'U18', group: 'Address', threat: 'scam', title: 'Real destination is visible (not a URL shortener)',
    run: ({ p }) => (L.URL_SHORTENERS.has(p.registrable) || L.URL_SHORTENERS.has(p.host) ? warn(14, 'Shortened link: the destination is hidden until you click') : pass('Not shortened')) },

  { id: 'U19', group: 'Address', threat: 'scam', title: 'Does not bounce you to another site through a parameter',
    run: ({ p }) => {
      const target = forwarded(p)[0];
      return target ? warn(14, `Forwards to ${target.host}`) : pass('No off-site hand-off found');
    } },

  { id: 'U20', group: 'Hosting', threat: 'scam', title: 'Not a free hosting or site-builder subdomain',
    run: ({ p, brand, words }) => {
      if (L.PATH_HOSTING.includes(p.host) && p.path.length > 1) {
        const lower = p.path.toLowerCase();
        // The page's own name begins with a brand ("sites.google.com/view/shopeehethongxuly..."): a company's real
        // pages are never a free user page named after it.
        const named = lower.split('/').filter((s) => s && !PLATFORM_WORDS.has(s) && !/^(view|d|u|s|e|forms?)$/.test(s))[0] || '';
        // Read as words, the way U22 reads domains: "applewoodelementary" and "paypalfanclub" are other names,
        // "shopee" + "hethongxulydonhang" is the brand with a lure after it.
        const head = named.split(/[-_]/)[0];
        const b = L.PROTECTED_BRANDS.find((x) => {
          if (x.token.length < 5 || !head.startsWith(x.token) || x.domains.some((d) => p.host === d || p.host.endsWith('.' + d))) return false;
          const rest = head.slice(x.token.length).replace(/\d+/g, '');
          // A short ending makes another word ("amazonia", "chaser"), not a brand and a lure.
          return !rest || (rest.length >= 4 && !isRealWords(rest) && !isRealWords(head));
        });
        if (b) return fail(30, `A user-made page on ${p.host} named for ${b.domains[0]} ("${named.slice(0, 30)}")`);
        if (CREDENTIAL_WORDS.some((w) => !PLATFORM_WORDS.has(w) && lower.includes(w))) return fail(20, `User-made page on ${p.host} using login wording`);
        if (/\.html?$/.test(lower) && L.OBJECT_STORAGE.test(p.host)) return fail(CREDENTIAL_WORDS.some((w) => lower.includes(w)) || generatedName(p) ? 32 : 22, `Web page served straight from a storage bucket on ${p.host}, where anyone can upload one`);
        return warn(8, `User-made page on ${p.host}`);
      }
      if (L.OBJECT_STORAGE.test(p.host) && /\.html?$/i.test(p.path)) {
        const login = CREDENTIAL_WORDS.some((w) => p.path.toLowerCase().includes(w));
        const generated = generatedName(p);
        return fail(login || generated ? 32 : 22, `Web page served straight from a storage bucket (${p.host}), where anyone can upload one${login ? ', with login wording' : generated ? ', under a generated name' : ''}`);
      }
      const hosted = L.FREE_HOSTING.find((d) => p.host === d || p.host.endsWith('.' + d));
      if (!hosted || p.host === hosted) return pass('Own domain');
      // "docs" and "auth" alone name a developer's project ("next-auth-example", "docs-starter"), not a lure.
      const bait = brand.inSubdomain || CREDENTIAL_WORDS.some((w) => !DEV_WORDS.has(w) && words.has(w));
      return bait ? fail(26, `Free ${hosted} page using brand or login wording`) : warn(10, `Hosted on free ${hosted}`);
    } },

  { id: 'U38', group: 'Hosting', threat: 'scam', title: 'Free-hosting page name is not machine-generated',
    run: ({ p }) => {
      if (!p.hosting) return skip('Not on a hosting platform');
      const label = p.sld;
      const digits = (label.match(/\d/g) || []).length;
      const hyphens = (label.match(/-/g) || []).length;
      const dated = /\d{1,2}-\d{1,2}-(19|20)\d{2}/.test(label);
      // Hyphen-joined short words ("nextjs-postgres-auth") are a project's name: a hyphenated label is random only with a long block in it.
      const random = label.length >= 12 && entropy(label.replace(/[-\d]/g, '')) > 3.3 && /[bcdfghjklmnpqrstvwxz]{4,}/.test(label) && (!label.includes('-') || label.split('-').some((b) => b.length >= 10));
      if (!previewName(p) && (dated || (hyphens >= 3 && digits >= 3) || random)) return fail(20, `Throwaway page name "${label}" on ${p.hosting}`);
      return pass('Readable page name');
    } },

  { id: 'U39', group: 'Address', threat: 'scam', title: 'Link does not carry a tracking token identifying you',
    run: ({ p, knowledge }) => {
      const segs = p.path.split('/').filter(Boolean);
      const token = segs.find((s) => s.length >= 12 && /^[A-Za-z0-9_-]+={0,2}$/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s) && /\d|[A-Z].*[A-Z].*[A-Z]/.test(s) && !/\.(html?|php|aspx?)$/.test(s));
      // A signed cloud download names the service account that signed it ("X-Goog-Credential=svc@proj.iam..."), not a person.
      const query = p.query.replace(/(^|[?&])x-(goog|amz)-credential=[^&]*/gi, '$1');
      const emailInUrl = /[?&=/][^?&=/]*%40|[?&=][a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}/i.test(p.path + query);
      if (emailInUrl) return fail(14, 'The link contains an email address: it was generated for one victim');
      // Generated file and media names (a photo's id on a CDN) are how well-known sites name things.
      return token && !knowledge.wellKnown ? warn(6, 'Link carries an encoded per-recipient token') : pass('No per-recipient token');
    } },

  { id: 'U21', group: 'Hosting', threat: 'malware', title: 'Not a dynamic-DNS throwaway hostname',
    run: ({ p }) => {
      const d = L.DYNAMIC_DNS.find((x) => p.host.endsWith('.' + x));
      if (!d) return pass('Not dynamic DNS');
      // A home server's name is a person's or a device's ("plex", "nas"). Sign-in wording in front of a dynamic-DNS
      // name ("ig-verifica.freemyip.com") is a page that wants an account, on a machine anyone can point it at.
      const name = p.host.slice(0, -d.length - 1);
      const bait = /verif|login|signin|logon|account|wallet|bank|confirm|unlock|recover|support|billing/.test(name.replace(/[^a-z]+/g, ''));
      return fail(24, `Dynamic DNS hostname under ${d}${bait ? ', with sign-in wording in front' : ''}`, { scam: bait ? 38 : 10 });
    } },

  { id: 'U22', group: 'Impersonation', threat: 'scam', title: 'Does not borrow a brand name it does not own',
    run: ({ brand, p }) => {
      if (!brand.inDomain) return pass('No borrowed brand in the domain');
      // Only schools and governments can register these, so a shared name (norton.edu) is theirs, not borrowed.
      if (/(^|\.)(edu|gov|mil|ac\.uk|gov\.uk|edu\.au|gov\.au)$/.test(p.suffix)) return pass(`.${p.suffix} names are only given to institutions`);
      const token = brand.inDomain.token;
      // The brand's bare name on a country ending ("adidas.fr", "apple.co.jp"): the brand's own site for that
      // country far more often than not, and its domain list can never name them all. Not on the endings handed
      // out free or in bulk (.tk, .ml, .cc and the rest of RISKY_TLDS), where nobody checks who registers a name.
      const cc = p.suffix.split('.').pop();
      if (p.sld.toLowerCase() === token && /^[a-z]{2}$/.test(cc) && !L.RISKY_TLDS[cc]) return pass('A matching name on a country ending alone does not establish impersonation');
      if (initialsOnly(brand.inDomain, p)) return pass(`"${token}" is also other organisations' initials, and nothing here leans on the brand`);
      // A brand joined to one ordinary word that asks nothing of you ("zoominfo", "chasecenter", the arena) is a name
      // of its own, the way people read it. A small note, which only counts next to other signs. Joined to a bait
      // word ("chaseonline", "paypalsupport"), with a hyphen or digits, it stays a warning.
      const sld = p.sld.toLowerCase();
      const rest = sld.startsWith(token) ? sld.slice(token.length) : sld.endsWith(token) ? sld.slice(0, -token.length) : '';
      const bait = new Set([...CREDENTIAL_WORDS, ...TRUST_WORDS, ...MONEY_WORDS, ...CRYPTO_WORDS, ...SHOP_WORDS, 'help', 'care', 'team', 'app', 'apps', 'pay', 'card', 'cards', 'wallet', 'mail', 'alert', 'alerts', 'official', 'store', 'shop', 'id', 'web', 'net', 'my', 'get', 'go', 'resolution', 'dispute', 'disputes', 'case', 'claim', 'claims', 'limited', 'restore', 'unlock', 'review']);
      if (/^[a-z]+$/.test(sld) && insideWord(sld, token)) return warn(12, `"${token}" is only a part of a longer word in ${sld}: a different name unless other signs say otherwise`);
      // Bait anywhere in what is joined on ("centersupport", "centerverify"), not only as the whole of it.
      const moves = movesMoney(token, sld.startsWith(token) ? '' : rest, sld.startsWith(token) ? rest : '');
      const baited = moves || [...bait].some((w) => w.length >= 4 && rest.includes(w));
      if (rest.length >= 4 && !/[-\d]/.test(sld) && isRealWords(rest) && !baited && !bait.has(rest) && !bait.has(rest.replace(/s$/, ''))) return warn(12, `${sld} is "${token}" joined to the ordinary word "${rest}": a different name unless other signs say otherwise`);
      // A place named for its sponsor ("wellsfargocenterphilly", the arena): the brand, a venue word, maybe a city.
      const venue = /^(center|centre|arena|field|stadium|park|amphitheater|amphitheatre|theater|theatre|pavilion|dome|garden|gardens)/.exec(rest);
      if (venue && !/[-\d]/.test(sld) && !baited) return warn(12, `${sld} is a place named for ${token} (the ${venue[1]}): a different name unless other signs say otherwise`);
      const borrowed = fail(38, `Uses "${token}" but is not ${brand.inDomain.domains[0]}`);
      const other = moves ? null : otherReading(brand.inDomain, p);
      // 20 points: enough to read "Nothing conclusive", never "No scam signs", and below the line of a warning mark.
      return other ? { ...borrowed, alone: warn(20, other) } : borrowed;
    } },

  { id: 'U23', group: 'Impersonation', threat: 'scam', title: 'No brand name planted in a subdomain',
    run: ({ brand, p }) => {
      if (!brand.inSubdomain || brand.inDomain) return pass('No planted brand');
      // Only a government makes the names under its own domain, so a department's initials there ("dpd.wa.gov") are
      // its own, not a brand's.
      if (/(^|\.)(gov|mil|gov\.uk|gov\.au)$/.test(p.suffix)) return pass(`Names under .${p.suffix} are made by the government itself`);
      // On a platform where every customer gets a subdomain ("paypal.zendesk.com", "acme.okta.com"), a company's name
      // in front is how the platform works.
      // Not when the name in front is bait ("roblox-free-robux.fandom.com"): a platform's customers do not name
      // themselves that way.
      const label = p.subdomains.join('.');
      const lured = [...CREDENTIAL_WORDS, ...MONEY_WORDS, ...CRYPTO_WORDS].some((w) => hostWords(label).has(w)) || /robux|vbucks|v-bucks|free/.test(label);
      if (L.TENANT_PLATFORMS.includes(p.registrable) && !lured) return pass(`A customer's own space on ${p.registrable}`);
      const b = brand.inSubdomain;
      const homeEnding = b.domains.some((d) => d.endsWith('.' + p.suffix) && d.split('.').length === p.suffix.split('.').length + 1);
      if (!homeEnding && initialsOnly(b, p)) return pass(`"${b.token}" is also other organisations' initials, and nothing here leans on the brand`);
      return fail(42, `Puts "${brand.inSubdomain.token}" in front of an unrelated domain`);
    } },

  { id: 'U24', group: 'Impersonation', threat: 'scam', title: 'Not a misspelling of a well-known brand',
    run: (ctx) => {
      const { brand, p, hint, knowledge, research } = ctx;
      // A copy of a popular site that is not a protected brand: honest names sit one letter from popular ones too
      // (neocities.org and geocities.com), so alone it scores nothing and is not shown. On a throwaway ending, or on a
      // domain registered in the last six months, it counts.
      const copy = !brand.lookalike && !brand.wordLike && brand.popularLookalike;
      if (copy) {
        const reg = research && research.registration;
        const young = Boolean(reg && reg.available && reg.createdAt && Date.now() - reg.createdAt < 180 * DAY);
        if (L.RISKY_TLDS[p.suffix] || young) return fail(POPULAR_COPY, `Similar spelling to ${copy}`);
        return pass(`Close to ${copy}, a popular site, with nothing else here leaning on it`);
      }
      // Close in spelling but ordinary words ("overdrive" and "onedrive"): a different name, the way a person reads
      // it. A small note, which only matters next to other warning signs; none at all when the search result shows
      // the site under its own name (and not the brand's), or the person searched for it by name.
      if (!brand.lookalike && brand.wordLike) {
        const home = brand.wordLike.brand.domains[0];
        if (hint) {
          const own = p.sld.toLowerCase().replace(/[-_]/g, '');
          const tw = hintWords(hint.title);
          if ((tw.has(own) || hintWords(hint.query).has(own)) && !tw.has(brand.wordLike.brand.token)) return pass(`Shown as "${p.sld}", its own name, not as ${home}`);
        }
        // Evidence settles the note. One of the most linked-to sites on the web, or a name held for years, is that
        // name's own site. Age only ever lifts this note: an old domain can still be hijacked, so no other check
        // reads it this way. Unknown age keeps the note; a page that was not fetched never lifts it.
        if (brand.wordLike.why === 'popular' || knowledge.wellKnown) return pass(`A well-known site under its own name, not ${home}`);
        const reg = ctx.research && ctx.research.registration;
        const days = reg && reg.registered && reg.createdAt ? Math.floor((Date.now() - reg.createdAt) / DAY) : null;
        if (days !== null && days >= WORDLIKE_SETTLED_DAYS) return pass(`Registered ${Math.floor(days / 365)} years ago under its own name, not ${home}`);
        // New, and asking for a password or a sign-in code: then the near-spelling is doing work, read like a look-alike.
        const pg = page(ctx);
        if (days !== null && days < WORDLIKE_NEW_DAYS && pg && asksSecret(pg)) return fail(36, `Registered ${days} days ago, asks for a password or code, and has a similar spelling to ${home}`);
        return warn(12, `"${brand.wordLike.word}" is spelled like ${home}, but is an ordinary word`);
      }
      if (!brand.lookalike) return pass('No typosquatting');
      // Latin alone: accents or a changed letter ("paypál"), not another alphabet.
      if (brand.idn) return fail(70, brand.idn.scripts.join() === 'Latin' ? `Written with altered letters to look like ${brand.lookalike.domains[0]}` : `Written in ${andList(brand.idn.scripts)} letters to look like ${brand.lookalike.domains[0]}`);
      // Nobody accidentally registers a one-letter-off "steamcommunity"; a word
      // one letter off "apple" is far more often innocent.
      const t = brand.lookalike.token;
      // A letter swapped for its twin or doubled ("paypai", "robloxx") is made to be read as the brand, at any length.
      return t.length >= 7 || brand.visual
        ? fail(70, `Near-identical spelling of ${brand.lookalike.domains[0]}`)
        : fail(36, `Similar spelling to ${brand.lookalike.domains[0]}`);
    } },

  { id: 'U25', group: 'Wording', threat: 'scam', title: 'No account-security bait in the address',
    run: ({ words, p }) => {
      const { hits, points } = keywordScore(authorWords(p, words), CREDENTIAL_WORDS, 30, p);
      return hits.length ? fail(points, `Address uses: ${hits.slice(0, 4).join(', ')}`) : pass('None found');
    } },

  { id: 'U26', group: 'Wording', threat: 'scam', title: 'No prize or free-money bait in the address',
    run: ({ words, p }) => {
      const { hits, points } = keywordScore(words, MONEY_WORDS, 30, p);
      return hits.length ? fail(points, `Address uses: ${hits.slice(0, 4).join(', ')}`) : pass('None found');
    } },

  { id: 'U27', group: 'Wording', threat: 'scam', title: 'No crypto-drainer wording in the address',
    run: ({ words, p }) => {
      const { hits, points } = keywordScore(words, CRYPTO_WORDS, 40, p);
      return hits.length ? fail(points, `Address uses: ${hits.slice(0, 4).join(', ')}`) : pass('None found');
    } },

  { id: 'U28', group: 'Wording', threat: 'scam', title: 'No fake-clearance-store wording',
    run: ({ words, p }) => {
      const { hits, points } = keywordScore(words, SHOP_WORDS, 20, p);
      return hits.length ? warn(points, `Address uses: ${hits.join(', ')}`) : pass('None found');
    } },

  { id: 'U29', group: 'Wording', threat: 'scam', title: 'Bait words are not stacked together',
    run: ({ words }) => {
      const n = [...CREDENTIAL_WORDS, ...MONEY_WORDS, ...CRYPTO_WORDS, ...SHOP_WORDS].filter((w) => words.has(w)).length;
      return n >= 3 ? fail(10, `${n} bait words in one address`) : pass('No stacking');
    } },

  { id: 'U30', group: 'Wording', threat: 'scam', title: 'Path is not a known credential-trap pattern',
    run: ({ p }) => {
      const lower = (p.path + p.query).toLowerCase();
      const hits = Object.keys(L.PATH_KEYWORDS).filter((k) => lower.includes(k));
      return hits.length ? fail(Math.min(30, hits.reduce((s, k) => s + L.PATH_KEYWORDS[k], 0)), `Path contains ${hits.map((h) => '/' + h).join(', ')}`) : pass('Ordinary path');
    } },

  { id: 'U31', group: 'Wording', threat: 'scam', title: 'Not styled as a tech-support alert',
    run: ({ words }) => {
      const hits = L.TECH_SUPPORT_WORDS.filter((w) => words.has(w));
      return hits.length ? fail(Math.min(24, 12 * hits.length), `Address uses: ${hits.join(', ')}`) : pass('None found');
    } },

  { id: 'U32', group: 'Wording', threat: 'scam', title: 'Not a parcel-fee or delivery lure',
    run: ({ p, words, brand }) => {
      const hits = L.DELIVERY_WORDS.filter((w) => words.has(w));
      if (!hits.length) return pass('None found');
      const courier = brand.inDomain && ['usps', 'dhl', 'fedex', 'ups', 'royalmail', 'evri', 'canadapost', 'auspost'].includes(brand.inDomain.token);
      if (courier || words.has('fee') || words.has('pay')) return fail(18, `Delivery wording: ${hits.join(', ')}`);
      // Real couriers don't run parcel sites on the endings scammers buy in bulk.
      if (L.RISKY_TLDS[p.suffix] || p.hosting) return fail(16, `Parcel-themed address (${hits.join(', ')}) on a throwaway .${p.suffix} domain`);
      return warn(6, `Delivery wording: ${hits.join(', ')}`);
    } },

  { id: 'U33', group: 'Impersonation', threat: 'scam', title: 'Does not pose as a government service',
    run: ({ p, words }) => {
      const hits = L.GOV_WORDS.filter((w) => words.has(w));
      const realGov = /(^|\.)(gov|mil|gov\.[a-z]{2}|gc\.ca|gouv\.fr|europa\.eu)$/.test(p.host) || p.suffix === 'gov';
      // "gov" set apart as a word of its own ("ssa-gov-statement.com", "irs.gov.refund-help.com") is written to read
      // as a .gov address.
      if (!realGov && [p.sld, ...p.subdomains].some((label) => label.split(/[-_]/).includes('gov'))) return fail(40, 'Written to read like a .gov address, but is not one');
      // "gov" glued to the words of Brazil's "settle your tax number's debt" messages ("govpendenciapainel",
      // "govregularizapainel"): a government panel that is not on gov.br. Not "govdelivery" or "govtrack".
      if (!realGov && /^gov[a-z]*(pendenci|regulariz|irregular|cpf|receita|restitui|debito|multa|detran|painel)/.test(p.sld.replace(/-/g, ''))) return fail(40, `"${p.sld}" is written to read like a government service, but is not on a government domain`);
      return hits.length && !realGov ? fail(22, `Uses government wording (${hits.join(', ')}) on a non-government domain`) : pass('No government impersonation');
    } },

  { id: 'U34', group: 'Downloads', threat: 'malware', title: 'Path is not a known malware drop pattern',
    run: ({ p }) => (/\/(bins?|mozi\.[a-z]|mips|mpsl|arm7|x86_64|i\.sh)\b|\.sh$/i.test(p.path) && (p.isIp || p.port) ? fail(32, 'Looks like an IoT/botnet payload path') : pass('Ordinary path')) },

  { id: 'U35', group: 'Hosting', threat: 'malware', title: 'Not a browser cryptominer host',
    run: ({ p }) => (L.CRYPTOMINER_HOSTS.includes(p.registrable) ? fail(70, `${p.registrable} serves in-browser cryptominers`) : pass('Not a miner host')) },

  { id: 'U37', group: 'Impersonation', threat: 'scam', title: 'Brand name is not paired with account-security wording',
    run: ({ brand, words }) => {
      const b = brand.inDomain || brand.inSubdomain || brand.lookalike;
      const hits = CREDENTIAL_WORDS.filter((w) => words.has(w));
      return b && hits.length ? fail(12, `"${b.token}" combined with "${hits[0]}": a classic combosquatting pattern`) : pass('No brand + security combination');
    } },

  { id: 'U36', group: 'Trust', threat: 'scam', title: 'Official domain of a well-known brand',
    run: ({ brand }) => (brand.official ? pass(`Official ${brand.official.domains[0]}`, -60) : skip('Not a protected brand')) }
];

/* ======================================================================
   Knowledge checks - how stage 1 is reported in the checklist
   ====================================================================== */

const KNOWLEDGE_CHECKS = [
  { id: 'U40', group: 'Impersonation', threat: 'scam', title: 'Path does not carry a brand the site does not own',
    run: ({ p, brand, words }) => {
      if (brand.official) return pass('Official site');
      // An archive's path IS another site's address (web.archive.org/web/2020/https://www.paypal.com/). That is a copy, not a costume.
      if (p.path.includes('://') && L.ARCHIVES.includes(p.host)) return pass('An archived copy of another site');
      const lower = p.path.toLowerCase();
      // Words as written ("paypal"), without the digits stuck to them ("icloud2022"), and two words joined where a
      // hyphen split a name ("axis-bank").
      const segments = new Set(lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 3));
      for (const t of lower.split(/[^a-z]+/)) if (t.length >= 3) segments.add(t);
      for (const seg of lower.split(/[^a-z0-9_-]+/)) if (/[-_]/.test(seg)) segments.add(seg.replace(/[-_0-9]/g, ''));
      const hit = L.PROTECTED_BRANDS.find((b) => segments.has(b.token) && !b.domains.includes(p.registrable));
      if (!hit && isUserContent(p.host)) {
        // A user's page named for a brand spelled one letter wrong ("x.github.io/l_inshtagram/"): a project named
        // for a brand spells it right ("netflix-clone"); the misspelling is there to get past filters.
        const near = [...segments].map((w) => [w, L.PROTECTED_BRANDS.find((b) => b.token.length >= 7 && !w.startsWith(b.token) && levenshtein(w, b.token) === 1)])
          .find(([w, b]) => b && !L.NOT_LOOKALIKES.has(w) && !isRealWords(w));
        if (near) return fail(30, `A user-made page named "${near[0]}", one letter from ${near[1].domains[0]}`);
      }
      if (!hit) return pass('No brand names in the path');
      if (aboutPage(p)) return pass(`A page about ${hit.token} (a review, article, forum or listing)`);
      const login = CREDENTIAL_WORDS.some((w) => words.has(w) || p.path.toLowerCase().includes(w));
      return fail(login ? 30 : 22, `Path mentions "${hit.token}" but this is not ${hit.domains[0]}${login ? ', next to login wording' : ''}`);
    } },

  { id: 'U41', group: 'Wording', threat: 'scam', title: 'Not a login page parked in a site\'s file folders',
    run: ({ p, brand }) => {
      if (brand.official) return pass('Official site');
      const lower = p.path.toLowerCase();
      const folder = /\/(wp-content|wp-includes|cgi-bin|\.well-known|includes|tmp|temp|old|backup|css|js|img|images|fonts|assets|uploads|files)\//.test(lower);
      const kitFile = /(^|\/)(login|signin|sign-in|verify|validate|validation|confirm|update|secure|auth|session|account|identity|password)[\w-]*\.(php|html?|aspx?)(\?|$)/.test(lower) && !/wp-login\.php/.test(lower);
      const loginWords = CREDENTIAL_WORDS.some((w) => lower.includes(w));
      const victimParam = /[?&](email|e|user|username|login|id|u|token)=/.test(p.query.toLowerCase());
      if (folder && (loginWords || /\.(php|html?)(\?|$)/.test(lower))) {
        return fail(victimParam ? 36 : kitFile ? 26 : 18, `Login-style page inside a folder meant for site files (${lower.match(/\/[^/]+\//)[0]})${victimParam ? ', addressed to one person' : ''}`);
      }
      if (kitFile) return fail(14, `Kit-style file name ${lower.split('/').pop().split('?')[0]}`);
      return pass('Ordinary page location');
    } },

  { id: 'U56', group: 'Address', threat: 'scam', title: 'Page is not hidden behind generated names',
    run: ({ p, brand }) => {
      if (brand.official) return pass('Official site');
      // Hosting's temporary address (website-e86d3b7f.….mybluehost.me): what a site is reached by before it has a
      // name of its own. Nobody sends customers there; throwaway pages live there.
      if (p.host.endsWith('.mybluehost.me') && /^(www\.)?website-[0-9a-f]{6,}\./.test(p.host)) return fail(24, 'A hosting company\'s temporary address, not a site\'s own name');
      // A rented server's factory name ("vmi3694604.contaboserver.net", "ec2-3-1-2-4.compute-1.amazonaws.com"): the
      // label the provider gives every machine before its owner points a real name at it. No business sends people there.
      if (VPS_NAME.test(p.host)) return fail(36, `"${p.host}" is the name a server provider gives a rented machine, not a website's name`);
      // Netlify's made-up name for a site its owner never named ("regal-lolly-92b4a1"): fine for a test, odd for a
      // site anyone is sent to.
      if (/^[a-z]+-[a-z]+-[0-9a-f]{6}\.netlify\.app$/.test(p.host)) return fail(18, 'A name Netlify made up for a site its owner never named');
      // Framer does the same ("orange-aside-126380.framer.app").
      if (/^[a-z]+-[a-z]+-\d{6}\.framer\.app$/.test(p.host)) return fail(18, 'A name Framer made up for a site its owner never named');
      // GoDaddy's temporary address for a WordPress site ("1301614.eu9.myftpupload.com"), before it has a name of its own.
      if (/^\d+\.[a-z]+\d*\.myftpupload\.com$/.test(p.host)) return fail(24, 'A hosting company\'s temporary address, not a site\'s own name');
      // Folder and page names nobody would type ("aynqxts/wsdqmoc/dpgqmbx"): phishing kits unpack into generated
      // folders on hacked sites, and shared site builders give throwaway pages generated names.
      const parts = p.path.split('/').filter(Boolean).map((s) => s.replace(/\.[a-z0-9]+$/i, ''));
      const random = parts.filter(mash);
      if (random.length >= 2) return fail(26, `Page hidden behind generated folder names (${random.slice(0, 3).join('/')})`);
      if (random.length === 1 && isUserContent(p.host)) return fail(18, `A throwaway page name on a shared site builder ("${random[0]}")`);
      return pass('Ordinary names');
    } },

  { id: 'U57', group: 'Downloads', threat: 'malware', title: 'Not a fake browser or software update site',
    run: ({ p, words, brand }) => {
      // "chrome-update-now.com", "browser-update-required.net": real updates come from the browser itself, never
      // from a site named after one. The commonest way malware is handed out on the web.
      if (brand.official) return pass('Official site');
      const software = ['chrome', 'browser', 'firefox', 'edge', 'flash', 'flashplayer', 'java', 'driver', 'drivers', 'windows'].filter((w) => words.has(w));
      const update = ['update', 'updates', 'upgrade', 'patch'].filter((w) => words.has(w));
      return software.length && update.length ? fail(40, `Named for a ${software[0]} ${update[0]}: real updates never come from a site like this`, { scam: 10 }) : pass('Not an update lure');
    } },

  { id: 'U42', group: 'Address', threat: 'scam', title: 'No random-looking subdomain in front of bait wording',
    run: ({ p, words, knowledge }) => {
      const label = p.subdomains[0] || (p.hosting ? p.sld : '');
      // A well-known site's own server names ("scontent-lax3-1", "rr3---sn-a5mekn6s") are its business, not a lure's.
      if (knowledge.wellKnown) return pass('A well-known site\'s own server name');
      if (!p.subdomains[0] && previewName(p)) return pass('A preview deployment\'s own name');
      if (label.length < 6 || !/\d/.test(label) || !/[a-z]/.test(label)) return pass('No random subdomain');
      const digits = (label.match(/\d/g) || []).length;
      const random = entropy(label) > 2.8 || (digits >= 2 && !/[aeiou]{2}/.test(label) && !/^(www|mail|api|cdn|app|m|static|img|ftp)\d*$/.test(label));
      if (!random) return pass('Readable subdomain');
      const bait = [...CREDENTIAL_WORDS, ...CRYPTO_WORDS, ...MONEY_WORDS].some((w) => words.has(w) || p.path.toLowerCase().includes(w));
      return bait ? fail(14, `Random subdomain "${label}" on an address using bait wording`) : warn(4, `Random-looking subdomain "${label}"`);
    } },

  { id: 'U43', group: 'Wording', threat: 'scam', title: 'Address is not a stack of bait words',
    run: ({ p, words, brand }) => {
      if (brand.owner || p.isIp) return skip('Not applicable');
      // One bait word is a business name. Three or more, hyphenated together
      // ("account-verify-center", "your-pc-is-infected-call-now"), is a lure built to be clicked.
      const PRESSURE = ['call', 'now', 'urgent', 'locked', 'suspended', 'virus', 'm365', 'o365', 'office365'];
      const BAIT = [...CREDENTIAL_WORDS, ...MONEY_WORDS, ...CRYPTO_WORDS, ...SHOP_WORDS, ...L.TECH_SUPPORT_WORDS, ...L.DELIVERY_WORDS, ...PRESSURE];
      const parts = p.sld.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const inName = [...new Set(parts.filter((w) => BAIT.includes(w)))];
      // Needs a name of three or more hyphenated parts, at least two of them bait.
      if (parts.length < 3 || inName.length < 2) return pass('No stacked bait wording');
      const inPath = p.path.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && BAIT.includes(w));
      const all = [...new Set([...inName, ...inPath])];
      return fail(all.length >= 4 ? 20 : 14, `Built from bait words: ${all.slice(0, 5).join(', ')}`);
    } },

  { id: 'U44', group: 'Address', threat: 'scam', title: 'Name does not imitate a country ending',
    run: ({ p, brand }) => {
      if (brand.owner || p.isIp || !p.subdomains || !p.subdomains.length) return skip('Not applicable');
      // A cloud region ("my-bucket.s3.us-east-1.amazonaws.com") is the provider's name for a data centre.
      if (/^(us|eu|ap|sa|ca|me|af|il|mx)-(gov-)?(east|west|north|south|central|northeast|northwest|southeast|southwest)-\d$/.test(p.sld) && p.hosting === 'amazonaws.com') return pass('A cloud region');
      // "allegrolokalnie.pl-65445.lol" is read as "allegrolokalnie.pl". The real name is "pl-65445".
      const m = /^(pl|de|fr|uk|us|it|es|nl|br|ru|cn|jp|au|ca|in|se|no|dk|fi|ch|at|be|cz|pt|gr|tr|mx|ar|co|com|net|org|gov)-[a-z0-9-]{3,}$/.exec(p.sld.toLowerCase());
      if (!m) return pass('No imitation ending');
      const shown = `${p.subdomains[p.subdomains.length - 1]}.${m[1]}`;
      return fail(30, `Made to be read as "${shown}"; the real site is ${p.registrable}`);
    } },

  { id: 'U45', group: 'Address', threat: 'scam', title: 'Name is more than a long number',
    run: ({ p, brand }) => {
      if (brand.owner || p.isIp) return skip('Not applicable');
      // Short numeric names are ordinary in some countries (163.com, 12306.cn). Seven digits and up is a serial number.
      if (/^\d{7,}$/.test(p.sld)) return fail(24, 'The name is only a long number, the mark of domains registered in bulk');
      // The same with a letter or two in front ("id84359388.shop"): a serial number with a prefix is still a serial number.
      if (/^[a-z]{1,3}\d{7,}$/.test(p.sld)) return fail(24, `"${p.sld}" is a long serial number, the mark of domains registered in bulk`);
      // Codes joined by a hyphen ("ph23-ph", "dt68-vn", "ph-tg77") under a throwaway label ("y5fm.ph23-ph.net"): a
      // campaign's numbered domains, each with machine-made names in front. Nobody names a business this way.
      const parts = p.sld.split('-');
      const sub = p.subdomains.filter((s) => s !== 'www');
      // The label in front is machine-made too ("y5fm", "rxuq"), not a word a business uses ("app.web3-io.com").
      if (sub.length && sub[0].length >= 4 && !isRealWords(sub[0]) && !parts.includes('k12') && parts.length >= 2 && parts.length <= 3 && parts.every((x) => /^[a-z0-9]{2,4}$/.test(x)) && parts.some((x) => /^[a-z]+\d+$/.test(x) || (/^\d+$/.test(x) && /\d/.test(sub[0]))) && parts.some((x) => /^[a-z]{2}$/.test(x))) {
        return fail(38, `"${p.sld}" is a pair of codes, not a name, with "${sub[0]}" in front: the shape of a campaign's numbered domains`);
      }
      // A shorter number is only telling on an ending that is sold in bulk for next to nothing.
      if (/^\d{4,6}$/.test(p.sld) && L.RISKY_TLDS[p.suffix]) return fail(24, `A bare number on .${p.suffix}, the mark of domains registered in bulk`);
      return pass('Not a bare number');
    } },

  { id: 'U46', group: 'Address', threat: 'scam', title: 'Not a help desk, sign-in or wallet page on free hosting',
    run: ({ p, brand }) => {
      if (!p.hosting || brand.owner) return skip('Not applicable');
      // Whoever made the page chose this name. No real company keeps its sign-in
      // page, help centre or wallet on a free subdomain of somebody else's service.
      const STEMS = ['helpcenter', 'helpcentre', 'helpdesk', 'support', 'verif', 'login', 'loggin', 'logon', 'signin', 'secure', 'account',
        'recover', 'appeal', 'wallet', 'billing', 'confirm', 'unlock', 'badge', 'copyright', 'suspend', 'restrict', 'webmail', 'password',
        // Support in the languages the lists are full of, and the "your page broke our community policy" lure.
        'soporte', 'suporte', 'violation', 'communitypolic', 'communitystandard'];
      const first = (p.path.split('/').filter(Boolean)[0] || '').toLowerCase();
      const clean = (text) => text.toLowerCase().replace(/[^a-z]+/g, '');
      const inName = STEMS.filter((s) => clean(p.sld).includes(s));
      // Free Robux or V-Bucks ("freerobuxxc", "usernamerobux13"): the game money next to a giveaway word or the
      // username these pages ask for. The money alone is a calculator or a fan page.
      // "Security" in Spanish, Portuguese, German, French and Italian is also "safety" ("seguridad-vial", road safety). With
      // a serial number after it ("seguridad-2026b65782") it is a throwaway page calling itself a security check.
      const SECURITY = ['seguridad', 'seguranca', 'sicherheit', 'securite', 'sicurezza'].find((s) => clean(p.sld).includes(s));
      // A year on its own ("seguridad-vial-2026", a campaign or a conference) is not a serial number.
      if (SECURITY && /\d{4,}/.test(p.sld.replace(/(^|-)(19|20)\d\d(?=-|$)/g, '$1'))) inName.push(SECURITY);
      if (/robux|vbucks/.test(clean(p.sld)) && /free|gift|claim|generat|username|earn|hack|giveaway|reward/.test(clean(p.sld))) inName.push('robux', 'free');
      const inPath = STEMS.filter((s) => clean(first).includes(s));
      // One such word in a folder name is documentation ("/login-guide"). In the site's own name it is a claim.
      const hits = [...new Set(inName.length || inPath.length >= 2 ? [...inName, ...inPath] : [])];
      if (!hits.length) return pass('An ordinary name');
      const lure = hits.length >= 2 || brand.inDomain || brand.inSubdomain || brand.lookalike;
      return fail(lure ? 40 : 28, `A free ${p.hosting} page that calls itself "${hits.slice(0, 3).join('", "')}"`);
    } },

  { id: 'U47', group: 'Address', threat: 'scam', title: 'No domain ending buried inside the subdomains',
    run: ({ p, brand }) => {
      if (brand.owner || p.isIp) return skip('Not applicable');
      // "s.team-rf.com" begins with s.team, Steam's own short address, and carries on with a hyphen: the eye reads
      // s.team. The site is team-rf.com.
      for (const b of L.PROTECTED_BRANDS) {
        const own = b.domains.find((d) => d.includes('.') && d.length >= 6 && (p.host.startsWith(`${d}-`) || p.host.replace(/^www\./, '').startsWith(`${d}-`)));
        if (own) return fail(40, `Made to be read as "${own}"; the real site is ${p.registrable}`);
      }
      if (p.subdomains.length < 2) return skip('Not applicable');
      // "ebay.item.co.uk.login.example.com": the eye stops at ".co.uk". The site is example.com.
      // Only whole endings count (".com", ".co.uk", ".com.br"): a lone "co" or "us" is how
      // American county and state sites are really named (www.co.washington.or.us).
      const m = /^((?:[a-z0-9-]+\.)*?[a-z0-9-]+\.(?:com|net|org|gov|edu|co\.[a-z]{2}|com\.[a-z]{2}))(?:\.|$)/.exec(p.subdomains.join('.').toLowerCase());
      if (!m) return pass('No buried ending');
      return fail(30, `Made to be read as "${m[1]}"; the real site is ${p.registrable}`);
    } },

  { id: 'U48', group: 'Address', threat: 'scam', title: 'Name on a cheap ending can be pronounced',
    run: ({ p, brand }) => {
      if (brand.owner || p.isIp || !L.RISKY_TLDS[p.suffix] || p.hosting) return skip('Not applicable');
      // A server's numbered name inside it ("tokanlmq-cdn0-ffd.lat"): dressed as a content network's machine. Real
      // networks do not buy their names on endings sold in bulk.
      const server = p.sld.toLowerCase().split('-').find((x) => /^(cdn|static|img|edge)\d+$/.test(x));
      if (server && p.sld.split('-').length >= 3) return fail(24, `"${p.sld}" poses as a numbered server ("${server}") on an ending sold in bulk`);
      if (p.sld.length < 5 || p.sld.length > 11 || /[-\d]/.test(p.sld)) return skip('Not applicable');
      // Not one vowel in six letters or more ("lclsqjjg"): nothing anyone could say, let alone remember.
      if (p.sld.length >= 6 && !/[aeiouy]/.test(p.sld.toLowerCase())) return fail(28, `"${p.sld}" has no vowels at all: a string of letters, not a name, on an ending sold in bulk`);
      // Six consonants in a row ("uwsqsqqpui") is a keyboard, not a word in any language the lists are full of.
      // German writes one sound as "sch", so "kunstschule" has only four in a row.
      if (/[bcdfghjklmnpqrstvwxz]{6,}/.test(p.sld.toLowerCase().replace(/sch/g, 's'))) return fail(28, `"${p.sld}" is a string of letters rather than a name, on an ending sold in bulk`);
      return /[bcdfghjklmnpqrstvwxz]{4,}/.test(p.sld.toLowerCase())
        ? fail(18, `"${p.sld}" is a string of letters rather than a name, on an ending sold in bulk`)
        : pass('Readable name');
    } },

  { id: 'U49', group: 'Address', threat: 'scam', title: 'No brand name glued to a lure word',
    run: ({ p, brand }) => {
      if (brand.owner || brand.inDomain || p.isIp) return skip('Not applicable');
      if (L.LONGER_NAMES.has(p.registrable)) return pass('The long-standing name of an organisation of its own');
      // Short brand names only count as whole words ("apple" is also in "pineapple"). But glued to nothing
      // except lure words, in any of the languages the lists are full of, the name is borrowed:
      // "applesoporte", "appleidmapa", "wwapplecloud".
      const LURE = ['support', 'soporte', 'suporte', 'suport', 'service', 'servicio', 'secure', 'security', 'seguro', 'login', 'signin', 'verify', 'verif', 'account',
        'cuenta', 'conta', 'cloud', 'mapa', 'maps', 'map', 'find', 'fmi', 'locate', 'wallet', 'pay', 'bank', 'update', 'help', 'ayuda', 'center', 'centre',
        'online', 'id', 'app', 'care', 'team', 'alert', 'billing', 'recover', 'unlock'];
      // Behind a payment or bank name, the money words too ("mystripepayouts"). Not after a single letter, which with
      // an everyday word is a name of its own ("ewise").
      const MONEY_LURE = [...LURE, ...MOVES_MONEY.flatMap((w) => [w, `${w}s`]), 'desk', 'portal'];
      const FILLER = ['www', 'ww', 'my', 'the', 'get', 'go', 'e', 'i'];
      const madeOf = (text, words) => {
        if (!text) return true;
        return words.some((w) => text.startsWith(w) && madeOf(text.slice(w.length), words));
      };
      for (const part of p.sld.toLowerCase().split(/[-_]/)) {
        for (const b of L.PROTECTED_BRANDS) {
          const t = b.token;
          if (t.length < 4 || t.length > 7 || part === t) continue;
          const at = part.indexOf(t);
          if (at < 0) continue;
          const before = part.slice(0, at);
          const after = part.slice(at + t.length);
          if (!before && !after) continue;
          if (madeOf(before, FILLER) && after && madeOf(after, before.length !== 1 && movesMoney(t, '', after) ? MONEY_LURE : LURE)) return fail(38, `"${t}" glued to "${after}": the name is borrowed; the real site is ${b.domains[0]}`);
          if (before && madeOf(before, LURE) && !after) return fail(38, `"${t}" glued to "${before}": the name is borrowed; the real site is ${b.domains[0]}`);
        }
      }
      return pass('No glued brand name');
    } },

  { id: 'U50', group: 'Address', threat: 'scam', title: 'Path is not dressed up as another site\'s address',
    run: ({ p, brand }) => {
      if (brand.owner || !p.path || p.path.includes('://') || aboutPage(p)) return skip('Not applicable');
      // "s4w.in/roblox-com-users-...-profile", "gurl.pro/wwwrobloxcom-users-...": the eye reads roblox.com. The site is s4w.in.
      const path = p.path.toLowerCase();
      // A folder named as a brand's own server ("/grp01.id.rakuten.co.jp/", "/login.microsoftonline.com/"): the
      // address the kit was copied from, kept so the link reads as the brand's. A bare domain in a path is how
      // look-up tools name the site they describe, so only a named server inside the brand's domain counts.
      // Not an image or script fetched through a proxy ("i0.wp.com/cdn.shopify.com/.../photo.jpg"): a file, not a page.
      if (/\.(jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|woff2?|ttf|mp4|webm|json)$/.test(path) || p.registrable === 'wp.com') return pass('A file fetched through a proxy');
      // Look-up tools end their paths with the host they describe ("similarweb.com/website/login.microsoftonline.com/",
      // "virustotal.com/gui/domain/<host>/relations"); a kit's copy carries on below it ("/<host>/jp/<id>/").
      const segs = path.split('/').filter(Boolean);
      const LOOKUP = /^(domains?|websites?|sites?|whois|lookup|hosts?|dns|urls?|reports?|check|info|search|analysis|stats|traffic|ip|scan|status)$/;
      for (const [i, seg] of segs.entries()) {
        if (i === segs.length - 1 || (i > 0 && LOOKUP.test(segs[i - 1]))) continue;
        const b = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(seg) && !seg.startsWith('www.') && L.PROTECTED_BRANDS.find((x) => x.domains.some((d) => seg.endsWith(`.${d}`)));
        if (b) return fail(38, `The path holds "${seg.slice(0, 40)}", written to look like ${b.domains[0]}; the real site is ${p.registrable}`);
      }
      // The host a look-up tool describes ("urlscan.io/domain/secure.paypal.com") is its subject, not a costume.
      const costume = '/' + segs.filter((s, i) => !(i > 0 && LOOKUP.test(segs[i - 1]))).join('/');
      for (const b of L.PROTECTED_BRANDS) {
        if (b.token.length < 4) continue;
        const re = new RegExp(`(^|[/._-])(www[._-]?)?${b.token}[._-]?com([/._-]|$)`);
        if (re.test(costume)) return fail(38, `The path is written to look like ${b.domains[0]}; the real site is ${p.registrable}`);
      }
      return pass('Ordinary path');
    } },

  { id: 'U58', group: 'Address', threat: 'scam', title: 'Path does not hold another company\'s sign-in page',
    run: ({ p, brand }) => {
      if (brand.owner || !p.path || aboutPage(p)) return skip('Not applicable');
      // "securitynotifications.org/login/chasebank/...": a folder named for a brand glued to the way into its
      // account ("chasebank", "paypallogin"), beside a sign-in folder. Sites name folders for what they hold; this
      // one holds a bank's sign-in.
      const glued = /^(bank|online|secure|verify|account|login|signin|logon|auth)$/;
      const segs = p.path.toLowerCase().split('/').filter(Boolean);
      const signin = segs.some((s) => /^(login|signin|sign-in|logon|auth|verify|secure|account)$/.test(s));
      for (const seg of segs) {
        const b = signin && L.PROTECTED_BRANDS.find((x) => x.token.length >= 4 && seg.startsWith(x.token) && glued.test(seg.slice(x.token.length)));
        if (b) return fail(40, `A folder called "${seg}" beside a sign-in folder on ${p.registrable}, which is not ${b.domains[0]}`);
      }
      return pass('Ordinary path');
    } },

  { id: 'U51', group: 'Address', threat: 'scam', title: 'Page is not a known phishing kit\'s file',
    run: ({ p, brand }) => {
      if (brand.owner) return skip('Not applicable');
      // File names counted across the public phishing lists: each recurs on many unrelated domains, which is
      // what a kit copied from site to site looks like. The second group are ordinary names that kits also use.
      const name = (p.path.split('/').filter(Boolean).pop() || '').toLowerCase();
      if (L.KIT_FILES.signature.includes(name)) return fail(38, `"${name}" is a phishing kit's file: the same name sits on many unrelated sites on the phishing lists`);
      if (L.KIT_FILES.strong.includes(name)) return fail(22, `"${name}" is a file name phishing kits reuse across many sites`);
      if (L.KIT_FILES.weak.includes(name)) return warn(10, `"${name}" is a file name often seen in phishing kits`);
      return pass('Not a kit file name');
    } },

  { id: 'U52', group: 'Address', threat: 'scam', title: "Not a lure page in a hosting account's home folder",
    run: ({ p, brand }) => {
      if (brand.owner || p.isIp) return skip('Not applicable');
      // "/~account/admin", "/~account/tax/index.html": a page served from a shared-hosting account's personal folder.
      // Universities still use these for home pages; a sign-in or payment page in one is a hijacked account.
      const m = /^\/~([a-z0-9_.-]+)\/(.*)$/i.exec(p.path);
      if (!m) return pass('Not a home-folder page');
      if (/\.(edu|ac\.[a-z]{2})$/.test(p.registrable)) return pass('A university home page');
      const rest = m[2].toLowerCase();
      const LURE = /(^|[/._-])(admin|login|log-in|signin|sign-in|verify|verification|webmail|mail|owa|tax|refund|invoice|payment|pay|billing|bank|secure|account|update|wallet|docs?|share|office|outlook)([/._-]|$)/;
      return LURE.test(rest) ? fail(34, `A "${rest.split('/')[0] || rest}" page inside the hosting account "~${m[1]}": the account is almost certainly hijacked`) : warn(8, "Served from a hosting account's home folder");
    } },

  ...LINK_CHECKS,

  { id: 'X01', group: 'Impersonation', threat: 'scam', title: 'Its search result does not claim a brand its name only resembles',
    run: ({ brand, hint }) => {
      // The title a search engine shows is the page's own title: the site's words about itself, read without opening
      // it. A title that names the very brand the address imitates ("OneDrive - Sign in" on onedrlve.com) is the
      // disguise in the site's own words. A title that merely mentions a brand ("How to contact PayPal") is not.
      if (!hint || !hint.title) return skip('Not found through a search');
      if (brand.official) return pass('Official site');
      const tw = hintWords(hint.title);
      const resembled = [brand.lookalike, brand.inDomain, brand.inSubdomain, brand.wordLike && brand.wordLike.brand].filter(Boolean);
      const claimed = resembled.find((b) => tw.has(b.token));
      return claimed ? fail(40, `Its title says "${claimed.token}" and its address looks like ${claimed.domains[0]}, but it is not ${claimed.domains[0]}`) : pass('Its title fits its address');
    } },

  { id: 'X02', group: 'Impersonation', threat: 'scam', title: 'The link opens the site its words show',
    run: ({ p, hint, knowledge }) => {
      // The words of the link the person is about to follow (ctx.hint.text: the companion's and the app's hover, never
      // from a private window). Written by whoever wrote the page or the message, so they can only add a warning.
      // 38 marks it yellow on its own (after the unknown-site discount); it takes another sign to reach orange.
      if (!hint || !hint.text) return skip('No link words to compare');
      const m = shownVersusReal(hint.text, p.url, Boolean(knowledge && knowledge.wellKnown));
      if (!m) return pass('The words fit where it goes');
      return fail(38, m.brand ? `This link says it is ${m.shown} but opens ${m.real}` : `This link shows ${m.shown} but opens ${m.real}`);
    } },

  { id: 'X03', group: 'Impersonation', threat: 'scam', title: 'The page itself is not a sign-in page made to copy another site',
    run: ({ p, hint }) => {
      // Yes-or-no facts read in the person's browser for an address already suspect (pagefacts.js, ctx.hint.facts): a password
      // box, where its form sends it, a window-sized frame, and the protected brand a title names. No page text ever arrives.
      // Absent where no browser read a page (the website's check, the phone's): skipped. They only add a warning.
      const f = hint && hint.facts;
      if (!f) return skip('The page was not read');
      const b = f.brand && L.PROTECTED_BRANDS.find((x) => x.token === f.brand);
      // Its own site: a brand's pages say its name and ask for a password everywhere.
      const named = b && !b.domains.some((d) => p.host === d || p.host.endsWith('.' + d)) ? b.domains[0] : null;
      if (f.password && named) return fail(40, `Its page asks for a password and its title says "${f.brand}", but it is not ${named}`);
      if (f.password && f.crossForm) return fail(40, 'Its page asks for a password and sends it to another site');
      if (named) return warn(10, `Its title says "${f.brand}", but it is not ${named}`);
      if (f.frame) return warn(8, 'Its page is one window-sized frame showing another page');
      return pass('The page looks like its address');
    } },

  { id: 'U54', group: 'Wording', threat: 'scam', title: 'Trust words in the name are spelled right',
    run: ({ p, brand }) => {
      if (brand.official) return pass('Official site');
      // "sopport-cloud", "suportcloud", "acount-verify": a kit family registers its domains with the trust word
      // misspelled (the right spelling is taken, or blocked). A real company does not misspell its own name. Long
      // words only: short ones sit one letter from ordinary words ("logic" and "login", "verity" and "verify").
      // Other languages' words sit one letter from these: Spanish "servicio", Italian "servizio", Latin "securitas",
      // Portuguese "suporte". Those are spelled right.
      const foreign = /servici|servizi|servico|securit[aeé]|suporte|soporte|seguri|konto|accueil/;
      const parts = [p.sld, ...p.sld.split(/[-_]/), ...p.subdomains].filter((s) => s && s.length >= 6 && !foreign.test(s));
      for (const w of TRUST_WORDS) {
        for (const part of parts) {
          if (part.includes(w)) continue;
          for (const n of [w.length - 1, w.length, w.length + 1]) {
            for (let i = 0; i + n <= part.length; i++) {
              const piece = part.slice(i, i + n);
              if (levenshtein(piece, w) === 1 && !L.NOT_LOOKALIKES.has(piece)) return fail(22, `"${piece}" is "${w}" misspelled`);
            }
          }
        }
      }
      return pass('Spelled right');
    } },

  { id: 'U55', group: 'Wording', threat: 'scam', title: 'Not a fake "I am not a robot" page',
    run: ({ p }) => {
      // A page named after a CAPTCHA service on a site that is not that service: the fake check that tells people to
      // paste a command into Windows ("ClickFix"), or a gate in front of a phishing page.
      const seg = p.path.toLowerCase().split('/').filter(Boolean)[0] || '';
      const real = /(^|\.)(google\.com|recaptcha\.net|hcaptcha\.com|cloudflare\.com|challenges\.cloudflare\.com)$/.test(p.host);
      const fake = /^(h?captcha|recaptcha|re-captcha|verify-?human|human-?verif\w*|cf-?(verify|challenge)|cloudflare-?verif\w*|im-?not-?a-?robot|not-?a-?robot)\b/;
      // Or the whole site is named for it ("verify-human-captcha.com").
      // Not the plain name alone: captcha.net is the project that coined the word.
      const named = !plainName(p) && /(^|-)(h?captcha|recaptcha)(-|$)|verify-?human|human-?verif|im-?not-?a-?robot/.test(p.sld);
      return !real && (fake.test(seg) || named)
        ? fail(26, named ? `The site is named "${p.sld}", but is not a CAPTCHA service` : `The page is called "${seg.slice(0, 30)}" on a site that is not a CAPTCHA service`)
        : pass('No fake robot check');
    } },

  { id: 'U53', group: 'Address', threat: 'scam', title: 'Host name is a real website name',
    run: ({ p }) => {
      if (p.isIp) return skip('Not applicable');
      // An underscore is not allowed in a website's host name. Labels like "_dc-mx" belong to mail and service
      // records; a page served from one is using a record that was never meant to be visited.
      const bad = p.subdomains.find((l) => l.includes('_'));
      return bad ? fail(28, `"${bad}" is a service record's name, not a website's`) : pass('Ordinary host name');
    } },

  { id: 'K01', group: 'Known threats', threat: 'scam', title: 'Not a known scam',
    run: ({ knowledge, p }) => matchCheck(knowledge, 'scam', 'scam', p) },
  { id: 'K02', group: 'Known threats', threat: 'malware', title: 'Not a known malware site',
    run: ({ knowledge, p }) => matchCheck(knowledge, 'malware', 'malware', p) },
  { id: 'K03', group: 'Known threats', threat: 'virus', title: 'Not a known virus distributor',
    run: ({ knowledge, p }) => matchCheck(knowledge, 'virus', 'virus', p) },
  { id: 'K04', group: 'Known threats', threat: 'scam', title: 'Not reported by the Sentinel community',
    run: ({ knowledge }) => {
      if (!knowledge.reports) return knowledge.community ? pass('No reports') : skip('There are no shared reports to look in');
      const counts = knowledge.reportCounts || { scam: knowledge.reports, malware: 0 };
      const points = n => n >= 3 ? 100 : 16 * n;
      const detail = `${counts.scam} scam and ${counts.malware} malware report(s) from Sentinel accounts`;
      return (counts.scam >= 3 || counts.malware >= 3 ? fail : warn)(points(counts.scam), detail, { malware: points(counts.malware) });
    } },
  { id: 'K05', group: 'Known threats', threat: 'scam', title: 'Checked against every threat source',
    // Not ticked while lists are missing: this is the one check that claims all of them.
    run: ({ knowledge: { feeds, sources } }) => (feeds && feeds.ready < feeds.total ? skip(`${feeds.total - feeds.ready} threat lists have not loaded yet`) : pass(`${sources.length} sources: ${sources.join(', ')}`)) }
];

function matchCheck(knowledge, threat, noun, p) {
  const confirmed = knowledge.matches.filter((m) => m.threat === threat && m.strength === 'confirmed' && m.source !== 'community');
  if (confirmed.length) {
    const wording = {
      hosts_phishing_page: 'hosting a listed phishing page',
      hosts_malware: 'hosting a listed malware download',
      compromised_host: 'hosting several listed malicious files'
    };
    const what = wording[confirmed[0].category] || `listed as ${confirmed[0].category.replace(/_/g, ' ')}`;
    return fail(100, `${what[0].toUpperCase()}${what.slice(1)} by ${[...new Set(confirmed.map((m) => m.sourceName))].join(', ')}`);
  }
  // Other pages on this host are listed, this address is not. Worth weight, and the
  // engine turns it into evidence when the address also fails checks of its own.
  const inferred = knowledge.matches.filter((m) => m.threat === threat && m.strength === 'inferred');
  if (inferred.length) {
    const n = Math.max(...inferred.map((m) => m.listed || 1));
    const who = [...new Set(inferred.map((m) => m.sourceName))].join(', ');
    // The listed page is elsewhere: a site's front page, or a platform where each person's page is their own
    // (linktr.ee), is not that page. A note, not a warning.
    const host = p ? p.host.replace(/^www\./, '') : '';
    if (p && ((p.path === '/' || !p.path) && !p.query || L.PATH_HOSTING.includes(host) || (knowledge.userContent && !p.hosting))) {
      return warn(12, `${n >= 3 ? `${n} other addresses` : 'Another page'} on this site ${n >= 3 ? 'are' : 'is'} listed by ${who}; this is not one of them`);
    }
    // "Likely", not "confirmed": nobody has listed this address, but the odds are poor.
    return fail(55, n >= 3
      ? `${n} other addresses on this site are listed by ${who}; this one is not`
      : `Another page on this site is listed by ${who}; this address is not`);
  }
  const likely = knowledge.matches.filter((m) => m.threat === threat && m.strength === 'likely');
  if (likely.length) return fail(45, `Several known ${noun} links are hosted here`);
  // An empty list has no record of anything.
  return knowledge.covers && !knowledge.covers[threat] ? skip(`No list of ${{ scam: 'scams', malware: 'malware', virus: 'viruses' }[threat]} has loaded yet`) : pass(`No ${noun} record`);
}

/* ======================================================================
   Comparison checks - stage 3
   ====================================================================== */

const COMPARE_CHECKS = [
  { id: 'C01', group: 'Compared to known scams', threat: 'scam', title: 'Name is not a variant of a known scam domain',
    run: ({ compare, brand, p, knowledge }) => {
      if (brand.owner) return pass(`Official ${brand.owner.domains[0]}`);
      // A service Sentinel knows by name, where people's content lives in the path (web.archive.org,
      // docs.google.com): the domain is the service's own, whatever scam borrowed the same word.
      if (knowledge && knowledge.userContent && !p.hosting) return pass('A known service; its pages are judged one by one');
      if (plainName(p) && !brand.inDomain && !brand.lookalike && compare.skeletonMatches.every((m) => m.generic)) return pass('A plain name; the look-alikes borrowed a common word');
      if (compare.skeletonMatches.length && compare.skeletonMatches.every((m) => copiedFrom(p, m.host))) return pass(`Scam sites copied this name (${compare.skeletonMatches[0].host}), not the other way round`);
      const m = compare.skeletonMatches[0];
      return m ? fail(34, `Nearly the same name as known ${String(m.category || m.threat).replace(/_/g, ' ')} site ${m.host}`) : pass('No near-duplicate');
    } },
  { id: 'C02', group: 'Compared to known scams', threat: 'scam', title: 'Name does not follow a known scam naming pattern',
    run: ({ compare, brand, p }) => {
      if (brand.owner) return pass(`Official ${brand.owner.domains[0]}`);
      const m = compare.tokenMatches.find((t) => !copiedFrom(p, t.host));
      if (m && plainName(p) && !brand.inDomain && !brand.lookalike) return warn(6, `Shares "${m.shared.join('" + "')}" with known scam ${m.host}, but is one plain name`);
      return m ? warn(Math.min(24, 10 + 6 * m.shared.length), `Shares "${m.shared.join('" + "')}" with known scam ${m.host}`) : pass('No shared pattern');
    } },
  { id: 'C03', group: 'Compared to known scams', threat: 'scam', title: 'Page content does not match a known scam kit',
    research: true,
    run: (ctx) => kitCheck(ctx, 'scam') },
  { id: 'C04', group: 'Compared to known scams', threat: 'malware', title: 'Page content does not match a known malware lure',
    research: true,
    run: (ctx) => kitCheck(ctx, 'malware') },
  { id: 'C05', group: 'Compared to known scams', threat: 'scam', title: 'Page is not a copy of a confirmed scam page',
    research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      if (!page(ctx)) return skip('No page content to compare');
      const m = ctx.contentCompare.similarPages[0];
      return m ? fail(45, `${m.similarity}% similar to confirmed ${m.threat} page on ${m.host}`) : pass('No copied scam page');
    } }
];

function kitCheck(ctx, threat) {
  const r = needsResearch(ctx); if (r) return r;
  if (!page(ctx)) return skip('No page content to compare');
  const kit = ctx.contentCompare.kits.find((k) => k.threat === threat);
  if (!kit) return pass('No known kit phrases');
  return kit.strength === 'strong'
    ? fail(55, `Matches "${kit.label}" (${kit.hits.length} signature phrases)`)
    : warn(28, `Partly matches "${kit.label}"`);
}

/* ======================================================================
   Research checks - infrastructure (Pro, Max and Ultimate)
   ====================================================================== */

const DAY = 24 * 60 * 60 * 1000;

const INFRA_CHECKS = [
  { id: 'R01', group: 'Registration', threat: 'scam', title: 'Domain is not brand new', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const reg = ctx.research.registration;
      if (!reg.available || !reg.registered || !reg.createdAt) return skip('Registration date unavailable');
      const days = Math.floor((Date.now() - reg.createdAt) / DAY);
      if (days < 14) return fail(30, `Registered ${days} day(s) ago`, { malware: 10 });
      if (days < 60) return fail(22, `Registered ${days} days ago`, { malware: 6 });
      if (days < 180) return warn(10, `Registered ${Math.round(days / 30)} months ago`);
      if (days >= 5 * 365) return pass(`Registered ${Math.floor(days / 365)} years ago`, -16);
      if (days >= 2 * 365) return pass(`Registered ${Math.floor(days / 365)} years ago`, -8);
      return pass(`Registered ${Math.floor(days / 30)} months ago`);
    } },

  { id: 'R02', group: 'Registration', threat: 'scam', title: 'Not registered for the minimum possible time', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const reg = ctx.research.registration;
      if (!reg.createdAt || !reg.expiresAt) return skip('Registration term unavailable');
      const term = reg.expiresAt - reg.createdAt;
      const young = Date.now() - reg.createdAt < 365 * DAY;
      return young && term <= 380 * DAY ? warn(6, 'One-year registration on a young domain') : pass('Normal registration term');
    } },

  { id: 'R03', group: 'Registration', threat: 'scam', title: 'Registrar has not suspended the domain', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const reg = ctx.research.registration;
      const status = (reg.status || []).join(' ').toLowerCase();
      if (/hold|pending delete|redemption/.test(status)) return fail(26, `Registry status: ${status}`);
      return reg.available && reg.registered ? pass('No suspension') : skip('The registry gave no record');
    } },

  { id: 'R04', group: 'Registration', threat: 'scam', title: 'Domain is actually registered', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const reg = ctx.research.registration;
      // Some registries (.edu among them) answer "not found" for domains they do hold. A domain that resolves to a
      // server is owned by someone, whatever its registry says.
      if (reg.available && reg.registered === false && ctx.research.dns && ctx.research.dns.resolves) return pass('Resolves to a server (its registry did not answer for it)');
      return reg.available && reg.registered === false ? fail(20, 'Nobody owns this domain: the link is fake or already taken down') : reg.available ? pass('Registered') : skip('The registry did not answer');
    } },

  { id: 'R05', group: 'Network', threat: 'scam', title: 'Domain resolves to a server', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      if (ctx.research.dns.unavailable) return skip('DNS did not answer in time');
      return ctx.research.dns.resolves ? pass(`Resolves to ${ctx.research.dns.addresses[0]}`) : warn(10, 'Does not resolve: possibly taken down after abuse reports');
    } },

  { id: 'R06', group: 'Network', threat: 'malware', title: 'Does not point at a private network address', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const { dns } = ctx.research;
      if (dns.privateAddress) return fail(30, 'Public domain resolving to a private/internal address');
      if (dns.unavailable) return skip('DNS did not answer in time');
      return (dns.addresses || []).length ? pass('Public address') : skip('No address to look at');
    } },

  { id: 'R07', group: 'Network', threat: 'scam', title: 'Brand-style domain can receive email', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const brandish = ctx.brand.inDomain || ctx.brand.lookalike;
      if (!brandish) return skip('Only checked for brand-style domains');
      if (ctx.research.dns.unavailable) return skip('DNS did not answer in time');
      return ctx.research.dns.mx ? pass('Has mail servers') : warn(6, 'No mail servers: a real company domain would have them');
    } },

  { id: 'R08', group: 'Certificate', threat: 'scam', title: 'Valid, trusted HTTPS certificate', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const http = ctx.research.http;
      if (ctx.p.scheme !== 'https') return skip('Not an HTTPS link');
      if (!http.ok) return skip('Site did not respond');
      const tls = http.tls;
      if (!tls || !tls.present) return skip('No certificate information');
      if (tls.selfSigned) return fail(20, 'Self-signed certificate');
      if (tls.validTo && tls.validTo < Date.now()) return fail(18, 'Certificate has expired');
      if (tls.coversHost === false) return fail(18, 'Certificate belongs to a different site');
      if (tls.authorized === false) return warn(12, `Certificate not trusted (${tls.error || 'unknown'})`);
      return pass(`Issued by ${tls.issuer || 'a trusted authority'}`);
    } },

  { id: 'R09', group: 'Certificate', threat: 'scam', title: 'Certificate is not freshly minted', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const tls = ctx.research.http.tls;
      if (!tls || !tls.validFrom) return skip('No certificate date');
      const days = (Date.now() - tls.validFrom) / DAY;
      return days < 5 ? warn(8, `Certificate issued ${Math.max(0, Math.round(days))} day(s) ago`) : pass(`Certificate ${Math.round(days)} days old`);
    } },

  { id: 'R10', group: 'Redirects', threat: 'scam', title: 'No chain of redirects across different sites', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const chain = ctx.research.http.chain || [];
      const domains = [...new Set(chain.map((c) => (analyze(c.url) || {}).registrable).filter(Boolean))];
      if (domains.length >= 3) return fail(14, `Bounces through ${domains.join(' → ')}`);
      if (domains.length === 2) return warn(8, `Redirects to ${domains[1]}`);
      if (chain.length > 1) return pass('Redirects within the same site');
      return ctx.research.http.ok ? pass('No redirects') : skip('The page was not opened');
    } },

  { id: 'R11', group: 'Redirects', threat: 'scam', title: 'Redirect chain contains no known threats', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const fk = ctx.finalKnowledge;
      if (!fk) return ctx.research.http.ok ? pass('Lands on the same site') : skip('The page was not opened');
      const matches = fk.matches.filter((x) => x.strength === 'confirmed');
      if (!matches.length) return pass('Redirect destinations have no threat record');
      const threats = new Set(matches.map(m => m.threat));
      const extra = Object.fromEntries([...threats].filter(t => t !== 'scam').map(t => [t, 90]));
      return fail(threats.has('scam') ? 90 : 0, `Redirect chain includes a known ${[...threats].join(' / ')} address`, extra);
    } },

  { id: 'R12', group: 'Network', threat: 'scam', title: 'Site responds normally', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const http = ctx.research.http;
      if (http.blocked) return fail(14, 'Link resolves to a blocked internal destination', { malware: 10 });
      if (!http.ok) return skip(`Could not load the page (${http.error})`);
      return http.status >= 400 ? warn(4, `HTTP ${http.status}`) : pass(`HTTP ${http.status}`);
    } },

  { id: 'R13', group: 'Downloads', threat: 'virus', title: 'Page does not push a file download at you', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const http = ctx.research.http;
      if (!http.ok) return skip('Page not loaded');
      const disp = http.disposition.toLowerCase();
      const name = (/filename\*?=(?:utf-8'')?"?([^";]+)/i.exec(http.disposition) || [])[1] || '';
      const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
      if (L.EXECUTABLE_EXT.has(ext)) return fail(34, `Serves the program "${name}" straight away`, { malware: 12 });
      if (/application\/(x-msdownload|x-msdos-program|vnd\.microsoft\.portable-executable|java-archive|vnd\.android\.package-archive)/.test(http.contentType)) {
        return fail(34, `Serves executable content (${http.contentType})`, { malware: 12 });
      }
      if (disp.includes('attachment')) return warn(8, `Forces a download${name ? ` of "${name}"` : ''}`);
      return pass('No forced download');
    } }
];

/* ======================================================================
   Research checks - page content (Pro, Max and Ultimate)
   ====================================================================== */

const URGENCY = ['account has been suspended', 'account will be suspended', 'within 24 hours', 'within 48 hours', 'immediately', 'final notice', 'unusual activity', 'verify your identity', 'action required', 'your account will be closed', 'last warning', 'avoid suspension'];
const REWARD = ['you have won', 'you won', 'claim your prize', 'claim your reward', 'congratulations', 'selected winner', 'free iphone', 'double your', 'giveaway', 'airdrop is live'];
const SUPPORT_SCARE = ['your computer is infected', 'call microsoft', 'call apple support', 'do not shut down', 'do not close this page', 'toll-free', 'toll free', 'error #', 'windows defender alert', 'trojan spyware'];
const PAY_ODDLY = /pay(ment)?\s+(only\s+)?(with|using|via|by)\s+(bitcoin|btc|usdt|crypto|gift\s?cards?|itunes|steam\s?cards?|google play cards?|western union|moneygram)/;

function brandInTitle(ctx) {
  const pg = page(ctx);
  if (!pg || !pg.titleLower) return null;
  const words = new Set(pg.titleLower.split(/[^a-z0-9]+/));
  return L.PROTECTED_BRANDS.find((b) => (b.token.length >= 5 ? pg.titleLower.includes(b.token) : words.has(b.token))
    && !b.domains.some((d) => ctx.p.registrable === d || ctx.p.host.endsWith('.' + d))
    && !(L.LONGER_NAMES.has(ctx.p.registrable) && ctx.p.sld.includes(b.token))) || null;
}

const hasPassword = (pg) => pg.inputs.some((i) => i.type === 'password');
const SIGN_IN_CODE = /otp|one.?time|passcode|verif\w*.?code|2fa|mfa|sms.?code/;
const asksSecret = (pg) => hasPassword(pg) || pg.inputs.some((i) => i.autocomplete === 'one-time-code' || SIGN_IN_CODE.test(`${i.name} ${i.placeholder}`));

/**
 * A word-alike name ("overdrive" near "onedrive") whose page calls itself that brand, in its title, site name, first
 * heading or logo, and asks for a password or code. Either alone is ordinary; together it is the brand's sign-in
 * copied onto a lookalike word. Only where pages are fetched (the hosted service); the desktop never opens pages.
 */
function claimedWordLike(ctx) {
  const wl = !ctx.brand.lookalike && ctx.brand.wordLike;
  const pg = page(ctx);
  if (!wl || !pg || !asksSecret(pg)) return null;
  const t = wl.brand.token;
  return (pg.claims || []).some((c) => c.split(/[^a-z0-9]+/).includes(t) || (t.length >= 5 && c.replace(/[^a-z0-9]/g, '').includes(t))) ? wl.brand : null;
}

const CONTENT_CHECKS = [
  { id: 'P01', group: 'Page content', threat: 'scam', title: 'Page does not claim to be a brand it is not', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      if (!page(ctx)) return skip('No page content');
      const b = brandInTitle(ctx);
      if (b) return fail(hasPassword(page(ctx)) ? 40 : 22, `Page title presents itself as ${b.token} on ${ctx.p.registrable}`);
      const w = claimedWordLike(ctx);
      return w ? fail(40, `Page presents itself as ${w.token} on ${ctx.p.registrable}`) : pass('Title matches the site');
    } },

  { id: 'P02', group: 'Page content', threat: 'scam', title: 'Does not ask for a password on an unofficial site', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      if (!hasPassword(pg)) return pass('No password field');
      return ctx.brand.inDomain || ctx.brand.inSubdomain || ctx.brand.lookalike || brandInTitle(ctx) || claimedWordLike(ctx)
        ? fail(30, 'Asks for a password while impersonating a brand')
        : pass('Login form on its own site');
    } },

  { id: 'P03', group: 'Page content', threat: 'scam', title: 'Login details stay on this site', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const leaking = pg.forms.find((f) => f.external && f.inputs.some((i) => i.type === 'password'));
      if (leaking) return fail(26, `Password form sends to ${leaking.actionHost}`);
      return pg.forms.length ? pass('Forms submit to this site') : skip('No form on the page');
    } },

  { id: 'P04', group: 'Page content', threat: 'scam', title: 'Does not ship data to a Telegram bot or mail script', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      if (pg.htmlLower.includes('api.telegram.org/bot')) return fail(45, 'Sends form data to a Telegram bot: a phishing-kit hallmark');
      if (pg.forms.some((f) => /^mailto:/i.test(f.action))) return fail(20, 'Form emails your details to someone');
      return pass('No exfiltration endpoints');
    } },

  { id: 'P05', group: 'Page content', threat: 'scam', title: 'Card details are not requested on a suspicious page', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const card = pg.inputs.some((i) => /cc-?num|card.?num|cardnumber|cvv|cvc|cc-csc|security.?code/.test(`${i.name} ${i.autocomplete} ${i.placeholder}`));
      if (!card) return pass('No card fields');
      return ctx.brand.inDomain || ctx.brand.lookalike || brandInTitle(ctx) ? fail(28, 'Card form on a brand look-alike') : warn(6, 'Page collects card details');
    } },

  { id: 'P06', group: 'Page content', threat: 'scam', title: 'Never asks for a wallet recovery phrase', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const phraseText = /(recovery|seed|secret|mnemonic) phrase|private key|12[- ]word|24[- ]word/.test(pg.text);
      const wordInputs = pg.inputs.filter((i) => /word\s*\d+|phrase|mnemonic/.test(`${i.name} ${i.placeholder}`)).length;
      return phraseText && (wordInputs >= 1 || pg.inputs.some((i) => i.type === 'text' || i.type === 'password'))
        ? fail(55, 'Asks you to type a wallet recovery phrase: no legitimate site ever does')
        : pass('No seed-phrase request');
    } },

  { id: 'P07', group: 'Page content', threat: 'scam', title: 'No pressure or threat language', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const hits = URGENCY.filter((u) => pg.text.includes(u));
      if (hits.length >= 2) return fail(16, `"${hits.slice(0, 2).join('", "')}"`);
      if (hits.length === 1) return warn(6, `"${hits[0]}"`);
      return pass('No urgency language');
    } },

  { id: 'P08', group: 'Page content', threat: 'scam', title: 'No too-good-to-be-true prize wording', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const hits = REWARD.filter((u) => pg.text.includes(u));
      return hits.length >= 2 ? fail(18, `"${hits.slice(0, 2).join('", "')}"`) : hits.length ? warn(6, `"${hits[0]}"`) : pass('None found');
    } },

  { id: 'P09', group: 'Page content', threat: 'scam', title: 'Not a fake virus-warning / call-support page', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const hits = SUPPORT_SCARE.filter((u) => pg.text.includes(u));
      const phone = /\+?1?[\s.-]?\(?8(00|33|44|55|66|77|88)\)?[\s.-]?\d{3}[\s.-]?\d{4}/.test(pg.text);
      return hits.length >= 2 || (hits.length && phone) ? fail(34, `Scare wording${phone ? ' with a toll-free number' : ''}`) : pass('None found');
    } },

  { id: 'P10', group: 'Page content', threat: 'scam', title: 'No fake countdown timer', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      return /countdown|timer-(hours|minutes)|offer ends in|expires in \d/.test(pg.htmlLower) ? warn(8, 'Countdown timer pressures a decision') : pass('No timer');
    } },

  { id: 'P11', group: 'Page content', threat: 'scam', title: 'Does not block right-click or developer tools', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      return /keycode\s*===?\s*123|oncontextmenu\s*=\s*["']?return false|contextmenu[^;]{0,60}preventdefault|devtools-detect|disable-devtool/.test(pg.htmlLower)
        ? warn(10, 'Tries to stop visitors inspecting the page') : pass('Page can be inspected');
    } },

  { id: 'P12', group: 'Page behaviour', threat: 'malware', title: 'No hidden frames loading other sites', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const hidden = pg.iframes.filter((f) => f.hidden && /^https?:/i.test(f.src) && (analyze(f.src) || {}).registrable !== ctx.p.registrable);
      return hidden.length ? fail(28, `${hidden.length} invisible frame(s) loading ${(analyze(hidden[0].src) || {}).host}`) : pass('No hidden frames');
    } },

  { id: 'P13', group: 'Page behaviour', threat: 'malware', title: 'Scripts are not deliberately obfuscated', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const js = pg.inlineJs;
      let signals = 0;
      if (/eval\s*\(\s*(atob|unescape|decodeuricomponent|function\s*\(p,a,c,k,e)/i.test(js)) signals += 2;
      if ((js.match(/string\.fromcharcode/gi) || []).length > 5) signals += 1;
      if ((js.match(/\\x[0-9a-f]{2}/gi) || []).length > 200) signals += 1;
      if (/(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{600}/.test(js)) signals += 1;
      if (/_0x[0-9a-f]{4,}/.test(js)) signals += 1;
      if (signals >= 3) return fail(30, 'Heavily obfuscated inline scripts');
      if (signals >= 2) return warn(14, 'Obfuscated inline scripts');
      return (js || '').trim() ? pass('Readable scripts') : skip('No scripts written into the page');
    } },

  { id: 'P14', group: 'Page behaviour', threat: 'malware', title: 'No hidden cryptocurrency miner', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const hostHit = pg.scripts.find((s) => s.host && L.CRYPTOMINER_HOSTS.some((m) => s.host === m || s.host.endsWith('.' + m)));
      const inline = /coinhive|cryptonight|coinimp|webminepool|miner\.start\(|new\s+client\.anonymous/i.test(pg.inlineJs);
      return hostHit || inline ? fail(60, `Runs a cryptominer${hostHit ? ` from ${hostHit.host}` : ''}`) : pass('No miner');
    } },

  { id: 'P15', group: 'Downloads', threat: 'virus', title: 'Page does not auto-start a program download', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const ext = String.raw`\.(exe|scr|msi|apk|hta|js|vbs|bat|jar|iso|zip|rar)\b`;
      const refresh = new RegExp(`url=[^"']*${ext}`, 'i').test(pg.metaRefresh);
      const scripted = new RegExp(`(location(\\.href)?\\s*=|window\\.open\\()\\s*["'][^"']*${ext}`, 'i').test(pg.inlineJs);
      return refresh || scripted ? fail(36, 'Starts downloading a program without asking', { malware: 14 }) : pass('No automatic download');
    } },

  { id: 'P16', group: 'Downloads', threat: 'virus', title: 'Page does not link to program downloads', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const exe = pg.links.filter((h) => {
        const a = analyze(h.startsWith('http') ? h : `http://x.invalid/${h.replace(/^\/+/, '')}`);
        return a && L.EXECUTABLE_EXT.has(a.ext);
      });
      if (!exe.length) return pass('No program links');
      return ctx.p.registrable && (ctx.brand.official || ctx.knowledge.trusted) ? pass('Program downloads from an established site') : warn(12, `${exe.length} link(s) to program files`);
    } },

  { id: 'P17', group: 'Page behaviour', threat: 'malware', title: 'No "paste this command" instructions', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const clipboard = /navigator\.clipboard\.writetext|document\.execcommand\(\s*["']copy/i.test(pg.inlineJs);
      const instructions = /(win(dows)?\s*(key)?\s*\+\s*r|press\s+windows|run dialog|ctrl\s*\+\s*v|powershell|mshta|cmd\s*\/c)/.test(pg.text);
      if (clipboard && instructions) return fail(60, 'Copies a command to your clipboard and tells you to run it (ClickFix attack)');
      if (instructions && /verify|captcha|robot|human/.test(pg.text)) return fail(40, 'Fake verification asking you to run a command');
      return pass('No command instructions');
    } },

  { id: 'P18', group: 'Page behaviour', threat: 'malware', title: 'Does not trick you into allowing notifications', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const asks = /notification\.requestpermission|pushmanager\.subscribe/i.test(pg.inlineJs);
      const bait = /click allow|press allow|confirm (that )?you are not a robot/.test(pg.text);
      return asks && bait ? fail(26, 'Uses "click Allow" bait to enable spam notifications') : pass('No notification bait');
    } },

  { id: 'P19', group: 'Page behaviour', threat: 'malware', title: 'No HTML-smuggled file payloads', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const js = pg.inlineJs;
      const blob = /new\s+blob\s*\(/i.test(js) && /createobjecturl|mssaveoropenblob/i.test(js) && /\.download\s*=/.test(js);
      const payload = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{2000}/.test(js);
      return blob && payload ? fail(40, 'Builds a file inside the page and forces it to download') : pass('No smuggling pattern');
    } },

  { id: 'P20', group: 'Page content', threat: 'scam', title: 'Login page has real content around it', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      return hasPassword(pg) && pg.words < 80 && !ctx.brand.official ? warn(10, `Bare login form with only ${pg.words} words of content`) : pass('Normal amount of content');
    } },

  { id: 'P21', group: 'Page content', threat: 'scam', title: 'Does not hot-link a brand\'s logos from the real site', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg || ctx.brand.official) return skip('Not applicable');
      const b = L.PROTECTED_BRANDS.find((brand) => pg.resourceHosts.some((h) => brand.domains.some((d) => h === d || h.endsWith('.' + d))) && pg.titleLower.includes(brand.token));
      return b ? fail(26, `Loads ${b.token} images/icons directly from ${b.domains[0]}`) : pass('Uses its own assets');
    } },

  { id: 'P22', group: 'Page content', threat: 'scam', title: 'Login page is not hidden from search engines', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      return hasPassword(pg) && pg.robots.includes('noindex') && !ctx.brand.official ? warn(8, 'Login page asks search engines not to index it') : pass('Indexable or not a login page');
    } },

  { id: 'P23', group: 'Shopping', threat: 'scam', title: 'Store shows contact, refund and privacy information', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const shop = /add to cart|add to bag|checkout|buy now/.test(pg.text);
      if (!shop) return skip('Not a shop page');
      const policy = pg.links.some((h) => /privacy|contact|terms|refund|return|shipping/i.test(h));
      return policy ? pass('Store policies linked') : warn(12, 'Shop with no contact, refund or privacy pages');
    } },

  { id: 'P24', group: 'Shopping', threat: 'scam', title: 'Discounts are believable', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const max = Math.max(0, ...[...pg.text.matchAll(/(\d{2})\s?% off/g)].map((m) => Number(m[1])));
      return max >= 75 ? warn(14, `Advertises ${max}% off`) : pass(max ? `Up to ${max}% off` : 'No extreme discounts');
    } },

  { id: 'P25', group: 'Shopping', threat: 'scam', title: 'Accepts normal, protected payment methods', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      return PAY_ODDLY.test(pg.text) ? fail(30, 'Demands payment by crypto, gift cards or wire transfer: none of which can be reversed') : pass('No unusual payment demands');
    } },

  { id: 'P26', group: 'Shopping', threat: 'scam', title: 'Contact is not limited to WhatsApp or Telegram', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const chat = pg.links.some((h) => /wa\.me|api\.whatsapp\.com|t\.me\//i.test(h));
      const other = /@[a-z0-9-]+\.[a-z]{2,}/.test(pg.text) || pg.links.some((h) => /^mailto:|^tel:/i.test(h));
      return chat && !other ? warn(8, 'The only contact option is a chat app') : pass('Ordinary contact options');
    } },

  { id: 'P27', group: 'Redirects', threat: 'scam', title: 'Scripts do not silently send you elsewhere', research: true,
    run: (ctx) => {
      const r = needsResearch(ctx); if (r) return r;
      const pg = page(ctx);
      if (!pg) return skip('No page content');
      const m = /(?:window\.|document\.)?location(?:\.href)?\s*=\s*["'](https?:\/\/[^"']+)/i.exec(pg.inlineJs) || /url=(https?:\/\/[^"';]+)/i.exec(pg.metaRefresh);
      const target = m && analyze(m[1]);
      return target && target.registrable !== ctx.p.registrable ? warn(10, `Script redirects to ${target.host}`) : pass('No off-site script redirects');
    } }
];

const ALL_CHECKS = [...KNOWLEDGE_CHECKS, ...URL_CHECKS, ...COMPARE_CHECKS, ...INFRA_CHECKS, ...CONTENT_CHECKS];

// What a check looks at beyond the site's name, when that is all it looks at. An address without that part gave it
// nothing to look at, so it is skipped, never passed ("Not a macro document" says nothing about a bare domain).
// tests/honestpass.test.js finds a check missing here.
const PARTS = {
  name: { has: (c) => !c.p.isIp, skip: 'The address is a number, with no name to read' },
  path: { has: (c) => c.p.path.length > 1, skip: 'The address has no page or folder in it' },
  file: { has: (c) => Boolean(c.p.ext), skip: 'The address does not name a file' },
  query: { has: (c) => c.p.query.length > 1, skip: 'The address carries no parameters' },
  after: { has: (c) => c.p.path.length > 1 || c.p.query.length > 1, skip: 'Nothing follows the site\'s name in the address' },
  sub: { has: (c) => c.p.subdomains.length > 0, skip: 'Nothing stands in front of the site\'s name' },
  label: { has: (c) => c.p.subdomains.length > 0 || Boolean(c.p.hosting), skip: 'Nothing stands in front of the site\'s name' },
  end: { has: (c) => c.p.url.includes('#'), skip: 'Nothing is tucked into the end of the address' },
  known: { has: (c) => c.compare.compared !== 0, skip: 'No known scam names to compare with' }
};
const READS = {
  U02: 'name', U05: 'name', U06: 'name', U07: 'name', U10: 'name', U11: 'name', U22: 'name', U24: 'name', U25: 'name', U26: 'name', U27: 'name',
  U28: 'name', U29: 'name', U31: 'name', U32: 'name', U33: 'name', U37: 'name', U54: 'name', U57: 'name', U23: 'label', U61: 'sub',
  U04: 'sub', U13: 'query', U14: 'file', U15: 'file', U16: 'file', U17: 'file', U19: 'query', U30: 'after', U34: 'path', U39: 'after',
  U40: 'path', U41: 'path', U42: 'label', U50: 'path', U51: 'path', U52: 'path', U53: 'sub', U58: 'path', U59: 'path', U60: 'query', U62: 'query', U63: 'after', U64: 'end',
  C01: 'known', C02: 'known'
};

/** Run every check against a scan context. Exceptions in one check never break the scan. */
function runChecklist(ctx) {
  const results = [];
  for (const check of ALL_CHECKS) {
    let out;
    try {
      out = check.run(ctx) || pass('');
    } catch (err) {
      // A broken rule must never break a scan in production - but it must be
      // loud everywhere else, or it silently stops protecting anyone.
      if (!config.isProd) throw new Error(`Checklist rule ${check.id} crashed: ${err.message}`);
      if (!reported.has(check.id)) { reported.add(check.id); console.error(`[checklist] ${check.id} crashed:`, err); }
      out = skip('Check could not run');
    }
    const part = out.status === 'pass' && !out.points && PARTS[READS[check.id]];
    if (part && !part.has(ctx)) out = skip(part.skip);
    results.push({ id: check.id, group: check.group, threat: check.threat, title: check.title, research: Boolean(check.research), ...out });
  }
  // A finding that is only a note while it stands alone (U22, otherReading): any other check with points against the
  // address, of any kind, and it keeps its full weight. U24's own note ("spelled like the brand, but an ordinary word")
  // is the same brand read the same way, not a second sign.
  for (const r of results.filter((x) => x.alone)) {
    const { alone } = r;
    delete r.alone;
    if (!results.some((x) => x !== r && x.points > 0 && !(x.id === 'U24' && x.status === 'warn'))) Object.assign(r, alone);
  }
  return results;
}

module.exports = { runChecklist, ALL_CHECKS };
