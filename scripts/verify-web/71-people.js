'use strict';
/**
 * people   The app walked through as five people would: someone new with a suspicious text, someone checking a file,
 *          someone on the phone with a caller, someone who has just been scammed, and someone changing settings; then the
 *          Windows app's Overview with protection on, off and paused. Every step is a real press or key, at desktop and
 *          phone size, dark and light, with a picture of each: people-<size>-<theme>-<step>.png (the screen as it is)
 *          and ...-full.png (the whole page). What it asserts is what those people need: the answer to "am I protected?"
 *          first, the verdict and what to do in view without scrolling, nothing that jumps, nothing that keeps moving.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { OUT, sleep, result, launch, evalIn, goto, shot, typeText, pressEnter, pressKey, startServer, watchErrors, clickSel, until } = require('./_shared');

const SIZES = { desktop: [1366, 900, false], phone: [390, 844, true] };
const TEXT = 'USPS: Your parcel is on hold at our depot due to an unpaid $1.99 redelivery fee. Pay within 24 hours or it will be returned: https://usps-redeliver.top/track';

/** The Windows app's bridge, as far as the Overview reads it. */
const APP = (over) => `(() => {
  const info = Object.assign({ version: '1.23.0', platform: 'win32', embeddedServer: false, liveMode: 'fast', autoScan: true, openAtLogin: true,
    live: { supported: true, enabled: true, active: true }, downloads: { active: true, folder: 'Downloads' }, defense: { supported: true, active: true, watched: ['Downloads'] },
    mySites: true, scanMenu: { supported: true, enabled: false }, clipboardCheck: true, commandShield: true, walletGuard: true, remoteGuard: { supported: true, enabled: true, trusted: [] },
    chatSafety: { supported: true, enabled: true }, textSafety: { supported: true, enabled: true }, exposureAlerts: true, update: { status: 'current', supported: true } }, ${JSON.stringify(over)});
  const known = { info: async () => JSON.parse(JSON.stringify(info)), mySites: async () => [], lockStatus: async () => ({ supported: true, set: false, record: [] }),
    checkUpdates: async () => ({ status: 'current' }), recentDownloads: async () => [], defense: async () => ({ ledger: [] }), exposures: async () => [] };
  window.sentinelDesktop = new Proxy(known, { get: (k, n) => k[n] || (typeof n !== 'string' ? undefined : /^on[A-Z]/.test(n) ? () => () => {} : /^set[A-Z]/.test(n) ? async () => ({}) : undefined) });
})();`;

/** Where the verdict and the first thing to do are on the screen, above a phone's bar. */
const IN_VIEW = `(() => { const h = document.querySelector('[data-out] [data-result] h2'), n = document.querySelector('[data-out] .next-steps li');
  const bar = matchMedia('(max-width: 900px)').matches ? document.querySelector('.side').offsetHeight : 0; const box = (e) => e && e.getBoundingClientRect();
  return { heading: Math.round(box(h).top), firstStep: n ? Math.round(box(n).bottom) : null, screen: innerHeight - bar, focus: document.activeElement === h }; })()`;
const GUARD = `(() => { const g = document.querySelector('.guard'), r = g.getBoundingClientRect(), b = document.querySelector('.scanbox').getBoundingClientRect(); return { tone: g.dataset.guard, says: g.querySelector('h2').textContent, body: g.querySelector('p').textContent, act: (g.querySelector('.guard__go') || {}).textContent, bottom: Math.round(r.bottom), aboveBox: r.bottom <= b.top, screen: innerHeight }; })()`;

