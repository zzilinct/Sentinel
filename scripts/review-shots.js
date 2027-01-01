'use strict';
/**
 * Screenshots of every page, the way a person sees them, for a human-eye review of the site and the web app.
 *
 *   node scripts/review-shots.js [--out shots] [--browser chrome|edge]
 *
 * Starts a throwaway Sentinel server (its own database, no threat-list downloads, no page research), signs a test
 * account up on it, and photographs each page with a headless browser at a desktop size and a phone size. Nothing
 * is opened on screen: meant for CI (.github/workflows/review-shots.yml), so it never runs on a person's computer.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const OUT = path.resolve(arg('--out', 'shots'));
const BROWSER = arg('--browser', 'chrome');
const ROOT = path.join(__dirname, '..');
const PORT = 48000 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const expand = (p) => p.replace(/%([^%]+)%/g, (m, n) => process.env[n] || m);
const CANDIDATES = {
  chrome: ['%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
  edge: ['%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe', '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/microsoft-edge']
};

// The pages, in the order a new person meets them. `wait` gives a scan time to finish.
const PAGES = [
  ['home', '/'], ['pricing', '/pricing'], ['download', '/download'], ['privacy', '/privacy'], ['terms', '/terms'], ['refunds', '/refunds'], ['recover', '/recover'],
  ['signup', '/signup', { anonymous: true }], ['login', '/login', { anonymous: true }], ['not-found', '/no-such-page'],
  ['app-overview', '/app'],
  ['app-week', '/app/week'],
  ['app-check-empty', '/app/check'],
  ['app-check-phishing', `/app/check?url=${encodeURIComponent('https://paypa1-secure-login.com/account/verify')}`, { wait: 6000 }],
  ['app-check-clean', `/app/check?url=${encodeURIComponent('https://www.wikipedia.org/')}`, { wait: 6000 }],
  ['app-history', '/app/history'], ['app-sites', '/app/sites'],
  ['app-protection', '/app/protection'], ['app-plan', '/app/plan'], ['app-settings', '/app/settings'], ['app-assistants', '/app/assistants'],
  ['call', '/call'], ['number', '/number'], ['practice', '/practice'],
  // The same pages with every fold open: the words inside one are read by people too.
  ['home-open', '/', { open: true, sections: ['#everywhere', '#how', '#security'] }], ['pricing-open', '/pricing', { open: true }], ['download-open', '/download', { open: true }]
];
// Name, width, height, phone, colour scheme: the site follows the system's light or dark setting, so both are photographed.
const SIZES = [['desktop', 1366, 900, false, 'dark'], ['phone', 390, 844, true, 'dark'], ['light', 1366, 900, false, 'light'], ['phone-light', 390, 844, true, 'light']];

/** Commands over the DevTools pipe; `onEvent`, if given, hears the browser's events (messages without an id). */
function cdpPipe(child, onEvent) {
  let id = 0;
  const waiting = new Map();
  let buf = '';
  child.stdio[4].on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (!msg.id) { if (onEvent) onEvent(msg); continue; }
      const w = waiting.get(msg.id);
      if (!w) continue;
      waiting.delete(msg.id);
      if (msg.error) w.rej(new Error(msg.error.message)); else w.res(msg.result);
    }
  });
  return (method, params = {}, sessionId) => new Promise((res, rej) => {
    const n = ++id;
    waiting.set(n, { res, rej });
    child.stdio[3].write(`${JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
  });
}

let dbFile = null;
async function startServer() {
  const db = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-shots-'));
  dbFile = path.join(db, 'sentinel.db');
  const child = spawn(process.execPath, [path.join(process.env.SENTINEL_ROOT || ROOT, 'server', 'index.js')], {
    env: { ...process.env, NODE_ENV: 'development', PORT: String(PORT), DB_PATH: path.join(db, 'sentinel.db'), FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0', BILLING_MODE: 'demo', SESSION_SECRET: 'review-shots-secret-000000000000000000000' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    try { if ((await fetch(`${BASE}/api/v1/auth/config`)).ok) return child; } catch { /* not yet */ }
  }
  child.kill();
  throw new Error(`server did not start:\n${out}`);
}

const PASSWORD = 'Review-Sentinel-2026!';
/** A test account on the throwaway server, on the Max plan (demo billing), so every page shows its full self. */
async function signUp() {
  const email = `review-${Date.now()}@example.com`;
  const post = (p, body, cookie) => fetch(`${BASE}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  const r = await post('/api/v1/auth/signup', { email, password: PASSWORD, firstName: 'Alex', ageConfirmed: true, termsAccepted: true });
  if (!r.ok) throw new Error(`sign-up was refused: ${r.status} ${await r.text()}`);
  // Signing up signs nobody in: a session of its own, for the calls below.
  const s = await post('/api/v1/auth/login', { email, password: PASSWORD });
  if (!s.ok) throw new Error(`sign-in was refused: ${s.status} ${await s.text()}`);
  const cookie = (s.headers.getSetCookie ? s.headers.getSetCookie() : [s.headers.get('set-cookie')]).filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  await post('/api/v1/billing/plan', { plan: 'max' }, cookie);
  await seedWeek(post, cookie, email);
  return email;
}

/** The Monday 00:00 UTC that starts the week holding `t`, as server/lib/plans.js weekStart counts it. */
const weekStart = (t = Date.now()) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); };
let seeded = null;

/**
 * Your week (server/lib/week.js) with something in it. This week's counts come through the real endpoints: live
 * scanning checks a few results and a page, and the Windows app's numbers arrive the way the app hands them over.
 * The three weeks before cannot be made to happen now, so they are written straight into this throwaway database,
 * into the same counters a real account's past weeks come from.
 */
async function seedWeek(post, cookie, email) {
  const live = await post('/api/v1/live/batch', { urls: ['https://paypa1-secure-login.com/account/verify', 'https://github.com/', 'https://www.wikipedia.org/', 'https://www.bbc.co.uk/news', 'https://example.com/'], mode: 'fast' }, cookie);
  const visit = await post('/api/v1/live/visit', { url: 'https://paypa1-secure-login.com/account/verify', mode: 'fast' }, cookie);
  const app = await post('/api/v1/week/count', { counts: { files_checked: 37, files_quarantined: 1, commands_stopped: 1, chat_checked: 212, chat_flagged: 2 } }, cookie);
  if (!live.ok || !visit.ok || !app.ok) throw new Error(`your week could not be filled in: ${live.status} ${visit.status} ${app.status} ${await app.text()}`);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const { id } = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    const thisWeek = weekStart();
    // Kept so weekCheck can fill the week in again if a Monday 00:00 UTC passed in between (run 42536746858 began on a
    // Sunday night and checked Monday: this week was empty and the quarantined file had become last week's news).
    seeded = { week: thisWeek, again: () => seedWeek(post, cookie, email) };
    // OR REPLACE: filled in again a week later, the "weeks before" overlap the ones written the first time.
    const put = db.prepare('INSERT OR REPLACE INTO usage_counters (user_id, week, metric, used) VALUES (?, ?, ?, ?)');
    const past = [
      { live_links: 412, live_flagged: 1, files_checked: 25, chat_checked: 160 },
      { live_links: 288, files_checked: 12, chat_checked: 95, commands_stopped: 1 },
      { live_links: 530, live_flagged: 3, files_checked: 41, chat_checked: 240, chat_flagged: 1, wallet_swaps: 1 }
    ];
    past.forEach((counts, i) => {
      for (const [metric, n] of Object.entries(counts)) put.run(id, thisWeek - (3 - i) * 7 * 24 * 60 * 60 * 1000, metric, n);
    });
  } finally { db.close(); }
}

