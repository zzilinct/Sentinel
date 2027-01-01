'use strict';
/**
 * arrive-press  A press while a page is still arriving reaches what is under the pointer. Every page is uncovered over
 *               0.7 s (sentinel.css @view-transition), and an element in a view transition takes no press until it is
 *               over: with the new page itself in it, every press in that time was lost. Real link clicks between real pages (public,
 *               sign-in, and out of the app), then a real press at several moments; also a tab's panels on the home page. Chrome skips the animation on some visits, cache or no cache (runs 51188944616 and
 *               51190221865), and a press then always lands: so each moment is tried until the animation did run under
 *               the press, and a page where it never ran fails, saying so.
 */
const { sleep, result, launch, evalIn, openPage, goto, startServer, clickSel, readPng, shot } = require('./_shared');

// Reported out of the page at once, so a press is seen whatever the page does next. Once __hold is set, a press is
// noted and goes no further: the page stays, and only where the press landed is measured.
const SPY = `(() => {
  let vt = 'none';
  const say = (o) => { try { window.spy(JSON.stringify({ t: Math.round(performance.now()), vt, ...o })); } catch {} };
  addEventListener('pagereveal', (e) => {
    if (e.viewTransition) { vt = 'running'; e.viewTransition.finished.finally(() => { vt = 'over'; }); }
    say({ ev: 'reveal' });
  });
  // Held still at 600 of its 700 ms, for a photograph. Asked at the time: a page come back to may be the same one, kept.
  addEventListener('pagereveal', (e) => { if (e.viewTransition && sessionStorage.getItem('still')) e.viewTransition.ready.then(() => {
    document.getAnimations().filter((a) => a.effect && /view-transition/.test(a.effect.pseudoElement || '')).forEach((a) => { a.pause(); a.currentTime = 600; }); say({ ev: 'still' }); }, () => {}); });
  // When the button went down: a press that ends the animation is still one made during it.
  let down = 'none', done = false;
  addEventListener('pointerdown', () => { down = vt; done = false; }, true);
  addEventListener('click', (e) => {
    if (!window.__hold || done) return;
    const on = e.target;
    // A click on the page itself is boot.js's to hand on: lost only if nothing else has it a moment later.
    if (on === document.documentElement) { setTimeout(() => { if (!done) say({ ev: 'press', ok: false, on: 'HTML', vt: down }); }, 50); return; }
    done = true;
    e.preventDefault(); e.stopImmediatePropagation();
    say({ ev: 'press', vt: down, ok: Boolean(on.closest && on.closest(window.__hold)), on: on.tagName + (on.className && on.className.baseVal === undefined ? '.' + on.className : '') });
  }, true);
})()`;

const DOWNLOAD = '.nav__actions a[href="/download"]';
const PUBLIC = [
  ['/forgot', '.auth__switch a[href^="/login"]', '/login', 'form[data-form] button[type=submit]'],
  // auth.js makes this link's address a whole one, so it no longer starts with the path.
  ['/login', 'a[href*="/signup"]', '/signup', '#email'],
  ['/login', '.auth__word', '/', DOWNLOAD],
  ['/', '.nav__links a[href="/pricing"]', '/pricing', DOWNLOAD]
];
// Arriving at /app has no animation: its stylesheet lands after its first frame (server/lib/critical.js), and none of 32
// arrivals ran one (run 51191339009). Leaving it does.
const FROM_APP = ['/app', '.guard__go', '/download', '.nav .logo'];
// The pages' own panels, on a page that stays: they are drawn over it and never take the pointer.
const PANELS = [
  ['the home page under a tab\'s panels', '/', '.nav__links a[href="/#how"]', '.nav__links a[href="/pricing"]', '.wipe.is-cover']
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
        await goto(browser, s, server.base + from, `document.querySelector(${JSON.stringify(link)})`);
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
        await goto(browser, s, server.base + page, `document.querySelector(${JSON.stringify(first)})`);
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

    // Back to a page left scrolled far down: a press lands there too, and the bar on top is drawn while it is uncovered.
    const back = async () => {
      const PRICING = '.nav__links a[href="/pricing"]';
      const leave = async (still) => {
        await goto(browser, s, `${server.base}/`, `document.querySelector('${PRICING}')`);
        // Calm: the bar is compared with itself, so nothing on the page may move by itself. To a section's own top, not a number
        // of pixels: a paragraph added above once put the chapter's mask, still arriving, behind the bar.
        await ev(`localStorage.setItem('sentinel:motion', 'calm'); ${still ? "sessionStorage.setItem('still', '1')" : "sessionStorage.removeItem('still')"}; scrollTo({ top: document.getElementById('how').getBoundingClientRect().top + scrollY, behavior: 'instant' }); true`);
        await sleep(1200);
        const rest = still && await photo('before');
        await clickSel(browser, s, PRICING);
        await waitFor('/pricing', () => ev("location.pathname === '/pricing' && document.readyState === 'complete'").catch(() => false));
        await sleep(1200);
        seen = [];
        await ev('history.back(); true').catch(() => { /* the page went */ });
        await waitFor('the home page again', () => seen.some((e) => e.ev === (still ? 'still' : 'reveal')));
        return rest;
      };
      const photo = async (name) => { await shot(browser, s, `arrive-back-${name}`); return readPng(Buffer.from((await browser.send('Page.captureScreenshot', { format: 'png' }, s)).data, 'base64')); };
      const rest = await leave(true);
      await sleep(600);
      const now = await photo('after');
      const at = await ev('scrollY');
      let gone = 0;
      // From its links on: a chapter's large mask passes behind the left end of the bar and shows through it (run 51477746014).
      for (let y = 15; y < 78; y++) for (let x = 480; x < 1330; x++) if (Math.abs(rest.px[(y * rest.w + x) * rest.bpp + 1] - now.px[(y * now.w + x) * now.bpp + 1]) > 24) gone++;
      const presses = [];
      for (let n = 0; n < 8 && !presses.some((p) => p.vt === 'running'); n++) {
        await leave(false);
        await sleep(150);
        presses.push(await press(PRICING));
      }
      result('arrive-press: back to a page left far down: its bar is drawn while it is uncovered, and a press lands', at > 6000 && gone < 1000 && presses.every((p) => p.ok) && presses.some((p) => p.vt === 'running'),
        { at, gone, presses });
      await ev("localStorage.removeItem('sentinel:motion'); sessionStorage.removeItem('still'); true");
    };

    for (const a of PUBLIC) await arrive(a);
    await back();
    await panel(PANELS[0]);

    const api = (p, body) => ev(`fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
    const who = { email: `arrive-${Date.now()}@example.com`, password: 'Arrive-Check-Lamp-2026' };
    await api('/auth/signup', { ...who, firstName: 'Sam', ageConfirmed: true, termsAccepted: true });
    await api('/auth/login', who);
    await arrive(FROM_APP);
  } finally { await close(); await server.stop(); }
};
