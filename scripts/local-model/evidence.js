'use strict';
/**
 * What evidence the scam mails the rules miss still carry, and how often honest mail carries the same. Seen mail only, no
 * rule. GitHub's machines. Prints counts, never a mail, an address or a subject.
 *   node evidence.js <root of the checkout> <raw facts of the honest mails, .jsonl ...>
 * Site ages are asked of the registries by name (RDAP, then whois) and held against the date of the mail.
 */
const fs = require('fs'), path = require('path'), { spawnSync, spawn } = require('child_process');
const root = path.resolve(process.argv[2]), rawFiles = process.argv.slice(3);
process.env.NODE_ENV = 'test'; process.env.DB_PATH = path.join(process.env.RUNNER_TEMP, `e-${process.pid}.db`); process.env.FEED_REFRESH_HOURS = '0';
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
const sender = (from) => { const at = /^\s*"?([^"<]*?)"?\s*<\s*([^<>]*?)\s*>\s*$/.exec(from); return at ? { name: at[1], address: at[2] } : from.includes('@') ? { name: '', address: from } : { name: from, address: '' }; };
const own = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/^\uFEFF/, ''));
const U = require(path.join(root, 'server/lib/scan/url')), L = require(path.join(root, 'server/lib/scan/lists')), { senderProof } = require(path.join(root, 'server/lib/scan/sender'));

function load() {
  const out = [], add = (set, label, m, x) => out.push({ set, label, ...sender(m.from), subject: m.subject || '', body: m.body || '', links: (m.links || []).map((l) => (typeof l === 'string' ? { href: l, text: '' } : l)), attachments: m.attachments || [], x: x || null, year: m.year });
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'p-'));
  const got = spawnSync('python3', ['-I', path.join(__dirname, 'evidence-read.py'), 'phish', dir], { encoding: 'utf8' });
  if (got.status) throw new Error(got.stdout + got.stderr);
  const real = lines(path.join(dir, 'mails.jsonl')); require('../evaluate-realmail').split(real.filter((m) => m.lang === 'en'));
  for (const m of real) add(m.label === 'phishing' ? (m.lang === 'en' ? `live en ${m.half}` : 'live other') : m.group === 'crafted' ? 'live written' : 'live', { phishing: 'scam', ham: 'honest', spam: 'spam' }[m.label], m, m.x);
  for (const f of ['a', 'b', 'c']) { const s = own(f + '.json'); for (const l of ['scam', 'legit']) s[l].forEach((m) => add(`blind ${f}`, l === 'scam' ? 'scam' : 'honest', m)); }
  const repo = JSON.parse(fs.readFileSync(path.join(__dirname, 'repo-emails.json'), 'utf8'));
  for (const [k, l] of Object.entries(repo)) if (Array.isArray(l) && l[0] && l[0].from) l.forEach((m) => add('repo', /scam/i.test(k) ? 'scam' : 'honest', m));
  const raw = new Map(rawFiles.flatMap(lines).map((r) => [r.file, r]));
  for (const [f, set, label] of [['picked', '300', 'honest'], ['fresh', '733', 'honest'], ['recent', '265', 'honest'], ['handed', 'handed in', 'spam']]) for (const m of lines(`pool/${f}.jsonl`)) add(set, label, m, raw.get(m.file));
  return out;
}

