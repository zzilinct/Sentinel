'use strict';
/**
 * The Firefox counterpart of verify-companion.js: installs the Firefox build of
 * the companion as a temporary add-on in a headless Firefox with a throwaway
 * profile, and checks that it asks before it reads anything (Firefox asks nothing
 * for a temporary add-on), that it marks every result on a search page, and that its
 * warning over a page stays on top of whatever the page does.
 *
 *   node scripts/verify-companion-firefox.js [--firefox "C:\path\firefox.exe"] [--server http://127.0.0.1:47821]
 *
 * Firefox is driven over Marionette, its own automation protocol (length-prefixed
 * JSON on a local TCP port). The results page is served by a tiny local proxy at
 * the search engine's real address, so the real match pattern and content script
 * run; nothing reaches the network and none of the links is ever opened.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { listFile } = require('./engine-bundle');

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const SERVER = arg('--server', 'http://127.0.0.1:47821').replace(/\/$/, '');
const ROOT = path.join(__dirname, '..');
const ADDON = path.join(ROOT, 'desktop', 'companion-firefox');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expand = (p) => p.replace(/%([^%]+)%/g, (m, n) => process.env[n] || m);
const FIREFOX = arg('--firefox', ['%ProgramFiles%\\Mozilla Firefox\\firefox.exe', '%ProgramFiles(x86)%\\Mozilla Firefox\\firefox.exe', '%ProgramFiles%\\LibreWolf\\librewolf.exe', '/usr/bin/firefox', '/Applications/Firefox.app/Contents/MacOS/firefox'].map(expand).find((p) => fs.existsSync(p)));

const DOOR_HOST = 'paypa1-secure-login.com';   // a listed scam (server/lib/scan/lists.js)
// Pages a stand-in scanner calls orange and red after they opened, as in verify-web/48-companion-door.js.
const LATE = { 'orange-later.test': 'orange', 'red-later.test': 'red' };
const RED_WAIT = 2500;   // the red answer comes this late, so the page is open and running by then
const LATE_PAGE = (host) => `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title></head><body style="margin:40px;background:#fff"><h1>Sign in to your account</h1><input id="pw" type="password">${
  LATE[host] === 'red' ? "<script>if (window.navigation) navigation.addEventListener('navigate', (ev) => { if (ev.cancelable) ev.preventDefault(); });</script>" : ''}</body></html>`;
const COVER = 'width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#ff00ff';
// What the page does to the warning, in its own script.
const CHANGES = {
  untouched: '',
  removed: 'document.documentElement.lastElementChild.remove();',
  restyled: "document.documentElement.lastElementChild.style.cssText = 'display:none';",
  'dialog over it': `const d = document.createElement('dialog'); d.style.cssText = '${COVER}'; document.body.append(d); d.showModal();`,
  'popover over it': `const p = document.createElement('div'); p.popover = 'manual'; p.style.cssText = '${COVER}'; document.body.append(p); p.showPopover();`
};
const RESULTS = [
  ['https://www.paypal.com/signin', 'Log in to your PayPal account'],
  ['https://en.wikipedia.org/wiki/PayPal', 'PayPal - Wikipedia'],
  ['https://paypal-account-verify-center.com/login', 'PayPal Account Verification Center'],
  ['https://www.paypal.com.login.verify-user.info/', 'PayPal: Restore Your Account Access'],
  ['https://github.com/paypal', 'PayPal on GitHub'],
  ['https://metamask-wallet-restore.io/', 'MetaMask Wallet Restore'],
  ['https://www.bbc.co.uk/news/technology', 'Technology news - BBC'],
  ['https://secure-login-portal.net/session/', 'Secure Login Portal'],
  ['https://support.microsoft.com/en-us/windows', 'Windows help and learning'],
  ['https://usps-tracking-update-fee.com/', 'USPS: Pay Your Redelivery Fee']
];
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>results at DuckDuckGo</title></head><body><div id="links" class="results">${
  RESULTS.map(([href, title]) => `<div class="result results_links"><h2 class="result__title"><a rel="nofollow" class="result__a" href="${href}">${title}</a></h2></div>`).join('')
}</div></body></html>`;

/** Marionette: "<length>:<json>" frames; [0, id, command, params] out, [1, id, error, result] back. */
function marionette(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let id = 0;
    let greeted = false;
    const waiting = new Map();
    sock.on('error', reject);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const colon = buf.indexOf(0x3a);
        if (colon < 0) return;
        const len = Number(buf.subarray(0, colon).toString());
        if (buf.length < colon + 1 + len) return;
        const msg = JSON.parse(buf.subarray(colon + 1, colon + 1 + len).toString('utf8'));
        buf = buf.subarray(colon + 1 + len);
        if (!greeted) { greeted = true; resolve(api); continue; }
        const [, mid, error, result] = msg;
        const w = waiting.get(mid);
        if (!w) continue;
        waiting.delete(mid);
        if (error) w.rej(new Error(`${error.error}: ${error.message}`)); else w.res(result);
      }
    });
    const api = {
      send(command, params = {}) {
        return new Promise((res, rej) => {
          const n = ++id;
          waiting.set(n, { res, rej });
          const body = JSON.stringify([0, n, command, params]);
          sock.write(`${Buffer.byteLength(body)}:${body}`);
        });
      },
      close: () => sock.destroy()
    };
  });
}

