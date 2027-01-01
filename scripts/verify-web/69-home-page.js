'use strict';
/**
 * home-page   The home page from top to bottom, on computers, a tablet and phones, light and dark: how long it is and how tall each
 *             section is (so it cannot grow back unnoticed), that every address into it still lands, and that the closing
 *             button offers what the device can do, in the first screen's words. Photographed a screen at a time.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, atRest, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot } = require('./_shared');

// The most screens the page may take. The three readings of the flip hold still for three of them.
const LONGEST = { desktop: 16, laptop: 16, tablet: 19, phone: 24, handset: 24 };
const SIZES = { desktop: [1440, 900], laptop: [1366, 900], tablet: [1024, 768], phone: [375, 812], handset: [390, 844] };
const PICTURED = ['desktop', 'tablet', 'phone'];
// Every address into the page there has ever been a link to, or a chapter mark for.
const PLACES = ['top', 'try', 'masquerade', 'everywhere', 'new', 'masks', 'how', 'security', 'pricing', 'colour', 'faq'];

module.exports = async function checkHomePage() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    for (const name of Object.keys(SIZES)) {
      for (const scheme of PICTURED.includes(name) ? ['light', 'dark'] : ['light']) {
        const [width, height] = SIZES[name], phone = width < 600;
        const { targetId, sessionId: s } = await openPage(browser);
        await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 2 : 1, mobile: phone }, s);
        if (phone) await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
        await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, s);
        await goto(browser, s, `${files.base}/`, "document.fonts.status === 'loaded' && window.SentinelUnmask");
        await sleep(2500);
        // Down the page as a person goes, a picture a screen: the masks draw as they are reached.
        let y = 0, n = 0;
        for (; n < 40; n++) {
          await evalIn(browser, s, `scrollTo({ top: ${y}, behavior: 'instant' }); true`);
          await atRest(browser, s, n && !phone ? 1700 : 1300);
          if (PICTURED.includes(name)) await shot(browser, s, `home-${name}-${scheme}-${String(n).padStart(2, '0')}`);
          const end = await evalIn(browser, s, 'document.documentElement.scrollHeight - innerHeight');
          if (y >= end) break;
          y = Math.min(end, y + height - 90);
        }
        if (scheme === 'light') {
          const m = await evalIn(browser, s, `({ tall: document.documentElement.scrollHeight, parts: [...document.querySelectorAll('#main > *, #top > *')].filter((e) => e.offsetHeight > 40).map((e) => (e.id || e.className.split(' ').pop()) + ' ' + Math.round(e.offsetHeight)),
            sideways: document.documentElement.scrollWidth - innerWidth, end: [...document.querySelectorAll('.sec-cta .btn')].filter((e) => e.checkVisibility()).map((e) => e.textContent.trim()), start: [...document.querySelectorAll('.hero__copy .btn')].filter((e) => e.checkVisibility()).map((e) => e.textContent.trim()) })`);
          result(`home-page: ${name}: the page is ${m.tall} px, ${(m.tall / height).toFixed(1)} screens, and never scrolls sideways`, m.tall / height <= LONGEST[name] && m.sideways <= 0, m.parts);
          result(`home-page: ${name}: the last button says what the first does`, m.end[0] === m.start[0], { start: m.start, end: m.end });
          const lost = [];
          for (const id of PLACES) {
            await evalIn(browser, s, "scrollTo({ top: 0, behavior: 'instant' }); history.replaceState(null, '', '/'); true");
            const at = await evalIn(browser, s, `(() => { const e = document.getElementById('${id}'); if (!e) return null; e.scrollIntoView({ block: 'start', behavior: 'instant' }); return Math.round(e.getBoundingClientRect().top); })()`);
            if (at === null || at < -2 || at > height / 2) lost.push(`#${id}: ${at === null ? 'gone' : `lands ${at} px down`}`);
          }
          result(`home-page: ${name}: every address into the page lands`, !lost.length, lost);
        }
        await browser.send('Target.closeTarget', { targetId }).catch(() => {});
      }
    }
  } finally { await close(); files.server.close(); }
};
