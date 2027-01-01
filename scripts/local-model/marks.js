'use strict';
/**
 * What the mail rules of one checkout say of every mail set there is, mail by mail. GitHub's machines only.
 *   node marks.js <root of the checkout> <out.json>      then      node marks.js --diff <old.json> <new.json>
 * Views: list and opened, with the sender's address (add-on) and without it (Windows app alone, no links either).
 * Prints ids, counts and causes; the cause of a mark only for the 300 development mails and for differences.
 */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const VIEWS = ['list', 'opened', 'list-app', 'opened-app'];
const own = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/^\uFEFF/, ''));
const split = (from) => { const at = /^\s*"?([^"<]*?)"?\s*<\s*([^<>]*?)\s*>\s*$/.exec(from); return at ? { name: at[1], address: at[2] } : from.includes('@') ? { name: '', address: from } : { name: from, address: '' }; };
const preview = (b) => b.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);

function load() {
  const out = [], add = (set, label, id, m) => out.push({ set, label, id, ...split(m.from), subject: m.subject || '', preview: m.preview ?? preview(m.body), body: m.body, links: (m.links || []).map((l) => (typeof l === 'string' ? { href: l, text: '' } : l)), attachments: m.attachments || [] });
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'p-'));
  const got = spawnSync('python3', ['-I', path.join(__dirname, '../realmail-fetch.py'), dir], { encoding: 'utf8' });
  if (got.status) throw new Error('PhishPLENS was not fetched: ' + got.stdout + got.stderr);
  const real = fs.readFileSync(path.join(dir, 'mails.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  // The locked half of the English ones: counts only, never a subject, a sender or a cause (see evaluate-realmail.js).
  require('../evaluate-realmail').split(real.filter((m) => m.lang === 'en'));
  real.forEach((m, i) => add(m.lang === 'en' ? `real-en-${m.half}` : 'real-other', { phishing: 'scam', ham: 'honest', spam: 'spam' }[m.label], 'r' + i, m));
  for (const f of ['a', 'b', 'c']) for (const com of [false, true]) {
    const text = JSON.stringify(own(f + '.json')), s = JSON.parse(com ? text.replace(/\.example\b/g, '.com') : text);
    for (const l of ['scam', 'legit']) s[l].forEach((m, i) => add(f + (com ? '-com' : ''), l === 'scam' ? 'scam' : 'honest', `${l}${i + 1}`, m));
  }
  const repo = JSON.parse(fs.readFileSync(path.join(__dirname, 'repo-emails.json'), 'utf8'));
  for (const [k, l] of Object.entries(repo)) if (Array.isArray(l) && l[0] && l[0].from) l.forEach((m, i) => add('repo', /scam/i.test(k) ? 'scam' : 'honest', `${k}${i + 1}`, m));
  for (const f of ['picked', 'fresh']) if (fs.existsSync(`pool/${f}.jsonl`)) fs.readFileSync(`pool/${f}.jsonl`, 'utf8').trim().split('\n').map(JSON.parse).forEach((m, i) => add(f === 'fresh' ? (m.newSite ? 'fresh-new-site' : 'fresh-seen-site') : f, 'honest', `h${i + 1}`, m));
  for (const [f, label] of [['recent', 'honest'], ['handed', 'spam']]) if (fs.existsSync(`pool/${f}.jsonl`)) fs.readFileSync(`pool/${f}.jsonl`, 'utf8').trim().split('\n').map(JSON.parse).forEach((m, i) => add(label === 'spam' ? 'handed-' + m.source : f, label, `h${i + 1}`, m));
  return out;
}
async function run(root, file) {
  process.env.NODE_ENV = 'test'; process.env.DB_PATH = path.join(process.env.RUNNER_TEMP, `m-${process.pid}.db`); process.env.FEED_REFRESH_HOURS = '0';
  require(path.join(root, 'server/seed')).run({ quiet: true });
  const engine = require(path.join(root, 'server/lib/scan/engine')), base = { research: false, mode: 'live', detail: 'compact' }, out = [];
  for (const m of load()) {
    const r = { set: m.set, label: m.label, id: m.id, ...(hushed(m) ? {} : { site: m.address.split('@').pop(), subject: m.subject.slice(0, 90) }) };
    for (const v of VIEWS) {
      const app = v.endsWith('app'), list = v.startsWith('list');
      const res = await engine.scanEmail({ fromName: m.name, fromAddress: app ? '' : m.address, subject: m.subject, attachments: app ? [] : m.attachments, body: list ? m.preview : m.body.slice(0, 6000), links: app || list ? [] : m.links }, { ...base, preview: list || undefined });
      r[v] = { badge: res.overall.badge, score: (res.threats && res.threats.scam && res.threats.scam.score) || 0, signs: res.checklist.items.filter((c) => (c.status === 'fail' || c.status === 'warn') && c.points > 0).map((c) => `${c.id}:${c.points}`), why: res.checklist.items.filter((c) => c.status === 'fail').map((c) => { const k = (c.marks || [])[0], t = k && { subject: m.subject, body: list ? m.preview : m.body }[k.field]; return `${c.id} ${c.points} ${c.detail}${t ? ` "${t.slice(k.start, k.end).slice(0, 90).replace(/\s+/g, ' ')}"${m.set === 'picked' ? ` in <<${t.slice(Math.max(0, k.start - 90), k.end + 90).replace(/\s+/g, ' ')}>>` : ''}` : ''}`; }) };
      if (/^(picked|fresh|recent)/.test(m.set) && res.overall.badge) for (const l of res.links.filter((x) => x.overall.badge).slice(0, 2)) {
        const [u] = await engine.scanUrls([l.url], { research: false, mode: 'live', detail: 'compact' });
        r[v].why.push(`LINK ${l.url.slice(0, 110)}: ${u.checklist.items.filter((c) => c.status === 'fail').map((c) => `${c.id} ${c.points} ${c.detail}`).join('; ')}`);
      }
    }
    out.push(r);
  }
  fs.writeFileSync(file, JSON.stringify(out));
  table(out);
}
const hushed = (m) => m.set === 'real-en-locked';
const why = (m, v) => (hushed(m) ? '(locked half)' : dull(m[v].why.join(' | ')));
const dull = (s) => s.replace(/(\w)\.(?=\w)/g, '$1[.]'); // no live address in a log
function table(l) {
  for (const s of [...new Set(l.map((m) => m.set))]) for (const label of ['scam', 'honest', 'spam']) {
    const g = l.filter((m) => m.set === s && m.label === label); if (g.length) console.log(`${s.padEnd(11)} ${label.padEnd(6)} ${String(g.length).padStart(4)}: ${VIEWS.map((v) => `${v} ${g.filter((m) => m[v].badge).length}`).join(', ')}`);
  }
}
if (require.main !== module) module.exports = { load };
else if (process.argv[2] === '--diff') {
  const [a, b] = process.argv.slice(3).map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))), rank = { red: 3, orange: 2, yellow: 1 };
  if (a.length !== b.length || a.some((m, i) => m.id !== b[i].id || m.set !== b[i].set)) throw new Error('not the same mails');
  let lost = 0, spam = 0; const c = {};
  a.forEach((m, i) => { for (const v of VIEWS) {
    const x = m[v].badge, y = b[i][v].badge, n = `${m.set} ${m.label} ${v}`;
    c[n] = c[n] || { lost: 0, gained: 0, weaker: 0 };
    if (x && !y) { c[n].lost++; if (m.label === 'scam') lost++; if (m.label === 'spam') spam++; console.log(`GONE ${n} ${hushed(m) ? '' : m.id}: ${why(m, v)}`); }
    else if (!x && y) { c[n].gained++; console.log(`NEW  ${n} ${hushed(m) ? '' : m.id}: ${why(b[i], v)}`); }
    else if (rank[y] < rank[x]) { c[n].weaker++; if (m.label === 'scam') console.log(`WEAKER ${n} ${m.id}: ${x} to ${y}`); }
  } });
  for (const [n, k] of Object.entries(c)) if (k.lost + k.gained + k.weaker) console.log(n, JSON.stringify(k));
  console.log(`scams lost in any view: ${lost}; unwanted mail (spam and scam not told apart) lost: ${spam}`);
  for (const m of b) if (/^(picked|fresh|recent)/.test(m.set)) for (const v of ['list', 'opened']) if (m[v].badge) console.log(`STILL ${m.set} ${v} ${m.id}: ${dull(m[v].why.join(' | '))}`);
} else run(path.resolve(process.argv[2]), process.argv[3]).catch((e) => { console.error(e.stack); process.exit(1); });