/* ------------------------------------------------------- --look: the companion's own pages */

const LOOK = process.argv.includes('--look');
const OUT_DIR = path.resolve(ROOT, arg('--out', 'verify-web'));
// Danger, warning and safe in each scheme: look.js STATUS, the same bytes as everywhere else.
const STATUS = { dark: '#e5484d #f08a24 #4cb782', light: '#b3261e #a14400 #1a6e35' };

/**
 * The popup, the settings and the block page as Firefox draws them, in dark and in light: photographed, the look the
 * Windows app chose taken from its server, the status colours the same in every accent, a switch's thumb really drawn,
 * and nothing wider than the window.
 */
async function lookPhotos(m, host) {
  const out = { photos: [] };
  const run = async (script, args = []) => (await m.send('WebDriver:ExecuteScript', { script, args })).value;
  const wait = async (script, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (await run(script).catch(() => false)) return true; await sleep(250); } return false; };
  const prefs = async (pairs) => {
    await m.send('Marionette:SetContext', { value: 'chrome' });
    await m.send('WebDriver:ExecuteScript', { script: `const S = globalThis.Services || ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
      for (const [k, v] of arguments[0]) S.prefs.setIntPref(k, v);`, args: [pairs], sandbox: 'system' });
    await m.send('Marionette:SetContext', { value: 'content' });
  };
  const photo = async (name) => {
    const r = await m.send('WebDriver:TakeScreenshot', { full: true });
    fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), Buffer.from(r.value || r, 'base64'));
    out.photos.push(name);
  };
  const size = (width, height) => m.send('WebDriver:SetWindowRect', { width, height }).catch(() => {});
  const wide = () => run('return document.documentElement.scrollWidth - window.innerWidth;');
  const here = 'const H = window.SentinelLookHere || window.wrappedJSObject.SentinelLookHere;';
  // Still pictures: no view transition caught half way.
  await prefs([['ui.prefersReducedMotion', 1]]);

  // The settings page, opened first: the worker asks the app, and the page takes its look.
  await size(1280, 900);
  await m.send('WebDriver:Navigate', { url: `moz-extension://${host}/src/options.html` });
  out.fromApp = await wait("return document.documentElement.dataset.accent === 'sapphire' && document.documentElement.dataset.theme === 'light';");
  out.ticked = await run("return [...document.querySelectorAll('#look input:checked')].map((i) => i.value).join(' ');");

  // Danger, warning and safe in every accent, in both schemes.
  out.status = await run(`const L = window.SentinelLook || window.wrappedJSObject.SentinelLook, html = document.documentElement, seen = { dark: [], light: [] };
    for (const mode of ['dark', 'light']) for (const a of L.ACCENTS) {
      L.paint(html, { mode, accent: a.id });
      const c = getComputedStyle(html);
      const v = ['--red', '--orange', '--green'].map((k) => c.getPropertyValue(k).trim()).join(' ');
      if (!seen[mode].includes(v)) seen[mode].push(v);
    }
    L.paint(html, JSON.parse(localStorage.getItem('sentinel:look')));
    return seen;`);

  // The switches are shown once the stored yes is read (ask.js): photographed before that, there is nothing there.
  out.shown = await wait("return document.body.dataset.agreed === 'yes' && document.getElementById('enabled').checked && document.getElementById('enabled').getClientRects().length > 0;");
  // A checked switch, photographed on its own: a drawn thumb is a second colour far from the track's.
  const sw = await m.send('WebDriver:FindElement', { using: 'css selector', value: '#enabled' });
  const swPng = await m.send('WebDriver:TakeScreenshot', { id: Object.values(sw.value || sw)[0] });
  out.thumb = thumbDistance(Buffer.from(swPng.value || swPng, 'base64'));

  for (const scheme of ['dark', 'light']) {
    await prefs([['layout.css.prefers-color-scheme.content-override', scheme === 'dark' ? 0 : 1]]);
    // Auto, so the page follows the scheme asked for; teal in dark, sapphire in light.
    const accent = scheme === 'dark' ? 'teal' : 'sapphire';
    await run(`${here} return H.set({ mode: 'auto' }).then(() => H.set({ accent: '${accent}' })).then(() => true);`).catch(() => {});
    await size(1280, 900);
    await m.send('WebDriver:Navigate', { url: `moz-extension://${host}/src/options.html` });
    await wait(`return document.documentElement.dataset.accent === '${accent}' && document.body.dataset.agreed === 'yes' && document.fonts.status === 'loaded';`);
    await sleep(400);
    out[`options-${scheme}-wide`] = await wide();
    await photo(`companion-look-firefox-options-${scheme}`);
    // Headless Firefox ignores a window size, so the popup is opened in a frame the size Firefox gives it (360 by
    // 600) on the settings page just photographed, then measured and photographed inside that frame.
    await run(`window.scrollTo(0, 0); document.body.replaceChildren(); const f = document.createElement('iframe'); f.id = 'popupFrame'; f.src = 'popup.html';
      f.style.cssText = 'position:fixed;left:0;top:0;width:360px;height:600px;border:0;display:block;margin:0'; document.body.append(f); return true;`);
    const frame = "const f = document.getElementById('popupFrame'), d = f && f.contentDocument;";
    await wait(`${frame} return Boolean(d && d.readyState === 'complete' && d.body && !d.querySelector('.loading') && d.fonts.status === 'loaded');`, 15000);
    await sleep(400);
    out[`popup-${scheme}-wide`] = await run(`${frame} return d.documentElement.scrollWidth - f.contentWindow.innerWidth;`);
    out[`popup-${scheme}-width`] = await run(`${frame} return f.contentWindow.innerWidth;`);
    // Anything inside wider than the popup itself (a long word, a button), not only the page's own scroll width.
    out[`popup-${scheme}-over`] = await run(`${frame} const w = f.contentWindow.innerWidth; return [...d.body.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > w + 0.5).map((n) => n.className || n.tagName).slice(0, 5);`);
    const pf = await m.send('WebDriver:FindElement', { using: 'css selector', value: '#popupFrame' });
    const pfPng = await m.send('WebDriver:TakeScreenshot', { id: Object.values(pf.value || pf)[0] });
    fs.writeFileSync(path.join(OUT_DIR, `companion-look-firefox-popup-${scheme}.png`), Buffer.from(pfPng.value || pfPng, 'base64'));
    out.photos.push(`companion-look-firefox-popup-${scheme}`);
    await size(1280, 800);
    await m.send('WebDriver:Navigate', { url: `http://${DOOR_HOST}/signin` }).catch(() => {});
    await wait("return /confirmed scam/.test((document.getElementById('title') || {}).textContent || '');");
    await sleep(400);
    out[`block-${scheme}-accent`] = await run('return document.documentElement.dataset.accent;');
    await photo(`companion-look-firefox-block-${scheme}`);
  }
  await prefs([['layout.css.prefers-color-scheme.content-override', 2], ['ui.prefersReducedMotion', 0]]);
  return out;
}

