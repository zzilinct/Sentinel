'use strict';
/**
 * Does the mouse wait for Sentinel's main process? (live-e2e.ps1 -Mode hold.) Sixty turns of the wheel, one about every 60 ms, while the
 * main process is made to stand still for 2 s. The reader's clock says when Windows handed each turn on ("W <wall> <t> <delta>").
 *
 * The rule, written before the first run: as this commit has it, no two turns inside the standstill are more than 150 ms apart
 * and half of them are no more than 15 ms further apart than outside it. With the hook of 1.25.0 half are 300 ms apart or more,
 * or the run proves nothing. And the watcher (stallwatch.js) names the function that stood still.
 *
 * node scripts/hold-check.js <frames.txt> [hooked]   hooked: this build still has the hook, so nothing is failed.
 */
const fs = require('fs');
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null);

function check(text) {
  const out = [];
  let s = null;
  for (const line of text.split(/\r?\n/)) {
    let m = /^# hold (\S+) (\S+) (\d+)/.exec(line);
    if (m) { out.push(s = { browser: m[1], arm: m[2], n: Number(m[3]), turns: [], held: null }); continue; }
    if (!s) continue;
    if ((m = /^# held ([\d.]+) ([\d.]+)/.exec(line))) s.held = [Number(m[1]), Number(m[2])];
    else if ((m = /^W \d+ ([\d.]+) /.exec(line))) s.turns.push(Number(m[1]));
  }
  for (const r of out) {
    const inside = [], outside = [];
    for (let i = 1; r.held && i < r.turns.length; i++) {
      const a = r.turns[i - 1], b = r.turns[i];
      if (a >= r.held[0] && b <= r.held[1]) inside.push(b - a);
      else if (b < r.held[0] || a > r.held[1]) outside.push(b - a);
    }
    Object.assign(r, { in: median(inside), max: inside.length ? Math.max(...inside) : null, count: inside.length, out: median(outside) });
    r.ok = r.arm === 'hook' ? r.in !== null && r.in >= 300 : r.count >= 15 && r.out !== null && r.max <= 150 && r.in <= r.out + 15;
  }
  return out;
}

module.exports = { check };
if (require.main === module) {
  const file = process.argv[2], hooked = process.argv[3] === 'hooked';
  const runs = check(fs.readFileSync(file, 'utf8'));
  for (const r of runs) console.log(`${r.ok || hooked ? 'ok  ' : 'FAIL'} ${r.browser}, ${r.arm === 'hook' ? 'with the old hook' : 'as built'}: main process still for ${r.held ? Math.round(r.held[1] - r.held[0]) : 'no'} ms; turns apart inside it: half ${Math.round(r.in)} ms, longest ${Math.round(r.max)} ms (${r.count}); outside it: half ${Math.round(r.out)} ms`);
  let told = '';
  try { told = fs.readFileSync(`${file}.stalls.txt`, 'utf8'); } catch { /* none */ }
  const named = (told.match(/^ {4}holdMain /gm) || []).length;
  console.log(`${named >= runs.length || hooked ? 'ok  ' : 'FAIL'} the watcher named the function that stood still ${named} times for ${runs.length} standstills`);
  process.exitCode = hooked || (runs.length && runs.every((r) => r.ok) && named >= runs.length) ? 0 : 1;
}