/** Sign in through the real form, as a person would, so the browser holds a real session. */
async function signIn(send, email) {
  const { targetId } = await send('Target.createTarget', { url: BASE + '/login' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  // As a person would: wait until Sign in can be pressed. The page enables it once its script has bound the form.
  const started = Date.now();
  let ready = { value: false };
  for (let i = 0; i < 120 && ready.value !== true; i++) {
    await sleep(250);
    ({ result: ready } = await send('Runtime.evaluate', { expression: "(() => { const b = document.querySelector('[data-form] button[type=submit]'); return Boolean(b && !b.disabled); })()" }, sessionId));
  }
  if (ready.value !== true) { await send('Target.closeTarget', { targetId }); throw new Error('the sign-in button never became ready'); }
  console.log(`sign-in form ready after ${Date.now() - started} ms`);
  await send('Runtime.evaluate', { expression: `(() => { const f = document.querySelector('[data-form]'); f.email.value = ${JSON.stringify(email)}; f.password.value = ${JSON.stringify(PASSWORD)}; f.requestSubmit(); })()` }, sessionId);
  // A slow runner can take a while to answer: wait for the app rather than a fixed time.
  let result = { value: '' };
  for (let i = 0; i < 30 && !String(result.value).startsWith('/app'); i++) {
    await sleep(500);
    ({ result } = await send('Runtime.evaluate', { expression: 'location.pathname' }, sessionId));
  }
  if (!String(result.value).startsWith('/app')) {
    // Say what the page said, so a failed run explains itself.
    const { result: why } = await send('Runtime.evaluate', { returnByValue: true, expression: `JSON.stringify({ url: location.href, note: (document.querySelector('[data-note]') || {}).textContent || '', toast: [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '), fields: [...document.querySelectorAll('.field__error')].map((t) => t.textContent).filter(Boolean).join(' | '), ready: document.readyState, type: document.contentType, body: document.body ? document.body.innerText.slice(0, 160) : '', nav: (performance.getEntriesByType('navigation')[0] || {}).type })` }, sessionId);
    await send('Target.closeTarget', { targetId });
    throw new Error(`sign-in did not reach the app: ${why.value}`);
  }
  await send('Target.closeTarget', { targetId });
}

async function main() {
  const exe = (CANDIDATES[BROWSER] || []).map(expand).find((p) => fs.existsSync(p));
  if (!exe) throw new Error(`${BROWSER} is not installed here`);
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startServer();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-shots-profile-'));
  const browser = spawn(exe, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const send = cdpPipe(browser);
  try {
    // signIn waits for the form to be ready, so the first attempt should do. A retry is still allowed for a runner
    // hiccup, and the count is logged so a regression shows instead of hiding.
    const email = await signUp();
    for (let attempt = 1; ; attempt++) {
      try { await signIn(send, email); console.log(`signed in on attempt ${attempt}`); break; } catch (err) {
        if (attempt >= 3) throw err;
        console.log(`sign-in attempt ${attempt} failed (${err.message}); trying again`);
        await sleep(2000 * attempt);
      }
    }
    // Signed-out pages are photographed in a separate, empty browser context.
    const { browserContextId: anonymous } = await send('Target.createBrowserContext', {});
    for (const [size, width, height, mobile, scheme] of SIZES) {
      for (const [name, url, opt = {}] of PAGES) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', ...(opt.anonymous ? { browserContextId: anonymous } : {}) });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Page.enable', {}, sessionId);
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, sessionId);
        await send('Page.navigate', { url: BASE + url }, sessionId);
        await sleep(opt.wait || 2500);
        // The whole page, top to bottom, as someone scrolling it would see it (capped for very long pages).
        // Scroll-triggered reveals are shown, and an app page whose content scrolls inside its own panel is laid out
        // at full height, so the photograph holds what someone scrolling would see.
        const { result: inner } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
          document.querySelectorAll('[data-reveal], [data-split], [data-pipeline]').forEach((el) => el.classList.add('is-in', 'is-visible'));
          if (${Boolean(opt.open)}) document.querySelectorAll('main details').forEach((d) => { d.open = true; });
          let tallest = document.documentElement.scrollHeight;
          for (const el of document.querySelectorAll('main, .main, .app__main, [data-view], .view')) {
            if (el.scrollHeight > el.clientHeight + 20) { el.style.overflow = 'visible'; el.style.height = 'auto'; el.style.maxHeight = 'none'; tallest = Math.max(tallest, el.scrollHeight + el.getBoundingClientRect().top); }
          }
          document.documentElement.style.height = 'auto'; document.body.style.height = 'auto'; document.body.style.overflow = 'visible';
          return tallest;
        })()` }, sessionId);
        // Long enough for the slowest entrance (headings rise over a second, after a stagger).
        await sleep(2500);
        const { cssContentSize } = await send('Page.getLayoutMetrics', {}, sessionId);
        const full = Math.min(Math.ceil(Math.max(cssContentSize.height, Number(inner.value) || 0)), 9000);
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.max(height, full), scale: 1 } }, sessionId);
        fs.writeFileSync(path.join(OUT, `${size}-${name}.png`), Buffer.from(shot.data, 'base64'));
        console.log(`${size}-${name}.png  ${width}x${Math.max(height, full)}`);
        // A long page also in screen-sized parts, which can be looked at without shrinking the whole page to fit.
        if (full > height * 2) {
          for (let y = 0, i = 1; y < full; y += height * 1.5, i++) {
            const part = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y, width, height: Math.min(height * 1.5, full - y), scale: 1 } }, sessionId);
            fs.writeFileSync(path.join(OUT, `${size}-${name}-part${i}.png`), Buffer.from(part.data, 'base64'));
          }
        }
        // Sections by name, for a page longer than the cap above.
        for (const sel of opt.sections || []) {
          const { result: box } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { y: r.top + scrollY, height: r.height }; })()` }, sessionId);
          if (!box.value) continue;
          const part = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: box.value.y, width, height: box.value.height, scale: 1 } }, sessionId);
          fs.writeFileSync(path.join(OUT, `${size}-${name}-${sel.slice(1)}.png`), Buffer.from(part.data, 'base64'));
        }
        await send('Target.closeTarget', { targetId });
      }
    }
    // The opening, frame by frame, on the site and in the app (it never plays for a test browser unless asked).
    for (const [name, url] of [['site', '/?intro=1'], ['app', '/app?intro=1']]) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
      // CI's Windows has animations off, which browsers report as reduced motion: these frames are about the motion.
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, sessionId);
      await send('Page.navigate', { url: BASE + url }, sessionId);
      // The clock starts when the sheet is down (intro.js has run), not when the navigation was asked for.
      for (let i = 0; i < 150; i++) {
        try {
          const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: "Boolean(document.querySelector('.intro-cover'))" }, sessionId);
          if (result.value) break;
        } catch { /* the new page is not attached yet */ }
        await sleep(20);
      }
      const started = Date.now();
      for (const at of [120, 350, 550, 750, 950, 1250, 1600, 2400]) {
        await sleep(Math.max(0, at - (Date.now() - started)));
        const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
        fs.writeFileSync(path.join(OUT, `intro-${name}-${String(at).padStart(4, '0')}ms.png`), Buffer.from(shot.data, 'base64'));
      }
      console.log(`intro-${name}: 8 frames`);
      await send('Target.closeTarget', { targetId });
    }
    // The hero arriving on a phone (home.css), frame by frame.
    {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'prefers-color-scheme', value: 'dark' }] }, sessionId);
      await send('Page.navigate', { url: BASE + '/' }, sessionId);
      const t0 = Date.now();
      for (const ms of [1400, 2000, 2600, 3200, 3800, 4800]) {
        await sleep(Math.max(0, ms - (Date.now() - t0)));
        const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
        fs.writeFileSync(path.join(OUT, `arrive-phone-${String(ms).padStart(4, '0')}ms.png`), Buffer.from(shot.data, 'base64'));
      }
      console.log('arrive-phone: 6 frames');
      await send('Target.closeTarget', { targetId });
    }
    // Each app page's entrance, caught mid-way: open the overview, then click through the sidebar.
    {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, sessionId);
      await send('Page.navigate', { url: BASE + '/app' }, sessionId);
      await sleep(3000);
      for (const route of ['week', 'protection', 'scan', 'threats', 'history', 'sites', 'plan', 'security', 'assistants', 'home']) {
        await send('Runtime.evaluate', { expression: `document.querySelector('.side__link[data-route="${route}"]').click()` }, sessionId);
        const t0 = Date.now();
        // The wipe from the link is over by about 420 ms; tiles and counts are still moving at 450 ms.
        for (const at of [90, 220, 450]) {
          await sleep(Math.max(0, at - (Date.now() - t0)));
          const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
          fs.writeFileSync(path.join(OUT, `motion-${route}-${at}ms.png`), Buffer.from(shot.data, 'base64'));
        }
        await sleep(1400);
      }
      console.log('motion: entrances photographed');
      // Toasts, as the island: one opening, a second morphing out of it, then the island folding away.
      const island = async (name) => {
        const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 383, y: 0, width: 1000, height: 160, scale: 1 } }, sessionId);
        fs.writeFileSync(path.join(OUT, `motion-island-${name}.png`), Buffer.from(shot.data, 'base64'));
      };
      await send('Runtime.evaluate', { expression: "UI.toast('Copied. Paste it into the browser\\'s address bar.', 'success', 1600)" }, sessionId);
      for (const at of [60, 180, 600]) { await sleep(at === 60 ? 60 : at === 180 ? 120 : 420); await island(`open-${at}ms`); }
      await send('Runtime.evaluate', { expression: "UI.toast('One file at a time. This one is still being checked, so the next one waits until it is done.', 'info', 1200)" }, sessionId);
      for (const at of [120, 600]) { await sleep(at === 120 ? 120 : 480); await island(`morph-${at}ms`); }
      await sleep(1000);
      await island('closing');
      await sleep(900);
      await island('gone');
      console.log('motion: island photographed');
      await send('Target.closeTarget', { targetId });
    }
    // A real pointer moved round the home page, photographed as it goes.
    {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'prefers-color-scheme', value: 'dark' }] }, sessionId);
      // A headless browser has no mouse to report; say there is one, as a desktop browser would.
      await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /hover: hover|pointer: fine/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q); })();` }, sessionId);
      await send('Page.navigate', { url: BASE + '/' }, sessionId);
      await sleep(4500);
      let at = { x: 1300, y: 860 };
      const move = async (x, y, steps = 12) => {
        for (let i = 1; i <= steps; i++) {
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + (x - at.x) * i / steps, y: at.y + (y - at.y) * i / steps }, sessionId);
          await sleep(16);
        }
        at = { x, y };
      };
      const rect = async (sel) => (await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, sx: scrollX, sy: scrollY }; })()` }, sessionId)).result.value;
      const shoot = async (name, clip) => {
        const shot = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 }, captureBeyondViewport: true } : {}) }, sessionId);
        fs.writeFileSync(path.join(OUT, `hover-${name}.png`), Buffer.from(shot.data, 'base64'));
      };
      // The pointer works in the window, a clip in the page: the clip adds the scroll.
      const pad = (r, p) => ({ x: Math.max(0, r.x + r.sx - p), y: Math.max(0, r.y + r.sy - p), width: r.w + p * 2, height: r.h + p * 2 });
      const m = await rect('[data-hero-mask]');
      if (m) {
        const cx = m.x + m.w / 2;
        const cy = m.y + m.h / 2;
        await move(cx + 260, cy - 80); await sleep(1400); await shoot('gaze-right');
        await move(cx - 280, cy + 120, 20); await sleep(1400); await shoot('gaze-left');
        await move(1340, 880, 10); await sleep(700); await shoot('gaze-away');
        await sleep(3200); await shoot('gaze-rest');
      }
      // The pointer dragged over the hero's words and across its mask: nothing may be laid over either.
      {
        await send('Runtime.evaluate', { expression: 'scrollTo(0, 0)' }, sessionId);
        await sleep(600);
        await move(90, 260, 6);
        const path = [[240, 330], [380, 250], [620, 380], [860, 520], [1040, 470], [1120, 360]];
        for (let i = 0; i < path.length; i++) { await move(path[i][0], path[i][1], 16); await shoot(`hero-drag-${i + 1}`); }
      }
      // The demo sliding up over the held hero (stacked chapters), half way.
      {
        await move(1340, 880, 4);
        await send('Runtime.evaluate', { expression: 'scrollTo(0, Math.round(innerHeight * 0.55))' }, sessionId);
        await sleep(700);
        await shoot('stack-half');
      }
      // A chapter arriving: one quiet rise.
      {
        await send('Runtime.evaluate', { expression: "document.querySelector('#how .section__head').scrollIntoView({ block: 'center' })" }, sessionId);
        const t0 = Date.now();
        for (const ms of [60, 240, 600]) { await sleep(Math.max(0, ms - (Date.now() - t0))); await shoot(`arrive-${String(ms).padStart(4, '0')}ms`); }
        await send('Runtime.evaluate', { expression: 'scrollTo(0, 0)' }, sessionId);
        await sleep(800);
      }
      // A tab clicked: the panels, then the chapter, frame by frame.
      {
        await send('Runtime.evaluate', { expression: "scrollTo(0, 0); document.querySelector('.nav__links a[href=\"/#how\"]').click()" }, sessionId);
        const t0 = Date.now();
        for (const ms of [300, 700, 900, 1100, 1400, 1800, 2400]) {
          await sleep(Math.max(0, ms - (Date.now() - t0)));
          await shoot(`tab-arrive-${String(ms).padStart(4, '0')}ms`);
        }
        await send('Runtime.evaluate', { expression: 'scrollTo(0, 0)' }, sessionId);
        await sleep(800);
      }
      // The example browser scanning its results, and a delicate "Try a link" (binary.js).
      {
        const stageRect = await rect('[data-stage] .window, .stage .window');
        if (stageRect) {
          await send('Runtime.evaluate', { expression: "document.querySelector('[data-stage] .window, .stage .window').scrollIntoView({ block: 'center' }); document.querySelector('[data-replay]')?.click()" }, sessionId);
          const t0 = Date.now();
          for (const ms of [900, 1500, 2200, 3200]) {
            await sleep(Math.max(0, ms - (Date.now() - t0)));
            await shoot(`demo-stage-${String(ms).padStart(4, '0')}ms`);
          }
        }
        await send('Runtime.evaluate', { expression: "document.querySelector('#try').scrollIntoView({ block: 'center' }); document.querySelector('[data-try-mode=\"delicate\"]').click(); const f = document.querySelector('[data-try-form]'); f.url.value = 'paypal-account-verify.com/login'; f.requestSubmit();" }, sessionId);
        const t1 = Date.now();
        for (const ms of [400, 1200, 6000]) {
          await sleep(Math.max(0, ms - (Date.now() - t1)));
          await shoot(`binary-try-${String(ms).padStart(4, '0')}ms`);
        }
        await send('Runtime.evaluate', { expression: 'scrollTo(0, 0)' }, sessionId);
        await sleep(600);
      }
      // A threat plate: its mask turning on hover, then a severity chosen, and the particles frame by frame
      // (mask3d.js). The software renderer of a headless browser is slow, so the frames are approximate.
      const plate = await rect('.plate .plate__art');
      if (plate) {
        await sleep(2500);
        await move(plate.x + plate.w / 2, plate.y + plate.h / 2, 10);
        await sleep(700); await shoot('plate-spin', pad(plate, 30));
        await send('Runtime.evaluate', { expression: "document.querySelector('.plate').querySelector('[data-sev=\"yellow\"]').click()" }, sessionId);
        const t0 = Date.now();
        for (const ms of [400, 900, 1300, 1700, 2200, 2700, 3200, 3700, 4300, 5200]) {
          await sleep(Math.max(0, ms - (Date.now() - t0)));
          await shoot(`points-${String(ms).padStart(4, '0')}ms`, pad(plate, 60));
        }
        const { result: m3 } = await send('Runtime.evaluate', { returnByValue: true, expression: "[!!window.SentinelMask3D, document.querySelectorAll('.mask3d--ready').length, document.querySelectorAll('[data-mask3d]').length].join(' ')" }, sessionId);
        console.log(`3D masks (loaded, ready, total): ${m3.value}`);
      }
      for (const [name, sel, fx, fy] of [['gold-button', '.hero__cta .btn--gold', 0.25, 0.4], ['plan', '.ledger', 0.15, 0.12], ['kind', '.kind', 0.05, 0.5], ['footer-link', '.footer ul a', 0.02, 0.5]]) {
        const r = await rect(sel);
        if (!r) continue;
        await move(r.x - 30, r.y + r.h * fy, 4);
        await sleep(400);
        await move(r.x + r.w * fx, r.y + r.h * fy, 8);
        await sleep(name === 'footer-link' ? 220 : 900);
        await shoot(name, pad(r, 40));
        // Which hover state took, so a photograph that shows nothing can be explained.
        const { result: why } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); const u = document.elementFromPoint(${Math.round(r.x + r.w * fx)}, ${Math.round(r.y + r.h * fy)}); return [el.className, (u && (u.className.baseVal ?? u.className)) || '', getComputedStyle(el).backgroundImage.slice(0, 90), document.documentElement.className].join(' | '); })()` }, sessionId);
        console.log(`hover-${name}: ${why.value}`);
        if (name === 'footer-link') { await sleep(700); await shoot(`${name}-filled`, pad(r, 40)); }
      }
      // The model picker on Plan & usage, open on its category and then on Argus's versions.
      await send('Page.navigate', { url: BASE + '/app/plan' }, sessionId);
      await sleep(3500);
      const click = (sel) => send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})?.click()` }, sessionId);
      await click('[data-model-open]'); await sleep(900); await shoot('models-categories');
      await click('[data-model-cat]'); await sleep(900); await shoot('models-versions');
      // The email scan's screenshot tab, on Max (demo billing on this throwaway server).
      await send('Runtime.evaluate', { awaitPromise: true, expression: "fetch('/api/v1/billing/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: 'max' }) }).then((r) => r.status)" }, sessionId);
      console.log('hover: photographed');
      await send('Target.closeTarget', { targetId });
    }
    await staticSite(send);
    await featureShots(send);
    await firstStart(send);
    await textScan(send);
    await emailMarks(send);
    await weekCheck(send);
    await liveMarks(send);
    await desktopCards(send);
    await desktopIsland(send);
    await liveMotion(send);
  } finally {
    try { await send('Browser.close'); } catch { /* gone */ }
    browser.kill();
    server.kill();
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked briefly */ }
  }
}