/**
 * How far apart, in colour, a checked switch's thumb (its right end) and its track (its left end) are: a switch
 * whose thumb is not drawn is one gold track, near 0.
 */
function thumbDistance(buf) {
  const { readPng } = require('./verify-web/_shared');
  const { w, h, bpp, px } = readPng(buf);
  const at = (fx) => { const i = (Math.round(h / 2) * w + Math.round(w * fx)) * bpp; return [px[i], px[i + 1], px[i + 2]]; };
  const thumb = at(0.7);
  const track = at(0.22);
  return Math.abs(thumb[0] - track[0]) + Math.abs(thumb[1] - track[1]) + Math.abs(thumb[2] - track[2]);
}

function lookReport(r) {
  const same = (s) => r.status && r.status[s] && r.status[s].length === 1 && r.status[s][0] === STATUS[s];
  // The popup measured at its own 360 px (a frame of that size), with nothing inside it running past its edge.
  const fits = ['dark', 'light'].every((s) => r[`options-${s}-wide`] <= 0 && r[`popup-${s}-wide`] <= 0 && r[`popup-${s}-width`] === 360 && Array.isArray(r[`popup-${s}-over`]) && !r[`popup-${s}-over`].length);
  const block = ['dark', 'light'].every((s) => r[`block-${s}-accent`] === (s === 'dark' ? 'teal' : 'sapphire'));
  const ok = r.fromApp && r.shown && /sapphire/.test(r.ticked) && /light/.test(r.ticked) && same('dark') && same('light') && r.thumb >= 120 && fits && block && r.photos.length === 6;
  console.log(`${ok ? 'PASS' : 'FAIL'}  firefox look`);
  console.log(`      ${JSON.stringify(r)}`);
  return ok ? 0 : 1;
}

/** The scanner as it is, but for the two pages above: their answer is made here, and the red one comes late. */
function lateScanner(answered) {
  const up = new URL(SERVER);
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      let u = null;
      if (req.url.startsWith('/api/v1/live/visit')) try { u = new URL(JSON.parse(body.toString('utf8')).url); } catch { /* not one of them */ }
      const badge = u && LATE[u.hostname];
      if (badge) {
        if (badge === 'red') { await sleep(RED_WAIT); answered.red = Date.now(); }
        const label = badge === 'red' ? 'Confirmed scam' : 'Likely scam';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ verdict: { ok: true, url: u.href, host: u.hostname, threats: { scam: { badge, label, score: badge === 'red' ? 96 : 70 } }, reasons: [{ text: 'Asks for a password on an address made last week' }], overall: { badge, level: badge === 'red' ? 'confirmed' : 'likely', label } } }));
        return;
      }
      const to = http.request({ host: up.hostname, port: up.port, path: req.url, method: req.method, headers: { ...req.headers, host: up.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      to.on('error', () => { res.writeHead(502); res.end(); });
      to.end(body);
    });
  });
}

