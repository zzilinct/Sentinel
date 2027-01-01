'use strict';
/**
 * Two measurements before any rule is changed: node names.js <root of the checkout>. GitHub's machines only.
 * 1. Well-known sites' names and dictionary words, each with an ordinary tail behind it: which are read as a misspelled company.
 * 2. Mails marked because the subject alone names a company: what the sender's address is, for scams as counts, for honest mail by name.
 */
const fs = require('fs'), path = require('path'), root = path.resolve(process.argv[2]);
const { analyze, brandInfo, isWellKnown, popularSites } = require(path.join(root, 'server/lib/scan/url')), L = require(path.join(root, 'server/lib/scan/lists'));
const words = require('zlib').gunzipSync(fs.readFileSync(path.join(root, 'server/lib/scan/words.txt.gz'))).toString().split('\n').filter((w) => w.length >= 6 && w.length <= 14);
const known = [...new Set(fs.readFileSync(path.join(root, 'server/lib/scan/wellknown.txt'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((d) => analyze(`https://${d}`)).filter((p) => p && p.sld.length >= 5).map((p) => p.sld))];
if (process.argv[3] !== 'mails') for (const [what, list] of [['well-known site', known], ['word', words]]) for (const tail of what === 'word' ? ['-mail-500'] : ['', '-mail-500', 'mail']) {
  const hit = [];
  for (const n of list) { const i = brandInfo(analyze(`https://${n}${tail}.com`)); if (i.lookalike) hit.push(`${n}(${i.lookalike.token})`); }
  console.log(`NEAR ${what} + "${tail}": ${hit.length} of ${list.length}: ${hit.slice(0, 400).join(' ')}`);
}
process.env.NODE_ENV = 'test'; process.env.DB_PATH = path.join(process.env.RUNNER_TEMP, 'names.db'); process.env.FEED_REFRESH_HOURS = '0';
require(path.join(root, 'server/seed')).run({ quiet: true });
const engine = require(path.join(root, 'server/lib/scan/engine')), { load } = require('./marks');
(async () => {
  const c = {}, base = { research: false, mode: 'live', detail: 'compact', preview: true };
  for (const m of load()) {
    const ask = (subject) => engine.scanEmail({ fromName: m.name, fromAddress: m.address, subject, attachments: [], body: m.preview, links: [] }, base).then((r) => r.checklist.items.find((x) => x.id === 'E01'));
    const e = await ask(m.subject); if (!e || e.status !== 'fail' || ((await ask('')) || {}).status === 'fail') continue;
    const p = analyze(`https://${m.address.split('@').pop()}`), flat = m.name.toLowerCase().replace(/[^a-z0-9]/g, ''), sld = p ? p.sld.replace(/-/g, '') : '?';
    const key = [m.label, p && L.FREE_MAIL_PROVIDERS.has(p.registrable) ? 'free mailbox' : p && isWellKnown(p, popularSites()) ? 'well-known site' : 'other site', sld.length > 2 && flat.includes(sld) ? 'name holds the site' : 'name does not'].join(', ');
    (c[key] = c[key] || []).push(m.set);
    if (m.label === 'honest' || / well-known/.test(key)) console.log(`CLAIM ${m.set} ${m.id} ${key} | ${m.name} | ${p ? p.host.replace(/\./g, '[.]') : ''} | ${m.label === 'honest' ? m.subject.replace(/\S+@\S+/g, '(address)').slice(0, 110) : ''} | ${e.detail.split(' ')[2]}`);
  }
  for (const [k, l] of Object.entries(c)) console.log(`COUNT ${k}: ${l.length} (${[...new Set(l)].map((s) => `${s} ${l.filter((x) => x === s).length}`).join(', ')})`);
})().catch((e) => { console.error(e.stack); process.exit(1); });
