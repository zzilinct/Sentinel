'use strict';
/**
 * Proof that a domain added to a brand in server/lib/scan/brands.js is really the brand's own. A wrong entry marks a
 * stranger's domain as the brand's, so its look-alike checks go quiet there. Each added domain needs one of:
 *   link      the brand's main site links to it
 *   tls       its certificate names the same organisation as the main site's, the main site's certificate covers it,
 *             or its own certificate also names a site under one of the brand's domains (a certificate authority checks
 *             control of every name on a certificate, so both are one owner's)
 *   dns       the brand's own name servers (under the main domain, the main domain's own set) answer for its zone
 *   logo      the certificate behind its sender logo (BIMI) was issued for this domain, to the brand's organisation
 * Two more are worth nothing alone: anyone can send his own domain on to the brand's site, or type the brand's name into
 * his own registration.
 *   redirect  https://<domain>/ ends on one of the brand's domains already listed before this change
 *   rdap      RDAP names the same registrant as the main site's, or the brand by name (asking the registrar when a thin
 *             registry such as .com only points to it)
 * Either counts only with a second sign, which a stranger cannot give himself:
 *   list      a public list of who owns what (Apple's password managers, DuckDuckGo's entity map) puts both with one owner
 *   registrar the same registrar as the main site's, one that takes companies only
 *   reports   the brand's own records agree to take the domain's mail reports (DMARC)
 * The public list together with one of the two after it is a proof too: none of the three is the stranger's to give.
 *
 *   node scripts/brand-proof.js --base <old brands.js>
 *
 * Opens sites and asks RDAP, so it runs on GitHub's machines only (.github/workflows/brand-proof.yml), never on a
 * developer's own computer. Exits 1 when any added domain has no proof.
 */
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const dns = require('dns').promises;
const crypto = require('crypto');

/** The domains each brand gains from `before` to `after`, with the ones it already had (the proven ones). */
function addedDomains(before, after) {
  const had = new Map();
  for (const b of before) had.set(b.token, new Set([...(had.get(b.token) || []), ...b.domains]));
  const out = [];
  for (const b of after) {
    // A brand that is new here: its first domain is its name, the rest are proven against it.
    const proven = had.get(b.token) || new Set(b.domains.slice(0, 1));
    for (const d of b.domains) if (!proven.has(d) && /\./.test(d)) out.push({ token: b.token, domain: d, proven: [...proven] });
  }
  return out;
}

const within = (host, domains) => domains.some((d) => host === d || host.endsWith(`.${d}`));
/** Does this page's HTML link to the domain (or a site under it)? */
const linksTo = (html, domain) => new RegExp(`https?://(?:[a-z0-9-]+\\.)*${domain.replace(/\./g, '\\.')}(?=[/"'?#:\\s<]|$)`, 'i').test(String(html));
/** An organisation's name as letters only ("Stripe, Inc." is "stripeinc"); privacy services are no name. */
const orgKey = (s) => {
  const k = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return !k || /redacted|privacy|proxy|withheld|notdisclosed|dataprotected|domainsbyproxy|contactprivacy|perfectprivacy|dnstination|identityprotect|whoisguard|masking|onbehalfof/.test(k) ? '' : k;
};
const sameOrg = (a, b, token) => Boolean(orgKey(a) && (orgKey(a) === orgKey(b) || orgKey(a).includes(token)));

async function finalHost(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'Mozilla/5.0 (brand proof check)' } });
    return { host: new URL(res.url).hostname, html: (res.headers.get('content-type') || '').includes('html') ? await res.text() : '' };
  } catch { return { host: null, html: '' }; }
}

function cert(host) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port: 443, servername: host, timeout: 15000 }, () => {
      const c = s.getPeerCertificate() || {};
      s.end();
      resolve({ org: (c.subject && c.subject.O) || '', names: String(c.subjectaltname || '').split(/,\s*/).map((n) => n.replace(/^DNS:/, '')).filter(Boolean) });
    });
    s.on('error', () => resolve({ org: '', names: [] }));
    s.on('timeout', () => { s.destroy(); resolve({ org: '', names: [] }); });
  });
}

