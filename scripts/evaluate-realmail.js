'use strict';
/**
 * The mail rules on real recent mail: node scripts/evaluate-realmail.js   (GitHub's machines only; needs python3)
 *
 * PhishPLENS 1.0 by Aleksandra Rząca, Wojciech Matuszyński, Łukasz Faber and Kamil Faber, doi 10.5281/zenodo.23579138,
 * CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Fetched each time, scored, thrown away: no mail of it is in
 * this repository, and its texts are changed only by reading them as a mail list and an opened mail show them. Real mail
 * of a Polish university and its students, 2022 to 2026, names replaced and bad links taken out by its authors: what
 * the rules know of links says little here.
 *
 *   --open   while working on a rule: only the open half is scored and counted, the rest is not even looked at
 *
 * Prints counts only. When Zenodo does not answer it says "not measured" and ends well.
 *
 * THE SPLIT, made once, before anybody had looked at a mail. The English mails fall into an open half, which may be read to
 * find out why the rules miss something, and a locked half, of which nothing but the counts below is ever printed: no
 * subject, no name, no cause. A change made from the open half is worth what it does to the locked one.
 *   - Near-copies stay together. Two mails are near-copies when half the word triples of the shorter one stand in the
 *     other, or when their subjects are the same words and at least three. Copies of copies count too.
 *   - A family of near-copies goes by the smallest SHA-256 of its mails' "subject + newline + body" (lower case, only
 *     letters, words parted by one space): first digit 0-7 open, 8-f locked.
 * Do not change this rule, or the locked half has been seen.
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');

const words = (s) => String(s).toLowerCase().match(/\p{L}+/gu) || [];
function split(mails) {
  const parent = mails.map((_, i) => i), root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const triples = mails.map((m) => { const w = words(m.body), s = new Set(); for (let i = 0; i + 3 <= w.length; i++) s.add(w.slice(i, i + 3).join(' ')); return s; });
  const subject = mails.map((m) => words(m.subject));
  for (let i = 0; i < mails.length; i++) for (let j = 0; j < i; j++) {
    const [a, b] = triples[i].size < triples[j].size ? [triples[i], triples[j]] : [triples[j], triples[i]];
    let same = 0; for (const t of a) if (b.has(t)) same++;
    if ((a.size && same * 2 >= a.size) || (subject[i].length >= 3 && subject[i].join(' ') === subject[j].join(' '))) parent[root(i)] = root(j);
  }
  const least = {};
  mails.forEach((m, i) => { const h = createHash('sha256').update(`${words(m.subject).join(' ')}\n${words(m.body).join(' ')}`).digest('hex'), r = root(i); if (!least[r] || h < least[r]) least[r] = h; });
  mails.forEach((m, i) => { m.family = root(i); m.half = parseInt(least[root(i)][0], 16) < 8 ? 'open' : 'locked'; });
}

/** Every mail with what the live rules said of it, or null when the collection could not be had. */
async function realMail({ openOnly = process.argv.includes('--open') } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realmail-'));
  try {
    const got = spawnSync('python3', ['-I', path.join(__dirname, 'realmail-fetch.py'), dir], { encoding: 'utf8', timeout: 180000 });
    if (got.status === 3 || got.error) { console.log((got.stdout || '').trim() || `Real mail: not measured (${got.error.code})`); return null; }
    if (got.status !== 0) throw new Error(`the reader failed: ${(got.stderr || '').trim().split('\n').pop()}`);
    console.log(got.stdout.trim());
    let mails = fs.readFileSync(path.join(dir, 'mails.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    split(mails.filter((m) => m.lang === 'en'));
    if (openOnly) mails = mails.filter((m) => m.half === 'open');
    process.env.NODE_ENV = 'test'; process.env.DB_PATH = path.join(dir, 'eval.db'); process.env.FEED_REFRESH_HOURS = '0';
    require('../server/seed').run({ quiet: true });
    const engine = require('../server/lib/scan/engine'), base = { research: false, mode: 'live', detail: 'compact' };
    for (const m of mails) {
      const at = /^(.*?)<\s*([^<>]*)\s*>\s*$/.exec(m.from);
      m.name = (at ? at[1] : m.from.includes('@') ? '' : m.from).replace(/^["'\s]+|["'\s]+$/g, ''); m.address = at ? at[2] : m.from.includes('@') ? m.from : '';
      const seen = { fromName: m.name, fromAddress: m.address, subject: m.subject, attachments: m.attachments };
      m.row = await engine.scanEmail({ ...seen, body: m.preview, links: [] }, { ...base, preview: true });
      m.opened = await engine.scanEmail({ ...seen, body: m.body.slice(0, 6000), links: m.links }, base);
    }
    return mails;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const LABELS = { phishing: 'phishing', spam: 'spam', ham: 'honest' };
function report(mails) {
  console.log('Source: PhishPLENS 1.0, Rząca, Matuszyński, Faber, Faber, doi 10.5281/zenodo.23579138, CC BY 4.0');
  const show = (title, list) => {
    console.log(`\n=== real mail, ${title} ===`);
    for (const label of Object.keys(LABELS)) {
      const all = list.filter((m) => m.label === label);
      const line = (name, l) => l.length && console.log(`${name.padEnd(20)} ${String(l.length).padStart(4)} mails, marked in the list ${l.filter((m) => m.row.overall.badge).length}, opened ${l.filter((m) => m.opened.overall.badge).length}`);
      line(LABELS[label], all);
      if (!/half/.test(title)) for (const y of [...new Set(all.map((m) => m.year))].sort()) line(`    ${y}`, all.filter((m) => m.year === y));
    }
  };
  const en = mails.filter((m) => m.lang === 'en');
  if (en.every((m) => m.half === 'open')) return show('English, open half', en);
  show('English', en);
  for (const half of ['open', 'locked']) show(`English, ${half} half (${new Set(en.filter((m) => m.half === half).map((m) => m.family)).size} families)`, en.filter((m) => m.half === half));
  show('other languages, nearly all Polish', mails.filter((m) => m.lang !== 'en'));
}

// For a script that reads the open half (m.half === 'open').
module.exports = { realMail, words, split };
if (require.main === module) realMail().then((m) => { if (m) report(m); }).catch((e) => { console.error(e.stack); process.exitCode = 1; });
