'use strict';
// Address-only rules shared by the full scanner and the browser extension.
// The extension can inspect private query strings and fragments before they
// are removed. Only the generic reason and rule ID leave this module.
const L = require('./lists');
const { analyze, brandInfo, isUserContent, isWellKnown, popularSites } = require('./url');
const fail = (points, detail) => ({ status: 'fail', points, detail });
const warn = (points, detail) => ({ status: 'warn', points, detail });
const pass = (detail) => ({ status: 'pass', points: 0, detail });

// Never follow a supplied destination. Decode at most two layers and inspect only
// explicit hand-off fields. Tolerate partly escaped links copied out of an email.
function decoded(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}
const HANDOFF = /^(?:url|u|redirect|redirect_uri|next|target|dest|destination|goto|continue|r|return_url)$/i;
function forwarded(p) {
  if (!p.query || !/[?&](?:url|u|redirect(?:_uri)?|next|target|dest(?:ination)?|goto|continue|r|return_url)=/i.test(p.query)) return [];
  const out = [];
  for (const [key, value] of new URL(p.url).searchParams) {
    if (!HANDOFF.test(key)) continue;
    const link = /^https?%3a/i.test(value) ? decoded(value) : value;
    const dest = /^https?:\/\//i.test(link) && analyze(link);
    if (dest && dest.registrable !== p.registrable) out.push(dest);
    if (out.length === 4) break;
  }
  return out;
}

// A branded route and a name claiming the same service are two different signals.
// A country suffix alone, a fan page, or another site's ordinary profile is insufficient.
const SERVICE_ROUTES = {
  roblox: /^\/(?:users\/\d{3,}\/profile|(?:games|groups|communities)\/\d{3,}(?:\/[^/]*)?|share\/links)(?:\/|$)/i,
  steam: /^\/(?:tradeoffer\/new|profiles\/\d{15,}|openid\/login)(?:\/|$)/i,
  steamcommunity: /^\/(?:tradeoffer\/new|profiles\/\d{15,}|openid\/login)(?:\/|$)/i,
  discord: /^\/(?:oauth2\/authorize|channels\/\d{15,}|invite\/[a-z0-9_-]{5,})(?:\/|$)/i,
  paypal: /^\/(?:signin\/challenge|myaccount\/(?:transfer|security)|webapps\/auth)(?:\/|$)/i,
  microsoft: /^\/(?:common|organizations|consumers)\/oauth2\/(?:v2\.0\/)?authorize(?:\/|$)/i
};
const RUNNABLE_NAME = /\.(exe|msi|scr|com|bat|cmd|ps1|vbs|vbe|wsf|js|jse|hta|lnk|pif|apk|jar)$/i;

// A page ABOUT a company (nerdwallet.com/reviews/banking/chase-bank, trustpilot.com/review/www.chase.com,
// reddit.com/r/Chase/...): reviews, news, forums and listings name brands in their paths because that is their
// subject. It says nothing about the page pretending to be the brand.
const aboutPage = (p) => /\/(reviews?|news|articles?|story|blog|wiki|compare|comparisons?|guides?|how-to|learn|course|docs|advisor|terms|questions|comments|biz|company|companies|cmp|plugins|apps|integrations|package|tagged|topics?|r|20\d\d)\//i.test(p.path)
  // An article's slug: four words or more joined by hyphens ("how-to-delete-your-paypal-account"). Not an address
  // spelled out with hyphens ("roblox-com-users-...-profile"), which is a costume.
  || p.path.split('/').some((s) => { const w = s.toLowerCase().split('-'); return !w.some((x) => /^(www|com|net|org)$/.test(x)) && w.filter((x) => /^[a-z]+$/.test(x)).length >= 4; });

