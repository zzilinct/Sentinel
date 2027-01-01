'use strict';
/**
 * What every check in scripts/verify-web/ shares: the command line, result reporting, a static file server, and a
 * headless Chrome driven over its DevTools pipe.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { cdpPipe, CANDIDATES, expand } = require('../verify-companion');

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const ROOT = path.join(__dirname, '..', '..');
const ONLY = arg('--only', 'site,motion,qr,companion,hover,warn,typed,practice,call,paypause,slow,real,sender').split(',');
const STATIC = path.resolve(ROOT, arg('--static', 'dist-static'));
const QR = path.resolve(ROOT, arg('--qr', 'qr-samples'));
const OUT = path.resolve(ROOT, arg('--out', 'verify-web'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const report = [];
function result(check, ok, detail) {
  report.push({ check, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${check}`);
  for (const line of [].concat(detail || [])) console.log(`      ${typeof line === 'string' ? line : JSON.stringify(line)}`);
}

/* ------------------------------------------------------------------ servers */

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.gz': 'application/gzip', '.glb': 'model/gltf-binary', '.txt': 'text/plain', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json' };

/** A static file server on 127.0.0.1 over the given folders ({ '/prefix/': dir }), logging every request. */
function serveFiles(mounts, extra = {}) {
  const log = [];
  const server = http.createServer((req, res) => {
    log.push(req.url);
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (extra[url]) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(extra[url]); return; }
    for (const [prefix, dir] of Object.entries(mounts)) {
      if (!url.startsWith(prefix)) continue;
      let file = path.join(dir, url.slice(prefix.length));
      if (!file.startsWith(dir)) break;
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) break;
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, log, base: `http://127.0.0.1:${server.address().port}` })));
}

/* ------------------------------------------------------------------ browser */

