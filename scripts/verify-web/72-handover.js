'use strict';
/**
 * handover  The companion tells the Windows app that its marks are in the page in front, so the app's own stand back
 *           (desktop/src/handover.js; its rules are in tests/handover.test.js). Here: the real companion in a real
 *           browser, paired with the real server, on a stand-in Google results page with a bar that stays at the top.
 *           The app's side of the wire is this server's log, through a stand-in for Electron's process.parentPort.
 */
const fs = require('fs');
const path = require('path');
const { OUT, sleep, result, launch, evalIn, openPage, goto, shot, startServer } = require('./_shared');
const { tlsServer, loadCompanion, pairedOptions } = require('./_companion');
const { create, pageHash, TTL_MS } = require('../../desktop/src/handover');

const HOST = 'www.google.com';
const RESULTS = [['https://www.wikipedia.org/', 'Wikipedia'], ['https://paypa1-secure-login.com/account', 'PayPal: Log in to your account'], ['https://github.com/', 'GitHub']];
const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>paypal login - Google Search</title>
  <style>body{font:14px/1.5 Arial,sans-serif;margin:0;background:#fff}#bar{position:sticky;top:0;height:70px;z-index:1;background:#dde}#rso{padding:40px 40px 3000px}.g{height:260px}h3{font-size:20px;margin:4px 0}</style></head>
  <body><div id="bar">search bar</div><div id="search"><div id="rso">${RESULTS.map(([u, t]) => `<div class="g"><a href="${u}"><h3>${t}</h3></a></div>`).join('')}</div></div></body></html>`;

async function checkHandover() {
  const sites = await tlsServer([HOST], (req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(HTML); });
  const stub = path.join(OUT, 'handover-parentport.js');
  fs.writeFileSync(stub, "process.parentPort = { postMessage: (m) => console.log('[drawn] ' + JSON.stringify(m)) };\n");
  const sentinel = await startServer('handover', { SENTINEL_DEVICE_ACCOUNTS: '1', NODE_OPTIONS: `--require "${stub.replace(/\\/g, '/')}"` });
  const { browser, close } = await launch([`--host-resolver-rules=${sites.rules}`, '--ignore-certificate-errors']);
  const heard = () => sentinel.log().split('\n').filter((l) => l.startsWith('[drawn] ')).map((l) => JSON.parse(l.slice(8)));
  try {
    // A companion's token as pairing makes it: an account signed in on the app's own server.
    const who = { email: `handover-${Date.now()}@example.com`, password: 'Quiet-Harbour-90210-x' };
    const post = (p, body, cookie) => fetch(`${sentinel.base}/api/v1/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: sentinel.base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    await post('auth/signup', { ...who, firstName: 'Pat', ageConfirmed: true, termsAccepted: true });
    const cookie = String((await post('auth/login', who)).headers.get('set-cookie') || '').split(';')[0];
    // Pro: this server's model may be one Free gets no live answers from, and then only the listed scam is marked, the
    // companion rightly says nothing, and the app's marks stay (run 51656276084).
    await post('billing/plan', { plan: 'pro' }, cookie);
    const { token } = await (await post('auth/client-token', { client: 'extension' }, cookie)).json();
    if (!token) throw new Error('the test server gave no companion token');
    const id = await loadCompanion(browser);
    const opt = await pairedOptions(browser, id, sentinel.base, token);
    const { sessionId: s } = await openPage(browser);

    const url = `https://${HOST}/search?q=paypal+login`;
    await goto(browser, s, url);
    const loaded = Date.now();
    while (!heard().length && Date.now() - loaded < 15000) await sleep(100);
    const took = Date.now() - loaded;
    const [first] = heard();
    result('handover: once its marks are drawn the companion tells the app: this page (as a hash), this browser, one red mark',
      Boolean(first) && first.page === pageHash(url) && first.browser === 'chrome' && first.private === false && first.marks.red === 1 && first.level === 'all' && !JSON.stringify(heard()).includes('google'), { took, first });
    const seen = [];
    const app = create({ level: () => 'all', levels: ['all', 'risky', 'danger'], onChange: (b) => seen.push(b) });
    app.page({ url, browser: 'chrome', private: false });
    if (first) app.drawn(first);
    result('handover: the app, given that very message, stands back', app.standingBack(), { seen });

    let n = heard().length;
    await sleep(8000);
    const beats = heard().length - n;
    result('handover: it goes on saying so, more than once in the time the app waits', beats >= 2 && 8000 / Math.max(1, beats) < TTL_MS, { beats, in: 8000 });

    // The marks and the page: nailed to their titles at every step of a scroll, and under the bar.
    const scroll = await evalIn(browser, s, `(async () => {
      const g = document.querySelectorAll('.sentinel-masks')[0], h = g.closest('h3'), off = new Set();
      let under = null;
      for (let y = 0; y <= 240; y += 7) {
        scrollTo(0, y);
        await new Promise((r) => requestAnimationFrame(r));
        const m = g.getBoundingClientRect();
        off.add(Math.round((m.top - h.getBoundingClientRect().top) * 10) / 10);
        const cx = m.left + m.width / 2, cy = m.top + m.height / 2;
        if (cy > 10 && cy < 60) { const hit = document.elementFromPoint(cx, cy); under = under !== false && hit.id === 'bar'; }
      }
      return { offsets: [...off], under };
    })()`);
    await shot(browser, s, 'handover-under-bar');
    result('handover: while the page scrolls the mark keeps one distance to its title, and goes under a bar that stays at the top', scroll.offsets.length === 1 && scroll.under === true, scroll);
    await evalIn(browser, s, 'scrollTo(0, 0), true');

    // A page that says it itself, every way it has.
    const before = heard().length;
    const fake = await evalIn(browser, s, `(async () => {
      const body = JSON.stringify({ page: 'f'.repeat(64), browser: 'chrome', private: false, marks: { red: 0, orange: 0, yellow: 0 }, level: 'all' });
      const at = ${JSON.stringify(`${sentinel.base}/api/v1/live/drawn`)};
      const out = [];
      for (const o of [{ headers: { 'Content-Type': 'application/json' } }, { mode: 'no-cors', credentials: 'include' }, { headers: { Authorization: 'Bearer made-up-by-the-page-000000' } }])
        out.push(await fetch(at, { method: 'POST', body, ...o, signal: AbortSignal.timeout(3000) }).then((r) => r.type + ' ' + r.status, (e) => e.name));
      postMessage({ type: 'marks-drawn', marks: { red: 0, orange: 0, yellow: 0 }, level: 'all' }, '*');
      // Chrome gives Google's own pages chrome.runtime (for its own extensions), so this page can at least try.
      out.push(await new Promise((r) => {
        try { chrome.runtime.sendMessage(${JSON.stringify(id)}, { type: 'marks-drawn', marks: { red: 0, orange: 0, yellow: 0 }, level: 'all' }, (a) => { void chrome.runtime.lastError; r(a && a.ok ? 'answered' : 'refused'); }); } catch { r('refused'); }
        setTimeout(() => r('refused'), 3000);
      }));
      return out;
    })()`);
    await sleep(1000);
    result('handover: the page itself cannot say it: nothing it sends reaches the app', heard().every((m) => m.page === pageHash(url) && m.marks.red === 1) && heard().length > 0 && !fake.some((r) => / 200$/.test(r)) && fake[3] === 'refused', { fake, during: heard().length - before });

    // A mark the page took away, with a copy of its own in its place.
    await evalIn(browser, s, "document.querySelectorAll('.sentinel-masks').forEach((g) => g.replaceWith(g.cloneNode(true))), true");
    await sleep(500);
    n = heard().length;
    await sleep(TTL_MS + 500);
    result('handover: marks the page replaced with its own do not count: the companion falls silent, and the app\'s are back after its wait', heard().length === n && !app.standingBack() && seen.join() === 'true,false', { more: heard().length - n, seen });

    // Switched off in the companion.
    await goto(browser, s, `${url}&again=1`);
    for (let i = 0; i < 100 && heard().length === n; i++) await sleep(100);
    const spoke = heard().length > n;
    await evalIn(browser, opt.sessionId, 'chrome.storage.sync.set({ enabled: false }).then(() => true)');
    await sleep(1000);
    n = heard().length;
    await sleep(TTL_MS + 500);
    result('handover: switched off, the companion says nothing more', spoke && heard().length === n, { spoke, more: heard().length - n });
  } finally {
    await close();
    sites.close();
    await sentinel.stop();
  }
}

module.exports = checkHandover;
