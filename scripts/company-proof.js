'use strict';
/**
 * Proof for server/lib/scan/companies.js, the names an email's sender may claim. A missing or wrong domain there makes a
 * company's own mail look forged, so each domain needs one of:
 *   page     the site on it says one of the names in its title
 *   list     a public list gives it to the same company: Wikidata's official website, 2fa.directory's services, Apple's
 *            list of sites that share one login, DuckDuckGo's list of who owns which domain
 *   mail     its own mail records (SPF, DMARC) send reports to, or trust, a domain proven above: how a domain used for
 *            nothing but mail shows whose it is
 *   proof    brand-proof.js ties it to a domain proven above (redirect, link, certificate, name servers, registrant)
 * It also prints the domains those lists give a company that companies.js does not have, to be looked at by a person.
 *
 *   node scripts/company-proof.js
 *
 * Opens sites, so it runs on GitHub's machines only. Exits 1 when a domain has no proof.
 */
const { COMPANIES, wordsOf } = require('../server/lib/scan/companies');
const fs = require('fs');
const dns = require('dns').promises;
const { finalHost, cert, prove } = require('./brand-proof');
const { analyze } = require('../server/lib/scan/url');

const AGENT = { 'user-agent': 'Mozilla/5.0 (company proof check)' };
const json = async (url, how = {}) => { try { const r = await fetch(url, { ...how, headers: { ...AGENT, ...how.headers }, signal: AbortSignal.timeout(60000) }); return r.ok ? await r.json() : null; } catch { return null; } };
const site = (d) => (analyze(`https://${d}`) || {}).registrable || d;
const flat = (s) => wordsOf(s).join('');
const records = async (d) => (await Promise.all([d, `_dmarc.${d}`].map((h) => dns.resolveTxt(h).catch(() => [])))).flat(2).join(' ').toLowerCase();
const pool = async (items, n, work) => { const queue = [...items]; await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await work(queue.shift()); })); };

async function main() {
  const groups = [];   // [source, Set of domains one owner has]
  const apple = await json('https://raw.githubusercontent.com/apple/password-manager-resources/main/quirks/shared-credentials.json');
  for (const g of apple || []) groups.push(['Apple', new Set([...(g.shared || []), ...(g.from || []), ...(g.to || [])])]);
  const duck = await json('https://raw.githubusercontent.com/duckduckgo/tracker-radar/main/build-data/generated/entity_map.json');
  for (const e of Object.values(duck || {})) groups.push(['DuckDuckGo', new Set(e.properties || [])]);
  const named = new Map();   // domain: names a public list gives it
  const say = (d, source, name) => { if (d) named.set(d, [...(named.get(d) || []), [source, name]]); };
  const twofa = await json('https://api.2fa.directory/v4/all.json') || await json('https://2fa.directory/api/v3/all.json');
  for (const row of Array.isArray(twofa) ? twofa : []) for (const d of [row[1].domain, ...(row[1]['additional-domains'] || [])]) say(d, '2fa.directory', row[0]);
  // Wikidata: the official websites of everything called one of the names.
  const names = COMPANIES.flatMap((c) => c.names);
  for (let i = 0; i < names.length; i += 60) {
    const values = names.slice(i, i + 60).flatMap((n) => [`"${n}"@en`, `"${n}"@de`, `"${n}"@fr`]).join(' ');
    const query = `SELECT ?n ?w WHERE { VALUES ?n { ${values} } ?c rdfs:label|skos:altLabel ?n ; wdt:P856 ?w . }`;
    const res = await json('https://query.wikidata.org/sparql', { method: 'POST', body: new URLSearchParams({ query, format: 'json' }) });
    for (const b of (res && res.results.bindings) || []) { try { say(site(new URL(b.w.value).hostname.replace(/^www\./, '')), 'Wikidata', b.n.value); } catch { /* no address */ } }
  }
  console.log(`lists: ${groups.length} owners, ${named.size} named domains`);

  const lines = [];
  let missing = 0;
  await pool(COMPANIES, 24, async (c) => {
    const keys = c.names.map(flat).filter((k) => k.length > 1);
    const says = (text, loose = false) => { const t = flat(text); const w = wordsOf(text); return keys.some((k) => (k.length < 5 && !loose ? w.includes(k) : t.includes(k))); };
    // "Visa" on visa.com proves "Visa Card": the site's own name, when it is part of one of the names.
    const ownName = (d, text) => { const k = flat((analyze(`https://${d}`) || {}).sld || ''); return k.length > 1 && keys.some((n) => n.includes(k) || (n.length > 3 && k.includes(n))) && (k.length < 4 ? wordsOf(text).includes(k) : flat(text).includes(k)); };
    const proven = [];
    const left = [];
    const note = (d, how) => { proven.push(d); lines.push(`proven   ${d} (${c.names[0]}): ${how}`); };
    for (const d of c.domains) {
      const listed = (named.get(d) || []).find(([, n]) => says(n));
      if (listed) { note(d, `${listed[0]} "${listed[1]}"`); continue; }
      let page = await finalHost(`https://${d}/`);
      if (!page.host) page = await finalHost(`https://www.${d}/`);
      const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page.html) || [])[1] || '';
      const brand = (/property="og:site_name"[^>]*content="([^"]*)"/i.exec(page.html) || [])[1] || '';
      if (page.host && c.domains.some((x) => page.host === x || page.host.endsWith(`.${x}`)) && (says(`${title} ${brand}`) || ownName(d, `${title} ${brand}`))) { note(d, `page "${title.trim().slice(0, 60)}" on ${page.host}`); continue; }
      const own = await cert(d);
      if (own.org && (says(own.org) || ownName(d, own.org))) { note(d, `certificate "${own.org}"`); continue; }
      left.push([d, `${page.host || 'no answer'} "${title.trim().slice(0, 60)}" certificate "${own.org}"`]);
    }
    for (const [d, seen] of left) {
      const group = groups.find(([, g]) => g.has(d) && proven.some((p) => g.has(p)));
      let how = group && `${group[0]} gives it to the owner of ${proven.find((p) => group[1].has(p))}`;
      if (!how) { const text = await records(d); const by = proven.find((p) => new RegExp(`[@:=.]${p.replace(/\./g, '\\.')}(?![a-z0-9.-]*[a-z])`).test(text)); if (by) how = `its mail records name ${by}`; }
      if (!how && proven.length) how = await prove({ token: keys[0], domain: d, proven: [...proven] }).catch(() => null);
      if (how) note(d, how);
      else { missing++; lines.push(`UNPROVEN ${d} (${c.names[0]}): ${seen}`); }
    }
    const more = new Set(groups.filter(([, g]) => g.size < 80 && proven.some((p) => g.has(p))).flatMap(([, g]) => [...g]).filter((d) => !c.domains.some((x) => d === x || d.endsWith(`.${x}`))));
    if (more.size) lines.push(`MORE     ${c.names[0]}: ${[...more].slice(0, 40).join(' ')}`);
  });
  fs.writeFileSync('company-proof.txt', lines.sort().join('\n'));
  for (const l of lines) if (!l.startsWith('proven')) fs.writeSync(1, `${l}\n`);
  fs.writeSync(1, `${lines.filter((l) => l.startsWith('proven')).length} proven\n`);
  console.log(`${COMPANIES.length} companies, ${missing} domain(s) without proof`);
  if (missing) process.exitCode = 1;
}

if (require.main === module) main().then(() => process.exit()).catch((err) => { console.error(err); process.exit(1); });