async function launch(extraArgs = []) {
  // SENTINEL_CHROME: a Chrome chosen for the run (verify-web.yml chrome_version); else the computer's own.
  const exe = [process.env.SENTINEL_CHROME, ...CANDIDATES.chrome.map(expand)].find((p) => p && fs.existsSync(p));
  if (!exe) throw new Error('Chrome is not installed here');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-verify-web-'));
  // The companion fetches its threat list from the repository's public threat-list branch (extension/src/lib/device.js). A check must not
  // depend on what the real list holds that day (it began to exist on 1 December 2026 at 21:03 UTC, and then held the very look-alike
  // names the checks use, so signed-out checks found them already listed). Nothing here reaches that address; a check that wants a
  // list serves its own (62-companion-device.js sets listUrl).
  const NO_LIST = 'MAP raw.githubusercontent.com 127.0.0.1:9';
  const rules = extraArgs.findIndex((a) => a.startsWith('--host-resolver-rules='));
  if (rules >= 0) extraArgs = extraArgs.map((a, i) => (i === rules ? `${a},${NO_LIST}` : a)); else extraArgs = [...extraArgs, `--host-resolver-rules=${NO_LIST}`];
  const child = spawn(exe, [
    // SENTINEL_HEADED: a window on the screen, for scripts/live-both.js on a GitHub desktop (never a person's computer).
    process.env.SENTINEL_HEADED ? '--start-maximized' : '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--window-size=1366,900', ...extraArgs, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const browser = cdpPipe(child);
  const version = await Promise.race([browser.send('Browser.getVersion'), sleep(90000).then(() => { throw new Error('Chrome did not answer on its DevTools pipe'); })]);
  // The companion does nothing until the person says yes (extension/src/options.html). Here that is said for them, right
  // after it loads; 80-companion-consent.js, which is about the question, passes ask: true to answer it itself.
  const send = browser.send.bind(browser);
  browser.send = async (method, params, sessionId) => {
    if (method !== 'Extensions.loadUnpacked') return send(method, params, sessionId);
    const { ask, ...rest } = params;
    const loaded = await send(method, rest, sessionId);
    let last = '';
    for (let i = 0; !ask && i < 40; i++) {
      const sw = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${loaded.id}/`));
      if (!sw) { last = 'no worker'; await sleep(250); continue; }
      const at = (await send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
      // The worker's target is there a moment before its extension APIs are.
      const said = await evalIn({ send }, at, "typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local.set({ agreed: 1 }).then(() => true) : 'no storage in it'").catch((e) => String(e.message || e));
      await send('Target.detachFromTarget', { sessionId: at });
      if (said === true) return loaded;
      last = String(said);
      await sleep(250);
    }
    if (!ask) throw new Error(`the companion loaded, but its yes could not be given: its worker never answered (${last})`);
    return loaded;
  };
  const close = async () => { child.kill(); await sleep(800); try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still letting go */ } };
  return { browser, version: version.product, close, profile, pid: child.pid };
}

async function evalIn(browser, sessionId, expression, opts = {}) {
  // A page that never answers (hung, or its renderer gone) fails the step that asked, with what it was asked, instead
  // of holding the whole run until the job's time runs out.
  let timer;
  const r = await Promise.race([
    browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...opts }, sessionId),
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`the page did not answer in 3 minutes: ${String(expression).slice(0, 120)}`)), 180000); })
  ]).finally(() => clearTimeout(timer));
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text);
  return r.result.value;
}

async function openPage(browser) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const sessionId = (await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await browser.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  await browser.send('Page.enable', {}, sessionId);
  return { targetId, sessionId };
}

async function goto(browser, sessionId, url, ready = 'true') {
  await browser.send('Page.navigate', { url }, sessionId);
  // One deadline for the whole wait: a page too busy to answer would otherwise hold each try for evalIn's 3 minutes.
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    await sleep(250);
    let timer;
    const ok = await Promise.race([
      evalIn(browser, sessionId, `location.href !== 'about:blank' && document.readyState === 'complete' && Boolean(${ready})`).catch(() => false),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, end - Date.now())); })
    ]).finally(() => clearTimeout(timer));
    if (ok) return;
  }
  const at = await Promise.race([evalIn(browser, sessionId, "[location.href, document.readyState, (document.body || {}).innerText?.slice(0, 200)].join(' | ')").catch((e) => e.message), sleep(5000)]);
  throw new Error(`${url} did not finish loading in a minute (or the page stopped answering): ${at || 'no answer'}`);
}

/** Everything a person would read on the page, closed shadow roots included (where the companion's warnings live). */
async function pageText(browser, sessionId) {
  const { root } = await browser.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
  const out = [];
  const walk = (n) => {
    if (n.nodeType === 3 && n.nodeValue.trim()) out.push(n.nodeValue.trim());
    if (n.nodeName === 'STYLE' || n.nodeName === 'SCRIPT') return;
    for (const c of [...(n.shadowRoots || []), ...(n.children || []), ...(n.contentDocument ? [n.contentDocument] : [])]) walk(c);
  };
  walk(root);
  return out.join(' ');
}

async function shot(browser, sessionId, name) {
  // A tab that is not in front draws no new frames, and its picture waits for one: minutes, or for ever (the companion's
  // install tab hid webchats-odd's chat and held it 25 minutes). So the tab is brought to the front first, as
  // Puppeteer's screenshot does, and a picture that still does not come is given up after 30 s, said, and the check goes on.
  let timer;
  try {
    await browser.send('Page.bringToFront', {}, sessionId).catch(() => {});
    const { data } = await Promise.race([browser.send('Page.captureScreenshot', { format: 'png' }, sessionId),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 30000); })]);
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  } catch (err) { if (err.message === 'timeout') console.log(`      no picture of ${name}: the tab drew nothing for 30 s (not in front?)`); /* a picture is a nicety */ } finally { clearTimeout(timer); }
}

async function typeText(browser, sessionId, text) {
  await browser.send('Input.insertText', { text }, sessionId);
}
async function pressEnter(browser, sessionId) {
  for (const type of ['keyDown', 'keyUp']) {
    await browser.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }, sessionId);
  }
}

/* ------------------------------------------------------------ shared by checks */

// A listed scam (server/lib/scan/lists.js) that the typed and paypause checks both flag.
const TYPED_PW = 'paypa1-secure-login.com';

/** Press a button by its words, wherever it is (the companion's notes live in a closed shadow root), as a real click. */
async function clickButton(browser, sessionId, text) {
  const { root } = await browser.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
  let found = null;
  const walk = (n) => {
    if (found) return;
    if (n.nodeName === 'BUTTON' && (n.children || []).some((c) => c.nodeType === 3 && c.nodeValue.trim() === text)) { found = n; return; }
    for (const c of [...(n.shadowRoots || []), ...(n.children || [])]) walk(c);
  };
  walk(root);
  if (!found) return false;
  const { model } = await browser.send('DOM.getBoxModel', { nodeId: found.nodeId }, sessionId);
  const q = model.content;
  const x = (q[0] + q[4]) / 2;
  const y = (q[1] + q[5]) / 2;
  for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
  return true;
}

// A stand-in here answers plain http on the https port too, which no site does: Chrome's upgrade to https then ends on an
// error page instead of falling back. companion-door proves the real shape, a site with nothing on 443.
const NO_UPGRADE = '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable';

/** "Continue anyway" on the block page, as a person does it; `ready` is what the opened page must then show. */
async function passBlock(browser, sessionId, ready = 'true') {
  const pressed = `(() => { const b = document.getElementById('pass'); if (!b || !b.onclick) return false; document.getElementById('more').open = true; b.click(); return true; })()`;
  let done = false;
  for (let i = 0; i < 80 && !done; i++) { await sleep(250); done = await evalIn(browser, sessionId, pressed).catch(() => false); }
  if (!done) throw new Error('the block page never offered Continue anyway');
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    if (await evalIn(browser, sessionId, `/^http/.test(location.href) && document.readyState === 'complete' && Boolean(${ready})`).catch(() => false)) return;
  }
  const where = await evalIn(browser, sessionId, `(async () => ({ href: location.href, text: document.body.innerText.slice(0, 160), rules: typeof chrome !== 'undefined' && chrome.declarativeNetRequest ? await chrome.declarativeNetRequest.getSessionRules() : null, tab: typeof chrome !== 'undefined' && chrome.tabs ? (await chrome.tabs.getCurrent()).id : null }))()`).catch((err) => err.message);
  throw new Error(`Continue anyway did not open the page: ${JSON.stringify(where)}`);
}

/* ---------------------------------------------------------------- real frames */

/** The pixels of a PNG as Chrome makes them (8 bits a channel, RGB or RGBA, not interlaced). */
function readPng(buf) {
  const zlib = require('zlib');
  let at = 8;
  let w = 0;
  let h = 0;
  let bpp = 4;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('ascii', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); bpp = body[9] === 6 ? 4 : 3; }
    if (type === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[to + x - bpp] : 0;
      const b = y ? px[to - stride + x] : 0;
      const c = x >= bpp && y ? px[to - stride + x - bpp] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[to + x] = raw[from + x] + add;
    }
  }
  return { w, h, bpp, px };
}

/* ------------------------------------------------- the real server, signed in */

/**
 * The real Sentinel server (server/index.js) on a free port, with a throwaway accounts file and its output (where
 * development prints the emails it would send) in <name>-server.log. PUBLIC_ORIGIN is this address, so the links in
 * those emails open here.
 */
// root: another checkout's server (perf-a11y measures main beside the branch with it).
async function startServer(name, env = {}, root = ROOT) {
  const net = require('net');
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), `sentinel-${name}-db-`));
  const logPath = path.join(OUT, `${name}-server.log`);
  const log = fs.openSync(logPath, 'w');
  const base = `http://127.0.0.1:${port}`;
  const dbPath = path.join(data, 'sentinel.db');
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    stdio: ['ignore', log, log],
    env: { ...process.env, NODE_ENV: 'development', PORT: String(port), HOST: '127.0.0.1', DB_PATH: dbPath, FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0', BILLING_MODE: 'demo', PUBLIC_ORIGIN: base, ...env }
  });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { await sleep(500); try { up = (await fetch(`${base}/api/v1/auth/config`)).ok; } catch { /* still starting */ } }
  const stop = async () => { child.kill(); await sleep(500); try { fs.rmSync(data, { recursive: true, force: true }); } catch { /* temp */ } };
  if (!up) { await stop(); throw new Error(`the Sentinel server did not start on ${base} (see ${name}-server.log)`); }
  return { base, dbPath, logPath, stop, log: () => fs.readFileSync(logPath, 'utf8') };
}

/** Every exception, console error and failed load on the page, collected as they happen. */
async function watchErrors(browser, sessionId) {
  const errors = [];
  browser.on('Runtime.exceptionThrown', (p, sid) => { if (!sid || sid === sessionId) errors.push(`exception: ${p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text}`); });
  browser.on('Runtime.consoleAPICalled', (p, sid) => { if ((!sid || sid === sessionId) && (p.type === 'error' || p.type === 'assert')) errors.push(`console.${p.type}: ${p.args.map((a) => a.value || a.description || '').join(' ')}`); });
  // Chrome logs every 4xx answer from the API as a failed load; those are answers the page shows in words (a wrong
  // password, a used link), not faults, so only other failed loads count.
  browser.on('Log.entryAdded', (p, sid) => {
    if ((!sid || sid === sessionId) && p.entry.level === 'error' && !(p.entry.source === 'network' && /status of 4\d\d/.test(p.entry.text) && /\/api\/v1\//.test(p.entry.url || ''))) errors.push(`${p.entry.source}: ${p.entry.text} ${p.entry.url || ''}`);
  });
  await browser.send('Runtime.enable', {}, sessionId);
  await browser.send('Log.enable', {}, sessionId);
  return errors;
}

/** A real click in the middle of the first element matching `selector`, after bringing it into view. */
async function clickSel(browser, sessionId, selector) {
  const at = await evalIn(browser, sessionId, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
    e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  if (!at) throw new Error(`nothing on the page matches ${selector}`);
  for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 }, sessionId);
}

/** A key pressed and let go, as the keyboard sends it (Tab, Escape, Enter, ArrowDown, or a letter with ctrl). */
async function pressKey(browser, sessionId, key, { ctrl = false, shift = false } = {}) {
  const codes = { Tab: 9, Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, ' ': 32 };
  const code = codes[key] || key.toUpperCase().charCodeAt(0);
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  const text = key === 'Enter' ? '\r' : key.length === 1 && !ctrl ? key : undefined;
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers, ...(text ? { text } : {}) }, sessionId);
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers }, sessionId);
}

