'use strict';
// What a folder watch costs in this process while 3000 small files are made under it by another process, so the
// creating is not counted. Variants: nothing watching, a recursive watch that does nothing, one that runs arrival.js's
// own filter, a recursive watch of the folder with arrival.js's real handler, and a watch of the top folder only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const base = process.argv[2] || process.env.RUNNER_TEMP || os.tmpdir();
const PROGRAM = /\.(exe|msi|msix|scr|com|pif|bat|cmd|ps1|vbs|vbe|js|jse|wsf|hta|jar|dll|cpl|lnk|reg)$/i;
const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1e6; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function make(root) {
  return new Promise((resolve) => spawn(process.execPath, [path.join(__dirname, 'make-tree.js'), root], { stdio: 'inherit' }).on('exit', resolve));
}

async function run(name, startWatch) {
  const root = fs.mkdtempSync(path.join(base, 'watchcost-'));
  let stat = { events: 0, ms: 0 };
  const w = startWatch(root, stat);
  await sleep(500);
  const c0 = cpu(); const t0 = Date.now();
  await make(path.join(root, 'tree'));
  await sleep(5000);
  const used = cpu() - c0;
  if (w) w.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`${name.padEnd(34)} cpu ${used.toFixed(2)} s over ${((Date.now() - t0) / 1000).toFixed(1)} s, ${stat.events} events, handler ${(stat.ms).toFixed(0)} ms`);
  return used;
}

const timed = (stat, fn) => (event, filename) => {
  const t = process.hrtime.bigint();
  stat.events++;
  fn(event, filename);
  stat.ms += Number(process.hrtime.bigint() - t) / 1e6;
};

(async () => {
  console.log(`node ${process.version} on ${os.platform()}, ${os.cpus().length} cpus (${os.cpus()[0].model}); base ${base}`);
  for (let round = 1; round <= 3; round++) {
    console.log(`-- round ${round}`);
    await run('nothing watching', () => null);
    await run('recursive, handler does nothing', (root, s) => fs.watch(root, { recursive: true }, timed(s, () => {})));
    await run('recursive, arrival filter', (root, s) => fs.watch(root, { recursive: true }, timed(s, (e, f) => { if (!f) return; const n = String(f); if (/[\\/]/.test(n) && !PROGRAM.test(n)) return; path.join(root, n); })));
    await run('top folder only', (root, s) => fs.watch(root, { recursive: false }, timed(s, () => {})));
  }
})();