/**
 * The published website (scripts/build-static.js), which visitors see and no other picture here shows: it has a notice at
 * its top and no accounts. Served from /Sentinel/, as it is live. A computer and a phone, the phone scrolled screen by
 * screen with its place checked each time, the demo's card while a search runs, the recovery guide with something
 * ticked, and the orange reading where there is no WebGL, whose still mask must not lie on the words or under a picture.
 */
async function staticSite(send) {
  const check = (ok, what, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  static site: ${what}  ${JSON.stringify(got)}`); if (!ok) failed.push(what); };
  const failed = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-shots-static-'));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-static.js'), '--out', dir], { cwd: ROOT, stdio: 'ignore' });
  const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', webp: 'image/webp', svg: 'image/svg+xml', woff2: 'font/woff2', png: 'image/png' };
  const host = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split('?')[0]).replace(/^\/Sentinel\//, '') || 'index.html';
    const file = path.join(dir, name);
    if (!file.startsWith(dir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[name.split('.').pop()] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => host.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${host.address().port}/Sentinel/`;
  const open = async (url, [width, height, mobile], early) => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'prefers-color-scheme', value: 'dark' }] }, sessionId);
    if (early) await send('Page.addScriptToEvaluateOnNewDocument', { source: early }, sessionId);
    await send('Page.navigate', { url: at + url }, sessionId);
    await sleep(5000);
    return {
      run: async (expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (exceptionDetails) throw new Error(`static site: ${exceptionDetails.exception ? exceptionDetails.exception.description : exceptionDetails.text}`);
        return result.value;
      },
      shoot: async (name) => fs.writeFileSync(path.join(OUT, `static-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64')),
      close: () => send('Target.closeTarget', { targetId })
    };
  };
  const DESK = [1366, 900, false], SMALL = [1280, 720, false], PHONE = [390, 844, true];
  try {
    for (const [name, size] of [['desktop', DESK], ['small', SMALL], ['phone', PHONE]]) {
      const p = await open('index.html', size);
      await p.shoot(`${name}-top`);
      const top = await p.run(`(() => { const b = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
        const tops = new Set([...document.querySelectorAll('.hero__fine li')].map((l) => Math.round(l.getBoundingClientRect().top)));
        return { fine: b('.hero__fine'), mask: b('[data-hero-mask]'), lines: tops.size, sideways: document.documentElement.scrollWidth - innerWidth, tall: innerHeight }; })()`);
      check(top.sideways <= 0 && (name === 'phone' || top.fine.bottom <= top.tall), `${name}: nothing runs off the side, and a computer's first screen holds the small print`, top);
      if (name !== 'phone') check(top.fine.right <= top.mask.left, `${name}: the small print stays clear of the mask`, top);
      if (name === 'desktop') {
        await p.run("document.querySelector('.stage .window').scrollIntoView({ block: 'center', behavior: 'instant' })");
        await sleep(7000);
        await p.shoot('demo-done');
        await p.run("document.querySelector('[data-replay]').click()");
        await sleep(900);
        await p.shoot('demo-running');
        check(await p.run("document.querySelector('[data-v-title]').textContent") === 'Checking the results', 'the demo card waits for the new search', null);
        for (const [n, sel] of [['help', '#new'], ['how', '#how'], ['colour', '#colour'], ['footer', '.footer']]) {
          await p.run(`document.querySelector('${sel}').scrollIntoView({ block: '${n === 'footer' ? 'end' : 'start'}', behavior: 'instant' })`);
          await sleep(1500);
          await p.shoot(`desktop-${n}`);
        }
      }
      if (name === 'phone') {
        // The scroll a thumb would make: each screen must be lower than the last, down to the very bottom.
        let y = 0;
        for (let i = 1; i <= 60; i++) {
          await p.run('scrollBy({ top: Math.round(innerHeight * 0.9), behavior: "instant" })');
          await sleep(900);
          const now = await p.run('({ y: Math.round(scrollY), end: scrollY + innerHeight >= document.documentElement.scrollHeight - 2 })');
          if (now.y <= y) { check(false, `the phone scroll moved at screen ${i}`, { from: y, to: now.y }); break; }
          y = now.y;
          await p.shoot(`phone-scroll-${String(i).padStart(2, '0')}`);
          if (now.end) { check(i > 3, 'the phone scroll reached the bottom', { screens: i, y }); break; }
          if (i === 60) check(false, 'the phone scroll reached the bottom', { screens: i, y });
        }
      }
      await p.close();
    }
    for (const [name, size] of [['desktop', DESK], ['phone', PHONE]]) {
      const p = await open('recover.html?happened=bank,remote', size);
      await p.shoot(`${name}-recover`);
      await p.run("document.querySelector('[data-recover-plan]').scrollIntoView({ behavior: 'instant' }); scrollBy({ top: -110, behavior: 'instant' })");
      await sleep(600);
      await p.shoot(`${name}-recover-steps`);
      await p.close();
      const d = await open('download.html', size);
      await d.shoot(`${name}-download`);
      await d.close();
    }
    for (const size of [DESK, [1024, 768, false]]) {
      const p = await open('index.html', size, "const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return /webgl/.test(kind) ? null : real.call(this, kind, ...rest); };");
      await p.run("(() => { const f = document.querySelector('.flip'); scrollTo({ top: f.getBoundingClientRect().top + scrollY + innerHeight, behavior: 'instant' }); })()");
      await sleep(2500);
      const o = await p.run(`(() => { const b = (e) => { const r = e.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
        const range = (e) => { const r = document.createRange(); r.selectNodeContents(e); return b(r); };
        return { on: document.querySelector('.flip').dataset.on, still: b(document.querySelector('.flip__stage img.is-on')), words: [...document.querySelectorAll('.flip__item.is-on > *')].map(range), front: [...document.querySelectorAll('.flip__deco--front .flip__set[data-level="1"] svg')].map(b) }; })()`);
      await p.shoot(`no-webgl-orange-${size[0]}`);
      // The pictures are turned and have an empty rim, the still a narrow one: what is compared is what is drawn.
      const inner = (b, by) => { const x = (b.right - b.left) * by, y = (b.bottom - b.top) * by; return { left: b.left + x, right: b.right - x, top: b.top + y, bottom: b.bottom - y }; };
      const still = inner(o.still, 0.05);
      const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      check(o.on === '1' && ![...o.words, ...o.front.map((r) => inner(r, 0.15))].some((r) => meet(still, r)), `${size[0]} wide, no WebGL: the orange mask lies on no word and under no picture`, o);
      await p.close();
    }
  } finally { host.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  if (failed.length) process.exitCode = 1;   // the rest is still photographed
}

// A conversation on the path of a slow scam (server/lib/scan/slowscam.js), and an email pasted with headers that show it
// was not sent by the brand in From (server/lib/scan/sender.js). The same stand-ins verify-web uses.
const SLOW_CHAT = ['+1 917 555 0101: Hi, is this Linda?', 'Me: No, sorry, wrong number',
  '+1 917 555 0101: Oh I am so sorry! You seem kind though. I am Amy, I live in Singapore.',
  '+1 917 555 0101: I rarely use this app, add me on WhatsApp so we can keep talking',
  '+1 917 555 0101: My uncle is a financial analyst, he taught me crypto trading. I made $4,000 profit last week on a trading platform.',
  '+1 917 555 0101: I can teach you how to invest, start small'].join('\n');
const SPOOFED = ['Authentication-Results: mx.google.com;',
  '       spf=pass (google.com: domain of bounce@mailer-xyz.ru designates 198.51.100.7 as permitted sender) smtp.mailfrom=bounce@mailer-xyz.ru;',
  '       dmarc=fail (p=REJECT sp=REJECT dis=QUARANTINE) header.from=paypal.com',
  'Return-Path: <bounce@mailer-xyz.ru>', 'From: PayPal <service@paypal.com>', 'Subject: Your account is limited', '',
  'Hello Alex,', 'We could not confirm a recent payment. Please review your account to restore full access.'].join('\n');

/**
 * The newest features in the state a person sees them in (an answer, a result, an open card), at every size in SIZES,
 * so each has a picture at phone width and in the light theme: feature-<size>-<name>.png, clipped to the feature.
 */
async function featureShots(send) {
  const CASES = [
    ['call', '/call', "document.querySelector('[data-call-answer]')",
      "document.querySelector('input[name=who][value=bank]').click(); document.querySelector('input[name=ask][value=code]').click();",
      "document.querySelector('[data-call-answer][data-verdict]')", '[data-call-answer]'],
    ['practice', '/practice', "document.querySelector('[data-practice] [data-pick]')",
      "document.querySelector('[data-pick=\"scam\"]').click();", "document.querySelector('[data-practice-verdict]')", '[data-practice]'],
    ['slow-scam', '/app/check', "document.querySelector('#view [data-form] textarea')",
      `const f = document.querySelector('[data-form]'); f.from.value = ''; f.text.value = ${JSON.stringify(SLOW_CHAT)}; f.requestSubmit();`,
      "document.querySelector('[data-slow]')", '[data-text-result]'],
    ['real-site', `/app/check?url=${encodeURIComponent('https://paypa1-secure-login.com/account/verify')}`, "document.querySelector('#view [data-form]')",
      '', "document.querySelector('[data-warn]')", '.result__head', 260],
    ['warn-card', `/app/check?url=${encodeURIComponent('https://paypa1-secure-login.com/account/verify')}`, "document.querySelector('#view [data-form]')",
      "document.querySelector('[data-warn]').click();", "document.querySelector('[data-warn-card] canvas') && document.querySelector('[data-warn-card] canvas').width", '[data-warn-card]'],
    ['who-sent-it', '/app/check', "document.querySelector('#view [data-check-text]')",
      `document.querySelector('[data-check-text]').value = ${JSON.stringify(SPOOFED)}; document.querySelector('form[data-form]').requestSubmit();`,
      "document.querySelector('[data-sender-proof]')", '#view .result']
  ];
  for (const [size, width, height, mobile, scheme] of SIZES) {
    for (const [name, url, ready, act, done, target, extra = 0] of CASES) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
      const until = async (expression, tries = 80) => { for (let i = 0; i < tries; i++) { if (await run(`Boolean(${expression})`)) return true; await sleep(250); } return false; };
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, sessionId);
      await send('Page.navigate', { url: BASE + url }, sessionId);
      if (!(await until(ready, 60))) { console.log(`feature-${size}-${name}: the page did not get ready`); await send('Target.closeTarget', { targetId }); continue; }
      await sleep(1200);   // the page's entrance (app-lux.js) settles
      if (act) await run(`(() => { ${act} })()`);
      if (!(await until(done))) { console.log(`feature-${size}-${name}: never showed`); await send('Target.closeTarget', { targetId }); continue; }
      await sleep(1200);   // the answer's own entrance settles
      // The app scrolls inside its panel: laid out at full height, so the clip is in page coordinates.
      const clip = await run(`(() => {
        document.querySelectorAll('.toast').forEach((t) => t.remove());
        for (const el of document.querySelectorAll('main, .main, .app__main, [data-view], .view')) {
          if (el.scrollHeight > el.clientHeight + 20) { el.style.overflow = 'visible'; el.style.height = 'auto'; el.style.maxHeight = 'none'; }
        }
        document.documentElement.style.height = 'auto'; document.body.style.height = 'auto'; document.body.style.overflow = 'visible';
        const el = document.querySelector(${JSON.stringify(target)}).closest('.panel, article, [data-practice], [data-call-answer]') || document.querySelector(${JSON.stringify(target)});
        const r = (${JSON.stringify(target)} === '.result__head' ? document.querySelector('.result__head') : el).getBoundingClientRect();
        return { x: Math.max(0, r.left + scrollX - 12), y: Math.max(0, r.top + scrollY - 12), width: Math.min(r.width + 24, innerWidth), height: Math.min(r.height + 24 + ${extra}, 5000) };
      })()`);
      await sleep(300);
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...clip, scale: 1 } }, sessionId);
      fs.writeFileSync(path.join(OUT, `feature-${size}-${name}.png`), Buffer.from(shot.data, 'base64'));
      console.log(`feature-${size}-${name}.png`);
      await send('Target.closeTarget', { targetId });
    }
  }
}

