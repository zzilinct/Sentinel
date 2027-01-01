'use strict';
/**
 * call-frame  "Is this call a scam?" and "Check a phone number", opened from inside the app, stay in the app's frame (its
 *             side bar), from every link the app has and from the Windows app's own menu, which opens /call and /number.
 *             They work there as on the website: ticks change the answer, the answer stays on screen, and the recovery
 *             guide and the message check they lead to are the app's own. With no account both stay open to anyone, as
 *             the website's pages, and in a browser /call and /number stay the website's pages.
 *             Pictures: call-frame-<page>-<size>-<scheme>.png.
 */
const { sleep, result, launch, evalIn, openPage, goto, shot, typeText, startServer, watchErrors, clickSel, until } = require('./_shared');

const FRAME = `(() => { const side = document.querySelector('.shell .side'), h1 = document.querySelector('main h1'), a = document.querySelector('[data-call-answer]');
  return { path: location.pathname, frame: Boolean(side && side.getBoundingClientRect().width > 0), siteNav: Boolean(document.querySelector('header.nav')), h1: h1 && h1.textContent, here: (document.querySelector('.side [aria-current]') || {}).textContent?.trim() || '',
    verdict: a && a.dataset.verdict, title: document.title, sideways: document.documentElement.scrollWidth - innerWidth }; })()`;
const DRAWN = "document.querySelector('[data-call-answer][data-verdict]')";

