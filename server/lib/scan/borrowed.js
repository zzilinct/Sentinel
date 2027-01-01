'use strict';
/**
 * Is a brand's name in an address borrowed, or a longer name of its own? The address check (checklist.js, U22) and the
 * mail check of the sender's address (email.js, E02) ask the same question here. Apart from the checklist because the
 * Windows app carries its own copy of the mail rules without it.
 */
const L = require('./lists');
const { hostWords, isRealWords, ordinaryWords } = require('./url');

const fail = (points, detail) => ({ status: 'fail', points, detail, extra: undefined });
const warn = (points, detail) => ({ status: 'warn', points, detail, extra: undefined });
const pass = (detail, points = 0) => ({ status: 'pass', points, detail });

// Words that make an address look trustworthy, long enough that one letter off is never an ordinary word (U54).
const TRUST_WORDS = ['support', 'account', 'security', 'service', 'billing', 'customer', 'recovery', 'password', 'verification', 'helpdesk'];

const CREDENTIAL_WORDS = ['verify', 'verification', 'validate', 'secure', 'security', 'account', 'signin', 'login', 'logon', 'auth', 'update', 'unlock', 'suspended', 'recovery', 'recover', 'confirm', 'support', 'helpdesk', 'billing', 'invoice', 'password',
  'bank', 'banking', 'onlinebanking', 'online', 'webmail', 'mailbox', 'quota', 'owa', 'reactivate', 'deactivate', 'deactivation', 'expired', 'session', 'urgent', 'notice', 'required', 'action', 'immediately', 'attention',
  'payroll', 'salary', 'benefits', 'w2', 'enrollment', 'hr', 'docs', 'document', 'documents', 'fileshare', 'sharefile', 'portal', 'sso', 'adfs', 'authenticate', 'authentication'];
const MONEY_WORDS = ['free', 'gift', 'giftcard', 'giveaway', 'bonus', 'prize', 'winner', 'reward', 'claim', 'refund', 'cashback', 'lottery', 'survey', 'loyalty', 'win', 'robux', 'vbucks'];
const CRYPTO_WORDS = ['btc', 'eth', 'bitcoin', 'ethereum', 'crypto', 'giveaway', 'airdrop', 'presale', 'wallet', 'walletconnect', 'restore', 'seed', 'staking', 'doubler', 'elon', 'dapp', 'defi', 'sync', 'rectify', 'mint', 'nft', 'swap', 'bridge', 'kyc', 'ledger', 'trezor', 'metamask', 'phantom'];
const SHOP_WORDS = ['outlet', 'clearance', 'liquidation', 'closingdown', 'sale', 'off', 'discount', 'cheap', 'wholesale'];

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

/** U22's answer for one address: what brandInfo found in it (`brand`) and the address itself (`p`). */
function borrowedName({ brand, p }) {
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
}

module.exports = { TRUST_WORDS, CREDENTIAL_WORDS, MONEY_WORDS, CRYPTO_WORDS, SHOP_WORDS, MOVES_MONEY, initialsOnly, movesMoney, borrowedName };
