'use strict';
// Throwaway: one scoring. "score <out>" with the rules of the folder it stands in; "compare <old> <new>" prints counts.
const fs = require('fs');
const [, , what, a, b] = process.argv;
if (what === 'score') (async () => {
  const mails = await require('./evaluate-realmail').realMail({ openOnly: false }), engine = require('../server/lib/scan/engine'), o = { research: false, mode: 'live', detail: 'compact' };
  if (!mails) throw new Error('not measured');
  const got = (v) => ({ badge: v.overall.badge || '', ids: v.checklist.items.filter((c) => c.status === 'fail').map((c) => c.id) });
  const out = mails.map((m) => ({ set: `${m.lang === 'en' ? 'English ' + m.half : 'other language'} ${m.label}`, row: got(m.row), opened: got(m.opened) }));
  for (const f of ['used-a', 'used-b']) { const s = JSON.parse(fs.readFileSync(`../${f}.json`, 'utf8').replace(/^\uFEFF/, '').replace(/\.example\b/g, '.com'));
    for (const k of ['scam', 'legit']) for (const m of s[k]) {
      const seen = { fromName: (/^(.*?)</.exec(m.from) || ['', ''])[1].replace(/"/g, '').trim(), fromAddress: (/<([^>]*)>/.exec(m.from) || ['', m.from])[1], subject: m.subject, attachments: m.attachments || [] };
      out.push({ set: `used ${k}`, row: got(await engine.scanEmail({ ...seen, body: m.preview, links: [] }, { ...o, preview: true })), opened: got(await engine.scanEmail({ ...seen, body: m.body.slice(0, 6000), links: (m.links || []).map((l) => (typeof l === 'string' ? { href: l, text: '' } : l)) }, o)) });
    } }
  fs.writeFileSync(a, JSON.stringify(out));
})().catch((e) => { console.error(e.stack); process.exit(1); });
else {
  const old = JSON.parse(fs.readFileSync(a)), now = JSON.parse(fs.readFileSync(b)), IDS = ['E39', 'E40', 'E41'];
  if (old.length !== now.length || old.some((m, i) => m.set !== now[i].set)) throw new Error('not the same mails');
  for (const set of [...new Set(old.map((m) => m.set))].sort()) for (const v of ['row', 'opened']) {
    const at = old.map((m, i) => i).filter((i) => old[i].set === set), n = (f) => at.filter(f).length, was = (i) => old[i][v].badge, is = (i) => now[i][v].badge;
    console.log(`RESULT ${set}, ${v}, of ${at.length}: old ${n(was)}, new ${n(is)} (gained ${n((i) => is(i) && !was(i))}, lost ${n((i) => was(i) && !is(i))}); alone ${IDS.map((d) => `${d} ${n((i) => was(i) || now[i][v].ids.includes(d))}`).join(', ')}; raised past yellow with one of them ${n((i) => is(i) && is(i) !== 'yellow' && is(i) !== was(i) && now[i][v].ids.some((d) => IDS.includes(d)))}; E10 fails old ${n((i) => old[i][v].ids.includes('E10'))} new ${n((i) => now[i][v].ids.includes('E10'))}`);
  }
}
