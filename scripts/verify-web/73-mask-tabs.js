'use strict';
/**
 * mask-tabs   The home page shows one mask at a time, with a tab for each. One card is in sight, a press or the keyboard
 *             changes it, nothing on the page moves when it does, only the mask in sight is drawn, no screen scrolls
 *             sideways, and with no JavaScript every card is there to read. Photographed in dark and light.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, clickSel, pressKey, until, readPng, OUT } = require('./_shared');

const SETUPS = [
  { id: 'desktop-dark', w: 1440, h: 900, scheme: 'dark' }, { id: 'desktop-light', w: 1440, h: 900, scheme: 'light' },
  { id: 'tablet-dark', w: 900, h: 1100, scheme: 'dark' },
  { id: 'phone-dark', w: 375, h: 812, scheme: 'dark', phone: true }, { id: 'phone-light', w: 375, h: 812, scheme: 'light', phone: true },
  { id: 'still', w: 1440, h: 900, scheme: 'dark', still: true }
];
const NAMES = ['scam', 'virus', 'malware'];

// What a person has in front of them, and where it is on the page.
const LOOK = `(() => {
  const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const box = document.querySelector('.trio'), top = (e) => Math.round((e.getBoundingClientRect().top + scrollY) * 10) / 10;
  const on = [...document.querySelectorAll('.plate')].filter(seen);
  const tab = document.querySelector('.trio [aria-selected="true"]');
  return { cards: on.map((e) => e.dataset.threat), art: [...document.querySelectorAll('.plate__art')].filter(seen).length, tab: tab.textContent.trim().toLowerCase(),
    focus: document.activeElement.id, stops: [...document.querySelectorAll('.trio [role="tab"]')].filter((t) => t.tabIndex === 0).length,
    place: { section: document.querySelector('#masks').offsetHeight, page: document.documentElement.scrollHeight, tabs: top(document.querySelector('.trio__tabs')), box: top(box), card: on[0] && on[0].querySelector('.plate__info').offsetHeight, levels: on[0] && top(on[0].querySelector('.severity')), art: on[0] && top(on[0].querySelector('.plate__art')) },
    sideways: document.documentElement.scrollWidth - innerWidth };
})()`;
const DRAWN = `Object.fromEntries(window.SentinelMask3D.state().masks.filter((m) => m.points).map((m) => [m.kind, m.draws]))`;

module.exports = async function checkMaskTabs() {
  if (!fs.existsSync(path.join(STATIC, 'index.html'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    for (const x of SETUPS) {
      const { targetId, sessionId: s } = await openPage(browser);
      const ev = (expr) => evalIn(browser, s, expr);
      const drawn = () => until(browser, s, "[...document.querySelectorAll('.plate:not([data-away]) .plate__art')].every((e) => e.classList.contains('mask3d--ready'))", 40000);
      await browser.send('Page.bringToFront', {}, s);
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.w, height: x.h, deviceScaleFactor: x.phone ? 2 : 1, mobile: Boolean(x.phone) }, s);
      if (x.phone) await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: x.still ? 'reduce' : 'no-preference' }] }, s);
      await goto(browser, s, `${files.base}/index.html`, "window.SentinelMask3D && document.querySelector('.plate .example__url')");
      await ev("document.querySelector('.trio').scrollIntoView({ block: 'start', behavior: 'instant' }); scrollBy({ top: -90, behavior: 'instant' }); true");
      await drawn();
      await sleep(1600);

      const at = [await ev(LOOK)];
      const ok = [];
      for (const name of ['virus', 'malware', 'scam']) {
        await clickSel(browser, s, `#tab-${name}`);
        await sleep(700);
        const l = await ev(LOOK);
        ok.push(l.cards.join() === name && l.art === 1 && l.tab === name);
        at.push(l);
      }
      result(`mask-tabs: ${x.id}: scam first, then the one card its tab names`, at[0].cards.join() === 'scam' && at[0].art === 1 && ok.every(Boolean), at.map((l) => ({ tab: l.tab, cards: l.cards, art: l.art })));
      result(`mask-tabs: ${x.id}: nothing on the page moves when the card changes`, at.every((l) => JSON.stringify(l.place) === JSON.stringify(at[0].place)), at.map((l) => l.place));
      result(`mask-tabs: ${x.id}: no sideways scrolling`, at.every((l) => l.sideways <= 0), at.map((l) => l.sideways));

      if (x.still) {
        const now = await ev(`(async () => { document.querySelector('#tab-virus').click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const v = document.querySelector('#mask-virus'); return { info: getComputedStyle(v.querySelector('.plate__info')).opacity, art: getComputedStyle(v.querySelector('.plate__art')).opacity, old: getComputedStyle(document.querySelector('#mask-scam')).visibility }; })()`);
        result('mask-tabs: with reduced motion the change is there at once', now.info === '1' && now.art === '1' && now.old === 'hidden', now);
      } else {
        for (const name of NAMES) {
          await clickSel(browser, s, `#tab-${name}`);
          await drawn();
          await ev(`document.activeElement.blur(); document.querySelector('.trio').scrollIntoView({ block: '${x.phone ? 'start' : 'center'}', behavior: 'instant' }); ${x.phone ? "scrollBy({ top: -100, behavior: 'instant' });" : ''} true`);
          await sleep(1500);
          await shot(browser, s, `mask-tabs-${x.id}-${name}`);
          if (x.phone) {
            const y = await ev("(() => { const y = scrollY; document.querySelector('.plate:not([data-away]) .plate__info').scrollIntoView({ block: 'end', behavior: 'instant' }); scrollBy({ top: 40, behavior: 'instant' }); return y; })()");
            await sleep(500);
            await shot(browser, s, `mask-tabs-${x.id}-${name}-below`);
            await ev(`scrollTo({ top: ${y}, behavior: 'instant' }); true`);
          }
        }
      }

      if (x.id === 'desktop-dark') {
        // The window made narrow and wide again (a screenshot does it for a moment too): the cards come back to their height.
        const heights = [at[0].place.card];
        for (const width of [420, x.w, 700, x.w]) {
          await browser.send('Emulation.setDeviceMetricsOverride', { width, height: x.h, deviceScaleFactor: 1, mobile: false }, s);
          await sleep(700);
          heights.push((await ev(LOOK)).place.card);
        }
        result('mask-tabs: a window made narrow and wide again leaves the cards as tall as they were', heights[2] === heights[0] && heights[4] === heights[0], heights);

        // All three have been drawn by now, so a mask that kept going out of sight would show here.
        const a = await ev(DRAWN);
        await sleep(1500);
        const b = await ev(DRAWN);
        result('mask-tabs: only the mask in sight is drawn', b.malware > a.malware && b.scam === a.scam && b.virus === a.virus, { before: a, after: b });

        const tree = (await browser.send('Accessibility.getFullAXTree', {}, s)).nodes.filter((n) => !n.ignored).map((n) => ({ role: n.role && n.role.value, name: n.name && n.name.value }));
        const role = (r) => tree.filter((n) => n.role === r).map((n) => n.name);
        result('mask-tabs: a screen reader hears one panel, named by its tab', role('tabpanel').join() === 'Malware' && ['Scam', 'Virus', 'Malware'].every((n) => role('tab').includes(n)), { panels: role('tabpanel'), tabs: role('tab') });

        await ev("document.querySelector('#tab-malware').focus(); true");
        const keys = [];
        for (const [key, want] of [['ArrowRight', 'scam'], ['ArrowRight', 'virus'], ['End', 'malware'], ['Home', 'scam'], ['ArrowLeft', 'malware'], ['ArrowLeft', 'virus']]) {
          await pressKey(browser, s, key);
          await sleep(600);
          const l = await ev(LOOK);
          keys.push({ key, want, card: l.cards.join(), focus: l.focus, stops: l.stops, ok: l.cards.join() === want && l.focus === `tab-${want}` && l.stops === 1 && JSON.stringify(l.place) === JSON.stringify(at[0].place) });
        }
        result('mask-tabs: the arrows, Home and End change the card and carry the focus', keys.every((k) => k.ok), keys);
        await shot(browser, s, 'mask-tabs-focus');
        await pressKey(browser, s, 'Tab');
        const into = [await ev('document.activeElement.id')];
        await pressKey(browser, s, 'Tab');
        into.push(await ev("document.activeElement.closest('.plate').id + ' ' + document.activeElement.textContent"));
        result('mask-tabs: Tab goes from the tabs into the card and on to its levels', into[0] === 'mask-virus' && into[1] === 'mask-virus Likely', into);

        // A change of level breaks the mask into its grains and builds it again: all the while, and after, mask and ring are
        // really on the screen. Read from pictures, with what the page says beside them.
        await clickSel(browser, s, '#tab-scam');
        await drawn();
        await ev("document.querySelector('.trio').scrollIntoView({ block: 'center', behavior: 'instant' }); true");
        await sleep(1500);
        const r = await ev("(() => { const b = document.querySelector('#mask-scam .plate__art').getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }; })()");
        await ev("document.querySelector('#mask-scam [data-sev=\"yellow\"]').click(); true");
        const seen = [];
        const t0 = Date.now();
        for (const ms of [400, 1700, 2200, 3200, 5200, 7000]) {
          await sleep(Math.max(0, ms - (Date.now() - t0)));
          const { data } = await browser.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 }, captureBeyondViewport: true }, s);
          fs.writeFileSync(path.join(OUT, `mask-tabs-level-${String(ms).padStart(4, '0')}.png`), Buffer.from(data, 'base64'));
          const png = readPng(Buffer.from(data, 'base64'));
          const step = png.bpp * 7;
          let lit = 0;
          for (let i = 0; i < png.px.length; i += step) if (png.px[i] > 90) lit++;
          seen.push({ ms, lit: Math.round(lit * 1000 / (png.px.length / step)) / 10, page: await ev("(() => { const a = document.querySelector('#mask-scam .plate__art'), c = getComputedStyle(a), b = a.getBoundingClientRect(), t = document.querySelector('.trio'); return { html: document.documentElement.className, trio: t.className + ' ' + getComputedStyle(t).opacity, plate: document.querySelector('#mask-scam').hasAttribute('data-away'), display: c.display, opacity: c.opacity, cls: a.className, y: Math.round(b.y + scrollY), h: Math.round(b.height), w: innerWidth, running: t.getAnimations({ subtree: true }).map((n) => n.animationName || n.transitionProperty) }; })()") });
        }
        result('mask-tabs: the mask is on the screen all through a change of level, and after it', seen.every((f) => f.lit > 1), seen);

        // Half way through a change, held still for the picture.
        await clickSel(browser, s, '#tab-scam');
        await sleep(1200);
        await ev("document.querySelector('#tab-virus').click(); document.querySelector('.trio').getAnimations({ subtree: true }).filter((a) => a.effect.getTiming().iterations === 1).forEach((a) => { a.pause(); a.currentTime = 75; }); true");
        await sleep(200);
        await shot(browser, s, 'mask-tabs-halfway');
      }
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    }

    for (const [w, phone] of [[1440, false], [375, true]]) {
      const { targetId, sessionId: s } = await openPage(browser);
      await browser.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: phone }, s);
      await browser.send('Emulation.setScriptExecutionDisabled', { value: true }, s);
      await goto(browser, s, `${files.base}/index.html`);
      const l = await evalIn(browser, s, `(() => { const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); const all = [...document.querySelectorAll('.plate')];
        document.querySelector('.trio').scrollIntoView();
        return { cards: all.filter(seen).map((e) => e.querySelector('h3').textContent + ': ' + e.querySelector('h3 + p').textContent), over: all.some((e, i) => i && e.getBoundingClientRect().top < all[i - 1].getBoundingClientRect().bottom), tabs: seen(document.querySelector('.trio__tabs')), sideways: document.documentElement.scrollWidth - innerWidth }; })()`);
      result(`mask-tabs: no JavaScript, ${w} px: all three cards are there to read, one under the other, and no dead tabs`, l.cards.length === 3 && !l.over && !l.tabs && l.sideways <= 0, l);
      await shot(browser, s, `mask-tabs-no-script-${w}`);
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  } finally { await close(); files.server.close(); }
};
