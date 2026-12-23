'use strict';
/**
 * side-still  The app's side bar stands where it was first drawn: nothing that arrives later (the model running here, the
 *             plan's figures, the account's name, the fonts, the marks) moves a link or button away from under the pointer. Every
 *             frame of a load is read, at three heights (a laptop's, one the bar is too tall for, a full
 *             screen's), with the model it asks for answered at once and held back, so a slow answer cannot hide behind a fast one.
 */
const { sleep, result, launch, evalIn, openPage, startServer, until } = require('./_shared');

// Where each row of the bar is, in every frame from the first one that draws it, and which other parts changed with it.
const WATCH = `(() => {
  const log = window.__side = { first: null, moves: [], frames: 0 };
  let was = null;
  const y = (e) => { const r = e.getBoundingClientRect(); return r.height ? Math.round(r.top * 10) / 10 : null; };
  const h = (q) => { const e = document.querySelector(q); return e ? Math.round(e.getBoundingClientRect().height * 10) / 10 : null; };
  const look = () => {
    const links = [...document.querySelectorAll('.side__nav > *, .side__search, .side__foot > button')];
    if (document.querySelector('.side__foot') && links.length && document.readyState !== 'loading') {
      const now = { links: Object.fromEntries(links.map((e, i) => [i + ' ' + (e.getAttribute('href') || e.className), y(e)])),
        parts: { logo: h('.side .logo'), badge: h('.model-badge'), search: h('.side__search'), nav: h('.side__nav'), foot: h('.side__foot') } };
      log.frames++;
      if (!log.first) log.first = now;
      else {
        const moved = Object.keys(now.links).filter((k) => now.links[k] !== was.links[k]).map((k) => k + ': ' + was.links[k] + ' to ' + now.links[k]);
        const parts = Object.keys(now.parts).filter((k) => now.parts[k] !== was.parts[k]).map((k) => k + ' ' + was.parts[k] + ' to ' + now.parts[k]);
        if (moved.length || parts.length) log.moves.push({ ms: Math.round(performance.now()), moved, parts, fonts: document.fonts.status });
      }
      was = now;
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})()`;

module.exports = async function checkSideStill() {
  const server = await startServer('side-still');
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    await browser.send('Page.bringToFront', {}, s);
    await browser.send('Page.navigate', { url: `${server.base}/login` }, s);
    await until(browser, s, "document.readyState === 'complete' && location.pathname === '/login'");
    const api = (p, body) => ev(`fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
    const who = { email: `side-${Date.now()}@example.com`, password: 'Side-Still-Lamp-2026' };
    await api('/auth/signup', { ...who, firstName: 'Sam', ageConfirmed: true, termsAccepted: true });
    await api('/auth/login', who);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH }, s);

    let hold = 0;
    browser.on('Fetch.requestPaused', async (p) => { await sleep(hold); browser.send('Fetch.continueRequest', { requestId: p.requestId }, s).catch(() => { /* the page went on */ }); });
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/models*' }] }, s);
    await browser.send('Network.enable', {}, s);

    for (const height of [900, 950, 1080]) for (const [how, ms, cold] of [['a first visit', 0, true], ['a second visit', 0, false], ['the model answered a second late', 1000, false]]) {
      hold = ms;
      if (cold) await browser.send('Network.clearBrowserCache', {}, s);
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height, deviceScaleFactor: 1, mobile: false }, s);
      await browser.send('Page.navigate', { url: `${server.base}/app` }, s);
      const named = await until(browser, s, "window.__side && __side.first && /\\S/.test((document.querySelector('.model-badge') || {}).textContent || '')", 20000);
      await sleep(1000);
      const side = await ev('window.__side');
      const links = side.moves.filter((m) => m.moved.length);
      result(`side-still: ${how}, ${height} px tall: every link and button of the side bar stays where it was first drawn`, Boolean(named) && side.frames > 10 && !links.length,
        [`${side.frames} frames, the model ${named ? 'shown' : 'NEVER shown'}`, ...side.moves.map((m) => `${m.ms} ms: ${m.moved.join('; ') || 'no link moved'} | ${m.parts.join(', ')} | fonts ${m.fonts}`)]);
    }
  } finally { await close(); await server.stop(); }
};
