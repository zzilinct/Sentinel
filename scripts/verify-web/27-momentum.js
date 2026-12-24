'use strict';
/**
 * momentum  "Every scam wears a mask" on the home page (momentum.js), on a computer and a phone, dark and light: at rest one
 *           message shows and no signs; the button (mouse or finger) takes its mask off, the signs lie where it was, and the
 *           mask covers none of their words nor widens the page; it travels an arc, fastest in the middle; a press on
 *           the mask in mid-air turns it back with no jump; pressing the message works too; the button then leads to the next
 *           message and round to the first; arrow keys choose another message, Enter takes its mask off and Space goes on; nothing below moves; under reduced motion it changes at once.
 *           Pictures: momentum-<setup>-<message>-on/off.png, and momentum-<setup>-strip.png, twelve frames 80 ms apart.
 */
const fs = require('fs');
const path = require('path');
const { STATIC, sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, until } = require('./_shared');

const STATE = 'window.SentinelUnmask.state()';
// What a person can see now: the fronts and signs that are not hidden, the button's words, and whether the mask lies over
// any line of the signs (each line's own box, so an empty corner does not count).
const LOOK = `(() => {
  const host = document.querySelector('[data-unmask]'); const box = (r) => [r.left, r.top, r.right, r.bottom].map(Math.round);
  const seen = (e) => getComputedStyle(e).visibility === 'visible';
  // The picture is fitted into the turned card: its own box is seven tenths as wide as it is high, about the same middle.
  const card = host.querySelector('.mq__back').getBoundingClientRect(); const high = host.querySelector('.mq__mask').offsetHeight * Number(/scale\\(([\\d.]+)/.exec(host.querySelector('.mq__mask').style.transform)[1]);
  const mx = (card.left + card.right) / 2, my = (card.top + card.bottom) / 2;
  const back = { left: mx - high * 0.35, right: mx + high * 0.35, top: my - high / 2, bottom: my + high / 2 }; const lines = [];
  for (const e of host.querySelectorAll('[data-truth] p, [data-truth] h3, [data-truth] li')) if (seen(e)) { const r = document.createRange(); r.selectNodeContents(e); lines.push(...r.getClientRects()); }
  const covered = lines.filter((r) => Math.min(r.right, back.right) - Math.max(r.left, back.left) > 2 && Math.min(r.bottom, back.bottom) - Math.max(r.top, back.top) > 2).length;
  return { fronts: [...host.querySelectorAll('[data-front]')].filter(seen).map((e) => e.dataset.front), signs: [...host.querySelectorAll('[data-truth]')].filter(seen).map((e) => e.dataset.truth),
    button: host.querySelector('[data-unmask-toggle]').textContent, back: box(back), covered, loaded: host.querySelector('.mq__back').naturalWidth > 0,
    stage: Math.round(host.querySelector('.mq__stage').getBoundingClientRect().height), page: document.documentElement.scrollWidth, width: document.documentElement.clientWidth };
})()`;
const middle = (sel) => `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`;
const INTO_VIEW = "document.querySelector('.mq').scrollIntoView({ block: 'center', behavior: 'instant' }); true";
// Every frame from now: the time, how far off the mask is, and its place from the transform it is drawn with.
const RECORD = `(() => { const m = document.querySelector('.mq__mask'); window.__way = []; const go = () => { const q = /translate\\((-?[\\d.]+)px, ?(-?[\\d.]+)px/.exec(m.style.transform); const s = ${STATE};
  window.__way.push([performance.now(), s.p, Number(q[1]), Number(q[2])]); if (window.__way.length < 400) requestAnimationFrame(go); }; requestAnimationFrame(go); return true; })()`;