/* ---- site ages ---- */
const ages = new Map(); // site -> { created } | { gone } | { unknown }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let byTld = null; const turn = new Map();
async function askOne(site) {
  const tld = site.split('.').pop();
  byTld = byTld || (async () => { const j = await (await fetch('https://data.iana.org/rdap/dns.json')).json(), m = new Map(); for (const [t, u] of j.services) for (const x of t) m.set(x, u.find((y) => y.startsWith('https')) || u[0]); return m; })();
  const base = (await byTld).get(tld);
  const key = base || 'whois.' + tld, before = turn.get(key) || Promise.resolve(); let done; turn.set(key, before.then(() => new Promise((r) => { done = r; }))); await before;
  setTimeout(() => done(), /verisign/.test(key) ? 120 : base ? 500 : 1500); // one server at a time, gently
  if (base) for (let i = 0; i < 2; i++) try {
    const r = await fetch(`${base.replace(/\/?$/, '/')}domain/${encodeURIComponent(site)}`, { headers: { Accept: 'application/rdap+json' }, signal: AbortSignal.timeout(12000) });
    if (r.status === 404) return { gone: true };
    if (r.ok) { const j = await r.json(), e = (j.events || []).find((v) => v.eventAction === 'registration'); return e ? { created: Date.parse(e.eventDate) } : { unknown: 'no date' }; }
    await wait(r.status === 429 ? 15000 : 3000);
  } catch { await wait(2000); }
  const text = await new Promise((ok) => { let s = ''; const p = spawn('whois', [site]); const t = setTimeout(() => p.kill(), 15000); p.stdout.on('data', (d) => { s += d; }); p.on('error', () => ok('')); p.on('close', () => { clearTimeout(t); ok(s); }); });
  const m = /(?:creation date|created(?: on)?|registered(?: on)?|registration (?:time|date)|domain registered)[.\s]*:?\s*(\d{4}[-./]\d{2}[-./]\d{2}|\d{2}[-.]\w{2,3}[-.]\d{4})/i.exec(text);
  if (m && Number.isFinite(Date.parse(m[1].replace(/[./]/g, '-')))) return { created: Date.parse(m[1].replace(/[./]/g, '-')) };
  return /no match|not found|no entries|no information|no data found|available for/i.test(text) ? { gone: true } : { unknown: 'no answer' };
}
async function askAll(sites, minutes) {
  fs.mkdirSync('site-ages', { recursive: true }); for (const f of fs.readdirSync('site-ages')) for (const [k, v] of JSON.parse(fs.readFileSync(`site-ages/${f}`, 'utf8'))) if (!v.unknown || v.unknown === 'no date') ages.set(k, v);
  const end = Date.now() + minutes * 60000, queue = [...sites].filter((s) => !ages.has(s)); console.log('known from before', ages.size);
  await Promise.all(Array.from({ length: 24 }, async () => { while (queue.length) { const s = queue.shift(); ages.set(s, Date.now() > end ? { unknown: 'out of time' } : await askOne(s).catch(() => ({ unknown: 'error' }))); } }));
  fs.writeFileSync('site-ages/ages.json', JSON.stringify([...ages]));
}
/** 'young' under 90 days, 'year' under 365, 'old'; 'again' registered after the mail; 'gone'; 'unknown'. */
function age(site, date) {
  const a = ages.get(site); if (!a || a.unknown || !date) return 'unknown'; if (a.gone) return 'gone';
  const d = (date - a.created) / 864e5; return d < -2 ? 'again' : d < 90 ? 'young' : d < 365 ? 'year' : 'old';
}