async function checkPeople() {
  const server = await startServer('people');
  const { base } = server;
  const { browser, close } = await launch();
  const files = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-people-'));
  fs.writeFileSync(path.join(files, 'Invoice_2026.pdf.exe'), 'An example file for a check. It holds only these words.\n');
  fs.writeFileSync(path.join(files, 'Garden notes.txt'), 'Tomatoes by the wall, beans by the fence.\n');
  const seen = [];
  try {
    for (const [size, [width, height, mobile]] of Object.entries(SIZES)) {
      for (const theme of ['dark', 'light']) {
        const { browserContextId } = await browser.send('Target.createBrowserContext', {});
        const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId: s } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
        await browser.send('Page.enable', {}, s);
        await browser.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
        await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s);
        await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'no-preference' }] }, s);
        // What moves under the person without them asking, added up on each page (Chrome's own layout-shift entries).
        await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__shift = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift.push([Math.round(e.startTime), +e.value.toFixed(4), (e.sources || []).slice(0, 3).map((x) => x.node && (x.node.className || x.node.nodeName)).join(' + ')]); }).observe({ type: 'layout-shift', buffered: true });` }, s);
        const errors = await watchErrors(browser, s);
        const run = (js) => evalIn(browser, s, js);
        const api = (p, body) => run(`fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
        const pic = async (name, full = false) => {
          const file = `people-${size}-${theme}-${name}`;
          await shot(browser, s, file);
          if (!full) return;
          const { cssContentSize: c } = await browser.send('Page.getLayoutMetrics', {}, s);
          const { data } = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(Math.ceil(c.height), 5000), scale: 1 } }, s);
          fs.writeFileSync(path.join(OUT, `${file}-full.png`), Buffer.from(data, 'base64'));
        };
        const press = (sel) => clickSel(browser, s, sel);
        const facts = { size, theme };
        seen.push(facts);
        const shifts = async (name) => { facts[`${name} shifts`] = await run('window.__shift.splice(0)'); };
        const settled = "!document.querySelector('#view .skeleton') && !document.querySelector('[data-scanning]')";
        const setFile = async (file) => {
          const { root } = await browser.send('DOM.getDocument', { depth: 0 }, s);
          const { nodeId } = await browser.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-file]' }, s);
          await browser.send('DOM.setFileInputFiles', { nodeId, files: [path.join(files, file)] }, s);
        };
        const nav = async (route) => {
          // A phone's bar holds four pages and More; the rest are in the palette, as a person finds them.
          const there = await run(`(() => { const a = document.querySelector('.side__link[data-route="${route}"], .side__link[href="${route}"]'); return Boolean(a && a.getBoundingClientRect().width); })()`);
          if (there) return press(`.side__link[data-route="${route}"], .side__link[href="${route}"]`);
          await press('.side__more');
          await sleep(300);
          const words = { recover: 'recovery', '/app/call': 'call', settings: 'settings', week: 'week', sites: 'site rules', plan: 'plan' }[route] || route;
          await typeText(browser, s, words);
          await sleep(250);
          facts[`palette ${route}`] = await run("[...document.querySelectorAll('.palette__label')].map((x) => x.textContent).slice(0, 4)");
          if (route === 'recover') await pic('more-search');
          await pressEnter(browser, s);
        };

        await goto(browser, s, `${base}/login`);
        const email = `people-${size}-${theme}-${Date.now()}@example.com`;
        const password = 'People-Walk-Lamp-2026';
        await api('/auth/signup', { email, password, firstName: 'Maria', ageConfirmed: true, termsAccepted: true });
        await api('/auth/login', { email, password });

        /* ------------------------------ 1. someone new, with a text message */
        await goto(browser, s, `${base}/app`, "document.querySelector('#view .view:not([data-shell=\"\"]) h1')");
        await sleep(250); await pic('1a-first-screen-250ms');
        await until(browser, s, settled); await sleep(1800);
        await pic('1b-first-screen', true);
        await shifts('overview');
        facts.moving = await run("document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity).map((a) => a.animationName + ' on ' + (a.effect.target.className.baseVal ?? a.effect.target.className))");
        facts.top = await run(`[...document.querySelectorAll('#view h1, #view h2')].map((h) => h.textContent.trim() + ' @' + Math.round(h.getBoundingClientRect().top + scrollY))`);
        facts.guard = await run(GUARD);
        await press('.scanbox input');
        await typeText(browser, s, TEXT);
        await pic('1c-pasted');
        let t = Date.now();
        await pressEnter(browser, s);
        await sleep(120); await pic('1d-checking');
        await until(browser, s, "document.querySelector('[data-text-result], [data-out] .banner, [data-out] .empty')", 20000);
        facts['text answer ms'] = Date.now() - t;
        await sleep(900);
        facts['text in view'] = await run(IN_VIEW);
        await pic('1e-answer', true);
        await shifts('text answer');

        /* ------------------------------------------ 2. someone with a file */
        await nav('check');
        await sleep(700); await pic('2a-check-empty', true);
        await setFile('Invoice_2026.pdf.exe'); await sleep(400); await pic('2b-file-chosen');
        t = Date.now();
        await press('.ask__go');
        await until(browser, s, "document.querySelector('[data-out] [data-result], [data-out] .banner, [data-out] .empty')", 30000);
        facts['file answer ms'] = Date.now() - t;
        await sleep(1200); facts['file in view'] = await run(IN_VIEW); facts['file words'] = await run("document.querySelector('[data-out] [data-result]').innerText"); await pic('2c-bad-file', true);
        await nav('check'); await sleep(500);
        await setFile('Garden notes.txt'); await sleep(300); await press('.ask__go');
        await until(browser, s, "document.querySelector('[data-out] [data-result], [data-out] .banner, [data-out] .empty')", 30000);
        await sleep(1200); await pic('2d-clean-file', true);
        await nav('check'); await sleep(500);
        await press('.ask__go'); await sleep(700); await pic('2e-pressed-empty');
        facts['pressed empty'] = await run("document.querySelector('[data-says]').textContent");
        await press('[data-check-text]'); await typeText(browser, s, 'paypa1-secure-login.com/account'); await sleep(200); await pic('2f-link-typed');
        await pressEnter(browser, s);
        await until(browser, s, "document.querySelector('[data-out] [data-result]')", 30000); await sleep(1200); facts['link in view'] = await run(IN_VIEW); facts['link words'] = await run("document.querySelector('[data-out] [data-result]').innerText"); await pic('2g-bad-link', true);
        await nav('history'); await until(browser, s, settled); await sleep(900); await pic('2h-history', true);

        /* ------------------------------- 3. someone on the phone right now */
        await nav('/app/call');
        await until(browser, s, "location.pathname === '/app/call' && document.querySelector('[data-call] input')"); await sleep(1500);
        await pic('3a-call', true);
        await press('input[name=who][value=bank]'); await sleep(400);
        await press('input[name=ask][value=code]'); await sleep(900); await pic('3b-call-answer');
        facts['call answer'] = await run("(() => { const a = document.querySelector('[data-call-answer][data-verdict]'); const r = a && a.getBoundingClientRect(); return a && { words: a.innerText.slice(0, 120), top: Math.round(r.top), bottom: Math.round(r.bottom), screen: innerHeight }; })()");
        await pic('3c-call-answer', true);

        /* ----------------------------------- 4. someone just been scammed */
        await goto(browser, s, `${base}/app`, "document.querySelector('#view .view:not([data-shell=\"\"]) h1')"); await sleep(900);
        await nav('recover');
        await until(browser, s, "document.querySelector('.recover__pick')"); await sleep(900); await pic('4a-recover', true);
        await press('.recover__pick input[value=bank]'); await sleep(200); await press('.recover__pick input[value=remote]'); await sleep(500); await pic('4b-ticked', true);
        await press('[data-step=stop]'); await sleep(400); await pic('4c-step-done');

        /* --------------------------------------- 5. someone changing settings */
        await nav('settings');
        await until(browser, s, "document.querySelector('[data-set-row]')"); await sleep(1200); await pic('5a-settings', true);
        await press('[data-set-row="text-size"] [data-seg="larger"]'); await sleep(900); await pic('5b-larger', true);
        await goto(browser, s, `${base}/app`, "document.querySelector('#view .view:not([data-shell=\"\"]) h1')"); await until(browser, s, settled); await sleep(1500); await pic('5c-overview-larger', true);
        await goto(browser, s, `${base}/app/settings`, "document.querySelector('[data-set-row]')"); await sleep(500);
        await press('[data-set-row="text-size"] [data-seg="standard"]'); await sleep(500);
        if (await run("Boolean(document.querySelector('[data-set-find]'))")) { await press('[data-set-find]'); await typeText(browser, s, 'warnings'); await sleep(700); await pic('5d-find'); }
        for (const p of ['protection', 'week', 'sites', 'plan', 'checkup', 'assistants']) {
          await goto(browser, s, `${base}/app/${p}`, "document.querySelector('#view h1')"); await until(browser, s, settled); await sleep(1500); await pic(`5e-${p}`, true); await shifts(p);
        }
        // Keyboard: the Overview from the top of the page, the palette, and out again.
        await goto(browser, s, `${base}/app`, "document.querySelector('#view .view:not([data-shell=\"\"]) h1')"); await sleep(1200);
        const stops = [];
        for (let i = 0; i < 40; i++) { await pressKey(browser, s, 'Tab'); stops.push(await run("(document.activeElement.getAttribute('aria-label') || document.activeElement.textContent || document.activeElement.name || document.activeElement.tagName).trim().replace(/\\s+/g, ' ').slice(0, 30)")); }
        facts.tab = stops.join(' > ');
        await pressKey(browser, s, 'k', { ctrl: true }); await sleep(300); await pic('5f-palette'); await pressKey(browser, s, 'Escape');
        // The page changing: what is on screen right after a press.
        for (const [route, at] of [['check', 60], ['history', 160]]) { await press(`.side__link[data-route="${route}"]`); await sleep(at); await pic(`5g-to-${route}-${at}ms`); await sleep(900); }

        /* ------------------------------------------ the Windows app's Overview */
        for (const [name, over] of [['on', {}], ['live-off', { live: { supported: true, enabled: false } }], ['all-off', { live: { supported: true, enabled: false }, downloads: { active: false }, defense: { supported: true, active: false } }],
          ['used-up', { live: { supported: true, enabled: true, active: true, reason: null, spent: { until: 4102617600000, back: 'Monday, January 4 at 12:00 AM', title: 'Live scanning is paused until Monday', says: "This week's live scanning time is used up. Sites on Sentinel's lists of known dangers still bring a warning. Other pages and links are not checked until Monday, January 4 at 12:00 AM." } } }]]) {
          for (const plan of name === 'on' || name === 'used-up' ? ['free', 'max'] : ['max']) {
            await api('/billing/plan', { plan });
            // On Free the real app only compares new downloads with its list (desktop/src/downloads.js).
            const real = plan === 'free' ? { ...over, downloads: { active: true, reason: null, compareOnly: true, noList: false } } : over;
            const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: APP(real) }, s);
            await goto(browser, s, `${base}/app`, "document.querySelector('#view .view:not([data-shell=\"\"]) h1')");
            await run("localStorage.setItem('sentinel:first-choices', '1')");
            await goto(browser, s, `${base}/app`, "document.querySelector('#view .view:not([data-shell=\"\"]) h1')");
            await until(browser, s, settled); await sleep(1600); facts[`guard ${name} ${plan}`] = await run(GUARD); await pic(`6-windows-${name}-${plan}`, true); await shifts(`windows ${name} ${plan}`);
            await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, s);
          }
        }
        // Chrome's own notice, not the app's: leaving for /app starts a page transition, and /app opts out of it by having no
        // styles for one in its first frame (65-arrive-press), so the browser drops it. No page code holds that promise.
        facts.errors = errors.filter((e) => !/ViewTransition opt-in disabled/.test(e));
        await browser.send('Target.closeTarget', { targetId });
      }
    }
    fs.writeFileSync(path.join(OUT, 'people.json'), JSON.stringify(seen, null, 1));
    result('people: no step of any walk logged an error', seen.every((f) => !f.errors.length), seen.flatMap((f) => f.errors));
    const at = (f) => `${f.size} ${f.theme}`;
    result('people: "am I protected?" is answered first, above the box, on the first screen', seen.every((f) => f.guard.aboveBox && f.guard.bottom < f.guard.screen), seen.map((f) => [at(f), f.guard]));
    const TONES = { 'guard on free': 'part', 'guard used-up free': 'warn', 'guard on max': 'ok', 'guard live-off max': 'warn', 'guard all-off max': 'off', 'guard used-up max': 'warn' };
    result('people: in the Windows app the answer is what is running, and never "protected" when something is off', seen.every((f) => Object.entries(TONES).every(([k, tone]) => f[k].tone === tone && f[k].aboveBox)), seen.map((f) => [at(f), ...Object.keys(TONES).map((k) => f[k])]));
    const inView = (v) => v.heading >= 0 && v.firstStep !== null && v.firstStep <= v.screen && v.focus;
    result('people: on the Free plan the card says what Free gets: sites for 15 minutes a week, new programs, new downloads only compared, and never "You are protected"', seen.every((f) => {
      const [is, spent] = [f['guard on free'], f['guard used-up free']];
      return /^Sentinel is on, within the Free plan$/.test(is.says) && /sites you open for 15 minutes a week, and watches new programs\. It compares new downloads with a list of known harmful files\. Download protection is not in this plan/.test(is.body) && /^Live scanning is paused until Monday$/.test(spent.says) && /known dangers still bring a warning\. Other pages and links are not checked until Monday/.test(spent.body);
    }), seen.map((f) => [at(f), f['guard on free'], f['guard used-up free']]));
    result('people: a bad text, file and link each show the verdict and the first thing to do without scrolling', seen.every((f) => inView(f['text in view']) && inView(f['file in view']) && inView(f['link in view'])), seen.map((f) => [at(f), f['text in view'], f['file in view'], f['link in view']]));
    result('people: a listed link names the list that has it, beside what was not checked', seen.every((f) => /Sentinel.s own threat list names this address/.test(f['link words']) && !/Threat lists name this address/.test(f['link words'])), seen.map((f) => f['link words'].slice(0, 600)));
    result('people: in a browser a bad file\'s advice never sends anyone to the Windows app\'s Defense', seen.every((f) => /Delete it\./.test(f['file words']) && !/quarantine/.test(f['file words'])), seen.map((f) => f['file words'].slice(0, 600)));
    result('people: Check pressed with nothing in the box says so beside the box', seen.every((f) => /^Nothing to check yet/.test(f['pressed empty'])), seen.map((f) => f['pressed empty']));
    result('people: nothing on the Overview moves by itself', seen.every((f) => !f.moving.length), seen.map((f) => [at(f), f.moving]));
    // The side bar is measured by its own checks (58-vibe); this is the page a person is reading.
    const jumps = (f) => Object.entries(f).filter(([k]) => k.endsWith(' shifts')).flatMap(([k, l]) => l.filter(([, v, what]) => v > 0.005 && !/^side__/.test(what)).map((x) => [at(f), k, ...x]));
    result('people: no page moves under the person once it is drawn', !seen.flatMap(jumps).length, seen.flatMap(jumps));
  } finally { fs.writeFileSync(path.join(OUT, 'people.json'), JSON.stringify(seen, null, 1)); await close(); await server.stop(); fs.rmSync(files, { recursive: true, force: true }); }
}

module.exports = checkPeople;