// What Windows' text recognition returns for a phone screenshot of a scam text (desktop/src/ocr.js: lines, top to bottom).
const TEXT_SHOT = ['9:41', '5G 87', '<', '+1 (415) 555-0199 >', 'Text Message', 'Today 10:32 AM',
  'USPS: Your package is on hold due to an', 'unpaid redelivery fee of $1.99. Pay at', 'https://usps-redeliver.top/pay', 'Delivered', 'Text Message'];

/**
 * The Windows app's first minutes, its bridge stood in for (nothing is started): the first step before and after Start
 * scanning, the form, "Forgot password" where no email can be sent, the Overview in a small laptop's window, the answer
 * when the week's scans are used, and the question before a scam's warning is switched off. first-<name>-<size>.png.
 */
async function firstStart(send) {
  const check = (ok, what, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  first start: ${what}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) throw new Error(`first start: ${what}`); };
  const { browserContextId } = await send('Target.createBrowserContext', {});
  const stand = `(() => { let on = false; const live = () => ({ enabled: on, active: on, supported: true, reason: on ? '' : 'Live scanning is off' });
    window.sentinelDesktop = { framed: false, info: async () => ({ live: live() }), liveStart: async () => { on = true; return { ok: true, ...live() }; }, onLive: () => () => {} };
    const real = window.fetch; window.fetch = async (u, o) => { const r = await real(u, o); if (!/auth\\/config/.test(String(u && u.url || u))) return r; const b = await r.json(); return new Response(JSON.stringify({ ...b, verificationAvailable: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })();`;
  const LOOKS = [['window', 1024, 680, false, 'light'], ['window-dark', 1366, 860, false, 'dark'], ['narrow', 390, 844, true, 'light'], ['narrow-dark', 390, 844, true, 'dark']];
  for (const [size, width, height, mobile, scheme] of LOOKS) {
    const open = async (signedOut, url, more = '') => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', ...(signedOut ? { browserContextId } : {}) });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const run = async (expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (exceptionDetails) throw new Error(`first start: ${exceptionDetails.exception ? exceptionDetails.exception.description : exceptionDetails.text}`);
        return result.value;
      };
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, sessionId);
      if (signedOut) await send('Page.addScriptToEvaluateOnNewDocument', { source: `${stand}${more}` }, sessionId);
      await send('Page.navigate', { url: BASE + url }, sessionId);
      await sleep(3000);
      const pic = async (name) => {
        fs.writeFileSync(path.join(OUT, `first-${name}-${size}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64'));
        console.log(`first-${name}-${size}.png`);
      };
      return { run, pic, close: () => send('Target.closeTarget', { targetId }) };
    };
    const seen = "[...document.querySelectorAll('.auth__inner')].filter((e) => e.checkVisibility()).map((e) => e.dataset.step).join()";

    let p = await open(true, '/login?next=%2Fapp');
    check(await p.run(seen) === 'start', `${size}: the app opens on Start scanning, and only that`, await p.run(seen));
    await p.pic('start');
    await p.run("document.querySelector('[data-start-go]').click()");
    await sleep(700);
    check(await p.run("document.querySelector('[data-start-title]').textContent === 'Sentinel is scanning' && document.activeElement === document.querySelector('[data-start-title]')"), `${size}: one press starts it, with no account, and the page says so`);
    await p.pic('started');
    await p.close();

    p = await open(true, '/login?signin=1');
    check(await p.run(seen) === 'password' && await p.run("document.querySelector('a[href=\"/forgot\"]').checkVisibility()"), `${size}: the form is one press away, with Forgot password on it`);
    await p.pic('signin');
    await p.close();

    p = await open(true, '/forgot');
    check(await p.run("!document.querySelector('[data-form]').checkVisibility() && document.querySelector('[data-no-mail]').checkVisibility()"), `${size}: where no email can be sent, no link is promised`);
    await p.pic('forgot-no-email');
    await p.close();

    // The Windows app: Windows confirms instead of an email. Its answer is a stand-in here.
    p = await open(true, '/forgot', `Object.assign(window.sentinelDesktop, { info: async () => ({ embeddedServer: true, platform: 'win32', parentLock: { locked: false } }), resetPassword: async () => ({ ok: false, code: window.answer }) });`);
    check(await p.run("document.querySelector('[data-form] button').textContent === 'Confirm with Windows' && document.querySelector('[data-form]').checkVisibility() && !document.querySelector('[data-pin]').checkVisibility() && !document.querySelector('[data-no-mail]').checkVisibility()"), `${size}: in the app, Windows confirms a forgotten password`);
    await p.pic('forgot-windows');
    for (const answer of ['no-pin', 'no-account', 'locked']) {
      await p.run(`window.answer = '${answer}'; document.querySelector('#email').value = 'sam@example.com'; document.querySelector('[data-no-mail]').hidden = true; document.querySelector('[data-form]').requestSubmit()`);
      await sleep(400);
      check(await p.run("document.querySelector('[data-note] .banner').checkVisibility() && document.documentElement.scrollWidth <= innerWidth"), `${size}: ${answer} is answered in words, and nothing runs off the side`);
      await p.pic(`forgot-windows-${answer}`);
    }
    await p.close();

    p = await open(false, '/app');
    if (!mobile) check(await p.run("(() => { const n = document.querySelector('.side__nav'); return n.scrollHeight <= n.clientHeight + 1; })()"), `${size}: every page is in sight in the menu`, await p.run("(() => { const n = document.querySelector('.side__nav'); return [n.scrollHeight, n.clientHeight]; })()"));
    await p.pic('overview');
    await p.run("document.querySelector('[data-recent]').scrollIntoView({ block: 'start', behavior: 'instant' })");
    await sleep(400);
    await p.pic('recent');
    await p.run("document.querySelector('main').insertAdjacentHTML('afterbegin', `<div id=\"stand\" style=\"padding:24px\">${SentinelApp.friendlyError({ code: 'weekly_limit_reached', message: 'You have used all 10 fast link scans on the Free plan this week.', extra: { resetsAt: Date.now() + 2 * 864e5 } })}</div>`); document.querySelector('#stand').scrollIntoView({ block: 'start', behavior: 'instant' })");
    await sleep(400);
    await p.pic('limit');
    await p.close();

    p = await open(false, `/app/check?url=${encodeURIComponent('https://paypa1-secure-login.com/account/verify')}`);
    await sleep(3000);
    await p.run("document.querySelector('[data-trust-ask]').click()");
    await sleep(400);
    check(await p.run("document.activeElement.hasAttribute('data-trust-keep') && !document.querySelector('.actions > .actions__btns [data-act=allow]')"), `${size}: trusting a scam asks first, and the safe answer has the keyboard`);
    await p.run("document.querySelector('.actions').scrollIntoView({ block: 'center', behavior: 'instant' })");
    await sleep(400);
    await p.pic('trust');
    await p.close();
  }
}

