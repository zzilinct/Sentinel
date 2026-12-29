'use strict';
/**
 * Email accuracy check.
 *
 *   node scripts/evaluate-emails.js
 *   node scripts/evaluate-emails.js --set <file.json>    (or MAIL_SET=<file.json>) only that set, results per kind
 *   node scripts/evaluate-emails.js --set practice       the same with the practice mails below, to rehearse it
 *
 * A set is { "scam": [...], "legit": [...] }, each mail { name, kind, from, to, subject, preview, body, links,
 * attachments }: "to" is the reader's own address, "preview" what the list shows after the subject, "links" addresses or
 * { href, text }. A row is given the preview and never the body or the links; an opened mail the body and the links.
 * Only names are printed, so a set nobody has seen stays unseen.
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
 * "Reader known" is the same with the domain of the mailbox the mail is in, as the companion reads it from the page:
 * each mail once in a gmail.com mailbox and once in a company's, and mails of ownOrganisation in the sender's own.
 * Reports false alarms on ordinary mail and missed scams, and every mail marked in the list but not once opened.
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

const SET = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : process.env.MAIL_SET;

/** The practice mails with the fields of a set: an address of the reader's own, and what the list shows of each. */
function practiceSet() {
  const own = new Set(CORPUS.ownOrganisation);
  const as = (kind, list) => list.map((m, i) => ({ name: m.name, kind, from: m.from, subject: m.subject, body: m.body, attachments: m.attachments || [],
    to: 'reader@' + (own.has(m.name) ? address(m.from).split('@').pop() : i % 2 ? 'gmail.com' : 'hollis-and-pike.example'),
    preview: previewBody(m.body), links: m.body.match(/https?:\/\/[^\s<>"')]+/g) || [] }));
  return { scam: [...as('first', CORPUS.freshRowScams), ...as('second', CORPUS.practiceScams), ...as('third', CORPUS.unseenRowScams)],
    legit: [...as('first', CORPUS.freshRowHonest), ...as('second', CORPUS.practiceHonest), ...as('third', CORPUS.unseenRowHonest)] };
}

async function runSet(engine) {
  const set = SET === 'practice' ? practiceSet() : JSON.parse(fs.readFileSync(SET, 'utf8').replace(/^\uFEFF/, ''));
  // A field left out would quietly test less than the page shows.
  for (const list of ['scam', 'legit']) {
    if (!Array.isArray(set[list]) || !set[list].length) throw new Error(`The set has no "${list}" list`);
    set[list].forEach((m, i) => {
      for (const k of ['name', 'kind', 'from', 'to', 'subject', 'preview', 'body']) if (typeof m[k] !== 'string') throw new Error(`${list} mail ${i + 1}: "${k}" is missing or no text`);
      for (const k of ['links', 'attachments']) if (m[k] !== undefined && !Array.isArray(m[k])) throw new Error(`${list} mail ${i + 1}: "${k}" is no list`);
      if (!/@/.test(m.to)) throw new Error(`${list} mail ${i + 1}: "to" is no address`);
    });
  }
  const base = { research: false, mode: 'live', detail: 'compact' };
  const links = (m) => (m.links || []).map((l) => (typeof l === 'string' ? { href: l, text: '' } : { href: String(l.href || ''), text: String(l.text || '') }));
  // As extension/src/content/mail.js sends it: the domain of the reader's address, never the address.
  const seen = (m, reader = address(m.to).split('@').pop()) => ({ fromName: address(m.from) === m.from ? '' : displayName(m.from), fromAddress: address(m.from), subject: m.subject, reader });
  const row = (m, more) => engine.scanEmail({ ...seen(m), body: m.preview, links: [], attachments: m.attachments || [], ...more }, { ...base, preview: true });
  const opened = (m, more) => engine.scanEmail({ ...seen(m), body: m.body.slice(0, 6000), links: links(m), attachments: m.attachments || [], ...more }, base);
  const views = {
    'list (Gmail and Outlook, companion)': row,
    'list, file names not shown': (m) => row(m, { attachments: [] }),
    'list, reader not known': (m) => row(m, { reader: '' }),
    opened,
    'opened, reader not known': (m) => opened(m, { reader: '' }),
    'list as the Windows app reads it (no address)': (m) => engine.scanEmail({ fromName: displayName(m.from), subject: m.subject, body: m.preview }, { ...base, preview: true })
  };
  const marks = {};
  for (const [view, scan] of Object.entries(views)) {
    marks[view] = {};
    console.log(`\n=== ${view} ===`);
    for (const list of ['scam', 'legit']) {
      const kinds = new Map(), wrong = [], colours = {};
      marks[view][list] = [];
      for (const m of set[list]) {
        const { badge } = (await scan(m)).overall;
        const k = kinds.get(m.kind) || { all: 0, marked: 0 };
        k.all++;
        if (badge) { k.marked++; colours[badge] = (colours[badge] || 0) + 1; }
        kinds.set(m.kind, k);
        marks[view][list].push(Boolean(badge));
        if (Boolean(badge) !== (list === 'scam')) wrong.push(badge ? `${m.name} [${badge}]` : m.name);
      }
      const n = marks[view][list].filter(Boolean).length;
      console.log(`${list === 'scam' ? 'Scams' : 'Honest mails'} marked: ${n}/${set[list].length}  ${JSON.stringify(colours)}`);
      for (const [kind, k] of kinds) console.log(`    ${kind}: ${k.marked}/${k.all}`);
      console.log(`  ${list === 'scam' ? 'missed' : 'FALSE ALARMS'}: ${wrong.join(', ') || 'none'}`);
    }
  }
  const [list, open] = [marks['list (Gmail and Outlook, companion)'], marks.opened];
  for (const l of ['scam', 'legit']) console.log(`\n${l}: marked in the list, not once opened: ${set[l].filter((m, i) => list[l][i] && !open[l][i]).map((m) => m.name).join(', ') || 'none'}`);
}

async function main() {
  require('../server/seed').run({ quiet: true });
  const engine = require('../server/lib/scan/engine');
  if (SET) return runSet(engine);
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const base = { research: false, mode: 'live', detail: 'compact' };

  const modes = {
    full: (m) => engine.scanEmail({ from: m.from, replyTo: m.replyTo, subject: m.subject, body: m.body, attachments: m.attachments, reader: m.reader }, base),
    unaddressed: (m) => engine.scanEmail({ fromName: displayName(m.from), subject: m.subject, body: m.body, attachments: m.attachments }, base),
    gmail: (m) => engine.scanEmail({ fromName: displayName(m.from), fromAddress: address(m.from), subject: m.subject, body: previewBody(m.body), attachments: m.attachments, reader: m.reader }, { ...base, preview: true }),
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

  // Rows with an address, all practice by now. First measured unseen: the first set 18 and 3 of 30 (45ff0ec), the third 13 and
  // 2 of 30 (a2386d2). The figures here say nothing about mail the rules never saw.
  const own = new Set(CORPUS.ownOrganisation);
  const at = (reader) => (m) => ({ ...m, reader: reader && (own.has(m.name) ? address(m.from) : reader) });
  const READERS = [['', ''], [', reader at gmail.com', 'gmail.com'], [', reader at a company', 'hollis-and-pike.example']];
  const sets = [['First scam', CORPUS.freshRowScams], ['First honest', CORPUS.freshRowHonest], ['Second scam', CORPUS.practiceScams], ['Second honest', CORPUS.practiceHonest],
    ['Third scam', CORPUS.unseenRowScams], ['Third honest', CORPUS.unseenRowHonest]];
  for (const [title, list] of sets) {
    for (const mode of ['gmail', 'gmail, file names not shown', 'full']) {
      for (const [who, reader] of READERS) {
        const hit = [], not = [];
        for (const m of list.map(at(reader))) { const { badge } = (await modes[mode](m)).overall; (badge ? hit : not).push(badge ? `${m.name} [${badge}]` : m.name); }
        const scam = /scam/.test(title);
        console.log(`${title} set, ${mode}${who}, marked: ${hit.length}/${list.length}  ${scam ? 'not: ' + not.join(', ') : hit.join(', ')}`);
      }
    }
  }
  // The same for the mails below, and what opening a mail takes away.
  for (const [title, list] of [...sets, ['Legit', CORPUS.legit], ['Scam', CORPUS.scam]]) {
    for (const [who, reader] of READERS) {
      const lost = [];
      let row = 0, open = 0;
      for (const m of list.map(at(reader))) {
        const a = (await modes.gmail(m)).overall.badge, b = (await modes.full(m)).overall.badge;
        if (a) row++;
        if (b) open++;
        if (a && !b) lost.push(m.name);
      }
      console.log(`${title}${who}: marked in the list ${row}, opened ${open}, of ${list.length}; LOST ONCE OPENED ${lost.length} ${lost.join(', ')}`);
    }
  }

  // The same for the safe account rule (E36): the unseen ones came after a2386d2 (4 and 0 of 20), the rest is practice.
  for (const [title, list] of [['Safe account scams', CORPUS.freshSafeAccountScams], ['Honest warnings about them', CORPUS.freshSafeAccountWarnings],
    ['Practice safe account scams', CORPUS.safeScams], ['Practice honest bank messages', CORPUS.safeHonest],
    ['Unseen safe account scams', CORPUS.unseenSafeScams], ['Unseen honest bank messages', CORPUS.unseenSafeHonest]]) {
    const hit = [];
    for (const text of list) if ((await checked(text)).overall.badge) hit.push(text);
    console.log(`${title}, marked: ${hit.length}/${list.length}${/scam accounts?|scams$/.test(title) ? '' : hit.map((t) => `\n    ${t}`).join('')}`);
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
