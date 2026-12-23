'use strict';
/**
 * arrive-press  A press while a page is still arriving reaches what is under the pointer. Every page is uncovered over
 *               0.7 s (sentinel.css @view-transition), and an element in a view transition takes no press until it is
 *               over: with the new page itself in it, every press in that time was lost. Real link clicks between real pages (public,
 *               sign-in, and out of the app), then a real press at several moments; also a tab's panels on the home page and the
 *               app's own wipe. Chrome skips the animation on some visits, cache or no cache (runs 51188944616 and
 *               51190221865), and a press then always lands: so each moment is tried until the animation did run under
 *               the press, and a page where it never ran fails, saying so.
 */
const { sleep, result, launch, evalIn, openPage, goto, startServer, clickSel } = require('./_shared');

// Reported out of the page at once, so a press is seen whatever the page does next. Once __hold is set, a press is
// noted and goes no further: the page stays, and only where the press landed is measured.
const SPY = `(() => {
  let vt = 'none';
  const say = (o) => { try { window.spy(JSON.stringify({ t: Math.round(performance.now()), vt, ...o })); } catch {} };
  addEventListener('pagereveal', (e) => {
    if (e.viewTransition) { vt = 'running'; e.viewTransition.finished.finally(() => { vt = 'over'; }); }
    say({ ev: 'reveal' });
  });
  addEventListener('click', (e) => {
    if (!window.__hold) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const on = e.target;
    say({ ev: 'press', ok: Boolean(on.closest && on.closest(window.__hold)), on: on.tagName + (on.className && on.className.baseVal === undefined ? '.' + on.className : '') });
  }, true);
})()`;

const DOWNLOAD = '.nav__actions a[href="/download"]';
const PUBLIC = [
  ['/forgot', 'a[href^="/login"]', '/login', 'form[data-form] button[type=submit]'],
  // auth.js makes this link's address a whole one, so it no longer starts with the path.
  ['/login', 'a[href*="/signup"]', '/signup', '#email'],
  ['/login', '.auth__word', '/', DOWNLOAD],
  ['/', '.nav__links a[href="/pricing"]', '/pricing', DOWNLOAD]
];
// Arriving at /app has no animation: its stylesheet lands after its first frame (server/lib/critical.js), and none of 32
// arrivals ran one (run 51191339009). Leaving it does. The model badge comes in above the side bar's links and moves them,
// so the app counts as open once it is there.
const FROM_APP = ['/app', '.side__link[href="/call"]', '/call', '.nav .logo'];
const OPEN = { '/app': "document.querySelector('[data-model-badge]:not([hidden])')" };
// The pages' own panels, on a page that stays: they are drawn over it and never take the pointer.
const PANELS = [
  ['the home page under a tab\'s panels', '/', '.nav__links a[href="/#how"]', '.nav__links a[href="/pricing"]', '.wipe.is-cover'],
  ['the app under its wipe', '/app', '.side__link[data-route="check"]', '.side__link[data-route="history"]', '.lux-wipe']
];
const DELAYS = [0, 150, 300, 450];

module.exports = async function checkArrivePress() {
  const server = await startServer('arrive-press');
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    let seen = [];
    browser.on('Runtime.bindingCalled', (p) => { if (p.name === 'spy') seen.push(JSON.parse(p.payload)); });
    await browser.send('Runtime.enable', {}, s);
    await browser.send('Runtime.addBinding', { name: 'spy' }, s);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, s);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: SPY }, s);

    const waitFor = async (what, ok, ms = 15000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await ok()) return;
      throw new Error(`${what} did not come in ${ms / 1000} s`);
    };
    const press = async (target) => {
      await ev(`window.__hold = ${JSON.stringify(target)}`);
      await clickSel(browser, s, target);
      await waitFor(`the press on ${target}`, () => seen.some((e) => e.ev === 'press'));
      return seen.find((e) => e.ev === 'press');
    };

    const arrive = async ([from, link, to, target]) => {
      await goto(browser, s, server.base + to);      // once before, so its files are in the cache as on a second visit
      const presses = [];
      for (const delay of DELAYS) for (let n = 0; n < 8 && presses.filter((p) => p.delay === delay && p.vt === 'running').length < 2; n++) {
        await goto(browser, s, server.base + from, `document.querySelector(${JSON.stringify(link)}) && ${OPEN[from] || true}`);
        await sleep(300);
        seen = [];
        await clickSel(browser, s, link);
        await waitFor(`${to} from ${from}`, () => seen.some((e) => e.ev === 'reveal'));
        await sleep(delay);
        await waitFor(`${target} on ${to}`, () => ev(`Boolean(document.querySelector(${JSON.stringify(target)}))`).catch(() => false));
        presses.push({ delay, ...(await press(target)) });
      }
      const during = presses.filter((p) => p.vt === 'running');
      const lost = presses.filter((p) => !p.ok);
      const say = (p) => `+${p.delay} ms (${p.t} ms into the page, animation ${p.vt}): ${p.ok ? 'landed' : `LOST to ${p.on}`}`;
      result(`arrive-press: ${to} from ${from}: a press while the page arrives lands`, during.length > 0 && !lost.length,
        [`${presses.length} presses, ${during.length} while the animation ran, ${lost.length} lost`, ...presses.map(say)]);
    };

    const panel = async ([name, page, first, target, over]) => {
      const lines = [];
      let good = true;
      for (const delay of [100, 300]) {
        await goto(browser, s, server.base + page, `document.querySelector(${JSON.stringify(first)}) && ${OPEN[page] || true}`);
        await sleep(1000);
        seen = [];
        await clickSel(browser, s, first);
        await sleep(delay);
        const up = await ev(`Boolean(document.querySelector(${JSON.stringify(over)}))`);
        const p = await press(target);
        good = good && up && p.ok;
        lines.push(`+${delay} ms: panels ${up ? 'up' : 'NOT up'}, ${p.ok ? 'landed' : `LOST to ${p.on}`}`);
      }
      result(`arrive-press: ${name}: a press lands`, good, lines);
    };

    for (const a of PUBLIC) await arrive(a);
    await panel(PANELS[0]);

    const api = (p, body) => ev(`fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
    const who = { email: `arrive-${Date.now()}@example.com`, password: 'Arrive-Check-Lamp-2026' };
    await api('/auth/signup', { ...who, firstName: 'Sam', ageConfirmed: true, termsAccepted: true });
    await api('/auth/login', who);
    await arrive(FROM_APP);
    await panel(PANELS[1]);
  } finally { await close(); await server.stop(); }
};
