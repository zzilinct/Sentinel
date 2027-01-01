'use strict';
/**
 * Measured, not changed: what a company named only in the subject is worth. GitHub's machines only.
 *   node subject.js --copy <checkout>       in this copy such a name gives the sender check (E01) nothing (variant A)
 *   node subject.js <today.json> <A.json>   counts, from two runs of marks.js
 * Variant A: it never counts. Variant B: it counts as today, but only when any other check of the mail fails or warns.
 * Also: how many marks are red, orange or yellow.
 */
const fs = require('fs'), path = require('path');
if (process.argv[2] === '--copy') {
  const f = path.join(process.argv[3], 'server/lib/scan/email.js'), s = fs.readFileSync(f, 'utf8'), line = "    if (!claimed) return pass('Sender does not claim a brand');";
  if (s.split(line).length !== 2) throw new Error('the sender check has changed');
  fs.writeFileSync(f, s.replace(line, "    if (!claimed || !(brandIn(from.name) || META_NAME.test(from.name))) return pass('Sender does not claim a brand');"));
  process.exit();
}
const [now, a] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))), VIEWS = ['list', 'opened', 'list-app', 'opened-app'];
const dull = (s) => String(s).replace(/\S+@\S+/g, '(address)').replace(/(\w)\.(?=\w)/g, '$1[.]');
const b = now.map((m, i) => Object.fromEntries(VIEWS.map((v) => [v, a[i][v].signs.length ? m[v] : a[i][v]])));
const sets = [...new Set(now.map((m) => `${m.set}|${m.label}`))];
for (const k of sets) {
  const at = now.map((m, i) => i).filter((i) => `${now[i].set}|${now[i].label}` === k), n = (l, v) => at.filter((i) => l[i][v].badge).length;
  console.log(`SUBJECT ${k.replace('|', ' ')} ${at.length}: ${VIEWS.map((v) => `${v} ${n(now, v)} / A ${n(a, v)} / B ${n(b, v)}`).join('; ')}`);
  console.log(`COLOUR ${k.replace('|', ' ')} ${at.length}: ${VIEWS.map((v) => `${v} red ${at.filter((i) => now[i][v].badge === 'red').length} orange ${at.filter((i) => now[i][v].badge === 'orange').length} yellow ${at.filter((i) => now[i][v].badge === 'yellow').length}`).join('; ')}`);
}
for (const [name, l] of [['A', a], ['B', b]]) now.forEach((m, i) => { if (m.set === 'real-en-locked') return; for (const v of VIEWS) if (m[v].badge && l[i][v].badge !== m[v].badge) console.log(`${l[i][v].badge ? 'PALER' : 'LOST'} ${name} ${m.set} ${m.label} ${v} ${m.id} ${m[v].badge}${l[i][v].badge ? ' to ' + l[i][v].badge : ''} | other signs: ${a[i][v].signs.join(' ') || 'none'} | ${m.label === 'honest' ? '' : dull(`${m.site} | ${m.subject}`)}`); });
now.forEach((m) => { if (m.label === 'honest' && m.set !== 'real-en-locked') for (const v of ['list', 'opened']) if (m[v].badge && m[v].badge !== 'yellow') console.log(`STRONG ${m.set} ${v} ${m.id} ${m[v].badge} ${m[v].score}: ${dull(m[v].why.map((w) => w.slice(0, 120)).join(' | ')).slice(0, 420)}`); });
