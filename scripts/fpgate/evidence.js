'use strict';
/**
 * Which facts other than its name tell an honest site from a phishing one, when the name alone made Sentinel warn?
 *
 *   node scripts/fpgate/evidence.js --crux crux.csv --tranco tranco.csv --out facts.json
 *
 * Runs on GitHub's machines only (.github/workflows/fp-evidence.yml): it opens the flagged sites. A site is saved as a
 * hash and its facts, never by name, so the file is safe to read and cannot be used to write name rules.
 *
 *   phish   addresses reported in the last DAYS days (PhishTank, CERT Polska) or in OpenPhish's feed today, one per
 *           domain, on a domain of their own, flagged with no list loaded: as if nobody had reported them yet
 *   wide    (--wide, alone) every phishing domain those lists and Phishing.Database hold, whatever its date: popularity for
 *           all, registration age for a sample. Nothing is opened. Age is as of today, so it flatters the old ones
 *   first   what is flagged in the first honest sample, which people have read: choose thresholds on this one
 *   fresh   what is flagged in the second one, which nobody has: confirm on this one
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

Object.assign(process.env, { DB_PATH: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-evidence-')), 'sentinel.db'),
  FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0', RESEARCH_LITE: '1', NODE_ENV: 'development' });
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const DAYS = 45;
const DAY = 86400000;
const MOST = Number(arg('--most', '1500'));
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

require('../../server/seed').run({ quiet: true });
const { db } = require('../../server/lib/db');
const feeds = require('../../server/lib/scan/feeds');
const engine = require('../../server/lib/scan/engine');
const { research } = require('../../server/lib/scan/research');
const { analyze, brandInfo, popularSites } = require('../../server/lib/scan/url');
const { loadSecond } = require('./sample');

const forget = db.prepare('DELETE FROM research_cache WHERE host = ?');
const ALL = { threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'compact' };
const scan = (url, more) => engine.scanUrl(url, { ...ALL, research: false, ...more });
const signs = (v) => v.checklist.items.filter((c) => c.points > 0).map((c) => [c.id, c.points]);

async function pool(items, width, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } }));
}

/** Rank per registrable domain, the best of its hosts. CrUX gives a band (1000, 5000, ...), Tranco a place. */
function ranks(file, read) {
  const out = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const [url, rank] = read(line.split(',')) || [];
    const p = rank > 0 && analyze(url);
    if (p && !p.isIp && !(out.get(p.registrable) <= rank)) out.set(p.registrable, rank);
  }
  if (out.size < 100000) throw new Error(`${file}: only ${out.size} names`);
  return out;
}

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'phishtank/sentinel' }, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** Phishing.Database's list of live phishing domains, in the parts its own manifest names (as feeds.js reads it). */
async function undatedHosts() {
  const { url } = feeds.FEEDS.find((f) => f.id === 'phishing_database');
  const parts = (await get(url)).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const texts = [];
  for (const name of parts) texts.push(await get(new URL(name, url)));
  return texts.join('\n').split(/\r?\n/).filter((h) => h && h[0] !== '#').map((h) => ({ url: `https://${h.trim()}/`, at: 0 }));
}

/** Recent phishing addresses: {url, source, at}. A source that does not answer is said, never silently missing. */
async function reported(days = DAYS) {
  const since = Date.now() - days * DAY;
  const sources = {
    openphish: async () => (await get('https://openphish.com/feed.txt')).split('\n').map((url) => ({ url: url.trim(), at: Date.now() })),
    phishtank: async () => (await get('https://data.phishtank.com/data/online-valid.csv')).split('\n').map((l) => {
      const m = /^\d+,("(?:[^"]|"")*"|[^,]*),[^,]*,([^,]+),/.exec(l);
      return m && { url: m[1].replace(/^"|"$/g, ''), at: Date.parse(m[2]) };
    }),
    certpl: async () => JSON.parse(await get('https://hole.cert.pl/domains/v2/domains.json')).map((d) => ({ url: `https://${d.DomainAddress}/`, at: Date.parse(d.InsertDate) }))
  };
  // Undated: only where the date does not matter.
  if (days === Infinity) sources.phishing_database = undatedHosts;
  const out = [];
  for (const [source, read] of Object.entries(sources)) {
    try {
      const got = (await read()).filter((r) => r && r.url && (r.at >= since || days === Infinity)).map((r) => ({ ...r, source }));
      console.log(`  ${source}: ${got.length} addresses of ${days === Infinity ? 'any date' : `the last ${days} days`}`);
      for (const r of got) out.push(r);   // too many for push(...)
    } catch (err) { console.log(`  ${source}: FAILED (${err.message})`); }
  }
  return out;
}