async function checkCallFrame() {
  const server = await startServer('call-frame');
  const { base } = server;
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const errors = await watchErrors(browser, s);
    const ev = (e) => evalIn(browser, s, e);
    const size = (width, height, mobile = false) => browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s);
    const scheme = (v) => browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
    const agent = await ev('navigator.userAgent');
    // The Windows app's window says it is one, as every Electron window does.
    const windowsApp = (on) => browser.send('Emulation.setUserAgentOverride', { userAgent: on ? agent.replace('Chrome/', 'sentinel/1.25.0 Chrome/').replace(' Safari/', ' Electron/41.0.0 Safari/') : agent }, s);
    await size(1366, 900); await scheme('dark');

    /* ------------------------------------------------------------ no account */
    for (const app of [false, true]) {
      await windowsApp(app);
      const seen = [];
      for (const p of ['/call', '/number', '/app/call', '/app/number']) { await goto(browser, s, base + p); await until(browser, s, DRAWN, 6000); seen.push(await ev(FRAME)); }
      result(`call-frame: with no account${app ? ', in the Windows app' : ''}, both checks open for anyone, with no sign-in`, seen.every((x, i) => x.path === ['/call', '/number'][i % 2] && x.verdict === 'hold'), seen.map((x) => `${x.path} ${x.verdict}`));
    }
    await windowsApp(false);

    await goto(browser, s, `${base}/login`);
    const signed = await ev(`(async () => {
      const post = (p, b) => fetch('/api/v1' + p, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.status);
      const who = { email: 'frame-${Date.now()}@example.com', password: 'Call-Frame-Lamp-2026' };
      return [await post('/auth/signup', { ...who, firstName: 'Sam', ageConfirmed: true, termsAccepted: true }), await post('/auth/login', who)];
    })()`);
    if (signed.join() !== '201,200') throw new Error(`the test account could not sign in: ${signed}`);

    /* ------------------------------------------------- every link in the app */
    const HOME = "document.querySelector('#view .view:not([data-shell=\"\"]) h1')";
    const inside = (x, h1) => x.frame && !x.siteNav && x.h1 === h1 && x.verdict === 'hold' && x.sideways <= 0;
    const CALL = 'Is this call a scam?', NUMBER = 'Check a phone number';
    for (const [name, from, ready, words, h1] of [
      ['the side bar', '/app', HOME, '.side__link|Is this call a scam?', CALL],
      ['the Overview', '/app', HOME, '.quick a|Someone is calling me', CALL],
      ['Check something', '/app/check', "document.querySelector('.ask__call a')", '.ask__call a|Is this call a scam?', CALL],
      ['Check something', '/app/check', "document.querySelector('.ask__call a')", '.ask__call a|Check the number', NUMBER]
    ]) {
      await goto(browser, s, base + from, ready);
      const [sel, text] = words.split('|');
      await ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((a) => a.textContent.trim() === ${JSON.stringify(text)}).setAttribute('data-press', ''); true`);
      await clickSel(browser, s, '[data-press]');
      await until(browser, s, DRAWN, 10000); await sleep(400);
      const x = await ev(FRAME);
      result(`call-frame: "${text}" on ${name} opens inside the app, side bar and all`, inside(x, h1), x);
    }

    /* ---------------------------------------------- the Windows app's menu */
    await windowsApp(true);
    for (const [p, h1] of [['/call', CALL], ['/number', NUMBER]]) {
      await goto(browser, s, base + p); await until(browser, s, DRAWN, 8000); await sleep(400);
      const x = await ev(FRAME);
      result(`call-frame: ${p}, as the Windows app's menu opens it, is inside the app`, inside(x, h1), x);
    }
    await windowsApp(false);
    await goto(browser, s, `${base}/call`); await until(browser, s, DRAWN, 8000);
    const site = await ev(FRAME);
    result('call-frame: in a browser, signed in, /call is still the website\'s page', site.path === '/call' && site.siteNav && site.verdict === 'hold', site);

    /* --------------------------------------------------- they work in there */
    await goto(browser, s, `${base}/app/call`); await until(browser, s, DRAWN, 8000);
    const here = await ev(FRAME);
    await clickSel(browser, s, 'input[name=who][value=bank]');
    await clickSel(browser, s, 'input[name=ask][value=hurry]');
    await clickSel(browser, s, 'input[name=ask][value=code]');
    await sleep(500);
    const told = await ev(`(() => { const a = document.querySelector('[data-call-answer]').getBoundingClientRect(); return { big: document.querySelector('.call__verdict').textContent, top: Math.round(a.top), bottom: Math.round(a.bottom), screen: innerHeight }; })()`).catch((e) => String(e));
    result('call-frame: in the app the side bar marks the page, and ticks change an answer that stays on screen', here.here === CALL && here.title.startsWith(CALL) && told.big === 'Hang up now.' && told.top >= 0 && told.bottom <= told.screen, { here, told });
    await clickSel(browser, s, '.call__more a');
    const guide = await until(browser, s, "document.querySelector('[data-recover-plan] li') && { path: location.pathname + location.search, frame: Boolean(document.querySelector('.shell .side')) }", 10000);
    result('call-frame: its recovery guide is the app\'s own', Boolean(guide) && guide.frame && guide.path === '/app/recover?happened=code', guide);
    await ev('history.back(); true');
    const kept = await until(browser, s, "document.querySelector('[data-call] input:checked') && [...document.querySelectorAll('[data-call] input:checked')].map((i) => i.value).join()", 8000);
    result('call-frame: Back finds every tick still there', kept === 'code,hurry,bank', { kept });

    await goto(browser, s, `${base}/app/check`, "document.querySelector('[data-check-text]')");
    await ev("document.querySelector('[data-check-text]').focus(); true");
    await typeText(browser, s, '+44 7911 123456'); await sleep(200);
    await clickSel(browser, s, '.ask__go');
    await until(browser, s, "document.querySelector('#num-in')", 10000); await sleep(300);
    const num = { ...await ev(FRAME), given: await ev("(document.querySelector('#num-in') || {}).value") };
    result('call-frame: a number put in Check something opens the number check inside the app, with the number in it', num.frame && num.given === '+44 7911 123456', num);
    await clickSel(browser, s, 'input[name=did][value=gave]'); await sleep(200);
    const after = await ev("(document.querySelector('[data-guide] a') || { getAttribute: () => '' }).getAttribute('href')");
    result('call-frame: and its recovery guide is the app\'s own', after === '/app/recover?happened=card,password,code', { after });

    /* ------------------------------------------------------------- pictures */
    const wide = [];
    for (const [id, w, h, mobile] of [['desk', 1366, 900, false], ['small', 1000, 700, false], ['phone', 390, 844, true]]) for (const v of ['dark', 'light']) for (const p of ['call', 'number']) {
      await size(w, h, mobile); await scheme(v);
      await goto(browser, s, `${base}/app/${p}`); await until(browser, s, DRAWN, 8000); await sleep(700);
      const x = await ev(FRAME);
      if (!x.frame || x.sideways > 0) wide.push(`${p} ${id}: ${x.path} frame ${x.frame} sideways ${x.sideways}`);
      await shot(browser, s, `call-frame-${p}-${id}-${v}`);
      if (p === 'call') {
        await clickSel(browser, s, 'input[name=ask][value=hurry]'); await sleep(500);
        const a = await ev("(() => { const r = document.querySelector('[data-call-answer]').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), innerHeight]; })()");
        if (a[0] < 0 || a[1] > a[2]) wide.push(`${id}: the answer is off the screen when the last box is ticked: ${a}`);
        await shot(browser, s, `call-frame-call-${id}-${v}-ticked`);
        await clickSel(browser, s, '[data-call] button[type=reset]');
      }
    }
    result('call-frame: at every size both fit, in the frame, and the answer is on screen when the last box is ticked', !wide.length, wide);
    result('call-frame: no console errors', !errors.length, errors.slice(0, 5));
  } finally { await close(); await server.stop(); }
}

module.exports = checkCallFrame;
