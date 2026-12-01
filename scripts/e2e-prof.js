'use strict';
/**
 * End-to-end runs only (scripts/desktop-core-qa.ps1 -Focus bigtree): where a .cpuprofile of Sentinel's main process
 * spent its time. Prints the totals ((program) is native code outside JavaScript: Node's own and Windows' work, such as
 * delivering file-change events) and the busiest functions by their own time.
 *   node scripts/e2e-prof.js <file.cpuprofile>
 */
const fs = require('fs');
const p = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const own = new Map();
let total = 0;
for (let i = 0; i < p.samples.length; i++) {
  const us = p.timeDeltas[i + 1] || 0;   // the time up to the next sample belongs to this one
  own.set(p.samples[i], (own.get(p.samples[i]) || 0) + us);
  total += us;
}
const rows = new Map();
for (const [id, us] of own) {
  const f = byId.get(id).callFrame;
  const key = f.functionName.startsWith('(') ? f.functionName : `${f.functionName || '(anonymous)'} ${f.url.split(/[\\/]/).slice(-2).join('/')}:${f.lineNumber + 1}`;
  rows.set(key, (rows.get(key) || 0) + us);
}
const ms = (us) => (us / 1000).toFixed(0);
const get = (k) => rows.get(k) || 0;
const js = total - get('(idle)') - get('(program)') - get('(garbage collector)') - get('(root)');
console.log(`window ${ms(total)} ms: idle ${ms(get('(idle)'))}, native (program) ${ms(get('(program)'))}, garbage collection ${ms(get('(garbage collector)'))}, JavaScript ${ms(js)}`);
[...rows].filter(([k]) => !k.startsWith('(')).sort((a, b) => b[1] - a[1]).slice(0, 12).forEach(([k, us]) => console.log(`${ms(us)} ms  ${k}`));
