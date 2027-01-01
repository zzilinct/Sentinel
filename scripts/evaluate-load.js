'use strict';
/**
 * Does a large download hold anything up on a slow computer? The app's download check (desktop/src/downloads.js) goes
 * over made-up 500 MB files while a page moves in Edge (no window), all on one processor core that another program also
 * keeps half busy. Longest pauses of both are written down, next to the same seconds with no download.
 *
 *   start /affinity 1 node scripts/evaluate-load.js <folder of the released code> <work folder>
 *
 * Measures and prints; passes or fails nothing. Only for GitHub's Windows machines.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { fork, spawn, execFileSync } = require('child_process');
const MB = 1024 * 1024;
const SIZE = 500;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.argv[2] === '--busy') {
  // Half of a core, in short turns.
  const go = () => { const end = Date.now() + 20; while (Date.now() < end); setTimeout(go, 20); };
  go();
} else if (process.argv[2] === '--app') {
  const downloads = require(path.join(process.argv[3], 'desktop', 'src', 'downloads'));
  let last = performance.now();
  let gaps = [];
  setInterval(() => { const now = performance.now(); gaps.push(now - last); last = now; }, 10);
  let item = null;
  downloads._test.configure({ api: async () => ({ known: false }), onChecked: (i) => { item = i; }, onThreat: () => {}, log: () => {} });
  process.on('message', async (m) => {
    if (m === 'clear') { gaps = []; return process.send({}); }
    if (m === 'gaps') return process.send({ gaps });
    const at = Date.now();
    await downloads._test.scan(m.file, fs.statSync(m.file));
    process.send({ ms: Date.now() - at, read: item.read, label: item.label });
  });
} else main().catch((err) => { console.log(err.stack); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(), 2000));

/** Out of Windows' file cache: opened once without it, which drops what it holds of the file. */
function cold(file) {
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; $f = New-Object IO.FileStream('${file}', [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None, 4096, [IO.FileOptions]0x20000000); $f.Close()`]);
}
function readAll(file) {
  const at = Date.now();
  const fd = fs.openSync(file, 'r');
  const piece = Buffer.allocUnsafe(4 * MB);
  while (fs.readSync(fd, piece, 0, piece.length, null));
  fs.closeSync(fd);
  return Date.now() - at;
}

async function main() {
  const [released, work] = process.argv.slice(2).map((p) => path.resolve(p));
  fs.mkdirSync(work, { recursive: true });
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application', 'C:/Program Files/Microsoft/Edge/Application'].map((d) => path.join(d, 'msedge.exe')).find(fs.existsSync);
  const edgeDir = path.dirname(edge);
  const code = fs.readdirSync(edgeDir).map((d) => path.join(edgeDir, d, 'msedge.dll')).find(fs.existsSync);

  // Random bytes are what a packed installer, a film or a scanned report looks like; `code` is a program not packed.
  const kinds = { 'installer.exe': 'MZ inert', 'film.mp4': '\0\0\0 ftypmp42', 'report.pdf': '%PDF-1.7', 'setup.msi': Buffer.from('d0cf11e0a1b11ae1', 'hex'), 'program.exe': 'MZ inert' };
  const body = fs.readFileSync(code);
  for (const [name, head] of Object.entries(kinds)) {
    const fd = fs.openSync(path.join(work, name), 'w');
    for (let n = 0; n < SIZE; n += 10) fs.writeSync(fd, name === 'program.exe' ? body.subarray((n * MB) % (body.length - 10 * MB), (n * MB) % (body.length - 10 * MB) + 10 * MB) : crypto.randomBytes(10 * MB));
    const h = Buffer.from(head);
    fs.writeSync(fd, h, 0, h.length, 0);
    fs.closeSync(fd);
  }
  const probe = path.join(work, 'film.mp4');
  cold(probe);
  const first = readAll(probe);
  console.log(`Cold read of ${SIZE} MB: ${first} ms, again: ${readAll(probe)} ms (processors on this machine: ${require('os').cpus().length}, used: 1)`);

  let frames = [];
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') { res.setHeader('Content-Type', 'text/html'); return res.end(PAGE); }
    let s = '';
    req.on('data', (d) => { s += d; }).on('end', () => { frames.push(...JSON.parse(s)); res.end(); });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const browser = spawn(edge, ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${path.join(work, 'profile')}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  const busy = fork(__filename, ['--busy']);
  const apps = { released: fork(__filename, ['--app', released]), these: fork(__filename, ['--app', path.join(__dirname, '..')]) };
  const ask = (app, m) => new Promise((resolve) => { app.once('message', resolve); app.send(m); });
  const say = (g) => { const s = [...g].sort((a, b) => a - b); return s.length ? `longest ${Math.round(s[s.length - 1])} ms, 99 of 100 under ${Math.round(s[Math.floor(s.length * 0.99)])} ms, over 100 ms: ${s.filter((x) => x > 100).length} of ${s.length}` : 'nothing measured'; };
  const during = async (app, work2) => {
    await wait(1500); frames = []; await ask(app, 'clear');
    const r = await work2();
    await wait(1200);
    const { gaps } = await ask(app, 'gaps');
    return { r, app: say(gaps), browser: say(frames) };
  };
  try {
    await wait(20000);
    // Said, not assumed: on which processors each of them may run (1 is the first alone). Edge is put there if it is not.
    console.log(execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-Process msedge, node | ForEach-Object { $was = [int64]$_.ProcessorAffinity; if ($_.Name -eq 'msedge') { $_.ProcessorAffinity = 1 }; $_.Refresh(); \"$($_.Name) $($_.Id): processors $was, now $([int64]$_.ProcessorAffinity)\" }"], { encoding: 'utf8' }));
    for (let i = 0; i < 2; i++) { const q = await during(apps.these, () => wait(8000)); console.log(`No download\n    app: ${q.app}\n    browser: ${q.browser}`); }
    let cut = 0, all = 0;
    for (const name of Object.keys(kinds)) for (const [when, times] of [['released', 1], ['these', 4]]) for (let i = 0; i < times; i++) {
      const file = path.join(work, name);
      const fresh = new Date(Date.now() - i * 60000);
      fs.utimesSync(file, fresh, fresh);   // else the app knows it has seen this very file
      cold(file);
      const q = await during(apps[when], () => ask(apps[when], { file }));
      if (when === 'these') { all++; if (q.r.read < 1) cut++; }
      console.log(`${name}, ${when}: ${(q.r.ms / 1000).toFixed(1)} s, ${q.r.label}, read ${Math.round(q.r.read * 100)}%\n    app: ${q.app}\n    browser: ${q.browser}`);
    }
    console.log(`The 20 seconds ran out: ${cut} of ${all}`);
  } finally { for (const p of [busy, browser, ...Object.values(apps)]) p.kill(); server.close(); }
}

const PAGE = `<!doctype html><title>Load</title><style>div{width:200px;height:200px;background:#846;margin:20px}</style><div id="a"></div><p>${'Some lines to draw. '.repeat(400)}</p>
<script>let last=performance.now(),g=[];const f=(t)=>{const n=performance.now();g.push(n-last);last=n;a.style.transform='translateX('+(n/5%400)+'px)';requestAnimationFrame(f)};requestAnimationFrame(f);
setInterval(()=>{const s=g;g=[];fetch('/',{method:'POST',body:JSON.stringify(s)})},500)</script>`;