async function factsOf(url, p, rank) {
  // Registries answer "slow down" to many questions at once; an app asks a few. Ask again rather than count it unknown.
  let lite;
  for (let i = 0; i < 4; i++) {
    lite = await research(p, { lite: true });
    if (lite.registration.available || !/429|50\d|timeout|unreachable/.test(lite.registration.reason || '')) break;
    forget.run(`lite:${p.host}`);
    await wait(4000 * (i + 1));
  }
  const reg = lite.registration;
  const v = await scan(url, { research: true });
  const { http } = await research(p, { lite: false });
  const b = brandInfo(p);
  const brands = [b.inDomain, b.inSubdomain, b.lookalike, b.wordLike && b.wordLike.brand].filter(Boolean);
  const final = http.ok && analyze(http.finalUrl);
  const pg = http.page;
  const pw = (inputs) => inputs.some((i) => i.type === 'password');
  const title = pg ? pg.titleLower.replace(/[^a-z0-9]+/g, ' ') : '';
  return {
    age: reg.createdAt ? Math.floor((Date.now() - reg.createdAt) / DAY) : null,
    noAge: reg.createdAt ? null : reg.reason || 'no date',
    held: /hold|pending delete|redemption/i.test((reg.status || []).join(' ')),
    resolves: lite.dns.unavailable ? null : lite.dns.resolves, mx: lite.dns.unavailable ? null : lite.dns.mx,
    delicate: { badge: v.overall.badge, score: v.threats.scam.score, signs: signs(v) },
    tls: http.tls && http.tls.present ? { ok: http.tls.authorized, age: Math.floor((Date.now() - http.tls.validFrom) / DAY), life: Math.round((http.tls.validTo - http.tls.validFrom) / DAY) } : null,
    status: http.ok ? http.status : null,
    page: pg ? { words: pg.words, links: pg.links.length, password: pw(pg.inputs), away: pg.forms.some((f) => f.external && pw(f.inputs)),
      frames: pg.iframes.length, noindex: /noindex/.test(pg.robots), titled: brands.some((x) => title.replace(/ /g, '').includes(x.token)) } : null,
    lands: !final ? null : final.registrable === p.registrable ? 'same' : brands.some((x) => x.domains.some((d) => final.host === d || final.host.endsWith(`.${d}`))) ? 'brand' : 'other',
    crux: rank.crux.get(p.registrable) || null, tranco: rank.tranco.get(p.registrable) || null, shipped: popularSites().has(p.registrable)
  };
}

