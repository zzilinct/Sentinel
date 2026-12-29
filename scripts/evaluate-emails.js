'use strict';
/**
 * Email accuracy check.
 *
 *   node scripts/evaluate-emails.js
 *
 * Scans every email in evaluate-emails.json as the full message, a Gmail-style
 * preview with a sender address (twice: with the names of its files, as Gmail's list shows them in its default and
 * comfortable views and Outlook's when file previews in the list are on, and without them, as in the compact views), a desktop preview with only a name, the full
 * message without its sender's address (Outlook may not show one), and the
 * row as the Windows app reads it where the list has no label of its own.
 * honestRows and scamRows are invented rows without an address: hard notices of real companies, and paraphrases of
 * scams that words alone give away. They run where no address is needed, and every mail is also read as a text.
 * honestTexts and scamTexts are short texts as people get them, from a number nobody saved, judged as Check my texts
 * does it: the words, then the addresses in them.
 * Reports false alarms on ordinary mail and missed scams.
 * Research is off, so nothing is fetched. Uses a throwaway database.
 */
const path = require('path');
const os = require('os');
const fs = require('fs');

const dbFile = path.join(os.tmpdir(), `sentinel-email-eval-${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.DB_PATH = dbFile;
process.env.FEED_REFRESH_HOURS = '0';

const CORPUS = require('./evaluate-emails.json');

// An inbox row shows only the display name, never the address.
const displayName = (from) => {
  const m = /^\s*"?([^"<]*?)"?\s*<[^>]*>\s*$/.exec(from);
  return m ? m[1] : from;
};
const address = (from) => (/<([^>]*)>\s*$/.exec(from) || [])[1] || from;
const previewBody = (body) => body.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);

const failing = (v) => v.checklist.items.filter((c) => c.status === 'fail' || c.status === 'warn')
  .map((c) => `      ${c.id} ${c.status} ${c.points}: ${c.detail}`).join('\n');

async function main() {
  require('../server/seed').run({ quiet: true });
  const engine = require('../server/lib/scan/engine');
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const base = { research: false, mode: 'live', detail: 'compact' };

  const modes = {
    full: (m) => engine.scanEmail({ from: m.from, replyTo: m.replyTo, subject: m.subject, body: m.body, attachments: m.attachments }, base),
    unaddressed: (m) => engine.scanEmail({ fromName: displayName(m.from), subject: m.subject, body: m.body, attachments: m.attachments }, base),
    gmail: (m) => engine.scanEmail({ fromName: displayName(m.from), fromAddress: address(m.from), subject: m.subject, body: previewBody(m.body), attachments: m.attachments }, { ...base, preview: true }),
    'gmail, file names not shown': (m) => modes.gmail({ ...m, attachments: [] }),
    preview: (m) => engine.scanEmail({ fromName: displayName(m.from), subject: m.subject, body: previewBody(m.body) }, { ...base, preview: true }),
    row: (m) => engine.scanEmail(mailFromRow(`${displayName(m.from)} ${m.subject} - ${previewBody(m.body)} 9:14`), { ...base, preview: true })
  };

  const { judgeText, withLinks } = require('../server/lib/scan/texts');
  // Check my texts: from an unknown number, and with no sender given.
  const asText = (from) => (m) => {
    const { flag } = judgeText({ from, text: `${displayName(m.from)}: ${m.subject}. ${m.body}` });
    return { overall: { badge: flag && flag.level, level: flag ? flag.level : 'quiet' }, threats: {}, checklist: { items: [] } };
  };
  Object.assign(modes, { 'text, unknown number': asText('+1 212 736 5000'), 'text, no sender': asText('') });

  const checked = async (text) => {
    const r = judgeText({ from: '+1 212 736 5000', text });
    const verdicts = {};
    for (const u of r.links) verdicts[u] = await engine.scanUrl(u, { research: false, mode: 'live' });
    const flag = withLinks(r, verdicts);
    return { overall: { badge: flag && flag.level, level: flag ? flag.level : 'quiet' }, threats: {}, checklist: { items: [] } };
  };
  modes['text, unknown number, links checked'] = (m) => checked(`${displayName(m.from)}: ${m.subject}. ${m.body}`);
  console.log('\n=== short texts, unknown number, links checked ===');
  for (const [title, list] of [['Honest', CORPUS.honestTexts], ['Scam', CORPUS.scamTexts]]) {
    const warned = [], quiet = [];
    for (const m of list) { const { badge } = (await checked(m.text)).overall; (badge ? warned : quiet).push(badge ? `${m.name} [${badge}]` : m.name); }
    console.log(`${title} short texts warned: ${warned.length}/${list.length}  ${warned.join(', ')}\n  quiet: ${quiet.join(', ')}`);
  }

  // Written after E35 was frozen (5b5a16d), so they say how it does on mail it was not made for. Do not tune to them.
  for (const [title, list] of [['Fresh honest', CORPUS.freshHonest], ['Fresh scam', CORPUS.freshScam]]) {
    const warned = [];
    for (const m of list) if ((await modes.row(m)).overall.badge) warned.push(m.name);
    console.log(`${title} rows warned: ${warned.length}/${list.length}  ${warned.join(', ')}`);
  }

  // Rows with an address, written by someone who had not seen the rules, after they were frozen (45ff0ec): 18 and 3 of 30; since
  // then practice. The unseen ones came after a2386d2: 13 and 2 of 30, which is how well it does on wording it never saw.
  for (const [title, list] of [['Practice scam', CORPUS.freshRowScams], ['Practice honest', CORPUS.freshRowHonest], ['Unseen scam', CORPUS.unseenRowScams], ['Unseen honest', CORPUS.unseenRowHonest]]) {
    for (const mode of ['gmail', 'gmail, file names not shown']) {
      const marked = [];
      for (const m of list) if ((await modes[mode](m)).overall.badge) marked.push(m.name);
      console.log(`${title} rows, ${mode}, marked: ${marked.length}/${list.length}  ${marked.join(', ')}`);
    }
  }

  // The same for the safe account rule (E36): the unseen ones came after a2386d2 (4 and 0 of 20), the rest is practice.
  for (const [title, list] of [['Safe account scams', CORPUS.freshSafeAccountScams], ['Honest warnings about them', CORPUS.freshSafeAccountWarnings],
    ['Unseen safe account scams', CORPUS.unseenSafeScams], ['Unseen honest bank messages', CORPUS.unseenSafeHonest]]) {
    let n = 0;
    for (const text of list) if ((await checked(text)).overall.badge) n++;
    console.log(`${title}, marked: ${n}/${list.length}`);
  }

  for (const [mode, scan] of Object.entries(modes)) {
    const alarms = [];
    for (const m of CORPUS.legit) {
      const v = await scan(m);
      if (v.overall && v.overall.badge) alarms.push({ m, v });
    }
    const misses = [];
    for (const m of CORPUS.scam) {
      const v = await scan(m);
      if (!(v.overall && v.overall.badge)) misses.push({ m, v });
    }

    const rows = { honest: [], scam: [] };
    if (mode !== 'full' && !mode.startsWith('gmail')) {
      for (const m of CORPUS.honestRows) { const v = await scan(m); if (v.overall.badge) rows.honest.push(`${m.name} [${v.overall.badge}]`); }
      for (const m of CORPUS.scamRows) { const v = await scan(m); if (v.overall.badge) rows.scam.push(`${m.name} [${v.overall.badge}]`); }
    }
    console.log(`\n=== ${mode} ===`);
    if (mode !== 'full' && !mode.startsWith('gmail')) {
      console.log(`Hard honest rows left alone: ${CORPUS.honestRows.length - rows.honest.length}/${CORPUS.honestRows.length}${rows.honest.map((n) => `\n  HARD FALSE ALARM ${n}`).join('')}`);
      console.log(`Paraphrased scams flagged: ${rows.scam.length}/${CORPUS.scamRows.length}  ${rows.scam.join(', ')}`);
    }
    console.log(`Legit left alone: ${CORPUS.legit.length - alarms.length}/${CORPUS.legit.length}`);
    for (const { m, v } of alarms) console.log(`  FALSE ALARM ${m.name} [${v.overall.badge}]\n${failing(v)}`);
    console.log(`Scams flagged: ${CORPUS.scam.length - misses.length}/${CORPUS.scam.length}`);
    for (const { m, v } of misses) {
      const s = v.threats.scam;
      console.log(`  MISS ${m.name} (scam score ${s ? s.score : '-'}, ${v.overall.level})${failing(v) ? '\n' + failing(v) : ''}`);
    }
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => {
    try { require('../server/lib/db').db.close(); } catch { /* never opened */ }
    for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
  });