/**
 * The text scan (app.js textView), at a computer's size and a phone's: a phone screenshot read the way the Windows app
 * reads one (its text recognition stood in for by what it returns for such a picture, TEXT_SHOT), then that scam text
 * and an ordinary one checked by the real server. Every step is asserted, so a broken page fails this job.
 */
async function textScan(send) {
  const check = (ok, what, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  text scan: ${what}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) throw new Error(`text scan: ${what}`); };
  for (const [size, width, height, mobile] of [['desktop', 1366, 900, false], ['phone', 390, 844, true]]) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.sentinelDesktop = { info: () => Promise.reject(new Error('stand-in')), readScreenshot: (slices) => Promise.resolve(slices.map((s, i) => (i ? '' : ${JSON.stringify(TEXT_SHOT.join('\n'))}))) };` }, sessionId);
    await send('Page.navigate', { url: BASE + '/app/check' }, sessionId);
    await sleep(3500);
    const run = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(`text scan: ${exceptionDetails.exception ? exceptionDetails.exception.description : exceptionDetails.text}`);
      return result.value;
    };
    const page = async (name) => {
      const tall = await run(`(() => {
        let tallest = document.documentElement.scrollHeight;
        for (const el of document.querySelectorAll('main, .main, .app__main, [data-view], .view')) {
          if (el.scrollHeight > el.clientHeight + 20) { el.style.overflow = 'visible'; el.style.height = 'auto'; el.style.maxHeight = 'none'; tallest = Math.max(tallest, el.scrollHeight + el.getBoundingClientRect().top); }
        }
        document.documentElement.style.height = 'auto'; document.body.style.height = 'auto'; document.body.style.overflow = 'visible';
        return tallest;
      })()`);
      await sleep(1200);
      const full = Math.min(Math.max(height, Math.ceil(Number(tall) || 0)), 6000);
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: full, scale: 1 } }, sessionId);
      fs.writeFileSync(path.join(OUT, `text-${size}-${name}.png`), Buffer.from(shot.data, 'base64'));
      console.log(`text-${size}-${name}.png`);
    };
    check(await run("document.title === 'Check · Sentinel' && Boolean(document.querySelector('.side__link[data-route=\"check\"][aria-current=\"page\"]'))"), 'its own page, title and sidebar link');
    await page('empty');
    // A phone screenshot, drawn here and chosen in the file picker; the stand-in "reads" it as TEXT_SHOT.
    await run(`(async () => {
      const c = document.createElement('canvas'); c.width = 390; c.height = 420;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 390, 420); g.fillStyle = '#111'; g.font = '16px sans-serif';
      ${JSON.stringify(TEXT_SHOT)}.forEach((t, i) => g.fillText(t, 16, 30 + i * 34));
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer(); dt.items.add(new File([blob], 'text.png', { type: 'image/png' }));
      const input = document.querySelector('[data-file]'); input.files = dt.files; input.dispatchEvent(new Event('change'));
    })()`);
    await sleep(2000);
    const read = await run("[document.querySelector('#check-from').value, document.querySelector('[data-check-text]').value, document.querySelector('.ask').dataset.kind === 'message']");
    check(read[0] === '+1 (415) 555-0199' && read[1].startsWith('USPS: Your package') && read[1].endsWith('usps-redeliver.top/pay') && !/Delivered|Text Message|9:41/.test(read[1]) && read[2], 'the screenshot is read into its sender and message, without the phone\'s own words', read);
    await page('screenshot-read');
    await run("document.querySelector('[data-form]').requestSubmit()");
    await sleep(3500);
    const scam = await run(`(() => { const r = document.querySelector('[data-text-result]'); const a = r && r.querySelector('a[href^="/app/recover#happened="]');
      return r && [r.dataset.textResult, r.querySelector('h2').textContent, a ? a.getAttribute('href') : '', r.querySelector('.reasons') ? r.querySelector('.reasons').textContent : '']; })()`);
    check(scam && ['orange', 'red'].includes(scam[0]) && scam[1] === 'This text looks like a scam' && scam[2].startsWith('/app/recover#happened=') && /usps-redeliver\.top/.test(scam[3]), 'the scam text gets a scam verdict, its reasons and the recovery guide', scam);
    const left = await run("document.querySelector('[data-says]').textContent");
    check(/^A message\..*Uses 1 fast scan: \d+ of \d+ left this week/.test(left), 'the page says what it saw and how it counts against the plan', left);
    await page('scam');
    await run("(() => { const f = document.querySelector('[data-form]'); f.from.value = 'Mom'; f.text.value = 'can you pick me up at 5'; f.requestSubmit(); })()");
    await sleep(3000);
    const clear = await run("[document.querySelector('[data-text-result]').dataset.textResult, document.querySelectorAll('[data-text-result] a[href^=\"/app/recover\"]').length]");
    check(clear[0] === 'clear' && clear[1] === 0, 'an ordinary text is left alone', clear);
    await page('clear');
    await send('Target.closeTarget', { targetId });
  }
  // From the command palette, by name.
  {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send('Page.navigate', { url: BASE + '/app' }, sessionId);
    await sleep(3500);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 }, sessionId);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 2, windowsVirtualKeyCode: 75 }, sessionId);
    await sleep(400);
    await send('Input.insertText', { text: 'message' }, sessionId);
    await sleep(600);
    const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(OUT, 'check-palette.png'), Buffer.from(shot.data, 'base64'));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
    await sleep(1500);
    const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: 'location.pathname' }, sessionId);
    check(result.value === '/app/check', 'the command palette finds Check by a word a person would type and opens it', result.value);
    await send('Target.closeTarget', { targetId });
  }
}

// A phishing email typed into the email scan's fields, with each warning sign the result must mark in it.
const MARKED_EMAIL = {
  from: 'PayPal Security <alerts.paypal.security@gmail.com>',
  replyTo: 'recovery@paypal-account-verify.com',
  subject: 'URGENT: Your account has been suspended',
  body: 'Dear customer,\n\nWe detected unusual activity on your account.\nSign in at www.paypal.com <https://paypal-account-verify.com/login> to keep access.\n\nTo lift the hold, pay the $200 release fee with Google Play gift cards and send us the codes.\n\nPayPal Security Team'
};
const EXPECTED_MARKS = [
  ['subject', 'URGENT', 'Rushes you'],
  ['from', 'PayPal Security', 'Name is not the address'],
  ['replyTo', 'recovery@paypal-account-verify.com', 'Replies go elsewhere'],
  ['body', 'www.paypal.com <https://paypal-account-verify.com/login', 'Link goes somewhere else'],
  ['body', 'gift cards', 'Asks for gift cards or crypto']
];

/**
 * The email scan (app.js showMarks) shows the email itself inside the result, each warning sign marked where it is
 * and labelled, and a tap on a mark says why. Asserted at a computer's size and a phone's, and photographed.
 */
async function emailMarks(send) {
  const check = (ok, what, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  email marks: ${what}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) throw new Error(`email marks: ${what}`); };
  for (const [size, width, height, mobile, scheme] of [['desktop', 1366, 900, false, 'dark'], ['phone', 390, 844, true, 'dark'], ['light', 1366, 900, false, 'light']]) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, sessionId);
    const run = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(`email marks: ${exceptionDetails.exception ? exceptionDetails.exception.description : exceptionDetails.text}`);
      return result.value;
    };
    await send('Page.navigate', { url: BASE + '/app/check' }, sessionId);
    await sleep(3500);
    await run(`(() => { const f = document.querySelector('[data-form]'); const m = ${JSON.stringify(MARKED_EMAIL)};
      f.text.value = ['From: ' + m.from, 'Reply-To: ' + m.replyTo, 'Subject: ' + m.subject, '', m.body].join('\\n'); f.requestSubmit(); })()`);
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) { await sleep(500); ready = await run("Boolean(document.querySelector('[data-email-marks]'))"); }
    check(ready, `${size}: the result shows the email, marked`);
    const marks = await run(`[...document.querySelectorAll('[data-email-marks] [data-emark]')].map((m) => [m.closest('[data-efield]').dataset.efield, m.textContent.slice(0, -m.querySelector('.emark__tag').textContent.length), m.querySelector('.emark__tag').textContent])`);
    for (const [field, words, label] of EXPECTED_MARKS) {
      check(marks.some((m) => m[0] === field && m[1].includes(words) && m[2].includes(label)), `${size}: "${label}" marks ${words} in ${field}`, marks);
    }
    check(await run("!/\\u2014/.test(document.querySelector('[data-email-marks]').textContent)"), `${size}: no em dashes in the marks`);
    // Each label sits on the line of the words it marks (the last line of them, when they wrap), never on a line alone.
    const apart = await run(`[...document.querySelectorAll('[data-emark]')].map((m) => {
      // A long label wraps: its first line is the one that must sit with the words, and no line of it runs past the email.
      const tagEl = m.querySelector('.emark__tag'); const tag = tagEl.getClientRects()[0];
      const edge = m.closest('.email-marks__v').getBoundingClientRect().right;
      if ([...tagEl.getClientRects()].some((x) => x.right > edge + 1)) return [m.textContent, 'runs past the edge', Math.round(edge), [...tagEl.getClientRects()].map((x) => [Math.round(x.left), Math.round(x.right), Math.round(x.top)])];
      const r = document.createRange(); r.setStart(m, 0); r.setEndBefore(tagEl);
      const lines = [...r.getClientRects()].filter((x) => x.width > 0);
      const last = lines[lines.length - 1];
      return last && Math.abs((last.top + last.bottom) / 2 - (tag.top + tag.bottom) / 2) > 6 ? [m.textContent, Math.round(last.top), Math.round(tag.top)] : null;
    }).filter(Boolean)`);
    check(!apart.length, `${size}: every mark's label is on the line of its words`, apart);
    // The checklist's tally: each half on one line (on a phone, one under the other), no count cut from its word.
    // It sits inside "See everything Sentinel checked", which a result opens on demand.
    const tally = await run(`(() => { document.querySelector('[data-more]').open = true; return [...document.querySelectorAll('[data-tally] > span')].map((s) => [s.textContent, s.getClientRects().length, Math.round(s.getBoundingClientRect().right)]); })()`);
    check(tally.length === 2 && tally.every((t) => t[1] === 1 && t[2] <= width), `${size}: the checklist tally reads in whole parts`, tally);
    // Advice for an email, by what this one has: a reply-to elsewhere, a link, a gift card ask; no attachment, no number.
    const steps = await run("[...document.querySelectorAll('.next-steps li')].map((li) => li.textContent)");
    const has = (re) => steps.some((t) => re.test(t));
    check(!has(/on this page/) && has(/^Do not reply\. Your answer would go/) && has(/^Do not open its links/) && has(/gift cards/) && has(/Contact the company the way you normally do/)
      && !has(/attachment/) && !has(/call the number/) && steps.every((t) => !t.includes('—')), `${size}: the steps are about this email`, steps);
    // A real tap (or click) on the mismatched link's mark, at its place on the screen.
    // The first line of the mark: a long mark wraps, and the middle of its box can fall outside it.
    const box = await run(`(() => { const m = [...document.querySelectorAll('[data-emark]')].find((x) => x.textContent.includes('Link goes somewhere else')); m.scrollIntoView({ block: 'center' }); const r = m.getClientRects()[0]; return { x: r.left + Math.min(r.width / 2, 30), y: r.top + r.height / 2 }; })()`);
    await sleep(300);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 }, sessionId);
    await sleep(700);
    const why = await run(`(() => { const w = document.querySelector('[data-emark-why]'); const open = document.querySelector('[data-emark][aria-expanded="true"]');
      return w && [w.previousElementSibling && w.previousElementSibling.dataset.efield, w.textContent, open ? open.textContent : '']; })()`);
    check(why && why[0] === 'body' && /The words show one address, but the link opens a different one/.test(why[1]) && /paypal-account-verify\.com/.test(why[1]) && why[2].includes('Link goes somewhere else'), `${size}: tapping the link's mark says why, under the message`, why);
    const shoot = async (name, clip) => {
      const shot = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 }, captureBeyondViewport: true } : {}) }, sessionId);
      fs.writeFileSync(path.join(OUT, `email-marks-${size}-${name}.png`), Buffer.from(shot.data, 'base64'));
      console.log(`email-marks-${size}-${name}.png`);
    };
    await shoot('why');
    // Tapped again, the explanation closes.
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 }, sessionId);
    await sleep(400);
    check(await run("!document.querySelector('[data-emark-why]') && !document.querySelector('[data-emark][aria-expanded=\"true\"]')"), `${size}: tapping the mark again closes it`);
    // The whole marked email, with the gift card ask opened, laid out at full height so all of it is in the picture.
    const clip = await run(`(() => {
      [...document.querySelectorAll('[data-emark]')].find((x) => x.textContent.includes('Asks for gift cards')).click();
      for (const el of document.querySelectorAll('main, .main, .app__main, [data-view], .view')) {
        if (el.scrollHeight > el.clientHeight + 20) { el.style.overflow = 'visible'; el.style.height = 'auto'; el.style.maxHeight = 'none'; }
      }
      document.documentElement.style.height = 'auto'; document.body.style.height = 'auto'; document.body.style.overflow = 'visible';
      const r = document.querySelector('[data-email-marks]').getBoundingClientRect();
      return { x: Math.max(0, r.left + scrollX), y: Math.max(0, r.top + scrollY), width: Math.min(r.width, ${width}), height: Math.min(r.height, 4000) };
    })()`);
    await sleep(800);
    await shoot('section', clip);
    // The result's top: the steps for this email and the checklist's tally, as a person reads them.
    const top = await run(`(() => {
      const a = document.querySelector('#view .result').getBoundingClientRect(); const b = document.querySelector('.result__checklist-head').getBoundingClientRect();
      const s = document.querySelector('.next-steps').getBoundingClientRect();
      return { x: Math.max(0, a.left + scrollX), y: Math.max(0, s.top + scrollY - 12), width: Math.min(a.width, ${width}), height: Math.min(b.bottom - s.top + 24, 4000) };
    })()`);
    await shoot('result', top);
    await send('Target.closeTarget', { targetId });
  }
}

