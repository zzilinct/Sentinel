'use strict';
/**
 * companion-door  A confirmed bad site stops before it loads, without slowing anything else, in a real headless Chrome
 *                 with the real server behind a proxy that can make the scanner slow (5 s).
 *   1. A listed site: the local server that stands in for it never gets one request, with the worker awake and stopped.
 *      Back, Continue anyway (twice pressed, in one tab only), a link in a new tab, the switch off.
 *   2. A page the scanner flags after it opened: it opens without waiting; when the slow verdict comes the page and its
 *      password box are gone, and Back does not return to it. A tab that moved on meanwhile is left alone.
 *   2b. The warning over a page that stays is above everything the page draws, and comes back when the page takes it away.
 *   3. A red answer from the scanner closes the door on that address, not on the rest of its site.
 *   4. Nobody can fake the block page: an honest address after its # goes straight to the site, and in a frame it is blank.
 *   5. An honest page is not touched and not held.
 *   6. Pictures: the block page, the popup and the settings, desktop and phone, light and dark, for a person to look at.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const { ROOT, OUT, sleep, result, serveFiles, launch, evalIn, openPage, goto, pageText, shot, TYPED_PW, passBlock, NO_UPGRADE, until, clickButton, reloadAndWait } = require('./_shared');
const { stopWorker, workerTarget } = require('./_companion');

const LISTED = TYPED_PW;
const HTTP_ONLY = 'netflix-billing-update.top';   // listed; nothing answers on its https port, as on most such sites
const HTTPS_ONLY = 'apple-id-verify-support.xyz';  // listed; asked for on https, which fails, while plain http would answer
const LATE = { 'red-later.test': 'red', 'orange-later.test': 'orange' };   // the proxy's slow answers for these
const SLOW_CANDIDATES = ['paypal-account-verify-login.top', 'secure-paypal-login-alert.top', 'apple-id-locked-alert.top', 'amazon-account-locked-verify.top', 'wallet-restore-connect.top'];
const SHOWN = "document.getElementById('pass') && document.getElementById('pass').onclick";
const freePort = () => new Promise((resolve) => { const sv = net.createServer().listen(0, '127.0.0.1', () => { const p = sv.address().port; sv.close(() => resolve(p)); }); });

async function checkCompanionDoor() {
  const port = await freePort();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-door-db-'));
  const log = fs.openSync(path.join(OUT, 'companion-door-server.log'), 'w');
  const sentinel = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, stdio: ['ignore', log, log],
    env: { ...process.env, NODE_ENV: 'development', PORT: String(port), HOST: '127.0.0.1', DB_PATH: path.join(data, 'sentinel.db'), SENTINEL_DEVICE_ACCOUNTS: '1', FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0' } });
  const api = `http://127.0.0.1:${port}`;
  let token = null;
  for (let i = 0; i < 120 && !token; i++) {
    await sleep(500);
    try { const r = await fetch(`${api}/api/v1/auth/device`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: api }, body: '{}' }); if (r.ok) token = (await r.json()).token; } catch { /* still starting */ }
  }

  // The scanner, slowed for page checks while `slow` is set.
  let slow = 0;
  let red = '';
  const hostIn = (buf) => { try { return new URL(JSON.parse(buf.toString('utf8')).url).hostname; } catch { return ''; } };
  const proxy = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      if (slow && req.url.startsWith('/api/v1/live/visit')) await sleep(slow);
      const late = req.url.startsWith('/api/v1/live/visit') && LATE[hostIn(Buffer.concat(chunks))];
      if (late) {
        const u = JSON.parse(Buffer.concat(chunks).toString('utf8')).url;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ verdict: { ok: true, url: u, host: new URL(u).hostname, threats: { scam: { badge: late, label: late === 'red' ? 'Confirmed scam' : 'Likely scam', score: late === 'red' ? 96 : 70 } },
          reasons: [{ text: 'Asks for a password on an address made last week' }], overall: { badge: late, level: late === 'red' ? 'confirmed' : 'likely', label: late === 'red' ? 'Confirmed scam' : 'Likely scam' } } }));
        return;
      }
      if (red && req.url.startsWith('/api/v1/live/batch')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ byUrl: { [red]: { ok: true, url: red, host: new URL(red).hostname, threats: { scam: { badge: 'red', label: 'Confirmed scam', score: 96 } }, reasons: [{ text: 'A fake sign-in page' }], overall: { badge: 'red', level: 'confirmed', label: 'Confirmed scam' } } } }));
        return;
      }
      const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${port}` } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => { res.writeHead(502); res.end(); });
      up.end(Buffer.concat(chunks));
    });
  });
  const proxyPort = await freePort();
  await new Promise((resolve) => proxy.listen(proxyPort, '127.0.0.1', resolve));

  // The stand-in sites, which count every request by host.
  const hits = {};
  const SIGNIN = '<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title></head><body style="font:16px sans-serif;margin:40px;background:#fff;color:#111"><h1>Sign in to your account</h1><form onsubmit="return false"><label>Password <input id="pw" type="password"></label></form><script>window.ran = true;</script></body></html>';
  const stand = http.createServer((req, res) => {
    const host = String(req.headers.host || '').split(':')[0];
    hits[host] = (hits[host] || 0) + 1;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(SIGNIN);
  });
  const standPort = await freePort();
  await new Promise((resolve) => stand.listen(standPort, '127.0.0.1', resolve));
  const files = await serveFiles({}, {
    '/start.html': `<!doctype html><html><head><meta charset="utf-8"><title>Start</title></head><body><h1>A page before</h1><a id="out" target="_blank" href="http://${LISTED}/new-tab">Open it in a new tab</a>
      <iframe id="f" title="frame" style="width:600px;height:300px"></iframe></body></html>`,
    // A search page as Google writes it (the classes serp.js reads), with one result: the companion asks about it.
    '/search': `<!doctype html><html><head><meta charset="utf-8"><title>result page - Google Search</title></head><body><div id="search"><div id="rso">
      <div class="g" data-hveid="CA1"><div><a href="http://moved.test/result-page" data-ved="2ah"><br><h3 class="LC20lb">Result page</h3><div><cite>moved.test</cite></div></a></div></div></div></div></body></html>`
  });
  const filesPort = new URL(files.base).port;
  const hosts = [LISTED, ...SLOW_CANDIDATES, ...Object.keys(LATE), 'plain.test', 'moved.test'];
  // Sections 1 to 6 run as on a Chrome whose "Always use secure connections" is off (NO_UPGRADE): Chrome 157 turns it
  // on by default, and then no http-only site opens without Chrome's own warning, which a headless Chrome draws as a
  // blank page with no button (run 44418067771), Sentinel or not. Section 7 is Chrome's own defaults.
  const RULES = (more) => `--host-resolver-rules=${more.map((h) => `MAP ${h}:80 127.0.0.1:${standPort},MAP ${h}:443 127.0.0.1:9`).join(',')}`;
  const { browser, close, version } = await launch([NO_UPGRADE, `--host-resolver-rules=${[HTTP_ONLY, HTTPS_ONLY].map((h) => `MAP ${h}:80 127.0.0.1:${standPort},MAP ${h}:443 127.0.0.1:9`).join(',')},${hosts.map((h) => `MAP ${h}:80 127.0.0.1:${standPort},MAP ${h}:443 127.0.0.1:9`).join(',')},MAP start.test 127.0.0.1:${filesPort},MAP www.google.com 127.0.0.1:${filesPort}`]);
  try {
    if (!token) throw new Error(`the Sentinel server did not start on ${api}`);
    const via = `http://127.0.0.1:${proxyPort}`;
    const visit = async (url) => (await (await fetch(`${api}/api/v1/live/visit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ url }) })).json()).verdict || {};
    const loaded = await browser.send('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension') });
    const ext = `chrome-extension://${loaded.id}`;
    const opt = await openPage(browser);
    await goto(browser, opt.sessionId, `${ext}/src/options.html`, "typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id");
    // Signed out first, for its picture.
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 620, deviceScaleFactor: 2, mobile: false }, opt.sessionId);
    const pictures = async (s, name) => {
      for (const [scheme, label] of [['dark', 'dark'], ['light', 'light']]) {
        await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, s);
        await sleep(300);
        await shot(browser, s, `companion-door-${name}-${label}`);
      }
      await browser.send('Emulation.setEmulatedMedia', { features: [] }, s);
    };
    const size = (s, width, height) => browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: false }, s);
    // Where a tab really is: its history entry (Chrome's own error and warning pages show chrome-error:// as location).
    const entry = async (sid) => { const h = await browser.send('Page.getNavigationHistory', {}, sid).catch(() => null); const e = h && h.entries[h.currentIndex]; return e ? { url: e.url, title: e.title } : null; };
    const web = await openPage(browser);
    await goto(browser, web.sessionId, `http://start.test/start.html`);
    // The popup, as a tab behind the page it is about.
    async function popup(name) {
      await browser.send('Target.activateTarget', { targetId: web.targetId });
      const { targetId } = await browser.send('Target.createTarget', { url: `${ext}/src/popup.html`, background: true });
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
      await browser.send('Page.enable', {}, sessionId);
      await size(sessionId, 360, 480);
      // #view first: the new tab's blank first page is also complete with no spinner (run 43507280002 read the popup
      // 0.5 s after that, while it still had its spinner, and got no words).
      await until(browser, sessionId, "document.readyState === 'complete' && document.querySelector('#view') && !document.querySelector('#view .spin')", 20000);
      await sleep(500);
      const text = await evalIn(browser, sessionId, "document.getElementById('view').innerText.replace(/\\s+/g, ' ').trim()");
      await pictures(sessionId, `popup-${name}`);
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
      return text;
    }
    await sleep(1500);
    const signedOut = await popup('signed-out');
    let bareEntry = null;
    const bare = await pageTextOf(`http://${LISTED}/signed-out`);
    async function pageTextOf(url) { const t = await openPage(browser); await goto(browser, t.sessionId, url); await sleep(600); const x = await pageText(browser, t.sessionId); bareEntry = await entry(t.sessionId); await browser.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {}); return x; }
    result('companion-door: signed out, the popup asks to sign in, and it claims no protection, and the door is not closed on anybody', /Sign in to Sentinel|signs in through the Sentinel app/.test(signedOut) && !/No warning signs/.test(signedOut) && /Sign in to your account/.test(bare), { signedOut, bare: bare.slice(0, 80), bareEntry, version });
    delete hits[LISTED];

    const paired = await evalIn(browser, opt.sessionId, `(async () => {
      await chrome.storage.local.set({ authToken: ${JSON.stringify(token)} });
      await chrome.storage.sync.set({ apiBase: ${JSON.stringify(via)} });
      const r = await chrome.runtime.sendMessage({ type: 'refresh' });
      return Boolean(r && r.account && r.account.signedIn);
    })()`);
    if (!paired) throw new Error('the companion could not sign in to the test server');
    const rules = () => evalIn(browser, opt.sessionId, 'chrome.declarativeNetRequest.getDynamicRules().then((r) => r.length ? r[0].condition.requestDomains.length : 0)');
    let doorHosts = 0;
    for (let i = 0; i < 40 && !doorHosts; i++) { await sleep(250); doorHosts = await rules(); }
    result('companion-door: the confirmed list is one rule in the browser', doorHosts > 0, { doorHosts });

    /* 1. A listed site. */
    const tab = await openPage(browser);
    await goto(browser, tab.sessionId, 'http://start.test/start.html');
    const t0 = Date.now();
    await goto(browser, tab.sessionId, `http://${LISTED}/signin.html`, SHOWN);
    const shownIn = Date.now() - t0;
    const stopped = { hits: hits[LISTED] || 0, href: await evalIn(browser, tab.sessionId, 'location.href'), text: await pageText(browser, tab.sessionId) };
    result(`companion-door: ${LISTED} never loads: its server got no request, and the block page says so (${shownIn} ms)`,
      stopped.hits === 0 && stopped.href.replace('#https:', '#http:').startsWith(`${ext}/src/block.html#http://${LISTED}/signin.html`) && /confirmed scam site/.test(stopped.text) && /stopped it before it opened/.test(stopped.text) && /Take me back to safety|Go to the real/.test(stopped.text) && !/Continue anyway/.test(await evalIn(browser, tab.sessionId, 'document.body.innerText')), { ...stopped, shownIn });

    await stopWorker(browser, loaded.id);
    const workerGone = !(await workerTarget(browser, loaded.id));
    const asleep = await openPage(browser);
    await goto(browser, asleep.sessionId, `http://${LISTED}/asleep`, SHOWN);
    await sleep(400);
    result('companion-door: with the worker stopped too: no request, and the block page still has its words', workerGone && (hits[LISTED] || 0) === 0 && /confirmed scam site/.test(await pageText(browser, asleep.sessionId)), { workerGone, hits: hits[LISTED] || 0 });
    await browser.send('Target.closeTarget', { targetId: asleep.targetId }).catch(() => {});

    await evalIn(browser, tab.sessionId, "document.getElementById('back') ? document.getElementById('back').click() : document.getElementById('go').click()");
    const backed = await until(browser, tab.sessionId, "location.hostname === 'start.test' && document.readyState === 'complete'", 8000);
    result('companion-door: Take me back goes to the page before', Boolean(backed), { href: await evalIn(browser, tab.sessionId, 'location.href') });

    await goto(browser, tab.sessionId, `http://${LISTED}/signin.html`, SHOWN);
    await evalIn(browser, tab.sessionId, "(() => { document.getElementById('more').open = true; const b = document.getElementById('pass'); b.click(); b.click(); })()");
    const opened = await until(browser, tab.sessionId, "location.hostname !== '' && /^http/.test(location.href) && window.ran === true", 8000);
    await sleep(2000);
    await reloadAndWait(browser, tab.sessionId);
    const stays = await evalIn(browser, tab.sessionId, "/^http/.test(location.href) && window.ran === true").catch(() => false);
    const other = await openPage(browser);
    await goto(browser, other.sessionId, `http://${LISTED}/signin.html`, SHOWN);
    const otherStopped = /block\.html/.test(await evalIn(browser, other.sessionId, 'location.href'));
    await browser.send('Target.closeTarget', { targetId: other.targetId }).catch(() => {});
    result('companion-door: Continue anyway, pressed twice, opens the site in that tab, a reload stays open, and another tab is still stopped', Boolean(opened) && stays && otherStopped, { opened, stays, otherStopped, at: await entry(tab.sessionId) });
    await browser.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});

    // A site on plain http with nothing on 443: Continue anyway opens it. (With Chrome's own defaults, section 7.)
    const httpOnly = await openPage(browser);
    await goto(browser, httpOnly.sessionId, `http://${HTTP_ONLY}/signin.html`, SHOWN);
    const httpBlock = await evalIn(browser, httpOnly.sessionId, "({ href: location.href, plain: !document.getElementById('plain').hidden })");
    const httpOpened = await passBlock(browser, httpOnly.sessionId, 'window.ran === true').then(() => true, (err) => err.message);
    const httpHref = await evalIn(browser, httpOnly.sessionId, 'location.href').catch(() => '');
    const httpEntry = await entry(httpOnly.sessionId);
    result('companion-door: Continue anyway opens a plain http site with nothing on its https port', httpOpened === true && httpHref.startsWith(`http://${HTTP_ONLY}/`)
      && httpBlock.plain === httpBlock.href.includes('#https:'), { httpBlock, httpOpened, httpHref, httpEntry });
    await browser.send('Target.closeTarget', { targetId: httpOnly.targetId }).catch(() => {});

    // An address asked for on https whose https fails is never sent to plain http, even when http would answer: someone
    // who can break a site's https must not get the person onto http by Sentinel's hand. Chrome's error page stays.
    const httpsOnly = await openPage(browser);
    await goto(browser, httpsOnly.sessionId, `https://${HTTPS_ONLY}/signin.html`, SHOWN);
    await passBlock(browser, httpsOnly.sessionId, 'window.ran === true').catch(() => {});
    await sleep(3000);
    const httpsHref = await evalIn(browser, httpsOnly.sessionId, 'location.href').catch(() => '');
    result('companion-door: an address asked for on https is never moved to plain http when its https fails', !hits[HTTPS_ONLY] && !/^http:/.test(httpsHref), { hits: hits[HTTPS_ONLY] || 0, httpsHref });
    await browser.send('Target.closeTarget', { targetId: httpsOnly.targetId }).catch(() => {});

    // A link opened in a new tab has nothing to go back to: the tab closes.
    const count = async () => (await browser.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').length;
    await goto(browser, web.sessionId, 'http://start.test/start.html');
    const before = await count();
    await evalIn(browser, web.sessionId, "document.getElementById('out').click()", { userGesture: true });
    let fresh = null;
    for (let i = 0; i < 40 && !fresh; i++) { await sleep(250); fresh = (await browser.send('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && /block\.html#.*new-tab/.test(t.url)) || null; }
    let closedTab = false;
    if (fresh) {
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId: fresh.targetId, flatten: true });
      await until(browser, sessionId, SHOWN, 8000);
      await evalIn(browser, sessionId, "document.getElementById('back') ? document.getElementById('back').click() : document.getElementById('go').click()").catch(() => {});
      for (let i = 0; i < 20 && !closedTab; i++) { await sleep(250); closedTab = (await count()) === before; }
    }
    result('companion-door: a link opened in a new tab is stopped too, and Take me back closes that tab', Boolean(fresh) && closedTab, { fresh: Boolean(fresh), closedTab });

    /* 2. A page the scanner flags after it opened, slowly. */
    let FLAG = null;
    const badges = {};
    for (const h of SLOW_CANDIDATES) { const v = await visit(`http://${h}/signin.html`); badges[h] = v.overall && v.overall.badge; if (!FLAG && badges[h] === 'red') FLAG = h; }
    FLAG = FLAG || SLOW_CANDIDATES.find((h) => badges[h] === 'orange');
    result('companion-door: the scanner flags a look-alike that is not on the list', Boolean(FLAG), badges);
    await evalIn(browser, opt.sessionId, "chrome.runtime.sendMessage({ type: 'refresh' }).then(() => 1)");
    slow = 5000;
    // Red, slowly: evidence. The page goes, box and all.
    const late = await openPage(browser);
    await goto(browser, late.sessionId, 'http://start.test/start.html');
    const t1 = Date.now();
    await goto(browser, late.sessionId, 'http://red-later.test/signin.html', "document.getElementById('pw')");
    const openedIn = Date.now() - t1;
    await evalIn(browser, late.sessionId, "document.getElementById('pw').focus()");
    const closed = await until(browser, late.sessionId, "/block\\.html\\?seen=1/.test(location.href)", 15000);
    await until(browser, late.sessionId, SHOWN, 8000);
    const box = await evalIn(browser, late.sessionId, "Boolean(document.getElementById('pw'))");
    const closedText = await pageText(browser, late.sessionId);
    await browser.send('Page.bringToFront', {}, late.sessionId);
    result(`companion-door: a page nobody has answered for opens at once (${openedIn} ms, the scanner takes 5 s); a red answer then closes it, box and all, and the page says so honestly`,
      openedIn < 4000 && Boolean(closed) && !box && /closed it when the check finished/.test(closedText) && /recovery guide/.test(closedText), { openedIn, closed, box, closedText: closedText.slice(0, 300) });
    await size(late.sessionId, 1366, 860); await sleep(900);
    await pictures(late.sessionId, 'closed-desktop');
    await size(late.sessionId, 360, 740); await sleep(500);
    await pictures(late.sessionId, 'closed-phone');
    await browser.send('Emulation.clearDeviceMetricsOverride', {}, late.sessionId);
    await evalIn(browser, late.sessionId, "history.back()").catch(() => {});
    const noReturn = await until(browser, late.sessionId, "location.hostname === 'start.test'", 6000);
    result('companion-door: Back from there goes to the page before, not to the flagged page', Boolean(noReturn), { href: await evalIn(browser, late.sessionId, 'location.href') });

    // Orange, slowly: a guess. The page stays as it is, with what was typed, and a warning over it that one press removes.
    const guess = await openPage(browser);
    await goto(browser, guess.sessionId, 'http://orange-later.test/signin.html', "document.getElementById('pw')");
    await evalIn(browser, guess.sessionId, "document.getElementById('pw').focus()");
    await browser.send('Input.insertText', { text: 'typed-before-the-answer' }, guess.sessionId);
    let warnText = '';
    for (let i = 0; i < 60 && !/looks like a scam/.test(warnText); i++) { await sleep(250); warnText = await pageText(browser, guess.sessionId); }
    const stillHere = await evalIn(browser, guess.sessionId, "location.hostname + '|' + document.getElementById('pw').value");
    await size(guess.sessionId, 1366, 860); await sleep(700);
    await pictures(guess.sessionId, 'warned-open-desktop');
    await size(guess.sessionId, 360, 740); await sleep(500);
    await pictures(guess.sessionId, 'warned-open-phone');
    await browser.send('Emulation.clearDeviceMetricsOverride', {}, guess.sessionId);
    // Continue anyway is folded under the why, as on the block page: opened the way a press on it does.
    const { root: doc } = await browser.send('DOM.getDocument', { depth: -1, pierce: true }, guess.sessionId);
    let fold = null;
    const walk = (n) => { if (fold) return; if (n.nodeName === 'DETAILS') { fold = n; return; } for (const c of [...(n.shadowRoots || []), ...(n.children || [])]) walk(c); };
    walk(doc);
    if (fold) await browser.send('DOM.setAttributeValue', { nodeId: fold.nodeId, name: 'open', value: '' }, guess.sessionId);
    await sleep(300);
    const pressed = await clickButton(browser, guess.sessionId, 'Continue anyway');
    await sleep(800);
    const afterText = await pageText(browser, guess.sessionId);
    const kept = await evalIn(browser, guess.sessionId, "location.hostname + '|' + document.getElementById('pw').value");
    await reloadAndWait(browser, guess.sessionId);
    const reloadText = await pageText(browser, guess.sessionId);
    await browser.send('Target.closeTarget', { targetId: guess.targetId }).catch(() => {});
    // The same warning over a dark site: one treatment, readable over either.
    const darkSite = await openPage(browser);
    await goto(browser, darkSite.sessionId, 'http://orange-later.test/dark-site', "document.getElementById('pw')");
    await evalIn(browser, darkSite.sessionId, "document.body.style.background = '#101418'; document.body.style.color = '#e8eaed'; 1");
    for (let i = 0; i < 60 && !/looks like a scam/.test(await pageText(browser, darkSite.sessionId)); i++) await sleep(250);
    await size(darkSite.sessionId, 1366, 860); await sleep(800);
    await shot(browser, darkSite.sessionId, 'companion-door-warned-open-over-dark-site');
    await browser.send('Target.closeTarget', { targetId: darkSite.targetId }).catch(() => {});

    result('companion-door: an orange answer after the page opened warns over it and keeps it: what was typed is still there, Continue anyway removes the warning, and a reload is not warned again',
      /looks like a scam/.test(warnText) && stillHere === 'orange-later.test|typed-before-the-answer' && pressed && !/looks like a scam/.test(afterText) && kept === stillHere && !/looks like a scam/.test(reloadText) && /Sign in to your account/.test(reloadText),
      { stillHere, pressed, kept, warned: warnText.slice(0, 200) });

    // Moved on before the answer: the tab it was about is on another site now and is left alone.
    await evalIn(browser, opt.sessionId, "chrome.runtime.sendMessage({ type: 'refresh' }).then(() => 1)");
    const moved = await openPage(browser);
    await goto(browser, moved.sessionId, `http://${FLAG}/moved-on`);
    await goto(browser, moved.sessionId, 'http://moved.test/here');
    await sleep(6500);
    const movedHref = await evalIn(browser, moved.sessionId, 'location.href');
    await browser.send('Target.closeTarget', { targetId: moved.targetId }).catch(() => {});
    slow = 0;
    result('companion-door: a tab that moved on before the slow answer came is left where it is', movedHref === 'http://moved.test/here', { movedHref });

    /* 2b. The warning over a page stays: above everything the page draws, put back when it is moved, pressable. */
    const warnedTab = async (at) => {
      const t = await openPage(browser);
      await goto(browser, t.sessionId, `http://orange-later.test/${at}`, "document.getElementById('pw')");
      for (let i = 0; i < 60 && !/looks like a scam/.test(await pageText(browser, t.sessionId)); i++) await sleep(250);
      await sleep(600);
      return t;
    };
    // What the browser itself has in its top layer, from the bottom up: the warning must be the last of them.
    const topLayer = async (sid) => {
      await browser.send('DOM.enable', {}, sid).catch(() => {});
      await browser.send('DOM.getDocument', { depth: -1, pierce: true }, sid);
      const { nodeIds } = await browser.send('DOM.getTopLayerElements', {}, sid);
      const out = [];
      for (const nodeId of nodeIds) { const { node } = await browser.send('DOM.describeNode', { nodeId }, sid); if (node.nodeName !== '::backdrop') out.push((node.attributes || []).includes('alertdialog') ? 'WARNING' : `${node.nodeName}#${node.attributes || ''}`); }
      return out;
    };
    const held = {};
    for (const [name, change] of Object.entries({
      untouched: '1',
      removed: "document.documentElement.lastElementChild.remove(); 1",
      restyled: "document.documentElement.lastElementChild.style.cssText = 'display:none'; 1",
      'style sheet': "document.head.insertAdjacentHTML('beforeend', '<style>div{opacity:0!important;visibility:hidden!important;transform:scale(0)!important}</style>'); 1",
      'dialog over it': "const d = document.createElement('dialog'); d.textContent = 'Hello'; document.body.append(d); d.showModal(); 1",
      'popover over it': "const p = document.createElement('div'); p.popover = 'manual'; p.style.cssText = 'width:100vw;height:100vh'; document.body.append(p); p.showPopover(); 1"
    })) {
      const t = await warnedTab(`stays-${Object.keys(held).length}`);
      await evalIn(browser, t.sessionId, change);
      await sleep(1000);
      const layers = await topLayer(t.sessionId).catch((err) => [err.message]);
      await shot(browser, t.sessionId, `companion-door-warning-stays-${name.replace(/ /g, '-')}`);
      // Pressed as a person presses it: back to the page before, or a blank one where there is none.
      const was = await evalIn(browser, t.sessionId, 'location.href');
      const hit = await clickButton(browser, t.sessionId, 'Take me back to safety');
      await sleep(1200);
      const left = (await evalIn(browser, t.sessionId, 'location.href').catch(() => 'gone')) !== was;
      held[name] = { ok: layers.at(-1) === 'WARNING' && hit && left, layers, hit, left };
      await browser.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
    }
    result('companion-door: the warning over a page is on top and pressable one second after the page removed, restyled or covered it', Object.values(held).every((x) => x.ok), held);

    const keeps = await warnedTab('keeps-taking-it-away');
    await evalIn(browser, keeps.sessionId, "const box = document.documentElement.lastElementChild; setInterval(() => box.remove(), 100); 1");
    const shut = await until(browser, keeps.sessionId, `location.protocol === 'chrome-extension:' && ${SHOWN}`, 15000).catch(() => false);
    const shutText = await pageText(browser, keeps.sessionId);
    await shot(browser, keeps.sessionId, 'companion-door-warning-kept-away');
    await browser.send('Target.closeTarget', { targetId: keeps.targetId }).catch(() => {});
    result('companion-door: a page that keeps taking the warning away is closed', Boolean(shut) && /looks like a scam|flagged this page/.test(shutText), { shut: Boolean(shut), text: shutText.slice(0, 200) });

    // A page that turns down the way the warning's page is opened is taken there by the browser.
    const stuck = await openPage(browser);
    await goto(browser, stuck.sessionId, 'http://start.test/start.html');
    slow = 2500;
    await goto(browser, stuck.sessionId, 'http://red-later.test/will-not-go', "document.getElementById('pw')");
    await evalIn(browser, stuck.sessionId, "navigation.addEventListener('navigate', (ev) => { if (ev.cancelable) ev.preventDefault(); }); 1");
    const went = await until(browser, stuck.sessionId, `location.protocol === 'chrome-extension:' && ${SHOWN}`, 15000).catch(() => false);
    slow = 0;
    await browser.send('Target.closeTarget', { targetId: stuck.targetId }).catch(() => {});
    result('companion-door: a red page that will not leave by itself is closed all the same', Boolean(went), { went: Boolean(went) });

    /* 3. A red answer closes the door on that address only. The proxy says red: whether the scanner would is not the question here. */
    red = 'http://moved.test/result-page';
    // Asked by the search page itself (serp.js): the worker takes this question from no other page.
    const serp = await openPage(browser);
    await goto(browser, serp.sessionId, 'http://www.google.com/search?q=result+page');
    await until(browser, opt.sessionId, `chrome.declarativeNetRequest.getSessionRules().then((r) => r.some((x) => (x.condition.urlFilter || '').includes('moved.test/result-page')))`, 15000);
    await browser.send('Target.closeTarget', { targetId: serp.targetId }).catch(() => {});
    const was = hits['moved.test'] || 0;
    const r = await openPage(browser);
    await goto(browser, r.sessionId, red, SHOWN);
    const atDoor = (hits['moved.test'] || 0) === was;
    const redText = await pageText(browser, r.sessionId);
    await goto(browser, r.sessionId, 'http://moved.test/another-page', "document.getElementById('pw')");
    const sameSite = (hits['moved.test'] || 0) > was;
    await browser.send('Target.closeTarget', { targetId: r.targetId }).catch(() => {});
    red = '';
    result('companion-door: a search result the scanner called red never loads when clicked, and the rest of its site still opens', atDoor && sameSite && /stopped it before it opened/.test(redText), { was, now: hits['moved.test'], sameSite, redText: redText.slice(0, 160) });

    /* 4. Nobody can fake it. */
    const forged = await openPage(browser);
    await goto(browser, forged.sessionId, `${ext}/src/block.html#http://plain.test/honest`, "location.hostname === 'plain.test'");
    const forgedText = await pageText(browser, forged.sessionId);
    await goto(browser, forged.sessionId, `http://start.test/start.html`);
    await evalIn(browser, forged.sessionId, `document.getElementById('f').src = ${JSON.stringify(`${ext}/src/block.html#http://${LISTED}/framed`)}`);
    await sleep(1500);
    const frames = (await browser.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'iframe' && t.url.includes('block.html'));
    let framedHidden = true;
    for (const f of frames) {
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId: f.targetId, flatten: true });
      framedHidden = framedHidden && await evalIn(browser, sessionId, 'document.documentElement.hidden');
    }
    await browser.send('Target.closeTarget', { targetId: forged.targetId }).catch(() => {});
    result('companion-door: the block page with an honest address after its # goes to the site with no warning, and inside a frame shows nothing', /Sign in to your account/.test(forgedText) && !/scam/.test(forgedText) && framedHidden, { forged: forgedText.slice(0, 80), frames: frames.length, framedHidden });

    /* 5. An honest page: not held, not touched. */
    const honest = await openPage(browser);
    const t2 = Date.now();
    await goto(browser, honest.sessionId, 'http://plain.test/signin.html', "document.getElementById('pw')");
    const honestIn = Date.now() - t2;
    await sleep(4000);
    const stayed = await evalIn(browser, honest.sessionId, "location.hostname === 'plain.test' && Boolean(document.getElementById('pw'))");
    await browser.send('Target.closeTarget', { targetId: honest.targetId }).catch(() => {});
    result(`companion-door: an honest page opens at once (${honestIn} ms) and stays`, honestIn < 4000 && stayed, { honestIn, stayed });

    /* 6. Pictures. */
    const look = await openPage(browser);
    await goto(browser, look.sessionId, `http://${LISTED}/account/verify?session=4f2a9c1e8b7d6a5f4e3d2c1b0a998877665544332211`, SHOWN);
    await until(browser, look.sessionId, "/Go to the real/.test(document.getElementById('go').textContent)", 8000);
    await size(look.sessionId, 1366, 860); await sleep(900);
    await pictures(look.sessionId, 'block-desktop');
    await evalIn(browser, look.sessionId, "document.getElementById('more').open = true");
    await sleep(200);
    await pictures(look.sessionId, 'block-desktop-why');
    await evalIn(browser, look.sessionId, "document.getElementById('more').open = false");
    await size(look.sessionId, 360, 740); await sleep(500);
    await pictures(look.sessionId, 'block-phone');
    const fit = await evalIn(browser, look.sessionId, 'document.documentElement.scrollWidth <= innerWidth');
    await evalIn(browser, look.sessionId, "document.getElementById('more').open = true; scrollTo(0, 9999)");
    await sleep(200);
    await pictures(look.sessionId, 'block-phone-why');
    await browser.send('Emulation.clearDeviceMetricsOverride', {}, look.sessionId);
    result('companion-door: the block page fits a phone with a long address and no sideways scroll', fit, { fit });

    await goto(browser, web.sessionId, `http://${LISTED}/popup`, SHOWN);
    const popStopped = await popup('stopped');
    await passBlock(browser, web.sessionId);
    await sleep(800);
    const popFlagged = await popup('flagged');
    await goto(browser, web.sessionId, 'http://plain.test/signin.html', "document.getElementById('pw')");
    await sleep(2500);
    const popClean = await popup('clean');
    result('companion-door: the popup answers first: stopped, flagged, and for an honest page what was really found, never a green it did not earn',
      /stopped it before it opened/.test(popStopped) && /flagged this page/.test(popFlagged) && /^(No warning signs|Not checked yet|Nothing conclusive)/.test(popClean) && !/Kit-style/.test(popClean) && !/left this week/.test(popClean), { popStopped, popFlagged, popClean });

    await browser.send('Emulation.clearDeviceMetricsOverride', {}, opt.sessionId);
    await size(opt.sessionId, 1366, 900);
    await goto(browser, opt.sessionId, `${ext}/src/options.html`, "document.getElementById('headline').textContent !== 'Sentinel'");
    await sleep(500);
    const groups = await evalIn(browser, opt.sessionId, "[...document.querySelectorAll('h2')].map((h) => h.textContent)");
    const emoji = await evalIn(browser, opt.sessionId, "/\\p{Extended_Pictographic}/u.test(document.body.innerText) || Boolean(document.getElementById('badgeStyle'))");
    await pictures(opt.sessionId, 'settings-desktop');
    await size(opt.sessionId, 360, 740); await sleep(300);
    const optFit = await evalIn(browser, opt.sessionId, 'document.documentElement.scrollWidth <= innerWidth');
    await pictures(opt.sessionId, 'settings-phone');
    await browser.send('Emulation.clearDeviceMetricsOverride', {}, opt.sessionId);
    result('companion-door: settings are What Sentinel reads, Look, Browsing, Email and chat, Password alarm and Advanced, with no emoji option, and fit a phone', String(groups) === 'What Sentinel reads,Look,Browsing,Email and chat,Password alarm,Advanced' && !emoji && optFit, { groups, emoji, optFit });

    // The switch: off, the door opens, as it says.
    await evalIn(browser, opt.sessionId, "chrome.storage.sync.set({ warnOnNavigate: false })");
    await sleep(800);
    const offHosts = await rules();
    await evalIn(browser, opt.sessionId, "chrome.storage.sync.set({ warnOnNavigate: true })");
    result('companion-door: Stop dangerous pages off takes the rule away', offHosts === 0, { offHosts });

    /* 7. Chrome's own defaults. Chrome switches a typed http address to https before the door sees it, so the block
       page holds https. Continue anyway goes to the http address the person asked for, and ends where Chrome ends for
       any http-only site: the site (Chrome 156 falls back) or Chrome's own "not secure" warning (157). The block page
       says so first. A site Sentinel never stopped is the measure of what Chrome does. */
    const UNLISTED = 'open-http-site.com';
    const d = await launch([RULES([HTTP_ONLY, UNLISTED])]);
    try {
      const dId = (await d.browser.send('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension') })).id;
      const dOpt = await openPage(d.browser);
      await goto(d.browser, dOpt.sessionId, `chrome-extension://${dId}/src/options.html`, "typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id");
      await evalIn(d.browser, dOpt.sessionId, `(async () => { await chrome.storage.local.set({ authToken: ${JSON.stringify(token)} }); await chrome.storage.sync.set({ apiBase: ${JSON.stringify(via)} }); await chrome.runtime.sendMessage({ type: 'refresh' }); return true; })()`);
      let dRules = 0;
      for (let i = 0; i < 40 && !dRules; i++) { await sleep(250); dRules = await evalIn(d.browser, dOpt.sessionId, 'chrome.declarativeNetRequest.getDynamicRules().then((r) => r.length ? r[0].condition.requestDomains.length : 0)'); }
      const at = async (sid) => {
        const h = await d.browser.send('Page.getNavigationHistory', {}, sid).catch(() => null);
        return { entry: h ? h.entries[h.currentIndex].url : '', href: await evalIn(d.browser, sid, 'location.href').catch(() => ''), ran: await evalIn(d.browser, sid, 'window.ran === true').catch(() => false) };
      };
      const own = await openPage(d.browser);
      await d.browser.send('Page.navigate', { url: `http://${UNLISTED}/signin.html` }, own.sessionId);
      await sleep(3000);
      const chrome = await at(own.sessionId);
      const t = await openPage(d.browser);
      await goto(d.browser, t.sessionId, `http://${HTTP_ONLY}/signin.html`, SHOWN);
      const blocked = await evalIn(d.browser, t.sessionId, "({ href: location.href, plain: !document.getElementById('plain').hidden })");
      await evalIn(d.browser, t.sessionId, "(() => { document.getElementById('more').open = true; document.getElementById('pass').click(); return true; })()");
      await sleep(4000);
      const after = await at(t.sessionId);
      const asked = `http://${HTTP_ONLY}/signin.html`;
      result('companion-door: with Chrome\'s own defaults, the block page says the browser may warn once more, and Continue anyway goes to the http address asked for and ends where Chrome ends for any http-only site',
        dRules > 0 && blocked.plain === blocked.href.includes('#https:') && after.entry === asked
          && (chrome.ran ? after.ran : !after.ran && /^chrome-error:/.test(after.href) && /^chrome-error:/.test(chrome.href)),
        { version: (await d.browser.send('Browser.getVersion')).product, blocked, after, chromeOnAnHttpOnlySite: chrome, hits: hits[HTTP_ONLY] || 0 });
    } finally { await d.close(); }
  } finally {
    await close();
    files.server.close();
    proxy.close();
    stand.close();
    sentinel.kill();
    await sleep(500);
    try { fs.rmSync(data, { recursive: true, force: true }); } catch { /* temp */ }
  }
}

module.exports = checkCompanionDoor;
