'use strict';
/**
 * End-to-end runs only (scripts/desktop-core-qa.ps1 -Focus bigtree): what Windows file watching costs by itself, in a
 * bare node process, while another process makes 3000 small files in 30 folders. Each way of watching is measured three
 * times; the processor time is this process's own (the files are made by a child, so making them is not counted).
 *   node scripts/e2e-watch-bench.js <scratch folder>
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

if (process.argv[2] === 'make') {
  const root = process.argv[3];
  for (let d = 1; d <= 30; d++) {
    fs.mkdirSync(path.join(root, `d${d}`), { recursive: true });
    for (let f = 1; f <= 100; f++) fs.writeFileSync(path.join(root, `d${d}`, `f${f}.txt`), 'x');
  }
  process.exit(0);
}

const scratch = process.argv[2];
const arrival = require('../desktop/src/arrival');
let events = 0;
const count = () => { events++; };
const ways = {
  'no watch': () => () => {},
  'recursive, nothing done per event': (dir) => { const w = fs.watch(dir, { recursive: true }, count); return () => w.close(); },
  "recursive, the app's own filter (arrival.js)": (dir) => { const stop = arrival.watch(dir, true, () => {}); return stop; },
  'not recursive, the top folder only': (dir) => { const w = fs.watch(dir, { recursive: false }, count); return () => w.close(); },
  'not recursive, one watch per subfolder': (dir) => {
    const ws = [];
    for (let d = 1; d <= 30; d++) { fs.mkdirSync(path.join(dir, `d${d}`), { recursive: true }); ws.push(fs.watch(path.join(dir, `d${d}`), { recursive: false }, count)); }
    return () => ws.forEach((w) => w.close());
  }
};

async function once(name, round) {
  const dir = path.join(scratch, `${round}-${name.replace(/\W+/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  events = 0;
  const stop = ways[name](dir);
  await new Promise((r) => setTimeout(r, 500));
  const c0 = process.cpuUsage(); const t0 = Date.now();
  await new Promise((resolve) => spawn(process.execPath, [__filename, 'make', dir], { stdio: 'ignore' }).on('exit', resolve));
  await new Promise((r) => setTimeout(r, 3000));
  const c = process.cpuUsage(c0);
  stop();
  const cpu = (c.user + c.system) / 1000;
  console.log(`${name}: ${cpu.toFixed(0)} ms of processor time in ${Date.now() - t0} ms, ${events} events${events ? `, ${(cpu * 1000 / events).toFixed(0)} us each` : ''}`);
}

(async () => {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  console.log(`node ${process.version}`);
  for (let round = 1; round <= 3; round++) for (const name of Object.keys(ways)) await once(name, round);
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(0);
})();
