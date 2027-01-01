'use strict';
/**
 * ways  "Someone contacted me": the three ways in on top of the call, text and number pages of the public website. Each
 *       is thumb-sized and inside the screen, stands at the same place on all three pages, and nothing moves while a page
 *       loads. With the keyboard alone, Tab reaches them and Enter opens the next; the page one is on is named as such to
 *       a screen reader. /call still has its answer on the first screen, on a phone with the reason. Pictures: ways-<setup>-<page>.png.
 */
const { sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, pressKey, until, watchErrors, STATIC } = require('./_shared');

const SETUPS = [
  { id: 'phone-dark-small', width: 360, height: 640, mobile: true, scheme: 'dark' },
  { id: 'phone-light', width: 390, height: 844, mobile: true, scheme: 'light' },
  { id: 'laptop-dark', width: 1024, height: 700, mobile: false, scheme: 'dark' },
  { id: 'desk-light', width: 1366, height: 900, mobile: false, scheme: 'light' }
];
const LOOK = `(async () => {
  const shifts = await new Promise((done) => { const all = []; new PerformanceObserver((l) => all.push(...l.getEntries())).observe({ type: 'layout-shift', buffered: true }); setTimeout(() => done(all), 300); });
  const a = [...document.querySelectorAll('.ways a')], r = a.map((e) => e.getBoundingClientRect()), big = document.querySelector('.call__verdict').getBoundingClientRect();
  const lines = a.map((e) => { const t = document.createRange(); t.selectNodeContents(e); return new Set([...t.getClientRects()].map((b) => Math.round(b.top))).size; });
  return { lines: Math.max(...lines), reason: Math.round(document.querySelector('.call__reason').getBoundingClientRect().bottom), top: Math.round(r[0].top), height: Math.round(Math.min(...r.map((b) => b.height))), oneRow: new Set(r.map((b) => Math.round(b.top))).size === 1, inside: r.every((b) => b.left >= 0 && b.right <= innerWidth),
    here: a.filter((e) => e.getAttribute('aria-current') === 'page').map((e) => e.textContent).join(), name: document.querySelector('.ways').getAttribute('aria-label'),
    moved: Number(shifts.reduce((n, s) => n + s.value, 0).toFixed(4)), answer: Math.round(big.bottom), screen: innerHeight, wide: document.documentElement.scrollWidth - innerWidth, nav: Math.round(document.querySelector('.nav__links').scrollWidth - document.querySelector('.nav__links').clientWidth) };
})()`;

module.exports = async function checkWays() {
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const errors = await watchErrors(browser, s);
    for (const x of SETUPS) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.width, height: x.height, deviceScaleFactor: x.mobile ? 2 : 1, mobile: x.mobile }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }] }, s);
      const at = {};
      for (const page of ['call', 'text', 'number']) {
        await goto(browser, s, `${files.base}/${page}.html`, "document.querySelector('.call__verdict')");
        await sleep(900);
        at[page] = await evalIn(browser, s, LOOK);
        await shot(browser, s, `ways-${x.id}-${page}`);
      }
      const all = Object.values(at);
      result(`ways: ${x.id}: thumb-sized, each on one line, in one row inside the screen, at the same place on all three pages, the open one named`,
        all.every((m) => m.height >= 48 && m.lines === 1 && m.oneRow && m.inside && m.wide <= 1 && m.top === all[0].top && m.name === 'Someone contacted me') && all.map((m) => m.here).join('|') === 'They called|They texted|Missed call', at);
      result(`ways: ${x.id}: nothing moves while the pages load`, all.every((m) => m.moved < 0.01), all.map((m) => m.moved));
      result(`ways: ${x.id}: the call page's answer is on the first screen${x.mobile ? ', with its reason' : ''}`, (x.mobile ? at.call.reason : at.call.answer) <= at.call.screen, at.call);
      if (x.mobile) result(`ways: ${x.id}: the number page's answer and its reason are on the first screen`, at.number.reason > 0 && at.number.reason <= at.number.screen, at.number);
    }
    // The keyboard alone, from the top of the call page to the text page and on.
    await goto(browser, s, `${files.base}/call.html`, "document.querySelector('.call__verdict')");
    const visited = [];
    for (const name of ['They texted', 'Missed call', 'They called']) {
      let on = '';
      for (let i = 0; i < 30 && on !== name; i++) { await pressKey(browser, s, 'Tab'); on = await evalIn(browser, s, "document.activeElement.textContent.trim()"); }
      await pressKey(browser, s, 'Enter');
      visited.push(await until(browser, s, `(document.querySelector('.ways [aria-current]') || {}).textContent === ${JSON.stringify(name)} && document.querySelector('.call__verdict') && location.pathname`, 10000));
    }
    result('ways: Tab and Enter alone lead from one to the next and back', visited.join() === '/text.html,/number.html,/call.html', visited);
    result('ways: no console errors', !errors.length, errors);
  } finally { await close(); files.server.close(); }
};
