'use strict';
/**
 * not-found  The page for an address that is not there (404.html), served as GitHub Pages serves it: under /Sentinel/, at
 *            whatever address was asked for, one folder deep or several. At desktop and phone width, dark and light, it
 *            has its styles, its mask and nothing sideways, every link on it leads to a page that is there, and Back
 *            home goes home. Pictures: not-found-<width>-<scheme>-<depth>.png.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { STATIC, TYPES, sleep, result, launch, evalIn, openPage, goto, shot, watchErrors, clickSel, until } = require('./_shared');

const BASE = '/Sentinel/';

async function checkNotFound() {
  if (!fs.existsSync(path.join(STATIC, '404.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const server = http.createServer((req, res) => {
    const at = decodeURIComponent(req.url.split('?')[0]);
    let file = at.startsWith(BASE) ? path.join(STATIC, at.slice(BASE.length) || 'index.html') : '';
    const there = file.startsWith(STATIC) && fs.existsSync(file) && fs.statSync(file).isFile();
    if (!there) file = path.join(STATIC, '404.html');
    res.writeHead(there ? 200 : 404, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { browser, close } = await launch();
  try {
    for (const [width, height, mobile] of [[1366, 768, false], [390, 844, true], [360, 740, true]]) for (const scheme of ['dark', 'light']) for (const [depth, at] of [['near', 'no-such-page'], ['deep', 'old/folder/page']]) {
      const { targetId, sessionId: s } = await openPage(browser);
      const errors = await watchErrors(browser, s);
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
      await goto(browser, s, `${base}${BASE}${at}`, "document.querySelector('h1')");
      await sleep(2500);
      const m = await evalIn(browser, s, `(async () => {
        const links = [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.href.split('#')[0]))].filter((h) => h.startsWith(location.origin) && h !== location.href);
        const dead = [];
        for (const h of links) { const r = await fetch(h); if (!r.ok) dead.push(new URL(h).pathname); }
        const mask = document.querySelector('.page-head__mask'), home = document.querySelector('main .hero__cta a').getBoundingClientRect();
        return { styled: getComputedStyle(document.querySelector('.nav')).position, links: links.length, dead, mask: mask.naturalWidth, sideways: document.documentElement.scrollWidth - innerWidth,
          home: home.left >= 0 && home.right <= innerWidth && home.bottom <= innerHeight };
      })()`);
      await shot(browser, s, `not-found-${width}-${scheme}-${depth}`);
      // The page's own 404 answer is not a fault of the page, nor is the icon the manifest names, the same on every page.
      const failed = errors.filter((e) => !e.includes('/assets/img/icon-') && (!e.includes(`${BASE}${at}`) || /\.(js|css)/.test(e)));
      let went = '';
      if (!m.dead.length) { await clickSel(browser, s, 'main .hero__cta a'); went = await until(browser, s, `location.pathname === '${BASE}index.html' && document.querySelector('.hero h1') && location.pathname`, 15000); }
      result(`not-found: ${width} px, ${scheme}, ${at}: styled, whole, every link leads somewhere, and Back home goes home`,
        m.styled === 'fixed' && m.links >= 8 && !m.dead.length && m.mask > 0 && m.sideways <= 0 && m.home && Boolean(went) && !failed.length, { ...m, went, failed: failed.slice(0, 6) });
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  } finally { await close(); server.close(); }
}

module.exports = checkNotFound;
