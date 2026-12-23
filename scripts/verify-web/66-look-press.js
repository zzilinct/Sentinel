'use strict';
/**
 * look-press  A press while a theme or a colour is changing reaches what is under the pointer. The change is a view
 *             transition of 0.6 to 0.9 s, and an element in one takes no press until it is over: with the page itself in
 *             it, every press in that time was lost. Now a press ends the change and is handed to what was pressed (boot.js
 *             SentinelOpen). Each kind of change is started as a person starts it (a theme
 *             button, a coin, a gem, scrolling away from the gems), then a link is really pressed at several moments of
 *             it. A moment counts only when the change was still running under the press.
 */
const { sleep, result, launch, evalIn, openPage, goto, startServer, clickSel, until } = require('./_shared');

// Whether a change is running when the button goes down, and where the press lands. Once __hold is set, a press that reaches it
// is noted and goes no further.
const SPY = `(() => {
  window.__vt = { state: 'none', n: 0 }; window.__pressed = null;
  const start = document.startViewTransition && document.startViewTransition.bind(document);
  if (start) document.startViewTransition = (draw) => {
    const n = ++__vt.n, vt = start(draw);
    __vt.state = 'starting';
    vt.ready.then(() => { if (n === __vt.n) { __vt.state = 'running'; __vt.at = performance.now(); } }, (e) => { __vt.why = String(e); });
    const over = () => { if (n === __vt.n) __vt.state = 'over'; };
    vt.finished.then(over, over);
    return vt;
  };
  let went = null;
  addEventListener('pointerdown', () => { went = { vt: __vt.state, ms: Math.round(performance.now() - __vt.at) }; }, true);
  document.addEventListener('click', (e) => {
    const on = e.target;
    if (!window.__hold || !on.closest || !on.closest(window.__hold)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    window.__pressed = { n: window.__pressed ? window.__pressed.n + 1 : 1, ...went };
  }, true);
  // Asked for once the press is over: where it went, or that it went nowhere.
  window.__landed = () => window.__pressed || { n: 0, ...went };
})()`;

const DELAYS = [0, 150, 300];

module.exports = async function checkLookPress() {
  const server = await startServer('look-press');
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const ev = (expr) => evalIn(browser, s, expr);
    await browser.send('Page.bringToFront', {}, s);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'no-preference' }] }, s);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: SPY }, s);

    // change(): starts the change. target: what is then pressed.
    const during = async (name, open, change, target) => {
      const lines = [];
      let ran = 0, lost = 0;
      for (const delay of DELAYS) {
        let p = null;
        // Tried again only when the change was over before the press: a slow runner, not a lost press.
        for (let n = 0; n < 4 && !(p && p.vt === 'running'); n++) {
          await open();
          await ev('window.__hold = null; window.__pressed = null; true');
          await change();
          if (!(await until(browser, s, "__vt.state === 'running'", 5000))) { lines.push(`+${delay} ms: the change never ran: ${JSON.stringify(await ev('({ ...__vt, accent: document.documentElement.dataset.accent, on: document.documentElement.className })'))}`); break; }
          await sleep(delay);
          await ev(`window.__hold = ${JSON.stringify(target)}; true`);
          await clickSel(browser, s, target);
          await sleep(100);
          p = await ev('__landed()');
          if (p.n !== 1) lost++;
          lines.push(`+${delay} ms (${p.ms} ms into it, ${p.vt}): ${p.n === 1 ? 'landed' : p.n ? `landed ${p.n} times` : 'LOST'}`);
        }
        if (p && p.vt === 'running') ran++;
      }
      result(`look-press: ${name}: a press while it changes lands`, ran === DELAYS.length && !lost, lines);
    };

    const PRICING = '.nav__links a[href="/pricing"]';
    const page = (path, ready) => async () => { await goto(browser, s, server.base + path, ready); await sleep(1000); };
    const press = (sel) => () => clickSel(browser, s, sel);
    const gems = page('/', "document.querySelectorAll('.colour__pick .swatch').length === 6");
    const toGems = async () => { await gems(); await ev("Site.scrollTo(document.querySelector('#colour').getBoundingClientRect().top + scrollY - 90), true"); await sleep(1200); };

    await during('the theme button on the site', page('/pricing', "document.querySelector('[data-theme-toggle]')"), press('[data-theme-toggle]'), PRICING);
    await during('a colour tried on the home page', toGems, press('.swatch[data-accent="sapphire"]'), PRICING);
    await during('gold coming back on the home page', async () => {
      await toGems();
      await press('.swatch[data-accent="sapphire"]')();
      await until(browser, s, "__vt.state === 'over'", 5000);
    }, () => ev("__vt.state = 'none'; Site.scrollTo(0); true"), PRICING);

    const api = (p, body) => ev(`fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
    const who = { email: `look-press-${Date.now()}@example.com`, password: 'Look-Press-Lamp-2026' };
    await api('/auth/signup', { ...who, firstName: 'Sam', ageConfirmed: true, termsAccepted: true });
    await api('/auth/login', who);
    const settings = page('/app/settings#accent', "document.querySelector('#accent .look__coin')");
    const HISTORY = '.side__link[data-route="history"]';
    await during('the theme button in the app', settings, press('.side [data-theme-toggle]'), HISTORY);
    // Whichever of the two is not on: the account keeps the last one chosen.
    await during('a coin in the app\'s Settings', settings, () => ev("document.documentElement.dataset.accent === 'rose' ? 'teal' : 'rose'").then((id) => press(`.look__coin input[value="${id}"]`)()), HISTORY);

    // And it does what it does at any other time: the link is followed.
    await page('/download', "document.querySelector('[data-theme-toggle]')")();
    await press('[data-theme-toggle]')();
    const opened = await until(browser, s, "__vt.state === 'running'", 5000);
    await clickSel(browser, s, PRICING);
    const there = await until(browser, s, "location.pathname === '/pricing'", 8000);
    result('look-press: a link pressed while the theme changes is followed', Boolean(opened && there), { opened, there });

    // Two presses on the theme button, the second while the first still opens: both count, and the second change opens
    // too instead of being cut short when the first one lets go.
    await page('/pricing', "document.querySelector('[data-theme-toggle]')")();
    await ev("localStorage.setItem('sentinel:theme', 'dark'); true");
    await page('/pricing', "document.querySelector('[data-theme-toggle]')")();
    await press('[data-theme-toggle]')();                       // dark to auto
    await until(browser, s, "__vt.state === 'running'", 5000);
    await sleep(150);
    await press('[data-theme-toggle]')();                       // auto to light
    await until(browser, s, "__vt.n === 2 && __vt.state === 'running'", 5000);
    const two = await ev("({ n: __vt.n, theme: document.documentElement.dataset.theme || 'auto', opening: document.documentElement.classList.contains('look-vt') })");
    await until(browser, s, "__vt.state === 'over'", 5000);
    const rest = await ev('document.documentElement.className');
    result('look-press: the theme button pressed twice in a row: both presses count and the second opens like the first', two.n === 2 && two.theme === 'light' && two.opening && !/look-vt|vt-/.test(rest), { two, rest });
  } finally { await close(); await server.stop(); }
};