/**
 * The live-scanning marks, every kind and severity, as the Windows overlay draws them (its own stylesheet) and as the
 * companion draws them beside a result title (sentinel.css), on a white page and a dark one, at 100% and 200% scale,
 * in greyscale, and with Windows High Contrast emulated. For a human eye: a severity must be told apart by its seal's
 * shape alone in the greyscale and high contrast pictures.
 */
async function liveMarks(send) {
  const check = (ok, what, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  live marks: ${what}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) throw new Error(`live marks: ${what}`); };
  const masks = fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'masks.js'), 'utf8');
  const overlay = fs.readFileSync(path.join(ROOT, 'desktop', 'src', 'pages', 'overlay.html'), 'utf8');
  const overlayCss = overlay.slice(overlay.indexOf('<style>') + 7, overlay.indexOf('</style>'));
  const companionCss = fs.readFileSync(path.join(ROOT, 'extension', 'src', 'content', 'sentinel.css'), 'utf8');
  const html = `<!doctype html><meta charset="utf-8"><style>${overlayCss}</style><style>${companionCss}</style><style>
    :root { --t-label: 12px; --sans: system-ui, sans-serif; }
    html, body { overflow: visible; height: auto; background: #fff; color: #202124; font: 15px/1.4 system-ui, sans-serif; }
    .bg { padding: 14px 18px; display: inline-block; vertical-align: top; } .bg.dark { background: #202124; color: #e8eaed; }
    .row { display: flex; gap: 6px; align-items: center; margin: 4px 0; } .row i { font-style: normal; width: 70px; font-size: 12px; opacity: .7; }
    .cell { position: relative; width: 32px; height: 32px; } .cell .mark { transform: translate(2px, 2px); }
    h3 { margin: 6px 0; font-weight: 400; font-size: 18px; color: #1a0dab; } .dark h3 { color: #99c3ff; }
    .grey { filter: grayscale(1); }
  </style><body><script>${masks}</script><script>
    const M = SentinelMasks;
    const sheet = (dark) => {
      const bg = document.createElement('div'); bg.className = 'bg' + (dark ? ' dark' : '');
      for (const badge of ['red', 'orange', 'yellow', null]) {
        const row = document.createElement('div'); row.className = 'row';
        row.innerHTML = '<i>' + (badge ? M.SEVERITY[badge] : 'Safe') + '</i>';
        for (const kind of ['scam', 'virus', 'malware']) {
          const cell = document.createElement('div'); cell.className = 'cell';
          const n = document.createElement('div'); n.className = 'mark is-on ' + (badge ? 'is-' + badge : 'is-clear');
          n.style.setProperty('--c', M.COLORS[badge || 'clear']);
          n.innerHTML = badge ? M.tile(kind, badge) : M.tick();
          if (kind === 'scam' && (badge === 'red' || badge === 'orange')) { n.classList.add('has-word'); n.dataset.word = M.SEVERITY[badge]; cell.style.width = '92px'; }
          n.setAttribute('role', 'img'); n.setAttribute('aria-label', 'Sentinel: ' + (badge ? M.SEVERITY[badge] + ', ' + kind : 'nothing found'));
          cell.appendChild(n); row.appendChild(cell);
          if (!badge) break;
        }
        bg.appendChild(row);
      }
      for (const badge of ['red', 'orange', 'yellow', null]) {
        const h = document.createElement('h3'); h.textContent = badge ? 'Account verification required' : 'PayPal Help Center';
        const g = document.createElement('span'); g.className = 'sentinel-masks' + (badge ? '' : ' sentinel-masks--clear');
        const m = document.createElement('span'); m.className = 'sentinel-mask sentinel-mask--' + (badge || 'clear');
        m.innerHTML = badge ? M.tile('scam', badge) : M.tick();
        if (badge === 'red' || badge === 'orange') m.dataset.word = M.SEVERITY[badge];
        g.appendChild(m); h.appendChild(g); bg.appendChild(h);
      }
      return bg;
    };
    for (const grey of [false, true]) {
      const line = document.createElement('div'); if (grey) line.className = 'grey';
      line.append(sheet(false), sheet(true)); document.body.appendChild(line);
    }
  </script></body>`;
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
  for (const [name, scale, forced] of [['1x', 1, false], ['2x', 2, false], ['high-contrast', 1, true]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 620, deviceScaleFactor: scale, mobile: false }, sessionId);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: forced ? 'active' : 'none' }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, sessionId);
    // A data: address, so the sheet's own scripts run (a document set through Page.setDocumentContent ran none).
    await send('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(html).toString('base64') }, sessionId);
    await sleep(900);
    const drawn = await run("[document.querySelectorAll('.mark').length, document.querySelectorAll('.sentinel-mask').length]");
    check(drawn && drawn[0] === 40 && drawn[1] === 16, `${name}: the sheet drew every mark`, drawn);
    const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(OUT, `live-marks-${name}.png`), Buffer.from(shot.data, 'base64'));
    console.log(`live-marks-${name}.png`);
  }
  // Each severity's mark is its own drawing (not the same one in another colour), and every mark is named.
  const seals = await run(`['red', 'orange', 'yellow'].map((b) => SentinelMasks.tile('scam', b).replace(/#[0-9a-f]{6}/gi, ''))`);
  check(new Set(seals).size === 3, 'each severity has its own drawing, not only its own colour');
  const unnamed = await run(`[...document.querySelectorAll('.mark')].filter((n) => !/^Sentinel: (Danger|Warning|Caution|nothing found)/.test(n.getAttribute('aria-label') || '')).length`);
  check(unnamed === 0, 'every overlay mark says its severity in words', unnamed);
  const masked = await run(`[...document.querySelectorAll('.mark.is-clear, .sentinel-mask--clear')].filter((n) => n.querySelectorAll('path').length !== 2 || n.innerHTML.includes('M32 11.6')).length`);
  check(masked === 0, 'a safe link gets only the tick, never a mask', masked);
  await send('Target.closeTarget', { targetId });
}

/**
 * Your week (app.js weekView) says exactly what the server counted: the headline, a row for each count, four bars,
 * and the card on the overview. Asserted, so a page that shows anything else fails this job.
 */
