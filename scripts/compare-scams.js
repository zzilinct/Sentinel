'use strict';
// Proof only. node compare-scams.js <root> <out.json>: how every scam email and text is judged by that root's rules.
// node compare-scams.js --diff before.json after.json: every one whose warning got weaker.
const fs = require('fs'), os = require('os'), path = require('path');
const RANK = { null: 0, undefined: 0, yellow: 1, warn: 1, orange: 2, danger: 3, red: 3 };
async function main() {
  const [a, b, c] = process.argv.slice(2);
  if (a === '--diff') {
    const was = JSON.parse(fs.readFileSync(b)), is = JSON.parse(fs.readFileSync(c)), keys = Object.keys(was);
    if (keys.length !== Object.keys(is).length) throw new Error('not the same list');
    const weaker = keys.filter((k) => RANK[is[k][0]] < RANK[was[k][0]] || is[k][1] < was[k][1]);
    console.log(`COMPARE ${path.basename(b)} to ${path.basename(c)}: ${keys.length} judgements, ${keys.filter((k) => was[k][0]).length} warned before, ${keys.filter((k) => is[k][0]).length} after, weaker: ${weaker.length}`);
    for (const k of weaker) console.log(`COMPARE   ${k}: ${was[k]} to ${is[k]}`);
    return;
  }
  const root = path.resolve(a), db = path.join(os.tmpdir(), `compare-${process.pid}.db`);
  Object.assign(process.env, { NODE_ENV: 'test', DB_PATH: db, FEED_REFRESH_HOURS: '0' });
  require(`${root}/server/seed`).run({ quiet: true });
  const engine = require(`${root}/server/lib/scan/engine`), { judgeText } = require(`${root}/server/lib/scan/texts`);
  const { mailFromRow } = require(`${root}/desktop/src/watch.js`)._test;
  const { scam } = require('./evaluate-emails.json'), out = {};
  const src = fs.readFileSync(path.join(__dirname, '../tests/texts.test.js'), 'utf8');
  const texts = new Function(`${/const SCAMS = \[[\s\S]*?\n\];/.exec(src)[0]} return SCAMS;`)();
  const calls = fs.readFileSync(path.join(__dirname, '../tests/detection.test.js'), 'utf8').split('and in a text\'')[1];
  const banks = new Function(`return ${/of (\[\s*\[[\s\S]*?\]\s*\])\)/.exec(calls)[1]};`)();
  const name = (from) => (/^\s*"?([^"<]*?)"?\s*</.exec(from) || [0, from])[1], addr = (from) => (/<([^>]*)>\s*$/.exec(from) || [0, from])[1];
  const short = (s) => s.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const base = { research: false, mode: 'live', detail: 'compact' };
  const put = async (k, p) => { const v = await p; out[k] = [v.overall.badge || null, v.threats.scam ? v.threats.scam.score : 0]; };
  const mails = [...scam, ...banks.map(([n, body]) => ({ name: `call ${n}`, from: n, subject: `${n} alert`, body }))];
  for (const m of mails) {
    const n = name(m.from);
    if (m.from !== n) await put(`${m.name} / full`, engine.scanEmail({ from: m.from, replyTo: m.replyTo, subject: m.subject, body: m.body, attachments: m.attachments }, base));
    await put(`${m.name} / no address`, engine.scanEmail({ fromName: n, subject: m.subject, body: m.body, attachments: m.attachments }, base));
    await put(`${m.name} / gmail`, engine.scanEmail({ fromName: n, fromAddress: m.from !== n ? addr(m.from) : '', subject: m.subject, body: short(m.body) }, { ...base, preview: true }));
    await put(`${m.name} / preview`, engine.scanEmail({ fromName: n, subject: m.subject, body: short(m.body) }, { ...base, preview: true }));
    await put(`${m.name} / row`, engine.scanEmail(mailFromRow(`${n} ${m.subject} - ${short(m.body)} 9:14`), { ...base, preview: true }));
  }
  const all = [...texts.map(([k, from, text]) => [k, text, from]), ...mails.map((m) => [m.name, `${name(m.from)}: ${m.subject}. ${m.body}`])];
  for (const [k, text, own] of all) for (const from of new Set([own || '', '', '+1 212 736 5000', '72166'])) out[`${k} / text from "${from}"`] = [(judgeText({ from, text }).flag || {}).level || null, 0];
  fs.writeFileSync(b, JSON.stringify(out));
  try { require(`${root}/server/lib/db`).db.close(); fs.unlinkSync(db); } catch { /* gone with the machine */ }
}
main().catch((e) => { console.error(e); process.exit(1); });