/** The registrant's organisation in one RDAP answer, or '' when it has none (or only a privacy service). */
function rdapOrg(json) {
  const walk = (entities = []) => {
    for (const e of entities) {
      if ((e.roles || []).includes('registrant')) {
        const v = (e.vcardArray && e.vcardArray[1]) || [];
        const f = v.find((x) => x[0] === 'org') || v.find((x) => x[0] === 'fn');
        if (f && orgKey(f[3])) return String(f[3]);
      }
      const inner = walk(e.entities);
      if (inner) return inner;
    }
    return '';
  };
  return walk((json && json.entities) || []);
}

/** The registrar's own RDAP record for the domain, which a thin registry (.com, .net) only points to. */
const registrarLink = (json) => ((json && json.links) || []).find((l) => l.rel === 'related' && /\/domain\//i.test(String(l.href)) && (!l.type || /rdap/.test(l.type)));

/** Asked once each: the main sites' records are needed for every domain of theirs. */
const asked = new Map();
const rdap = (url) => asked.get(url) || asked.set(url, fetchJson(url)).get(url);
async function fetchJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/rdap+json' } });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** The registrant's organisation from the registry, or else from the registrar the registry points to, with where it looked. */
let bootstrap;
/** The registry's own RDAP address for a domain's ending, from IANA's list (rdap.org, a relay, does not answer GitHub). */
async function registryUrl(domain) {
  bootstrap = bootstrap || (await rdap('https://data.iana.org/rdap/dns.json')) || { services: [] };
  const end = domain.split('.').pop();
  const hit = bootstrap.services.find(([ends]) => ends.includes(end));
  return hit ? `${hit[1][0].replace(/\/$/, '')}/domain/${domain}` : `https://rdap.org/domain/${domain}`;
}

async function registrant(domain) {
  const reg = await rdap(await registryUrl(domain));
  const org = rdapOrg(reg);
  if (org) return { org, seen: 'registry' };
  const link = registrarLink(reg);
  if (!link) return { org: '', seen: reg ? 'registry, no registrar link' : 'no RDAP answer' };
  const at = await rdap(link.href);
  return { org: rdapOrg(at), seen: at ? `registrar ${new URL(link.href).hostname}` : `no answer from ${new URL(link.href).hostname}` };
}

/** Does a certificate's names cover this host (exactly, or by a one-level wildcard)? */
const covers = (names, host) => names.some((n) => n === host || (n.startsWith('*.') && host.endsWith(n.slice(1)) && !host.slice(0, -n.length + 1).includes('.')));
/** The first of the brand's domains that a certificate name sits on or under ("misc.google.com" is under google.com). */
const sharedName = (names, proven) => proven.find((p) => names.some((n) => { const h = n.replace(/^\*\./, ''); return h === p || h.endsWith(`.${p}`); }));

const nameServers = async (d) => { try { return (await dns.resolveNs(d)).map((s) => s.toLowerCase().replace(/\.$/, '')).sort(); } catch { return []; } };
/** The brand runs its own name servers (all under its main domain) and the domain is served by those very ones. */
const ownDns = (mine, theirs, main) => mine.length > 0 && theirs.length > 0 && theirs.every((s) => s.endsWith(`.${main}`)) && mine.every((s) => theirs.includes(s));
/** The name server really holds the domain's zone, not a delegation someone pointed at it. */
async function answersFor(server, domain) {
  try {
    const r = new dns.Resolver({ timeout: 5000, tries: 2 });
    r.setServers([(await dns.lookup(server, { family: 4 })).address]);
    return (await r.resolveSoa(domain)).nsname !== undefined;
  } catch { return false; }
}

/** Where on the brand's main site a name on a generic ending likely lived before: <ending>.<main>, <main>/<ending>. */
const movedFrom = (domain, main) => { const end = domain.split('.').pop(); return [`https://${end}.${main}/`, `https://${main}/${end}`]; };

/**
 * The organisation in a sender-logo certificate, or '' when the certificate was not issued for this domain: the record
 * that names the certificate is the domain holder's own, so a stranger can point it at anybody's.
 */
const logoOrg = (c, domain) => (covers(String((c && c.subjectAltName) || '').split(/,\s*/).map((n) => n.replace(/^DNS:/, '')), domain) ? (/^O=(.*)$/m.exec(c.subject) || ['', ''])[1] : '');
async function logo(domain) {
  try {
    const at = /a=(https:[^;\s]+)/i.exec((await dns.resolveTxt(`default._bimi.${domain}`)).map((t) => t.join('')).join(' '));
    if (!at) return '';
    const res = await fetch(at[1], { signal: AbortSignal.timeout(15000) });
    return logoOrg(new crypto.X509Certificate(await res.text()), domain);
  } catch { return ''; }
}

const PUBLIC_LISTS = ['https://raw.githubusercontent.com/apple/password-manager-resources/main/quirks/shared-credentials.json',
  'https://raw.githubusercontent.com/duckduckgo/tracker-radar/main/build-data/generated/entity_map.json'];
/** The groups of domains with one owner in Apple's list and DuckDuckGo's. */
const ownerGroups = (apple, duck) => [...(apple || []).map((g) => [...(g.shared || []), ...(g.from || []), ...(g.to || [])]), ...Object.values(duck || {}).map((e) => e.properties || [])];
/** The brand's domain that a list puts with this one. */
const listedWith = (groups, domain, proven) => groups.filter((g) => g.includes(domain)).map((g) => proven.find((p) => g.includes(p))).find(Boolean);
let lists;
const publicLists = () => (lists = lists || Promise.all(PUBLIC_LISTS.map((u) => rdap(u))).then(([a, b]) => { if (!a || !b) console.log('  a public owner list did not answer'); return ownerGroups(a, b); }));

// Registrars that take companies only, never a passer-by.
const COMPANIES_ONLY = /markmonitor|csc corporate|com laude|nom-iq|safenames|registrarsafe|registrarsec/i;
const sameRegistrar = (a, b) => COMPANIES_ONLY.test(a) && orgKey(a).slice(0, 10) === orgKey(b).slice(0, 10);
/** The registrar's name in one RDAP answer. */
const registrarName = (json) => {
  const e = ((json && json.entities) || []).find((x) => (x.roles || []).includes('registrar'));
  const fn = ((e && e.vcardArray && e.vcardArray[1]) || []).find((x) => x[0] === 'fn');
  return fn ? String(fn[3]) : '';
};
const registrar = async (domain) => registrarName(await rdap(await registryUrl(domain)));

/** The brand's domain that takes this one's mail reports, as its DMARC record says. */
const reportsTo = (record, proven) => proven.find((p) => new RegExp(`^v=dmarc1.*\\brua=[^;]*@(?:[a-z0-9-]+\\.)*${p.replace(/\./g, '\\.')}(?![a-z0-9.-])`, 'i').test(record));
const txt = async (host) => { try { return (await dns.resolveTxt(host)).map((t) => t.join('')).join(' '); } catch { return ''; } };
/** Only when the brand's own records name this very domain: some take everybody's reports. */
async function reports(domain, proven) {
  const to = reportsTo(await txt(`_dmarc.${domain}`), proven);
  const agreed = async (d) => /v=dmarc1/i.test(await txt(`${d}._report._dmarc.${to}`));
  return to && await agreed(domain) && !await agreed('no-such-name-x7.example') ? to : '';
}

/** What a public owner list says, or null. */
async function onList(domain, proven) {
  const on = listedWith(await publicLists(), domain, proven);
  return on ? `a public owner list puts it with ${on}` : null;
}
/** The same companies-only registrar, or the brand taking its mail reports, or null. */
async function quietSign(domain, proven) {
  const [a, b] = [await registrar(domain), await registrar(proven[0])];
  if (sameRegistrar(a, b)) return `the same companies-only registrar as ${proven[0]} (${a})`;
  const to = await reports(domain, proven);
  return to ? `${to} agrees to take its mail reports` : null;
}
/** A second sign for a redirect or a registrant, or null. */
const secondSign = async (domain, proven) => await onList(domain, proven) || quietSign(domain, proven);
/** A proof anyone could stage counts only together with a second sign. */
const verdict = (staged, second) => (staged && second ? `${staged}, and ${second}` : null);

/** The proof found for one added domain, or null. */
async function prove({ token, domain, proven }) {
  const main = proven[0];
  const to = await finalHost(`https://${domain}/`);
  let staged = to.host && within(to.host, proven) ? `redirect to ${to.host}` : null;
  const home = await finalHost(`https://${main}/`);
  if (linksTo(home.html, domain)) return `linked from ${main}`;
  // The brand's own address for it sends people there (press.stripe.com, the old Stripe Press, ends on stripe.press),
  // or is a page of the brand's that links to it.
  for (const from of movedFrom(domain, main)) {
    const moved = await finalHost(from);
    if (moved.host && within(moved.host, [domain])) return `${from} sends people there`;
    if (moved.host && within(moved.host, proven) && linksTo(moved.html, domain)) return `linked from ${from}`;
  }
  let mine = await cert(domain);
  if (!mine.names.length) mine = await cert(`www.${domain}`);
  const theirs = await cert(main);
  if (sameOrg(mine.org, theirs.org, token)) return `certificate organisation "${mine.org}"`;
  if (covers(theirs.names, domain)) return `named in ${main}'s certificate`;
  const shared = sharedName(mine.names, proven);
  if (shared) return `its certificate also names a site on ${shared}`;
  const [ns, nsMain] = [await nameServers(domain), await nameServers(main)];
  if (ownDns(ns, nsMain, main) && await answersFor(ns[0], domain)) return `served by ${main}'s own name servers (${ns[0]})`;
  const [l, lMain] = [await logo(domain), await logo(main)];
  if (sameOrg(l, lMain, token)) return `sender-logo certificate "${l}"`;
  const [r, rMain] = [await registrant(domain), await registrant(main)];
  if (!staged && sameOrg(r.org, rMain.org, token)) staged = `RDAP registrant "${r.org}"`;
  const proof = verdict(staged, staged && await secondSign(domain, proven))
    || verdict(await onList(domain, proven), await quietSign(domain, proven));
  if (proof) return proof;
  if (staged) console.log(`  ${domain}: ${staged}, but no second sign`);
  // What was seen, so a failing run says where each proof fell short.
  console.log(`  ${domain}: ends on ${to.host || 'no answer'}; certificate "${mine.org}" for ${mine.names.length} name(s) ${mine.names.slice(0, 6).join(' ')}; ${main} certificate "${theirs.org}"; name servers ${ns.join(' ') || 'none'} vs ${nsMain.join(' ') || 'none'}; registrant "${r.org}" (${r.seen}), ${main} registrant "${rMain.org}" (${rMain.seen})`);
  return null;
}

async function main() {
  const i = process.argv.indexOf('--base');
  if (i < 0) throw new Error('usage: node scripts/brand-proof.js --base <old brands.js>');
  const before = require(path.resolve(process.argv[i + 1])).BRANDS;
  const after = require('../server/lib/scan/brands').BRANDS;
  const added = addedDomains(before, after);
  const lines = [];
  let missing = 0;
  // A dozen at a time: a few hundred one after another outlast the job.
  const proofs = [];
  for (let n = 0; n < added.length; n += 12) proofs.push(...await Promise.all(added.slice(n, n + 12).map(prove)));
  // A site or registry that did not answer gets a second chance, alone.
  asked.clear();
  for (const [n, a] of added.entries()) {
    const proof = proofs[n] || await prove(a);
    if (!proof) missing++;
    lines.push(`${proof ? 'proven  ' : 'UNPROVEN'} ${a.domain} (${a.token}): ${proof || 'no link, certificate or name server ties it to the brand, nor two of the weaker signs together'}`);
  }
  const text = `${added.length} domain(s) added to brands.js\n${lines.join('\n')}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\`\`\`\n`);
  if (missing) process.exit(1);
}

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });
module.exports = { addedDomains, linksTo, orgKey, sameOrg, covers, sharedName, ownDns, movedFrom, rdapOrg, registrarLink, logoOrg, ownerGroups, listedWith, sameRegistrar, registrarName, reportsTo, verdict };