async function weekCheck(send) {
  const check = (ok, what, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  your week: ${what}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) throw new Error(`your week: ${what}`); };
  if (seeded.week !== weekStart()) { console.log('your week: a new week began since it was filled in; filled in again'); await seeded.again(); }
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  await send('Page.navigate', { url: BASE + '/app/week' }, sessionId);
  await sleep(3500);
  const got = await run(`fetch('/api/v1/week').then((r) => r.json()).then((d) => {
    const w = d.weeks[d.weeks.length - 1];
    return { api: w, h: document.querySelector('[data-week-n]')?.textContent, rows: [...document.querySelectorAll('.week-rows .usage-row')].map((r) => [r.querySelector('.usage-row__l').firstChild.textContent.trim(), r.querySelector('.usage-row__n').textContent]),
      bars: [...document.querySelectorAll('.week-bars__col b')].map((b) => b.textContent), catch: document.querySelector('.week-hero__catch')?.textContent || '' };
  })`);
  check(got.h === got.api.headline && /^Sentinel caught \d+ things this week$/.test(got.h), 'the headline is the count the server keeps', [got.h, got.api.headline]);
  check(got.catch.includes(got.api.biggest) && /quarantine/.test(got.api.biggest), 'the biggest catch is the quarantined file, in plain words', got.catch);
  const row = (label) => (got.rows.find((r) => r[0] === label) || [])[1];
  check(row('Files quarantined') === String(got.api.counts.files_quarantined) && row('Links checked by live scanning') === String(got.api.counts.live_links), 'each row shows its count', got.rows);
  check(row('Wallet swaps caught') === '0' && !row('Look-alikes of your sites caught') && !row('Exposure alerts'), 'a row for each kind of count the four weeks hold, and none for what never happened', got.rows);
  check(got.bars.length === 4 && got.bars[3] === String(got.api.caught), 'four weeks of bars, this week last', got.bars);
  await send('Page.navigate', { url: BASE + '/app' }, sessionId);
  await sleep(3500);
  const card = await run("document.querySelector('.week-card h2')?.textContent || ''");
  check(card === got.api.headline, 'the overview carries the same headline', card);
  await send('Target.closeTarget', { targetId });
}

/**
 * The desktop app's warning cards (desktop/src/pages/card.js: the live-scan warning, the shield's questions, the
 * right-click answer), each with the words it can carry at their longest, sized the way the app sizes their window
 * (SentinelCard.measure, for the screen's height at 100%, 125% and 150% scaling) and photographed at that pixel
 * density: desktop-card-<scale>-<name>.png. Fails when anything in a card is cut off or scrolls inside it, or when
 * the card would not fit the screen. Opened from disk with the app's actions stood in for: nothing is pressed.
 */
async function desktopCards(send) {
  const pages = path.join(ROOT, 'desktop', 'src', 'pages');
  // Their type comes from desktop/shared, which desktop/scripts/sync-shared.js fills when the app is built.
  fs.cpSync(path.join(ROOT, 'web', 'assets', 'fonts'), path.join(ROOT, 'desktop', 'shared', 'fonts'), { recursive: true });
  const url = (name, q) => `file:///${path.join(pages, `${name}.html`).replace(/\\/g, '/')}?${new URLSearchParams(q)}`;
  // The two pages the app window shows before the site is up.
  for (const [name, address] of [['loading', url('loading', {})], ['error', url('error', { message: "Another program is in the way of Sentinel's scanner. Restart the computer to clear it.", log: 'C:\\Users\\you\\AppData\\Roaming\\Sentinel\\logs\\server.log', retryIn: '10' })]]) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 460, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send('Page.navigate', { url: address }, sessionId);
    await sleep(1200);
    const fonts = await send('Runtime.evaluate', { expression: "[...document.fonts].filter((f) => !/Stand-in/.test(f.family)).map((f) => `${f.family}: ${f.status}`).join(', ')", returnByValue: true }, sessionId);
    console.log(`desktop-page-${name}.png  fonts: ${fonts.result.value}`);
    const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(OUT, `desktop-page-${name}.png`), Buffer.from(shot.data, 'base64'));
    await send('Target.closeTarget', { targetId });
  }
  const long ='This page asks for your PayPal password and card number, but its address was registered four days ago and is not one PayPal uses for signing in to any account';
  const CASES = [
    ['warn-real-site', url('warn', { host: 'paypal-account-verify-login.test', url: 'https://paypal-account-verify-login.test/signin', browser: 'Microsoft Edge', badge: 'red', label: 'Fake PayPal sign-in', real: 'paypal.com',
      reasons: ['Pretends to be PayPal', 'Asks for a password', 'The address was registered days ago', 'Copies PayPal\'s page'].join('\n') })],
    ['warn-longest', url('warn', { host: `secure-account-verification-${'x'.repeat(60)}.example-login-portal.test`, url: 'https://example.test/', browser: 'Microsoft Edge', badge: 'orange',
      label: 'Several strong warning signs on a page that asks for sign-in details', reasons: [long, long, long, long].join('\n'), real: 'a-very-long-real-site-name-for-a-credit-union.example' })],
    ['guard-escape', url('guard', { mode: 'escape', browser: 'Microsoft Edge', support: '1' })],
    ['guard-remote', url('guard', { mode: 'remote', tool: 'anydesk', toolName: 'AnyDesk', reason: 'page', session: '1' })],
    ['guard-bank', url('guard', { mode: 'bank', tool: 'anydesk', toolName: 'AnyDesk' })],
    ['guard-typed', url('guard', { mode: 'typed', happened: 'password,card', site: 'paypal-account-verify-login.test' })],
    ['guard-pause', url('guard', { mode: 'pause', kind: 'gift', sign: 'remote' })],
    ['filescan-found', url('filescan', { name: `${'Invoice for the garden and parking works '.repeat(3).trim()}.pdf.exe`, size: '734003', badge: 'red', label: 'Dangerous file',
      found: ['A program hiding behind a document name (.pdf.exe)', 'Downloads and runs another program', 'Turns off Windows security settings', long].join('\n') })],
    ['warn-orange', url('warn', { host: 'parcel-fee-desk.test', url: 'https://parcel-fee-desk.test/pay', browser: 'Microsoft Edge', badge: 'orange', label: 'Likely scam', reasons: ['The address uses words scam pages use to rush you', 'The site is new', 'It asks for a card number'].join('\n') })],
    ['filescan-part', url('filescan', { name: 'ZoomInstallerFull.exe', size: '188743680', badge: 'part', label: 'Partly checked', why: 'Sentinel read the start and end of this file, not the middle.' })]
  ];
  // The screen's height in DIP less a 48 px taskbar: 1366x768 at 100%, 1366x768 at 125%, 1920x1080 at 150%.
  const SCREENS = [['100', 1, Math.floor(768 / 1) - 48], ['125', 1.25, Math.floor(768 / 1.25) - 48], ['150', 1.5, Math.floor(1080 / 1.5) - 48]];
  const stand = `window.sentinelDesktop = { warnAction: async () => ({}), guardAction: async () => ({}), menuResultAction: async () => ({}), cardFit: async () => ({}) };\n${fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'steps.js'), 'utf8')}\n${fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'look.js'), 'utf8')}`;
  const failed = [];
  for (const [scale, dpr, room] of SCREENS) {
    for (const [name, address] of CASES) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
      await send('Page.enable', {}, sessionId);
      await send('Page.addScriptToEvaluateOnNewDocument', { source: stand }, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: 508, height: 900, deviceScaleFactor: dpr, mobile: false }, sessionId);
      await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, sessionId);
      await send('Page.navigate', { url: address }, sessionId);
      await sleep(1500);   // the spring plays out
      const size = await run(`window.SentinelCard ? window.SentinelCard.measure(${room}) : null`);
      if (!size) { failed.push(`${scale} ${name}: the card did not load`); await send('Target.closeTarget', { targetId }); continue; }
      await send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: dpr, mobile: false }, sessionId);
      await sleep(400);
      // A page script that did not run leaves the card's own placeholder words: that is not a picture of the warning.
      if (name.startsWith('warn') && await run("document.getElementById('label').textContent === 'Sentinel warning'")) failed.push(`${scale} ${name}: the warning was never filled in`);
      const cut = await run("window.SentinelCard.clipped().concat([...document.querySelectorAll('button')].filter((x) => x.offsetParent && x.getBoundingClientRect().bottom > innerHeight + 1).map((x) => 'button ' + x.textContent)).join(', ')");
      const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      fs.writeFileSync(path.join(OUT, `desktop-card-${scale}-${name}.png`), Buffer.from(shot.data, 'base64'));
      const ok = !cut && size.height <= room;
      console.log(`${ok ? 'PASS' : 'FAIL'}  desktop-card-${scale}-${name}.png  ${size.width}x${size.height} for a ${room} px tall screen${cut ? `, cut off or scrolling: ${cut}` : ''}`);
      if (!ok) failed.push(`${scale} ${name}`);
      await send('Target.closeTarget', { targetId });
    }
  }
  if (failed.length) throw new Error(`desktop warning cards that do not fit their words: ${failed.join('; ')}`);
}

/**
 * The live-scanning corner island (desktop/src/pages/overlay.html, the real page, sent the app's own messages over a
 * stand-in page): at rest and with its panel open, on a light and a dark page, at 100, 125, 150 and 200%. Each picture is
 * desktop-island-<scale>-<page>-<state>.png, and desktop-island-sheet.png lays them all out. Fails when the panel does
 * not fit the island's clip, or when anything is still animating at rest (a frame at rest is CPU over every page).
 */