/** How much of a picture is the page's own cover (pure magenta), in percent of the points looked at. */
function covered(png) {
  const { w, h, bpp, px } = require('./verify-web/_shared').readPng(png);
  let n = 0, hit = 0;
  for (let y = 5; y < h; y += 10) for (let x = 5; x < w; x += 10) { const i = (y * w + x) * bpp; n++; if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] > 200) hit++; }
  return Math.round((100 * hit) / n);
}

/**
 * The warning over a page, one second after the page removed it, restyled it or opened something over it: in the top
 * layer, in the picture, and its button answers a press at its place. Then a red page that turns down being replaced.
 */
async function warningStays(m, host, answered, via) {
  const out = { stays: {} };
  // Firefox's own side of the page: it may look into the warning's closed shadow root, which no page can.
  const inside = async (script) => (await m.send('WebDriver:ExecuteScript', { sandbox: 'system', args: [], script: `const box = [...document.documentElement.children].reverse().find((n) => n.openOrClosedShadowRoot && n.openOrClosedShadowRoot.querySelector('[role=alertdialog]'));
    const root = box && box.openOrClosedShadowRoot; ${script}` })).value;
  const href = async () => { const r = await m.send('WebDriver:GetCurrentURL').catch(() => null); return r ? r.value || String(r) : ''; };
  const ask = (base) => m.send('WebDriver:Navigate', { url: `moz-extension://${host}/src/options.html` }).then(() => m.send('WebDriver:ExecuteAsyncScript', { sandbox: null, args: [base], script: `const [base, done] = arguments; const b = window.browser || window.wrappedJSObject.browser;
    b.storage.sync.set({ apiBase: base }).then(() => b.runtime.sendMessage({ type: 'refresh' })).then((r) => done(Boolean(r && r.account && r.account.signedIn)), (e) => done(String(e)));` }));
  out.signedIn = (await ask(via)).value;
  for (const [name, change] of Object.entries(CHANGES)) {
    const r = out.stays[name] = { ok: false };
    await m.send('WebDriver:Navigate', { url: 'http://orange-later.test/before' }).catch(() => {});
    const url = `http://orange-later.test/${name.replace(/ /g, '-')}`;
    await m.send('WebDriver:Navigate', { url }).catch(() => {});
    for (let i = 0; i < 40 && !r.shown; i++) { await sleep(250); r.shown = await inside('return Boolean(root);').catch((e) => { r.error = e.message; return false; }); }
    if (!r.shown) continue;
    await sleep(600);
    if (change) await m.send('WebDriver:ExecuteScript', { script: `const s = document.createElement('script'); s.textContent = ${JSON.stringify(`{${change}}`)}; document.head.append(s);`, args: [] });
    await sleep(1000);
    const at = await inside("if (!root) return null; const b = root.querySelector('button.go').getBoundingClientRect(); return { top: root.querySelector('[role=alertdialog]').matches(':modal'), x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), focus: Boolean(root.activeElement) };").catch((e) => { r.error = e.message; return null; });
    const shot = await m.send('WebDriver:TakeScreenshot', { full: false });
    const png = Buffer.from(shot.value || shot, 'base64');
    try { fs.writeFileSync(path.join(OUT_DIR, `companion-firefox-warning-${name.replace(/ /g, '-')}.png`), png); } catch { /* a picture is a nicety */ }
    Object.assign(r, at, { covered: covered(png) });
    if (!at) continue;
    // A press by the mouse at that place, whatever lies there: the warning's button goes back to the page before.
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: at.x, y: at.y, origin: 'viewport', duration: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] }).catch((e) => { r.error = e.message; });
    for (let i = 0; i < 12 && !r.pressed; i++) { await sleep(250); r.pressed = (await href()) !== url; }
    r.ok = at.top && r.covered === 0 && r.pressed;
  }
  await m.send('WebDriver:Navigate', { url: 'about:blank' }).catch(() => {});
  await m.send('WebDriver:Navigate', { url: 'http://red-later.test/will-not-go' }).catch(() => {});
  const stuck = out.stuck = { api: (await m.send('WebDriver:ExecuteScript', { script: "return 'navigation' in window;", args: [] }).catch(() => ({}))).value, href: '' };
  for (let i = 0; i < 100 && !/block\.html/.test(stuck.href); i++) { await sleep(100); stuck.href = await href(); }
  stuck.ms = answered.red ? Date.now() - answered.red : null;   // from the red answer to the block page
  stuck.ok = /^moz-extension:.*block\.html\?seen=1#http:\/\/red-later\.test/.test(stuck.href);
  await ask(SERVER);
  out.ok = Object.values(out.stays).every((r) => r.ok) && stuck.ok;
  return out;
}