async function checkMomentum() {
  if (!fs.existsSync(path.join(STATIC, 'assets', 'js', 'momentum.js'))) throw new Error(`no static build in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  const errors = [];
  browser.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text));

  const open = async ({ phone, theme, reduce }) => {
    const { targetId, sessionId: s } = await openPage(browser);
    await browser.send('Runtime.enable', {}, s);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] }, s);
    await browser.send('Emulation.setDeviceMetricsOverride', phone ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, s);
    if (phone) await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('sentinel:theme', '${theme}'); } catch (e) {}` }, s);
    await goto(browser, s, `${files.base}/index.html`, 'window.SentinelUnmask');
    const ev = (expr) => evalIn(browser, s, expr);
    await ev(INTO_VIEW); await sleep(1800); await ev(INTO_VIEW); await sleep(400);   // the heading has risen and the page has its height
    const press = async (sel) => {
      const [x, y] = await ev(middle(sel));
      if (phone) { await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }, s); await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, s); return; }
      for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, s);
    };
    const key = async (k, code, text) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: code, ...(text && type === 'keyDown' ? { text } : {}) }, s); };
    const rest = async () => { for (let i = 0; i < 60; i++) { if (!(await ev(STATE)).moving) break; await sleep(100); } return ev(LOOK); };
    return { s, ev, press, key, rest, close: () => browser.send('Target.closeTarget', { targetId }).catch(() => {}) };
  };
  const BTN = '[data-unmask-toggle]', MASK = '.mq__mask';

  // Twelve moments of the flight, 80 ms apart by the page's own clock (its frames are handed out one by one), in one picture.
  const strip = async (p, name) => {
    await p.ev("window.__q = []; window.__t = performance.now(); window.requestAnimationFrame = (f) => window.__q.push(f); window.__go = (n) => { while (n--) { window.__t += 20; const q = window.__q; window.__q = []; for (const f of q) try { f(window.__t); } catch (e) { /* another part of the page */ } } return true; }; true");
    await p.ev(`document.querySelector('${BTN}').click(); true`);
    const clip = await p.ev("(() => { const r = document.querySelector('.mq__stage').getBoundingClientRect(); const x = Math.max(0, r.left - 60), y = Math.max(0, r.top - 210); return { x: x + scrollX, y: y + scrollY, width: Math.min(innerWidth, r.right + 240) - x, height: r.bottom + 20 - y, scale: 0.5 }; })()");
    const cells = [];
    for (let i = 0; i < 12; i++) { const { data } = await browser.send('Page.captureScreenshot', { format: 'png', clip }, p.s); cells.push(`<img src="data:image/png;base64,${data}">`); await p.ev('window.__go(4)'); }
    const sheet = await openPage(browser);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1640, height: 1100, deviceScaleFactor: 1, mobile: false }, sheet.sessionId);
    await evalIn(browser, sheet.sessionId, `document.body.style.cssText = 'margin:0;display:grid;grid-template-columns:repeat(6,1fr);gap:4px;align-content:start;background:#888'; document.body.innerHTML = ${JSON.stringify(cells.join(''))}; for (const i of document.images) i.style.width = '100%'; Promise.all([...document.images].map((i) => i.decode())).then(() => true)`);
    const tall = await evalIn(browser, sheet.sessionId, 'Math.ceil(document.images[11].getBoundingClientRect().bottom)');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1640, height: tall, deviceScaleFactor: 1, mobile: false }, sheet.sessionId);
    await shot(browser, sheet.sessionId, name);
    await browser.send('Target.closeTarget', { targetId: sheet.targetId }).catch(() => {});
  };

  try {
    for (const x of [{ id: 'desktop-dark', theme: 'dark' }, { id: 'desktop-light', theme: 'light' }, { id: 'phone-dark', phone: true, theme: 'dark' }, { id: 'phone-light', phone: true, theme: 'light' }]) {
      const label = x.id.replace('-', ', ');
      const p = await open(x);
      const on = await p.ev(LOOK);
      await shot(browser, p.s, `momentum-${x.id}-parcel-on`);
      result(`momentum (${label}): at rest one message shows, none of its signs, and nothing runs`, on.fronts.join() === 'parcel' && !on.signs.length && on.button === 'Take off its mask' && !(await p.ev(STATE)).moving, on);

      await p.ev(RECORD);
      await p.press(BTN);
      const off = await p.rest();
      await shot(browser, p.s, `momentum-${x.id}-parcel-off`);
      result(`momentum (${label}): the button takes the mask off; the signs lie where the message was, no word of them covered, and the page is no wider`,
        off.signs.join() === 'parcel' && off.loaded && off.covered === 0 && off.back[0] >= 0 && off.back[2] <= off.width && off.page <= off.width && off.stage === on.stage && off.button === 'Next: Bank sign-in', off);

      const way = (await p.ev('window.__way')).filter((f, i, a) => i && f[1] !== a[i - 1][1]);
      const end = way[way.length - 1], len = Math.hypot(end[2], end[3]);
      const bow = Math.max(...way.map((f) => Math.abs(f[2] * end[3] - f[3] * end[2]) / len));
      const pace = (a, b) => { const q = way.filter((f) => f[1] >= a && f[1] <= b); return q.length > 1 ? (q[q.length - 1][1] - q[0][1]) / (q[q.length - 1][0] - q[0][0]) * 1000 : 0; };
      result(`momentum (${label}): it travels an arc, fastest in the middle`, bow > len * 0.1 && pace(0.3, 0.6) > 1.8 * pace(0.9, 1), { frames: way.length, px: Math.round(len), bow: Math.round(bow), middle: +pace(0.3, 0.6).toFixed(2), last: +pace(0.9, 1).toFixed(2) });

      /* A press in mid-air. */
      await p.press(MASK); await p.rest();
      await p.ev(RECORD);
      await p.press(BTN); await sleep(120); await p.press(MASK);   // early, before it is edge on and there is nothing to press
      const back = await p.rest();
      const w2 = await p.ev('window.__way');
      const peak = Math.max(...w2.map((f) => f[1]));
      const jump = Math.max(0, ...w2.slice(1).map((f, i) => Math.abs(f[1] - w2[i][1]) / Math.max(16, f[0] - w2[i][0])));   // of the way, per ms
      result(`momentum (${label}): pressed again in mid-air it turns back, without a jump`, peak > 0.02 && peak < 1 && jump < 0.006 && back.fronts.join() === 'parcel' && !back.signs.length, { peak: +peak.toFixed(2), jumpPerMs: +jump.toFixed(4) });

      /* The message itself, then the other two. */
      await p.press('[data-front="parcel"] u');
      const own = await p.rest();
      result(`momentum (${label}): pressing the link in the message takes the mask off, and goes nowhere`, own.signs.join() === 'parcel' && await p.ev("location.pathname.endsWith('/index.html') || location.pathname === '/'"), own.signs);
      for (const id of ['bank', 'family']) {
        await p.press(`.mq__pick [value="${id}"]`); await sleep(200);
        const a = await p.ev(LOOK);
        await shot(browser, p.s, `momentum-${x.id}-${id}-on`);
        await p.press(BTN);
        const b = await p.rest();
        await shot(browser, p.s, `momentum-${x.id}-${id}-off`);
        result(`momentum (${label}): the ${id} message comes masked, at once, and its mask comes off`, a.fronts.join() === id && !a.signs.length && b.signs.join() === id && b.covered === 0 && b.stage === on.stage, { before: a.fronts, after: b.signs, covered: b.covered, stage: [on.stage, b.stage] });
      }
      /* The one button all the way round: off, on to the next, off, and from the last back to the first. */
      await p.press(BTN); await sleep(500);
      const round = [];
      for (let i = 0; i < 3; i++) {
        const a = await p.ev(LOOK);
        await p.press(BTN); const b = await p.rest();
        if (!i) await shot(browser, p.s, `momentum-${x.id}-next`);
        await p.press(BTN); await sleep(500);
        round.push(`${a.fronts}/${a.button}, ${b.signs}/${b.button}`);
      }
      const chosen = await p.ev("document.querySelector('.mq__pick input:checked').value");
      result(`momentum (${label}): with the mask off, the button leads to the next message, and round to the first`, round.join('; ') ===
        'parcel/Take off its mask, parcel/Next: Bank sign-in; bank/Take off its mask, bank/Next: Family text; family/Take off its mask, family/Next: Parcel text' && chosen === 'parcel', { round, chosen });
      if (x.id === 'desktop-dark' || x.id === 'phone-light') { await p.press('.mq__pick [value="parcel"]'); await p.rest(); await strip(p, `momentum-${x.id}-strip`); }
      await p.close();
    }

    const k = await open({ theme: 'dark' });
    await k.ev("document.querySelector('.mq__pick input:checked').focus(); true");
    await k.key('ArrowRight', 39);
    const chosen = await k.ev(LOOK);
    await k.key('Tab', 9);
    const onButton = await k.ev(`document.activeElement === document.querySelector('${BTN}')`);
    await shot(browser, k.s, 'momentum-keyboard-focus');
    await k.key('Enter', 13, '\r');
    const entered = await k.rest();
    await k.key(' ', 32, ' ');
    const spaced = await k.rest();
    result('momentum: by keyboard, an arrow chooses, Tab goes to the button, Enter takes the mask off and Space goes on to the next', chosen.fronts.join() === 'bank' && onButton && entered.signs.join() === 'bank' && !spaced.signs.length && spaced.fronts.join() === 'family' && await k.ev(`document.activeElement === document.querySelector('${BTN}')`), { chosen: chosen.fronts, onButton, entered: entered.signs, spaced: [spaced.fronts, spaced.signs] });
    await k.close();

    const r = await open({ theme: 'dark', reduce: true });
    await r.press(BTN);
    const still = await until(browser, r.s, `${STATE}.target === 1 && ${STATE}`, 5000);
    await sleep(300);   // the site's own rule for less motion gives every change a hundredth of a millisecond
    result('momentum: under reduced motion the mask is simply off', Boolean(still) && still.p === 1 && !still.moving && (await r.ev(LOOK)).signs.join() === 'parcel', still);
    await r.close();
    result('momentum: no errors on the page', errors.length === 0, errors.slice(0, 5));
  } finally { await close(); files.server.close(); }
}

module.exports = checkMomentum;