async function desktopIsland(send) {
  const file = `file:///${path.join(ROOT, 'desktop', 'src', 'pages', 'overlay.html').replace(/\\/g, '/')}`;
  // desktop/shared is made at build time and not in the repository: the masks come from where it copies them from.
  const stand = `window.__h = {}; window.sentinelOverlay = { on: (n, f) => { window.__h[n] = f; }, interact() {}, act() {} };\n${fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'masks.js'), 'utf8')}\n${fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'look.js'), 'utf8')}`;
  const PAGES = {
    light: { bg: '#ffffff', ink: '#202124', soft: '#e8eaed' },
    dark: { bg: '#121317', ink: '#e8e6e3', soft: '#2a2c31' }
  };
  // The results on the stand-in page: titles as DuckDuckGo lays them out, each a link as wide as the column, so the
  // marks stand where the app's own estimate of each title's width puts them (overlay.js titleWidth).
  const Module = require('module');
  const load = Module._load;
  Module._load = (req, ...rest) => (req === 'electron' ? {} : load(req, ...rest));
  const { titleWidth } = require('../desktop/src/overlay.js');
  Module._load = load;
  const TITLES = ['PayPal account verification', 'Claim your outlet voucher', 'Cheap AirPods outlet', 'PayPal Help Center - Personal | PayPal US', 'PayPal', 'Log in to your PayPal account'];
  const result = (k, badge) => ({ x: 28, y: 24 + 54 * (k.length - 1), w: 500, h: 27, tw: titleWidth(TITLES[k.length - 1], 500, 27), k, ...(badge === 'wait' ? { pending: true } : badge ? { badge, kind: 'scam', label: 'Phishing', reason: '' } : {}) });
  // The same order of messages the app sends: a page, then its verdict, then its links.
  const STATES = {
    rest: [['overlay:page', { host: 'www.example.com' }], ['overlay:verdict', { badge: null, label: 'No issues found', why: '' }]],
    open: [['overlay:page', { host: 'www.example.com' }], ['overlay:verdict', { badge: null, label: 'No issues found', why: '' }]],
    'rest-links': [['overlay:page', { host: 'www.bing.com', search: true }], ['overlay:verdict', { badge: null, label: 'Search results' }],
      ['overlay:marks', { epoch: 1, marks: [result('a', 'red'), result('bb', 'orange'), result('ccc', 'yellow'), result('dddd'), result('eeeee')] }]],
    'rest-clear': [['overlay:page', { host: 'www.bing.com', search: true }], ['overlay:verdict', { badge: null, label: 'Search results' }],
      ['overlay:marks', { epoch: 1, marks: [result('a'), result('bb'), result('ccc'), result('dddd'), result('eeeee')] }]],
    'rest-flagged': [['overlay:page', { host: 'paypal-account-verify-login.test' }],
      ['overlay:verdict', { badge: 'red', kind: 'scam', label: 'Phishing', why: 'Pretends to be PayPal.' }]],
    'open-links': [['overlay:page', { host: 'www.bing.com', search: true }], ['overlay:verdict', { badge: null, label: 'Search results' }],
      ['overlay:marks', { epoch: 1, marks: [result('a', 'red'), result('bb', 'orange'), result('ccc', 'yellow'), result('dddd'), result('eeeee'), result('ffffff', 'wait')] }]],
    'open-flagged': [['overlay:page', { host: 'paypal-account-verify-login.test' }],
      ['overlay:verdict', { badge: 'red', kind: 'scam', label: 'Phishing', why: 'Pretends to be PayPal, and the address was registered four days ago, which real sign-in pages never are.' }]],
    'open-paused': [['overlay:page', { host: 'www.example.com', paused: true }]]
  };
  const W = 640, H = 420;
  const failed = [];
  const cells = [];
  const SCALES = [['100', 1], ['125', 1.25], ['150', 1.5], ['200', 2]];
  for (const [scale, dpr] of SCALES) {
    for (const [pageName, page] of Object.entries(PAGES)) {
      for (const [state, messages] of Object.entries(STATES)) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
        await send('Page.enable', {}, sessionId);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: stand }, sessionId);
        await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: dpr, mobile: false }, sessionId);
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, sessionId);
        await send('Page.navigate', { url: file }, sessionId);
        await sleep(700);
        // The stand-in page goes under the overlay, in the same window, as the browser is under it on screen.
        await run(`(() => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;inset:0;background:${page.bg};color:${page.ink};font:15px/1.6 system-ui,Segoe UI,sans-serif;padding:24px 28px';
          if (${state.endsWith('links') || state === 'rest-clear'}) d.innerHTML = ${JSON.stringify(TITLES)}.map((t, i) => '<div style="position:absolute;left:28px;top:' + (24 + 54 * i) + 'px;font:20.3px/27px Arial;color:${pageName === 'light' ? '#1a0dab' : '#99c3ff'}">' + t + '</div><div style="position:absolute;left:28px;top:' + (24 + 54 * i + 31) + 'px;width:440px;height:9px;border-radius:5px;background:${page.soft}"></div>').join('');
          else d.innerHTML = '<div style="font-size:24px;font-weight:600;margin-bottom:10px">A page someone is reading</div>' + '<div style="height:12px;border-radius:6px;margin:12px 0;background:${page.soft}"></div>'.repeat(14);
          document.body.insertBefore(d, document.body.firstChild); })()`);
        await run(`window.__h['overlay:watching']({ private: false, fullscreen: false, key: 'Win+Alt+I' })`);
        for (const [channel, payload] of messages) await run(`window.__h[${JSON.stringify(channel)}](${JSON.stringify(payload)})`);
        if (state.startsWith('open')) await run('window.sentinelIsland.open()');
        await sleep(state.startsWith('open') ? 900 : 5200);   // the spring, and at rest the fold back into the mask
        const fit = await run(`(() => { const p = document.getElementById('panel').offsetHeight; const c = document.getElementById('corner'); return { panel: p, box: c.offsetHeight, open: c.classList.contains('is-open'), running: document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.transitionProperty || 'animation').join(','), words: document.getElementById('cornerLabel').innerText, text: document.getElementById('panel').innerText }; })()`);
        const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
        const name = `desktop-island-${scale}-${pageName}-${state}.png`;
        fs.writeFileSync(path.join(OUT, name), Buffer.from(shot.data, 'base64'));
        cells.push({ name, data: shot.data, scale, pageName, state });
        // Words in the pill and the state asked for: a page script that did not run must not pass as a quiet island.
        const ok = fit.panel * 1.05 <= fit.box && !(state.startsWith('rest') && fit.running) && Boolean(fit.words) && fit.open === state.startsWith('open');
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  panel ${fit.panel} px of ${fit.box}, running '${fit.running}', pill '${fit.words}'`);
        if (!ok) failed.push(name);
        await send('Target.closeTarget', { targetId });
      }
    }
  }
  // One sheet: a row per display scale and page, the states across, each at its real pixels' size in CSS pixels of 1x.
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  const stateNames = Object.keys(STATES);
  const cw = 420, ch = Math.round(cw * H / W);
  await send('Emulation.setDeviceMetricsOverride', { width: cw * stateNames.length + 24, height: (ch + 26) * SCALES.length * 2 + 16, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Runtime.evaluate', { expression: `document.body.style.cssText = 'margin:8px;background:#333;color:#eee;font:12px system-ui,sans-serif;display:grid;grid-template-columns:repeat(${stateNames.length},${cw}px)';
    for (const c of ${JSON.stringify(cells.map(({ data, scale, pageName, state }) => ({ data, scale, pageName, state })))}) {
      const d = document.createElement('div'); d.textContent = c.scale + '% ' + c.pageName + ' ' + c.state;
      const i = new Image(); i.src = 'data:image/png;base64,' + c.data; i.style.cssText = 'display:block;width:${cw - 6}px;height:${ch}px'; d.appendChild(i); document.body.appendChild(d);
    }
    Promise.all([...document.images].map((i) => i.decode()))`, awaitPromise: true }, sessionId);
  const sheet = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(path.join(OUT, 'desktop-island-sheet.png'), Buffer.from(sheet.data, 'base64'));
  await send('Target.closeTarget', { targetId });
  if (failed.length) throw new Error(`the corner island: ${failed.join('; ')}`);
}

/**
 * How live scanning moves, as strips of frames 1/12 s apart or closer: the gold line's pass, the marks settling in, the
 * pill of a dangerous page, and the panel opening. live-motion-<name>.png, for a human eye (equal gaps between frames
 * would mean constant speed), and the line's own positions are checked: slow at both ends, fastest in the middle, once.
 */
async function liveMotion(send) {
  const file = `file:///${path.join(ROOT, 'desktop', 'src', 'pages', 'overlay.html').replace(/\\/g, '/')}`;
  const read = (f) => fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', f), 'utf8');
  const stand = `window.__h = {}; window.sentinelOverlay = { on: (n, f) => { window.__h[n] = f; }, interact() {}, act() {} };\n${read('masks.js')}\n${read('look.js')}`;
  const marks = [['red'], ['orange'], ['yellow'], [], [], []].map(([badge], i) => ({ k: `m${i}`, x: 24, y: 20 + i * 46, w: 210, h: 27, kind: 'scam', label: 'Phishing', reason: '', ...(badge ? { badge } : {}) }));
  const SCENES = {
    line: ["__h['overlay:sweep']({ kind: 'search' })", [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 990]],
    marks: [`__h['overlay:marks']({ epoch: 1, marks: ${JSON.stringify(marks)} })`, [0, 40, 80, 120, 160, 200, 260, 320, 420, 520, 640]],
    danger: ["__h['overlay:verdict']({ badge: 'red', kind: 'scam', label: 'Phishing', why: '' })", [0, 40, 80, 120, 160, 200, 260, 320, 400, 500, 640]],
    panel: ["__h['overlay:verdict']({ badge: null, label: 'No issues found', why: '' }); sentinelIsland.open()", [0, 40, 80, 120, 160, 200, 260, 320, 400, 500, 640]]
  };
  const W = 400, H = 320;
  for (const [name, [start, times]] of Object.entries(SCENES)) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
    await send('Page.enable', {}, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: stand }, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, sessionId);
    await send('Page.navigate', { url: file }, sessionId);
    await sleep(700);
    await run("document.body.style.background = '#fff'; __h['overlay:watching']({}); __h['overlay:page']({ host: 'www.example.com' }); 1");
    await sleep(700);
    // Every animation it starts is held, then set to each moment in turn: the frames do not depend on the machine's speed.
    await run(`${start}; document.body.offsetWidth; window.__a = document.getAnimations(); __a.forEach((a) => a.pause()); 1`);
    const shots = [], ys = [];
    for (const t of times) {
      ys.push(await run(`__a.forEach((a) => { a.currentTime = ${t}; }); document.querySelector('.line').getBoundingClientRect().top`));
      shots.push((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).data);
    }
    const seen = await run("[...document.querySelectorAll('#marks .mark')].map((m) => getComputedStyle(m).opacity).join(',')");
    await send('Emulation.setDeviceMetricsOverride', { width: (W * 0.6 + 6) * times.length + 6, height: H * 0.6 + 30, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send('Page.navigate', { url: 'about:blank' }, sessionId);
    await sleep(200);
    await run(`document.body.style.cssText = 'margin:6px;background:#777;color:#fff;font:12px system-ui;display:flex;gap:6px'; const T = ${JSON.stringify(times)}; for (const [i, s] of ${JSON.stringify(shots)}.entries()) { const d = document.createElement('div'); d.textContent = T[i] + ' ms'; const p = new Image(); p.src = 'data:image/png;base64,' + s; p.style.cssText = 'display:block;width:${W * 0.6}px'; d.appendChild(p); document.body.appendChild(d); } Promise.all([...document.images].map((i) => i.decode())).then(() => 1)`);
    fs.writeFileSync(path.join(OUT, `live-motion-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64'));
    console.log(`live-motion-${name}.png`);
    if (name === 'marks') {
      console.log(`${seen === '1,1,1,1,1,1' ? 'PASS' : 'FAIL'}  every mark is still there once its arrival has finished: opacity ${seen}`);
      if (seen !== '1,1,1,1,1,1') throw new Error('marks went after they arrived');
    }
    if (name === 'line') {
      const gaps = ys.slice(1, 10).map((y, i) => y - ys[i]);
      const ok = gaps[4] > gaps[0] * 3 && gaps[4] > gaps[8] * 3;
      console.log(`${ok ? 'PASS' : 'FAIL'}  the gold line is slow at both edges and quick through the middle: ${gaps.map((g) => g.toFixed(0)).join(', ')} px per 100 ms`);
      if (!ok) throw new Error('the gold line moves at one speed');
    }
    await send('Target.closeTarget', { targetId });
  }
}

// Its browser and server helpers are shared with scripts/perf-probe.js.
if (require.main === module) main().catch((err) => { console.error(err); process.exitCode = 1; });
module.exports = { cdpPipe, startServer, CANDIDATES, expand, sleep, BASE };
