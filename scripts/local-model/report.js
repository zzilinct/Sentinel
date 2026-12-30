'use strict';
/**
 * node report.js <folder of out.json files> [--at model:row:opened ...]
 * Without --at (development): the threshold per model and view, by the rule fixed before the first run:
 *   the lowest one at which the model marks at most 1 honest mail in each development set (38, 60 and 100 mails) and at most 2 of the 198.
 * With --at (final): counts at those thresholds.
 */
const fs = require('fs'), path = require('path');
const files = fs.readdirSync(process.argv[2], { recursive: true }).filter((f) => String(f).endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(process.argv[2], String(f)), 'utf8'))).filter((f) => f.model && f.out.length);
const at = process.argv.includes('--at') ? Object.fromEntries(process.argv.slice(process.argv.indexOf('--at') + 1).map((s) => { const [m, r, o] = s.split(':'); return [m, { row: +r, opened: +o }]; })) : null;
const med = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];

function threshold(rows, view) {
  const honest = rows.filter((r) => r.label === 'honest'), ok = (t) => {
    const hit = honest.filter((r) => r[view].p >= t), per = {};
    for (const r of hit) per[r.set] = (per[r.set] || 0) + 1;
    return hit.length <= 2 && Object.values(per).every((n) => n <= 1);
  };
  return [...new Set(rows.map((r) => r[view].p)), 1.1].sort((a, b) => a - b).find(ok);
}
// The chance that a scam is ranked above an honest mail.
function auc(rows, view) {
  const s = rows.filter((r) => r.label === 'scam'), h = rows.filter((r) => r.label === 'honest'); let n = 0;
  for (const a of s) for (const b of h) n += a[view].p > b[view].p ? 1 : a[view].p === b[view].p ? 0.5 : 0;
  return n / s.length / h.length;
}
module.exports = { threshold };
for (const model of [...new Set(files.map((f) => f.model))]) {
  const rows = files.filter((f) => f.model === model).flatMap((f) => f.out);
  for (const view of ['row', 'opened']) {
    const t = at ? at[model][view] : threshold(rows, view);
    console.log(`\n${model} ${view}: threshold ${t}, median ${med(rows.map((r) => r[view].ms))} ms`);
    for (const set of [...new Set(rows.map((r) => r.set))]) {
      const line = ['scam', 'honest', 'spam'].map((label) => {
        const l = rows.filter((r) => r.set === set && r.label === label); if (!l.length) return '';
        const n = (f) => l.filter(f).length;
        return `${label} ${l.length}: rules ${n((r) => r[view].rules)}, model ${n((r) => r[view].p >= t)}, either ${n((r) => r[view].rules || r[view].p >= t)} (at 0.5: ${n((r) => r[view].p >= 0.5)})`;
      }).filter(Boolean).join(' | ');
      console.log(`  ${set.padEnd(7)} rank ${auc(rows.filter((r) => r.set === set), view).toFixed(3)}  ${line}`);
    }
    if (process.argv.includes('--worst') || !at) console.log('  worst honest: ' + rows.filter((r) => r.label === 'honest').sort((a, b) => b[view].p - a[view].p).slice(0, 10).map((r) => `${r.id} ${r[view].p} ${r.title || ''}`).join('; '));
  }
}