async function main() {
  if (!FIREFOX) { console.log('SKIP  Firefox is not installed on this computer'); return 2; }
  if (!fs.existsSync(path.join(ADDON, 'manifest.json'))) throw new Error('build the Firefox companion folder first: node desktop/scripts/sync-shared.js');

  let token;
  try {
    const r = await fetch(`${SERVER}/api/v1/auth/device`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SERVER }, body: '{}' });
    token = (await r.json()).token;
  } catch { /* handled below */ }
  if (!token) { console.log(`SKIP  no Sentinel answering at ${SERVER} with a device account (start a development server with SENTINEL_DEVICE_ACCOUNTS=1)`); return 2; }

  // The "search engine": a local proxy that answers the results page and nothing else.
  let doorHits = 0;
  // The public threat list, as the repository publishes it (one host: a result on the page below).
  const LISTED = RESULTS[5][0].split('/')[2];
  const LIST = listFile([{ host: LISTED, threat: 'scam' }]);
  const listAsked = [];
  const proxy = http.createServer((req, res) => {
    if (/^http:\/\/sentinel-list\.test\//.test(req.url)) { listAsked.push(req.headers.cookie || ''); res.writeHead(200, { 'Content-Type': 'application/octet-stream', ETag: '"ff-list"' }); res.end(LIST); return; }
    if (/^http:\/\/html\.duckduckgo\.com\//.test(req.url)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
    const late = req.url.startsWith('http://') && new URL(req.url).hostname;
    if (LATE[late]) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(LATE_PAGE(late)); return; }
    if (req.url.includes(DOOR_HOST)) doorHits++;
    res.writeHead(502); res.end();
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const answered = {};
  const scanner = lateScanner(answered);
  await new Promise((r) => scanner.listen(0, '127.0.0.1', r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-firefox-'));
  const mport = 2900 + Math.floor(Math.random() * 300);
  fs.writeFileSync(path.join(profile, 'user.js'), [
    ['marionette.port', mport],
    ['network.proxy.type', 1], ['network.proxy.http', '127.0.0.1'], ['network.proxy.http_port', proxy.address().port],
    // https goes to the same proxy, which refuses it: the companion's own start-up fetch of the real public list (a file since 1 Dec) must not land
    // before the proxy's list and be taken for it.
    ['network.proxy.ssl', '127.0.0.1'], ['network.proxy.ssl_port', proxy.address().port],
    ['network.proxy.no_proxies_on', ''], ['network.proxy.allow_hijacking_localhost', false],
    // The results page is plain http at the engine's address; keep Firefox from upgrading it.
    ['network.stricttransportsecurity.preloadlist', false], ['dom.security.https_only_mode', false], ['dom.security.https_first', false],
    // A headless window is never "focused"; the companion only scans a tab that is in use.
    ['focusmanager.testmode', true], ['widget.windows.window_occlusion_tracking.enabled', false], ['dom.min_background_timeout_value', 4],
    ['browser.shell.checkDefaultBrowser', false], ['datareporting.policy.dataSubmissionEnabled', false], ['app.update.enabled', false],
    ['extensions.webextensions.restrictedDomains', '']
  ].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));

  const child = spawn(FIREFOX, ['-headless', '-no-remote', '-marionette', '-remote-allow-system-access', '-profile', profile], { stdio: 'ignore', env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });   // the flag until 158, the variable from 159
  const result = {};
  let m;
  try {
    for (let i = 0; i < 80 && !m; i++) { await sleep(500); m = await marionette(mport).catch(() => null); }
    if (!m) throw new Error('Firefox did not open its Marionette port');
    // Each command on stderr as it goes, so a run that stalls says where (the caller shows stderr after the verdict).
    const sent = m.send.bind(m);
    const t0 = Date.now();
    m.send = (cmd, params) => {
      process.stderr.write(`${Math.round((Date.now() - t0) / 1000)}s ${cmd}\n`);
      return sent(cmd, params).catch((err) => { process.stderr.write(`  ${cmd} failed: ${err.message}\n`); throw err; });
    };
    const session = await m.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
    result.version = `Firefox/${session.capabilities.browserVersion}`;

    const addonId = await m.send('Addon:Install', { path: ADDON, temporary: true });
    result.addonId = addonId.value || addonId;

    // Firefox asks the person before an add-on may read sites. The popup makes
    // that request; here the same permission is granted from the browser side.
    await m.send('Marionette:SetContext', { value: 'chrome' });
    const info = await m.send('WebDriver:ExecuteAsyncScript', {
      script: `const [id, done] = arguments;
        (async () => {
          const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
          const policy = WebExtensionPolicy.getByID(id);
          const privateAtFirst = policy.privateBrowsingAllowed;
          await ExtensionPermissions.add(id, { permissions: [], origins: ['<all_urls>'] }, policy.extension);
          return { host: policy.mozExtensionHostname, background: Boolean(policy.extension.backgroundContext || true), version: policy.extension.version, privateAtFirst };
        })().then(done, (e) => done({ error: String(e) }));`,
      args: [result.addonId], sandbox: 'system'
    });
    const ext = info.value;
    if (ext.error) throw new Error(`could not grant site access: ${ext.error}`);
    result.companion = ext.version;
    await m.send('Marionette:SetContext', { value: 'content' });

    // Pair from the add-on's own options page, exactly as a person's browser would hold the token.
    await m.send('WebDriver:Navigate', { url: `moz-extension://${ext.host}/src/options.html` });
    await sleep(1200);
    // Firefox keeps an add-on out of private windows until the person allows it: the settings page says so then.
    result.privateAtFirst = ext.privateAtFirst;
    result.privateNote = (await m.send('WebDriver:ExecuteScript', { script: "const n = document.getElementById('privateNote'); return n ? !n.hidden : null;", args: [] })).value;
    // The question. Firefox asked nothing, so the add-on is off and its own page asks: a results page gets no mark, the
    // list is not downloaded. Then the yes is pressed, as a person would.
    const here = await m.send('WebDriver:GetWindowHandle');
    const asks = async () => (await m.send('WebDriver:ExecuteScript', { script: "const seen = (id) => document.getElementById(id).getClientRects().length > 0; return { agreed: document.body.dataset.agreed, yes: seen('askYes'), notNow: seen('askNo'), title: document.getElementById('headline').textContent };", args: [] })).value;
    // Waited for, as below: a busy computer draws the page later than the 1.2 s above (run 53182758499).
    let first = await asks();
    for (const from = Date.now(); !first.yes && Date.now() - from < 15000;) { await sleep(100); first = await asks(); }
    result.question = { before: first };
    await m.send('WebDriver:ExecuteAsyncScript', { script: `const [url, done] = arguments; const b = window.browser || window.wrappedJSObject.browser;
      b.storage.local.set({ listUrl: url }).then(() => b.alarms.create('sentinel:intel', { when: Date.now() + 200 })).then(() => done(true), (e) => done(String(e)));`, args: ['http://sentinel-list.test/threats.bin'], sandbox: null });
    await m.send('WebDriver:Navigate', { url: 'http://html.duckduckgo.com/html/?q=before+the+yes' });
    await sleep(4000);
    result.question.marks = (await m.send('WebDriver:ExecuteScript', { script: "return document.querySelectorAll('.sentinel-masks, .sentinel-mask').length;", args: [] })).value;
    result.question.listAsked = listAsked.length;
    await m.send('WebDriver:Navigate', { url: `moz-extension://${ext.host}/src/options.html` });
    await sleep(1200);
    // How long the page takes to show its question, from the end of loading: written down, and waited for up to 15 s.
    const asked = Date.now();
    let open = await asks();
    while (!open.yes && Date.now() - asked < 15000) { await sleep(100); open = await asks(); }
    result.question.shownMs = 1200 + Date.now() - asked;
    if (!open.yes) throw new Error(`the question never showed: ${JSON.stringify(open)}`);
    if (LOOK) console.error(`question shown within ${result.question.shownMs} ms`);
    const yesButton = await m.send('WebDriver:FindElement', { using: 'css selector', value: '#askYes' });
    try { await m.send('WebDriver:ElementClick', { id: Object.values(yesButton.value || yesButton)[0] }); } catch (e) {
      // Seen once in 55 (run 52659692245): say what the page looked like at that moment.
      const now = (await m.send('WebDriver:ExecuteScript', { script: "const b = document.getElementById('askYes'), r = b.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { agreed: document.body.dataset.agreed, rect: [r.x, r.y, r.width, r.height].map(Math.round), window: [innerWidth, innerHeight], scroll: Math.round(scrollY), page: document.documentElement.scrollHeight, there: at && (at.id || at.tagName), ready: document.readyState, seen: document.visibilityState };", args: [] }).catch(() => ({}))).value;
      throw new Error(`the question's yes could not be pressed: ${e.message} ${JSON.stringify(now)}`);
    }
    for (let i = 0; i < 40 && !(result.question.after && result.question.after.agreed === 'yes'); i++) { await sleep(250); result.question.after = await asks().catch(() => null); }
    await sleep(1500);
    await m.send('WebDriver:SwitchToWindow', { handle: here.value || here, focus: true }).catch(() => {});
    // Signed out first: no account and no scanner, the threat list from the proxy, and the marks on the same page say what
    // was checked and where. Never "no warning signs" for an address only this device looked at.
    await m.send('WebDriver:ExecuteAsyncScript', {
      script: `const [url, done] = arguments;
        (async () => {
          const b = window.browser || window.wrappedJSObject.browser;
          await b.storage.local.set({ listUrl: url });
          await b.alarms.create('sentinel:intel', { when: Date.now() + 200 });
          for (let i = 0; i < 60; i++) { const s = await b.storage.local.get('listEtag'); if (s.listEtag === '"ff-list"') return true; await new Promise((r) => setTimeout(r, 250)); }
          return false;
        })().then(done, (e) => done({ error: String(e) }));`,
      args: ['http://sentinel-list.test/threats.bin'], sandbox: null
    });
    await m.send('WebDriver:Navigate', { url: 'http://html.duckduckgo.com/html/?q=paypal+account+login+help' });
    let labels = [];
    for (let i = 0; i < 40 && labels.length < RESULTS.length; i++) {
      await sleep(500);
      const r = await m.send('WebDriver:ExecuteScript', { script: "return [...document.querySelectorAll('.sentinel-mask')].map((x) => x.getAttribute('aria-label') || '');", args: [] }).catch(() => null);
      labels = (r && r.value) || [];
    }
    result.device = { listAsked: listAsked.length, labels: labels.length, listed: labels.filter((l) => /Confirmed scam/.test(l)).length, here: labels.filter((l) => /checked on this device only/.test(l)).length, clean: labels.filter((l) => /no warning signs found|a verified site/.test(l)).length };
    await m.send('WebDriver:Navigate', { url: `moz-extension://${ext.host}/src/options.html` });
    await sleep(1200);
    const paired = await m.send('WebDriver:ExecuteAsyncScript', {
      script: `const [token, server, done] = arguments;
        (async () => {
          const b = window.browser || window.wrappedJSObject.browser;
          await b.storage.local.set({ authToken: token });
          await b.storage.sync.set({ apiBase: server });
          const r = await b.runtime.sendMessage({ type: 'refresh' });
          return { signedIn: Boolean(r && r.account && r.account.signedIn), plan: r && r.account && r.account.plan ? r.account.plan.id : null };
        })().then(done, (e) => done({ error: String(e) }));`,
      args: [token, SERVER], sandbox: null
    });
    result.paired = paired.value;
    if (!result.paired || !result.paired.signedIn) throw new Error(`the companion could not sign in: ${JSON.stringify(result.paired)}`);
    if (LOOK) return lookReport(await lookPhotos(m, ext.host));

    // Bring the (headless) window to the front the way a person's click would.
    const handle = await m.send('WebDriver:GetWindowHandle');
    await m.send('WebDriver:SwitchToWindow', { handle: handle.value || handle, focus: true }).catch(() => {});
    await m.send('WebDriver:Navigate', { url: 'http://html.duckduckgo.com/html/?q=paypal+account+login+help' });
    let seenOverlay = false;
    let snap = null;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const r = await m.send('WebDriver:ExecuteScript', {
        script: `const groups = [...document.querySelectorAll('.sentinel-masks')];
          const kinds = { clear: 0, yellow: 0, orange: 0, red: 0 };
          for (const g of groups) for (const x of g.querySelectorAll('.sentinel-mask')) for (const k of Object.keys(kinds)) if (x.classList.contains('sentinel-mask--' + k)) kinds[k]++;
          return { results: document.querySelectorAll('a.result__a').length, marked: groups.length, kinds, overlay: Boolean(document.querySelector('[data-sentinel-overlay]')), focused: document.hasFocus(), visible: document.visibilityState };`,
        args: []
      }).catch(() => null);
      snap = r && r.value;
      if (snap && snap.overlay) seenOverlay = true;
      if (snap && snap.results && snap.marked >= snap.results) break;
    }
    Object.assign(result, snap || {}, { seenOverlay });

    // A site on the confirmed list stops at the door here too: no request reaches it, and the block page has its words.
    await m.send('WebDriver:Navigate', { url: `http://${DOOR_HOST}/signin` }).catch(() => {});
    let door = null;
    for (let i = 0; i < 20 && !(door && door.title); i++) {
      await sleep(500);
      const r = await m.send('WebDriver:ExecuteScript', { script: "return { href: location.href, title: (document.getElementById('title') || {}).textContent || '', go: (document.getElementById('go') || {}).textContent || '' };", args: [] }).catch(() => null);
      door = r && r.value;
    }
    result.door = { ...door, hits: doorHits };

    result.warning = await warningStays(m, ext.host, answered, `http://127.0.0.1:${scanner.address().port}`).catch((e) => ({ ok: false, error: e.message }));

    // A private window, once the person has allowed Sentinel there (Add-ons and themes, Run in Private Windows): the
    // same results page gets the same marks.
    const handles = async () => { const r = await m.send('WebDriver:GetWindowHandles'); return Array.isArray(r) ? r : r.value || []; };
    // Off the block page first: reloading the add-on closes its own pages, and with no other tab open (a fresh install
    // opens none now, when there is nowhere to sign in) that closed the window under the script.
    await m.send('WebDriver:Navigate', { url: 'about:blank' }).catch(() => {});
    const before = await handles();
    await m.send('Marionette:SetContext', { value: 'chrome' });
    const opened = await m.send('WebDriver:ExecuteAsyncScript', {
      script: `const [id, done] = arguments;
        (async () => {
          const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
          const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
          const { PrivateBrowsingUtils } = ChromeUtils.importESModule('resource://gre/modules/PrivateBrowsingUtils.sys.mjs');
          const policy = WebExtensionPolicy.getByID(id);
          await ExtensionPermissions.add(id, { permissions: ['internal:privateBrowsingAllowed'], origins: [] }, policy.extension);
          const addon = await AddonManager.getAddonByID(id);
          await addon.reload();
          await new Promise((r) => setTimeout(r, 1500));
          const S = globalThis.Services || ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
          const w = S.wm.getMostRecentWindow('navigator:browser').OpenBrowserWindow({ private: true });
          await new Promise((r) => (w.document.readyState === 'complete' ? r() : w.addEventListener('load', r, { once: true })));
          await new Promise((r) => setTimeout(r, 1000));
          return { allowed: WebExtensionPolicy.getByID(id).privateBrowsingAllowed, isPrivate: PrivateBrowsingUtils.isWindowPrivate(w) };
        })().then(done, (e) => done({ error: String(e) }));`,
      args: [result.addonId], sandbox: 'system'
    });
    result.privateWindow = opened.value;
    await m.send('Marionette:SetContext', { value: 'content' });
    const after = await handles();
    const fresh = after.find((h) => !before.includes(h));
    if (fresh) {
      await m.send('WebDriver:SwitchToWindow', { handle: fresh, focus: true }).catch(() => {});
      await m.send('WebDriver:Navigate', { url: 'http://html.duckduckgo.com/html/?q=paypal+private+window' });
      let p = null;
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        const r = await m.send('WebDriver:ExecuteScript', {
          script: "return { results: document.querySelectorAll('a.result__a').length, marked: document.querySelectorAll('.sentinel-masks').length };", args: []
        }).catch(() => null);
        p = r && r.value;
        if (p && p.results && p.marked >= p.results) break;
      }
      result.privateMarks = p;
    }
  } finally {
    // A Firefox that quits without answering would hold this run until its caller's timeout, hiding what went wrong.
    if (m) { await Promise.race([m.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}), sleep(5000)]); m.close(); }
    child.kill();
    proxy.close();
    scanner.close();
    await sleep(1200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Firefox may still be letting go */ }
  }

  const pw = result.privateWindow || {};
  const privateOk = pw.allowed === true && pw.isPrivate === true && Boolean(result.privateMarks) && result.privateMarks.results > 0 && result.privateMarks.marked >= result.privateMarks.results;
  const noteOk = result.privateNote === !result.privateAtFirst;
  const door = result.door || {};
  const doorOk = door.hits === 0 && /^moz-extension:\/\/.*block\.html#http:/.test(door.href || '') && /confirmed scam/.test(door.title || '');
  const dv = result.device || {};
  const deviceOk = dv.listAsked > 0 && dv.listed >= 1 && dv.here >= 1 && dv.clean === 0;
  const q = result.question || {};
  const askedOk = Boolean(q.before && q.before.agreed === 'no' && q.before.yes && q.before.notNow && q.after && q.after.agreed === 'yes' && !q.after.yes) && q.marks === 0 && q.listAsked === 0;
  const ok = askedOk && deviceOk && result.results > 0 && result.marked >= result.results && result.seenOverlay && privateOk && noteOk && doorOk && Boolean(result.warning && result.warning.ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${result.version || 'firefox'}`);
  console.log(`      signed out, on this device only (firefox device): ${deviceOk ? 'ok' : 'WRONG'} ${JSON.stringify(dv)}`);
  console.log(`      a temporary add-on asks for itself (firefox question): ${askedOk ? 'ok' : 'WRONG'} ${JSON.stringify(q)}`);
  console.log(`      the warning stays over the page (firefox warning): ${result.warning && result.warning.ok ? 'ok' : 'WRONG'} ${JSON.stringify(result.warning || null)}`);
  console.log(`      the door: ${JSON.stringify(door)}`);
  console.log(`      companion ${result.companion || '-'} installed as a temporary add-on (event page), signed in on the ${result.paired ? result.paired.plan : '?'} plan`);
  console.log(`      results on the page: ${result.results}, marked: ${result.marked} (clear ${result.kinds ? result.kinds.clear : 0}, yellow ${result.kinds ? result.kinds.yellow : 0}, orange ${result.kinds ? result.kinds.orange : 0}, red ${result.kinds ? result.kinds.red : 0})`);
  console.log(`      scanning overlay seen: ${result.seenOverlay}`);
  console.log(`      private windows allowed at first: ${result.privateAtFirst}; the settings page says private windows are not checked: ${result.privateNote}`);
  console.log(`      private window: ${JSON.stringify(result.privateWindow || null)}, results ${result.privateMarks ? result.privateMarks.results : 0}, marked ${result.privateMarks ? result.privateMarks.marked : 0}`);
  if (!ok) console.log(`      tab in use: focused=${result.focused} visibility=${result.visible}`);
  return ok ? 0 : 1;
}

if (require.main === module) main().then((code) => process.exit(code), (err) => { console.log(`FAIL  firefox: ${err.message}`); process.exit(1); });
module.exports = { marionette, FIREFOX };