/** Wait until `expression` is truthy in the page (up to `ms`), returning its last value. */
async function until(browser, sessionId, expression, ms = 15000) {
  let v = null;
  for (const end = Date.now() + ms; Date.now() < end;) {
    v = await evalIn(browser, sessionId, expression).catch(() => null);
    if (v) return v;
    await sleep(150);
  }
  return v;
}

// The feed list as the server has it, read from its source: these scripts must not load the server's database code.
const feedIds = () => [...fs.readFileSync(path.join(ROOT, 'server', 'lib', 'scan', 'feeds.js'), 'utf8').matchAll(/^\s*\{ id: '(\w+)', name:/gm)].map((m) => m[1]);

/** A throwaway server's lists marked as loaded, one left out when `missing` is set, so a scan is partly checked. Nothing is downloaded. */
function markLists(dbPath, missing) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath.replace(/\.db$/i, '-feeds.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const ids = feedIds();
  const put = db.prepare('INSERT INTO feed_status (source, fetched_at, entries, ok, error) VALUES (?, ?, 1, 1, NULL) ON CONFLICT(source) DO UPDATE SET ok = 1, entries = 1, error = NULL');
  for (const id of ids) put.run(id, Date.now());
  if (missing) db.prepare('DELETE FROM feed_status WHERE source = ?').run(ids[0]);
  db.close();
  return ids.length;
}

/**
 * Wait until what a scroll or a press set going on the page has ended, instead of a fixed time: nothing that ends is still
 * playing (endless motion is not waited for), GSAP is done, the falling mask has reached its place, and that has held for
 * 300 ms, so what a timer starts a moment later is waited for too. A page that never comes to rest is left after `most`
 * ms, the fixed wait this stands for. A 3D mask on the screen that is still being built is waited for first, `build` ms at
 * the most (without WebGL nothing is ever built, and nothing is waited for). True when the page came to rest.
 */
const atRest = (browser, sessionId, most = 1300, build = 6000) => evalIn(browser, sessionId, `(async () => {
  const M = window.SentinelMask3D, G = window.gsap;
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; };
  const building = () => M && M.state().builds.length && [...document.querySelectorAll('[data-mask3d]:not(.mask3d--ready)')].some(seen);
  const busy = () => document.getAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline && a.effect && Number.isFinite(a.effect.getComputedTiming().endTime))
    || (G && G.globalTimeline.getChildren(true, true, false).some((t) => t.isActive() && t.totalDuration() < 1e6))
    || (M && M.state().masks.some((m) => m.pose && m.onScreen && m.pose.p !== m.pose.to));
  const turn = () => new Promise((r) => setTimeout(r, 30));
  for (const t0 = performance.now(); building() && performance.now() - t0 < ${build};) await turn();
  const t0 = performance.now();
  for (let calm = t0; performance.now() - t0 < ${most};) {
    await turn();
    if (busy()) calm = performance.now(); else if (performance.now() - calm >= 300) return true;
  }
  return false;
})()`);

// Reload and wait for the NEW page (a marker on the old one must be gone) to be ready, or fail saying so: never a fixed sleep.
async function reloadAndWait(browser, sessionId, ready = "document.readyState === 'complete'", ms = 30000) {
  await evalIn(browser, sessionId, 'window.__beforeReload = true').catch(() => {});
  await browser.send('Page.reload', {}, sessionId);
  const ok = await until(browser, sessionId, `!window.__beforeReload && (${ready})`, ms);
  if (!ok) throw new Error(`the page was not ready ${ms / 1000} s after a reload (waiting for: ${ready})`);
}

module.exports = { arg, atRest, reloadAndWait, ROOT, STATIC, QR, OUT, sleep, report, result, TYPES, serveFiles, launch, evalIn, openPage, goto, pageText, shot, typeText, pressEnter, TYPED_PW, clickButton, passBlock, NO_UPGRADE,
  readPng, startServer, watchErrors, clickSel, pressKey, until, markLists };
