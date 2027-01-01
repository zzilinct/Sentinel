'use strict';
/**
 * top-bar     The website's bar at every width from 320 to 1920 px, at each text size, signed out and in: the main button or
 *             the menu button can be pressed, everything in the bar is inside it and on one line, and nothing lies on
 *             anything else. Folded, the menu opens with all seven links and the buttons. (At 1024 px the links, which may
 *             not wrap, once pushed Sign in and Download off the screen: the bar folded only below 900 px.)
 */
const fs = require('fs');
const path = require('path');
const { STATIC, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, clickSel } = require('./_shared');

const WIDTHS = [320, 360, 375, 390, 430, 560, 641, 768, 860, 861, 900, 901, 960, 1024, 1100, 1180, 1200, 1240, 1255, 1280, 1300, 1366, 1440, 1536, 1600, 1920];
const TEXT = ['standard', 'large', 'larger'];
// (Sign in is switched off in the static build until launch, so there it is seen but takes no press.)
const SIGNED_OUT = "document.querySelector('[data-auth-actions]').innerHTML";

const MEASURE = `(() => {
  const bar = document.querySelector('.nav__inner'), b = bar.getBoundingClientRect(), out = [];
  const seen = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
  const say = (e) => (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 20);
  const press = (e) => { const r = e.getBoundingClientRect(), t = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return Boolean(t && e.contains(t)); };
  const all = [...bar.querySelectorAll('.logo, .nav__links a, .theme-toggle, .nav__actions .btn, .nav__toggle')].filter(seen);
  all.forEach((e, i) => {
    const r = e.getBoundingClientRect();
    if (r.left < Math.max(0, b.left) - 0.5 || r.right > Math.min(innerWidth, b.right) + 0.5) out.push(say(e) + ' runs out of the bar: ' + Math.round(r.left) + ' to ' + Math.round(r.right) + ' of ' + Math.round(b.right));
    if (!e.matches('[aria-disabled]') && !press(e)) out.push(say(e) + ' cannot be pressed');
    if (r.height > 64) out.push(say(e) + ' wraps');
    const n = all[i + 1] && all[i + 1].getBoundingClientRect();
    if (n && n.left < r.right - 0.5 && n.top < r.bottom - 0.5) out.push(say(e) + ' lies on ' + say(all[i + 1]));
  });
  const main = bar.querySelector('.nav__actions .btn--gold'), menu = bar.querySelector('.nav__toggle');
  if (!(seen(main) && press(main)) && !(seen(menu) && press(menu))) out.push('neither the main button nor the menu button is there');
  if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways by ' + (document.documentElement.scrollWidth - innerWidth));
  return { out, folded: seen(menu), main: seen(main), links: [...bar.querySelectorAll('.nav__links a')].filter(seen).length };
})()`;

module.exports = async function checkTopBar() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const size = (width) => browser.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }, s);
    const dress = (text) => evalIn(browser, s, `(() => { const d = document.documentElement; ${text === 'standard' ? 'delete d.dataset.text' : `d.dataset.text = '${text}'`}; return true; })()`);
    const scheme = (value) => browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
    await scheme('light');
    await size(1366);
    await goto(browser, s, `${files.base}/`, "document.fonts.status === 'loaded' && document.querySelector('.has-glider')");
    const signedOut = await evalIn(browser, s, SIGNED_OUT);

    for (const text of TEXT) {
      await dress(text);
      const bad = [], folded = [], full = [];
      for (const width of WIDTHS) {
        await size(width);
        await sleep(120);
        for (const who of ['signed out', 'signed in']) {
          await evalIn(browser, s, `${SIGNED_OUT} = ${JSON.stringify(who === 'signed in' ? '<a class="btn btn--gold btn--sm" href="/app">Open Sentinel</a>' : signedOut)}; true`);
          const m = await evalIn(browser, s, MEASURE);
          for (const line of m.out) bad.push(`${width} px, ${who}: ${line}`);
          if (!m.folded && m.links !== 7) bad.push(`${width} px: ${m.links} of 7 links and no menu button`);
          // Wider than a phone, the main button is in the bar itself, folded or not.
          if (width > 860 && !m.main) bad.push(`${width} px, ${who}: the main button is not in the bar`);
          if (who === 'signed out') (m.folded ? folded : full).push(width);
        }
        await evalIn(browser, s, `${SIGNED_OUT} = ${JSON.stringify(signedOut)}; true`);
        if ([375, 1024, 1280, 1440].includes(width)) for (const look of ['light', 'dark']) { await scheme(look); await sleep(1200); await shot(browser, s, `top-bar-${text}-${width}-${look}`); }
      }
      result(`top-bar: ${text} text: at ${WIDTHS.length} widths from 320 to 1920 the main button or the menu button is there, and nothing is pushed out`,
        !bad.length, [`folded to ${folded.at(-1)} px, whole from ${full[0]} px`, ...bad]);

      const shut = [];
      for (const width of [320, 390, 1024]) {
        await size(width);
        await sleep(120);
        await clickSel(browser, s, '.nav__toggle');
        await sleep(300);
        const open = await evalIn(browser, s, `(() => { const seen = (q) => [...document.querySelectorAll(q)].filter((e) => { const r = e.getBoundingClientRect(); const t = r.width && document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return t && (e.contains(t) || e.matches('[aria-disabled]')) && r.right <= innerWidth && r.left >= 0; }).length;
          return { links: seen('.nav__links a'), buttons: seen('.nav__actions .btn'), expanded: document.querySelector('.nav__toggle').getAttribute('aria-expanded') }; })()`);
        if (open.links !== 7 || open.buttons !== 1 || open.expanded !== 'true') shut.push(`${width} px: ${JSON.stringify(open)}`);
        await shot(browser, s, `top-bar-${text}-${width}-open`);
        await clickSel(browser, s, '.nav__toggle');
      }
      result(`top-bar: ${text} text: folded, the menu opens with seven links and the Download button`, !shut.length, shut);
    }
  } finally {
    await close();
    files.server.close();
  }
};