/* ---- the facts of one mail ---- */
const FREE = (d) => L.FREE_MAIL_PROVIDERS.has(d), popular = U.popularSites();
const siteOf = (h) => (U.analyze(`https://${h}`) || {}).registrable || '';
const known = (p) => U.isWellKnown(p, popular) || L.PROTECTED_BRANDS.some((b) => b.domains.some((d) => p.registrable === d || p.host.endsWith('.' + d)));
const addressIn = (s) => (/[^\s<>"',;:]+@([\w.-]+\.[a-z]{2,})/i.exec(s || '') || [])[1] || '';
function facts(m) {
  const d = (m.address.split('@')[1] || '').toLowerCase(), sp = d && U.analyze(`https://${d}`), sSite = sp ? sp.registrable : '', x = m.x || {}, f = {};
  f.date = x.date ? Date.parse(x.date.replace(/\(.*\)/, '')) || null : null;
  const toSite = siteOf(addressIn(x.to));
  f.senderKind = !sp ? 'none' : FREE(d) ? 'free mailbox' : toSite && toSite === sSite ? "reader's own domain" : known(sp) ? 'known' : 'stranger';
  f.senderSite = f.senderKind === 'stranger' ? sSite : '';
  const urls = [...m.links.map((l) => l.href), ...(m.body.match(/https?:\/\/[^\s<>"')\]]+/g) || [])];
  const ps = [...new Set(urls)].slice(0, 80).map((u) => ({ u, p: U.analyze(U.unwrapLink ? (U.unwrapLink(u) || {}).url || u : u) })).filter((a) => a.p && !a.p.isIp);
  f.links = ps.length;
  const user = (p) => Boolean(p.hosting || U.isUserContent(p.host) || L.URL_SHORTENERS.has(p.registrable) || L.PATH_HOSTING.includes(p.host));
  f.userPages = ps.filter((a) => user(a.p)).length;
  f.strange = [...new Set(ps.filter((a) => !user(a.p) && a.p.registrable !== sSite && !known(a.p)).map((a) => a.p.registrable))];
  f.toSender = ps.some((a) => sSite && a.p.registrable === sSite);
  // Every link but the well-known ones leads to one site that is not the sender's.
  f.oneStranger = f.strange.length === 1 && !f.toSender;
  const to = (/[^\s<>"',;:]+@[\w.-]+/.exec(x.to || '') || [])[0];
  f.readerInLink = ps.some((a) => (!to || a.p.registrable !== sSite) && (/[#?&=/][^#?&=/]*(@|%40)[\w.-]+\.[a-z]{2}/i.test(a.u) || (to && a.u.includes(Buffer.from(to).toString('base64').replace(/=+$/, '')))) && (f.strange.includes(a.p.registrable) || user(a.p)));
  const r = addressIn(x.replyTo), rs = r && siteOf(r); f.reply = Boolean(r) && rs !== sSite; f.replyFree = f.reply && FREE(r.toLowerCase());
  f.proofSeen = /^(Authentication-Results|Received-SPF)/m.test(x.proof || '');
  const pr = f.proofSeen ? senderProof(x.proof, d) : null; f.proof = pr ? pr.status : ''; f.proofBad = Boolean(pr && (pr.status === 'not' || pr.checksFailed));
  const rp = siteOf(addressIn(x.returnPath)); f.bounce = Boolean(rp && sSite && rp !== sSite);
  f.files = m.attachments.length; f.fileKinds = m.attachments.map((n) => (/\.([a-z0-9]{1,5})$/i.exec(n) || [, 'none'])[1].toLowerCase());
  const letters = (m.body.replace(/https?:\/\/\S+/g, '').match(/\p{L}/gu) || []).length, big = (x.pictures || []).some((n) => n > 8000);
  f.picture = letters < 250 && (big || x.remotePictures > 0); f.letters = letters;
  const other = (m.body.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || []).map((a) => a.split('@')[1].toLowerCase()).filter((h) => siteOf(h) !== sSite && siteOf(h) !== toSite);
  f.otherAddress = other.length > 0; f.otherFree = other.some(FREE); f.wallet = /\b(bc1[a-z0-9]{20,}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|0x[a-fA-F0-9]{40}|T[1-9A-HJ-NP-Za-km-z]{33})\b/.test(m.body);
  f.phone = /(?:\+|\b00|\b1[-. ])?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{3,4}\b/.test(m.body);
  f.undisclosed = m.x ? !to || (x.to || '').toLowerCase().includes(m.address.toLowerCase()) : false; f.list = Boolean(x.list);
  return f;
}

(async () => {
  require(path.join(root, 'server/seed')).run({ quiet: true });
  const engine = require(path.join(root, 'server/lib/scan/engine')), mails = load();
  for (const m of mails) {
    const scan = (replyTo) => engine.scanEmail({ fromName: m.name, fromAddress: m.address, replyTo, subject: m.subject, attachments: m.attachments, body: m.body.slice(0, 6000), links: m.links }, { research: false, mode: 'live', detail: 'compact' });
    const a = await scan(''); m.marked = Boolean(a.overall.badge); m.score = a.threats.scam.score; m.fired = a.checklist.items.filter((c) => c.status === 'fail').map((c) => c.id);
    m.withReply = m.x && m.x.replyTo ? Boolean((await scan(m.x.replyTo)).overall.badge) : m.marked;
    m.f = facts(m);
  }
  const wanted = new Set(mails.filter((m) => m.x && m.f.date).flatMap((m) => [m.f.senderSite, ...m.f.strange.slice(0, 12)].filter(Boolean)));
  console.log('sites to ask about', wanted.size); await askAll(wanted, 28);
  const c = {}; for (const a of ages.values()) { const k = a.created ? 'dated' : a.gone ? 'not registered now' : a.unknown; c[k] = (c[k] || 0) + 1; } console.log('answers', JSON.stringify(c));
  for (const m of mails) { m.f.senderAge = m.f.senderSite ? age(m.f.senderSite, m.f.date) : ''; m.f.linkAges = m.f.strange.slice(0, 12).map((s) => age(s, m.f.date)); }
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP, 'evidence.json'), JSON.stringify(mails.filter((m) => m.set !== 'live en locked').map(({ set, label, marked, withReply, score, fired, f, year }) => ({ set, label, marked, withReply, score, fired, year, f: { ...f, strange: f.strange.length, senderSite: Boolean(f.senderSite) } }))));
  require('./evidence-table').print(mails);
})().catch((e) => { console.error(e.stack); process.exit(1); });
