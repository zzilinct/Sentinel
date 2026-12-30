'use strict';
/**
 * Builds server/lib/scan/mailhosts.js: web hosts, which mostly run
 * their customers' mail too, domain registrars and help-desk services. They honestly write about
 * a mailbox or a domain of the reader's own, so email.js (E39) does not hold that against them in a mail list.
 *
 *   node scripts/mailhosts.js     (GitHub's machines only: it asks the name system about every domain)
 *
 * Sources, both public domain (CC0 1.0):
 *   IANA's list of accredited registrars, https://www.iana.org/assignments/registrar-ids: where each answers RDAP
 *   Wikidata, https://query.wikidata.org: the official sites of web hosting services, registrars, help desk and
 *   issue tracking software
 *
 * Each domain is checked. It stays only when nobody else can write in its name and it can send mail at all: it has a mail server and
 * a DMARC record that tells receivers to refuse or set aside forgeries. A domain where anybody can open a mailbox is left
 * out, by Sentinel's own list, by Wikidata's mailbox providers and by Thunderbird's list of mailbox domains
 * (https://github.com/thunderbird/autoconfig, MPL 2.0, used only to leave names out). So are shared platforms, by the rule that made wellknown.txt, and the sites
 * already on that list, which need no second entry.
 */
const fs = require('fs'), path = require('path'), dns = require('dns').promises;
const { analyze, popularSites } = require('../server/lib/scan/url');
const L = require('../server/lib/scan/lists');
const get = async (url) => { const r = await fetch(url, { headers: { 'User-Agent': 'mailhost-list/1.0', ...(/wikidata/.test(url) ? { Accept: 'text/csv' } : {}) } }); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.text(); };
const site = (u) => { const p = analyze(u); return p && !p.isIp && !p.hosting ? p.registrable : ''; };
const KINDS = { Q5892272: 'web hosting service', Q1210425: 'internet hosting service', Q1073015: 'domain name registrar', Q24963804: 'help desk software', Q1480561: 'issue tracking system' };

(async () => {
  const from = new Map(), add = (d, s) => d && from.set(d, new Set([...(from.get(d) || []), s]));
  for (const l of (await get('https://www.iana.org/assignments/registrar-ids/registrar-ids-1.csv')).split(/\r?\n/)) { const m = /,Accredited,(https?:\/\/\S+)/.exec(l); if (m) add(site(m[1]), 'iana'); }
  const sites = async (kinds) => (await get('https://query.wikidata.org/sparql?query=' + encodeURIComponent(`SELECT DISTINCT ?w WHERE { VALUES ?c { ${kinds.map((q) => 'wd:' + q).join(' ')} } ?i (wdt:P31|wdt:P452|wdt:P1056) ?c ; wdt:P856 ?w . FILTER NOT EXISTS { ?i wdt:P576 ?gone } }`)))
    .split(/\r?\n/).slice(1).filter((l) => /^"?https?:/.test(l)).map((l) => site(l.replace(/"/g, '').trim())).filter(Boolean);
  for (const d of await sites(Object.keys(KINDS))) add(d, 'wikidata');
  const files = JSON.parse(await get('https://api.github.com/repos/thunderbird/autoconfig/contents/ispdb')), anyone = new Set([...L.FREE_MAIL_PROVIDERS, ...await sites(['Q1273203', 'Q126738381'])]); // mailbox provider, webmail service
  for (const f of files) if (/\.xml$/.test(f.name)) { for (const m of (await get(f.download_url)).matchAll(/<domain[^>]*>\s*([^<\s]+)\s*</g)) anyone.add(m[1].toLowerCase()); }
  const suffixes = new Set((await get('https://publicsuffix.org/list/public_suffix_list.dat')).split(/\r?\n/).map((l) => l.trim().replace(/^[*!]\./, '')).filter((l) => l && !l.startsWith('//')));
  const count = { found: from.size, known: 0, anyone: 0, platform: 0, 'no mail server': 0, 'can be forged': 0 }, kept = [];
  const list = [...from.keys()].sort();
  await Promise.all(Array.from({ length: 20 }, async () => {
    while (list.length) {
      const d = list.pop();
      if (popularSites().has(d)) { count.known++; continue; }
      if (anyone.has(d)) { count.anyone++; continue; }
      if (suffixes.has(d) || [...suffixes].some((s) => s.endsWith('.' + d))) { count.platform++; continue; }
      const mx = await dns.resolveMx(d).catch(() => []);
      if (!mx.some((x) => x.exchange)) { count['no mail server']++; continue; }
      const policy = (await dns.resolveTxt('_dmarc.' + d).catch(() => [])).map((t) => t.join('')).find((t) => /^v=DMARC1/i.test(t)) || '';
      if (!/;\s*p\s*=\s*(?:quarantine|reject)/i.test(policy)) { count['can be forged']++; continue; }
      kept.push(d);
    }
  }));
  kept.sort();
  const lines = []; for (const d of kept) { if (!lines.length || (lines.at(-1) + ' ' + d).length > 112) lines.push(d); else lines[lines.length - 1] += ' ' + d; }
  const day = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(__dirname, '..', 'server', 'lib', 'scan', 'mailhosts.js'), `'use strict';
/**
 * Web hosts, domain registrars and help-desk services, which honestly write about somebody's mailbox or domain.
 * Made by scripts/mailhosts.js on ${day}; do not edit by hand. Sources: IANA's accredited registrars and
 * Wikidata, both CC0 1.0. Every one has a mail server and refuses mail forged in its name. Left out are those that
 * give a mailbox to anybody who asks, as far as Wikidata and Thunderbird's list of mailbox domains know.
 * ${from.size} found, ${kept.length} kept.
 */
module.exports = new Set(\`
${lines.join('\n')}
\`.trim().split(/\\s+/));
`);
  console.log(count, 'kept', kept.length);
})().catch((e) => { console.error(e.stack); process.exit(1); });