async function wide(rank, out) {
  const seen = new Set();
  const single = [];
  const totals = { domains: 0, flagged: 0, flaggedCrux: 0, flaggedTranco: 0 };
  for (const r of await reported(Infinity)) {
    const p = analyze(r.url);
    if (!p || p.isIp || p.hosting || seen.has(p.registrable)) continue;
    seen.add(p.registrable);
    totals.domains++;
    const v = await scan(r.url);
    if (!v.ok || !v.overall.badge) continue;
    const row = { set: 'wide', id: hash(p.registrable), source: r.source, at: r.at || null, signs: signs(v), badge: v.overall.badge,
      crux: rank.crux.get(p.registrable) || null, tranco: rank.tranco.get(p.registrable) || null, shipped: popularSites().has(p.registrable) };
    totals.flagged++;
    if (row.crux) totals.flaggedCrux++;
    if (row.tranco) totals.flaggedTranco++;
    if (row.signs.length === 1) { out.rows.push(row); single.push({ row, p }); }
  }
  out.totals.wide = { ...totals, single: single.length };
  console.log(JSON.stringify(out.totals.wide));
  // By hash, so the sample does not follow any list's order.
  const some = single.sort((a, b) => (a.row.id < b.row.id ? -1 : 1)).slice(0, MOST);
  await pool(some, 8, async ({ row, p }) => {
    const { registration: reg, dns } = await research(p, { lite: true });
    Object.assign(row, { asked: true, created: reg.createdAt || null, noAge: reg.createdAt ? null : reg.registered === false ? 'not registered' : reg.reason || 'no date', mx: dns.unavailable ? null : dns.mx });
  });
  fs.writeFileSync(arg('--out'), JSON.stringify(out));
}

async function main() {
  const rank = { crux: ranks(arg('--crux'), ([o, r]) => [o, Number(r)]), tranco: ranks(arg('--tranco'), ([r, d]) => [`https://${d}/`, Number(r)]) };
  const out = { made: new Date().toISOString(), days: DAYS, totals: {}, rows: [] };

  const gather = async (set, wanted) => {
    let done = 0;
    await pool(wanted, 12, async ({ url, p, v, ...more }) => {
      const row = { set, id: hash(p.registrable), suffix: p.suffix, ...more, listed: v.knowledge.matches.length > 0,
        fast: { badge: v.overall.badge, score: v.threats.scam.score, signs: signs(v) } };
      try { Object.assign(row, await factsOf(url, p, rank)); } catch (err) { row.failed = err.code || err.name; }
      out.rows.push(row);
      if (++done % 200 === 0) console.log(`  ${set}: ${done} of ${wanted.length}`);
    });
    fs.writeFileSync(arg('--out'), JSON.stringify(out));
  };

  if (process.argv.includes('--wide')) { await wide(rank, out); return; }

  console.log('Recent phishing addresses');
  const one = new Map();
  let own = 0;
  for (const r of (await reported()).sort((a, b) => b.at - a.at)) {
    const p = analyze(r.url);
    if (!p || p.isIp || p.hosting || one.has(p.registrable)) continue;
    one.set(p.registrable, null);
    own++;
    const v = await scan(r.url);
    if (v.ok && v.overall.badge) one.set(p.registrable, { url: r.url, p, v, source: r.source, reported: Math.floor((Date.now() - r.at) / DAY), root: p.path === '/' });
  }
  const flagged = [...one.values()].filter(Boolean);
  // Single-sign ones are the question; a part of the others shows what registration age already does to them.
  const single = flagged.filter((x) => signs(x.v).length === 1);
  const several = flagged.filter((x) => signs(x.v).length > 1);
  const phish = [...single.slice(0, MOST), ...several.slice(0, 500)];
  out.totals.phish = { domains: own, flagged: flagged.length, single: single.length, several: several.length, looked: phish.length };
  console.log(JSON.stringify(out.totals.phish));
  await gather('phish', phish);

  console.log('Honest samples, public lists loaded');
  await feeds.refreshAll({ force: true });
  const first = fs.readFileSync(path.join(__dirname, 'domains.txt'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((domain) => ({ domain, group: 'first' }));
  for (const [set, names] of [['first', first], ['fresh', loadSecond()]]) {
    const hit = [];
    for (const { domain, group } of names) {
      const url = `https://${domain}/`;
      const p = analyze(url);
      const v = await scan(url);
      if (v.ok && v.overall.badge) hit.push({ url, p, v, group });
    }
    out.totals[set] = { names: names.length, flagged: hit.length };
    console.log(set, JSON.stringify(out.totals[set]));
    await gather(set, hit);
  }
}

main().then(() => process.exit(0), (err) => { console.error(err.message); process.exit(1); });