// Who a link was made for, when all that follows its "#" is an email address: { hidden, domain } or null. The part
// after "#" never reaches the site's server; a sign-in copy reads it to fill in the victim's address. "hidden": the
// address is written in base64, which only keeps a person or a mail filter from seeing it.
const RECIPIENT = /^(?:(?:email|login|user|account)=)?[a-z0-9._%+-]{1,64}@([a-z0-9.-]{1,190}\.[a-z]{2,24})$/i;
function recipient(p) {
  const at = p.url.indexOf('#');
  if (at < 0 || p.url.length - at > 400) return null;
  const text = decoded(p.url.slice(at + 1)).replace(/^[/?!]+/, '');
  let m = RECIPIENT.exec(text);
  if (m) return { hidden: false, domain: m[1].toLowerCase() };
  if (!/^[a-z0-9+/_-]{8,}={0,2}$/i.test(text)) return null;
  try { m = RECIPIENT.exec(atob(text.replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; }
  return m ? { hidden: true, domain: m[1].toLowerCase() } : null;
}
const FILLED = 'The link ends in a recipient address, so the page is already filled in for one person';
const SIGN_IN = /(?:^|[./_-])(?:sign-?in|log-?in|verify|unlock|reauth|oauth|password|webmail|re-?activate)(?:[./_-]|$)/i;
// A folder nobody chose ("qyjb88m5"): letters and digits changing places twice or more. Not "chapter10" or "2024".
const randomFolder = (path) => path.split('/').some((s) => s.length >= 8 && /^[a-z0-9]+$/i.test(s) && (s.match(/[a-z](?=\d)|\d(?=[a-z])/gi) || []).length >= 2);

const LINK_CHECKS = [
  { id: 'U59', group: 'Impersonation', threat: 'scam', title: 'Account and invite links use the service’s own address',
    run: ({ p, brand }) => {
      if (brand.owner || !Object.hasOwn(SERVICE_ROUTES, p.sld)) return pass('No copied service address');
      const b = L.PROTECTED_BRANDS.find((entry) => entry.token === p.sld);
      if (!b) return pass('No copied service address');
      return SERVICE_ROUTES[b.token].test(decoded(p.path))
        ? fail(48, `Copies a ${b.token} link on a different site from ${b.domains[0]}`)
        : pass('No service-specific account or invite path');
    } },

  { id: 'U60', group: 'Impersonation', threat: 'scam', title: 'Account verification fields belong to the named company',
    run: ({ p, brand, knowledge }) => {
      if (!p.query || brand.owner || knowledge.wellKnown || aboutPage(p)) return pass('No unrelated account check');
      // Only a single field *name* claiming all three things counts. OAuth providers,
      // analytics tags, unrelated field values and recipients are never printed.
      for (const key of new URL(p.url).searchParams.keys()) {
        if (key.length > 100) continue;
        const words = key.toLowerCase().split(/[^a-z0-9]+/);
        if (!words.some((w) => /^(?:secure|verify|validate|recover|unlock|confirm|restore|suspended)$/.test(w))
          || !words.some((w) => /^(?:account|identity|signin|login|password|profile|billing|mailbox)$/.test(w))) continue;
        const b = L.PROTECTED_BRANDS.find((b) => b.token.length >= 4 && words.includes(b.token));
        if (b) return fail(40, `An account check names ${b.token} away from ${b.domains[0]}`);
      }
      return pass('No borrowed account verification field');
    } },

  { id: 'U61', group: 'Address', threat: 'scam', title: 'No numbered account portal on an insecure business site',
    run: ({ p, brand, knowledge }) => {
      if (brand.owner || knowledge.wellKnown || p.scheme !== 'http' || p.hosting || p.path !== '/'
        || p.subdomains.length !== 1 || !/^(?:member|partner|account|id|invite|admin)\d{2,8}$/.test(p.subdomains[0])) return pass('No numbered account portal');
      const name = p.sld.replace(/-/g, '');
      const words = name.match(/agency|business|partner|network|support|verification|security|manager|advertiser/g) || [];
      return new Set(words).size >= 2 && /agency|business|advertiser/.test(name)
        ? fail(30, 'An unencrypted link uses a numbered account on a site named like a business support service')
        : pass('No business support lure');
    } },

  { id: 'U62', group: 'Redirects', threat: 'scam', title: 'A forwarded sign-in leads to the company it names',
    run: ({ p }) => {
      for (const dest of forwarded(p)) {
        if (!/(?:^|[./_-])(?:login|logon|signin|sign-in|verify|password|unlock|recover|account)(?:[./_-]|$)/i.test(dest.host + dest.path)) continue;
        const brand = brandInfo(dest);
        const b = brand.lookalike || brand.inDomain || brand.inSubdomain;
        const tokens = dest.host.split(/[.-]/);
        if (!brand.owner && b && !b.initials && (brand.lookalike || (tokens.includes(b.token)
          && tokens.some((w) => /^(?:account|login|signin|secure|verify|password)$/.test(w))))) {
          return fail(30, `The forwarded account page resembles ${b.domains[0]} on a different site`);
        }
      }
      return pass('No forwarded sign-in imitation');
    } },

  { id: 'U63', group: 'Downloads', threat: 'virus', title: 'The download name makes the file type clear',
    run: ({ p }) => {
      const names = [p.file];
      if (p.query) for (const [key, value] of new URL(p.url).searchParams) {
        if (/^(?:filename|file_name|download|attachment|file)$/i.test(key)) names.push(value.split(/[\\/]/).pop());
      }
      for (const [index, name] of names.entries()) {
        if (!RUNNABLE_NAME.test(name)) continue;
        if (/[\u202a-\u202e\u2066-\u2069]/.test(name)) return fail(46, 'The program name contains hidden characters that change its reading order');
        // U15 already counts a double ending in the path.
        if (index && L.DOC_EXT.has(name.toLowerCase().split('.').at(-2))) return fail(44, 'The suggested filename hides a program behind a document or picture ending');
      }
      return pass('No disguised download name');
    } },

  { id: 'U64', group: 'Wording', threat: 'scam', title: 'A sign-in page does not carry a hidden recipient',
    run: ({ p, knowledge }) => {
      const none = pass('No recipient in the sign-in link');
      if (!p.url.includes('#') || aboutPage(p) || (knowledge.wellKnown && !knowledge.userContent)) return none;
      const to = recipient(p);
      // A school's or a company's own webmail opening its own member's mailbox.
      if (!to || to.domain === p.registrable || to.domain.endsWith(`.${p.registrable}`)) return none;
      const path = decoded(p.path);
      const shared = knowledge.userContent;
      const signIn = SIGN_IN.test(path) || (!shared && SIGN_IN.test(p.host));
      if (shared && signIn) return fail(40, 'A sign-in page on shared hosting has a recipient address tucked into the end of its link');
      // Newsletters put the reader's address in the links that end a subscription.
      const random = randomFolder(path) && !/unsub|opt-?out|preferences|subscri/i.test(path);
      // Any plain web page followed by a whole address: nothing on a page is named like that. Not one about people.
      if (!signIn && !random) return !shared && /\.html?$/i.test(path) && !/unsub|opt-?out|preferences|subscri|contact|about|team|staff/i.test(path) ? warn(28, FILLED) : none;
      if (to.hidden || (signIn && random)) return fail(40, `${signIn ? 'A sign-in page' : 'A page under a random name'} has ${to.hidden ? 'a disguised' : 'a'} recipient address tucked into the end of its link`);
      // A sign-in page that fills in the reader's address is also how some honest apps work: a note.
      return warn(28, FILLED);
    } }
];

// A local result can add a caution, never evidence or an automatic block.
// Keep a single strongest reason. No original address or personal values.
function linkSignal(address) {
  const p = analyze(address);
  if (!p) return null;
  const userContent = isUserContent(p.host);
  if (!userContent && L.DEFAULT_ALLOWLIST.some((h) => p.host === h || p.registrable === h)) return null;
  const knowledge = { userContent, wellKnown: isWellKnown(p, popularSites()) };
  const ctx = { p, knowledge, brand: brandInfo(p) };
  let best = null;
  for (const rule of LINK_CHECKS) {
    const result = rule.run(ctx);
    if (result.status === 'fail' && (!best || result.points > best.points)) {
      best = { id: rule.id, threat: rule.threat, points: result.points, text: result.detail };
    }
  }
  return best;
}

module.exports = { LINK_CHECKS, aboutPage, forwarded, linkSignal };
