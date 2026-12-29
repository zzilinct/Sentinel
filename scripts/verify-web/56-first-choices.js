'use strict';
/**
 * first-choices  The first-run step on home and Text size and Spacing, as a person meets them: a new account opens
 *                home and finds "Make Sentinel yours" drawn from Settings' own rows; Larger and Light chosen there work
 *                at once and are the same choice in Settings; Done (and a reload) keeps them and the step never
 *                comes back. Home and Settings at Larger, and Larger with Compact, on a phone and a desktop, light and
 *                dark: nothing scrolls sideways, no button's words are cut, no control is under 34px.
 *                Pictures: first-<state>-<size>-<theme>.png and type-<page>-<step>-<size>-<theme>.png.
 */
const { sleep, result, launch, evalIn, openPage, goto, startServer, watchErrors, until, shot } = require('./_shared');

const SIZES = { desktop: [1366, 900, false], phone: [390, 844, true] };

/** The Windows app's bridge, as far as home reads it; every setter is recorded. As in 50-settings.js. */
const APP = `(() => {
  const info = { version: '1.20.0', platform: 'win32', embeddedServer: true, liveMode: 'fast', autoScan: true, openAtLogin: true,
    live: { supported: true, enabled: false, active: false }, downloads: { active: true, folder: 'Downloads' },
    defense: { supported: true, active: true, watched: ['Downloads'] }, mySites: true, scanMenu: { supported: true, enabled: false },
    clipboardCheck: true, commandShield: true, walletGuard: false, remoteGuard: { supported: true, enabled: true, trusted: [] }, runGuard: { supported: true, enabled: true, active: true, holds: true, reason: null }, ransomGuard: { supported: true, enabled: true, active: true, folders: 6, decoys: 3, windowsGuard: false, held: [], allowed: [] },
    snip: { supported: true, enabled: true, registered: true, key: 'k', keys: [{ id: 'k', label: 'Ctrl + Shift + S' }] },
    chatSafety: { supported: true, enabled: false }, textSafety: { supported: true, enabled: false }, exposureAlerts: false, weekRecap: false,
    update: { status: 'current', supported: true } };
  window.__calls = [];
  const known = {
    info: async () => JSON.parse(JSON.stringify(info)), mySites: async () => [], lockStatus: async () => ({ supported: true, set: false, record: [] }),
    checkUpdates: async () => ({ status: 'current' }), recentDownloads: async () => [], defense: async () => ({ ledger: [] }), exposures: async () => []
  };
  window.sentinelDesktop = new Proxy(known, { get: (k, name) => {
    if (k[name]) return k[name];
    if (typeof name !== 'string') return undefined;
    if (/^on[A-Z]/.test(name)) return () => () => {};
    if (/^set[A-Z]/.test(name)) return async (v) => { window.__calls.push([name, v]); return {}; };
    return undefined;
  } });
})();`;
const THEMES = ['dark', 'light'];

// What a person would see go wrong at a bigger size: the page wider than the screen, words cut inside a control, or a
// control too small to press. Only what is on screen and not folded away counts.
const LAYOUT = `(() => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest('[hidden], .is-out, [inert]'); };
  const controls = [...document.querySelectorAll('#view .btn, #view .seg__btn, #view .input')].filter(seen);
  return {
    wide: document.documentElement.scrollWidth - innerWidth,
    cut: controls.filter((e) => e.scrollWidth > e.clientWidth + 1 && !e.matches('input')).map((e) => e.textContent.trim().slice(0, 30)),
    small: controls.filter((e) => e.getBoundingClientRect().height < 33.5).map((e) => (e.textContent.trim() || e.className).slice(0, 30) + ' ' + Math.round(e.getBoundingClientRect().height)),
    // The side bar's rows: a name that wraps must make its row taller, never spill into the next one.
    crowd: [...document.querySelectorAll('.side__link, .side__search')].filter(seen).filter((e) => e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent.trim().slice(0, 30)),
    text: document.documentElement.dataset.text || 'standard', density: document.documentElement.dataset.density || 'comfortable',
    ui: getComputedStyle(document.querySelector('#view .btn') || document.body).fontSize
  };
})()`;
const STEP = `(() => { const f = document.querySelector('.first'); return f ? { rows: [...f.querySelectorAll('[data-set-row]')].filter((r) => !r.hidden).map((r) => r.id),
  title: f.querySelector('h2').textContent, pressed: [...f.querySelectorAll('[aria-pressed=true]')].map((b) => b.textContent) } : null; })()`;
const press = (row, value) => `document.querySelector('.first [data-set-row="${row}"] [data-seg="${value}"]').click()`;

async function checkFirstChoices() {
  const server = await startServer('first-choices');
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const errors = await watchErrors(browser, s);
    const api = (p, body) => evalIn(browser, s, `fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
    await goto(browser, s, `${server.base}/login`);
    const email = `first-${Date.now()}@example.com`;
    const password = 'First-Choices-Lamp-2026';
    await api('/auth/signup', { email, password, firstName: 'Ada', ageConfirmed: true, termsAccepted: true });
    await api('/auth/login', { email, password });
    const media = (theme) => browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
    const size = ([width, height, mobile]) => browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s);
    // The box to paste into is in the server's own first view; the recent scans, and the step with them, are the app's.
    const homeReady = "document.querySelector('[data-recent]') && document.querySelector('[data-recent] .skeleton') === null";
    const wide = [];

    /* ------------------------------------------------ the step, as a new account first sees it */
    let step = null;
    for (const [name, dims] of Object.entries(SIZES)) {
      await size(dims);
      for (const theme of THEMES) {
        await media(theme);
        await goto(browser, s, `${server.base}/app`);
        await until(browser, s, homeReady, 20000);
        await sleep(400);
        step = await evalIn(browser, s, STEP);
        const l = await evalIn(browser, s, LAYOUT);
        if (l.wide > 0 || l.cut.length || l.small.length || l.crowd.length) wide.push({ at: `first ${name} ${theme}`, ...l });
        await shot(browser, s, `first-step-${name}-${theme}`);
      }
    }
    result('first-choices: a new account finds one step on home, drawn from Settings rows (text size and colour; pop-up warnings need the Windows app)',
      Boolean(step) && step.title === 'Make Sentinel yours' && step.rows.join() === 'text-size,accent' && step.pressed.join() === 'Standard', step);

    /* ------------------------------------- a choice works at once, and is the same choice in Settings */
    await size(SIZES.phone);
    await media('dark');
    await goto(browser, s, `${server.base}/app`);
    await until(browser, s, homeReady, 20000);
    await evalIn(browser, s, press('text-size', 'larger'));
    await evalIn(browser, s, "document.querySelector('.first [data-set-row=\"accent\"] input[value=\"sapphire\"]').click()");
    await sleep(400);
    const picked = await evalIn(browser, s, `({ step: ${STEP}, html: { ...document.documentElement.dataset }, ui: getComputedStyle(document.querySelector('[data-quick] .btn')).fontSize,
      kept: localStorage.getItem('sentinel:type'), accent: localStorage.getItem('sentinel:accent') })`);
    result('first-choices: Larger and Sapphire chosen in the step work at once and are kept', picked.html.text === 'larger' && picked.html.accent === 'sapphire'
      && picked.ui === '18.2px' && /"text":"larger"/.test(picked.kept || '') && picked.accent === 'sapphire' && picked.step.pressed.join() === 'Larger', picked);
    const l1 = await evalIn(browser, s, LAYOUT);
    if (l1.wide > 0 || l1.cut.length || l1.small.length || l1.crowd.length) wide.push({ at: 'first larger phone light', ...l1 });
    await shot(browser, s, 'first-larger-sapphire-phone-dark');

    // Escape on the step is Done: the step goes, the cursor is in the box to paste into, and it never comes back.
    await evalIn(browser, s, "document.querySelector('.first [data-seg]').focus()");
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, s);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, s);
    await sleep(500);
    const gone = await evalIn(browser, s, "({ step: Boolean(document.querySelector('.first')), focus: document.activeElement && document.activeElement.name, done: localStorage.getItem('sentinel:first-choices') })");
    await goto(browser, s, `${server.base}/app`);
    await until(browser, s, homeReady, 20000);
    await sleep(300);
    const again = await evalIn(browser, s, "({ step: Boolean(document.querySelector('.first')), text: document.documentElement.dataset.text, accent: document.documentElement.dataset.accent })");
    result('first-choices: Escape keeps the choices, puts the cursor in the box, and the step never comes back',
      !gone.step && gone.focus === 'url' && gone.done === '1' && !again.step && again.text === 'larger' && again.accent === 'sapphire', { gone, again });
    await shot(browser, s, 'first-after-sapphire-phone-dark');

    // Settings says the same: Larger is pressed there.
    await goto(browser, s, `${server.base}/app/settings#look`);
    await until(browser, s, "document.querySelector('#text-size [aria-pressed=true]')", 20000);
    const there = await evalIn(browser, s, "[...document.querySelectorAll('#text-size [aria-pressed=true]')].map((b) => b.textContent).concat([...document.querySelectorAll('#accent input:checked')].map((i) => i.value))");
    result('first-choices: Settings shows the choices made in the step', there.join() === 'Larger,sapphire', there);

    /* --------------------------------- Text size and Spacing across home and Settings, every size and theme */
    const STEPS = [['larger', 'comfortable'], ['larger', 'compact'], ['standard', 'compact']];
    for (const [text, density] of STEPS) {
      for (const [name, dims] of Object.entries(SIZES)) {
        await size(dims);
        for (const theme of THEMES) {
          await media(theme);
          await evalIn(browser, s, `(localStorage.setItem('sentinel:type', JSON.stringify({ text: '${text}', density: '${density}' })), localStorage.removeItem('sentinel:theme'), localStorage.removeItem('sentinel:accent'))`);
          for (const [page, url, ready] of [['home', '/app', homeReady], ['settings', '/app/settings', "document.querySelectorAll('[data-set-row]').length > 20 && document.querySelector('[data-sessions] > .list')"]]) {
            await goto(browser, s, `${server.base}${url}`);
            await until(browser, s, ready, 20000);
            await sleep(300);
            const l = await evalIn(browser, s, LAYOUT);
            if (l.text !== text || l.density !== density || l.wide > 0 || l.cut.length || l.small.length || l.crowd.length) wide.push({ at: `${page} ${text} ${density} ${name} ${theme}`, ...l });
            // Every combination is measured; the pictures are the ones a reviewer compares.
            if (density === 'comfortable' || name === 'phone') await shot(browser, s, `type-${page}-${text}-${density}-${name}-${theme}`);
          }
        }
      }
    }
    result('first-choices: at Larger, and Larger with Compact, nothing scrolls sideways, no words are cut or crowded, no control is under 34px', !wide.length, wide);

    // Compact really is tighter, and Comfortable is the old spacing to the pixel.
    await size(SIZES.desktop);
    const heights = {};
    for (const density of ['comfortable', 'compact']) {
      await evalIn(browser, s, `localStorage.setItem('sentinel:type', JSON.stringify({ text: 'standard', density: '${density}' }))`);
      await goto(browser, s, `${server.base}/app/settings`);
      await until(browser, s, "document.querySelector('#text-size .seg__btn')", 20000);
      heights[density] = await evalIn(browser, s, "({ seg: document.querySelector('#text-size .seg__btn').getBoundingClientRect().height, input: document.querySelector('[data-set-find]').getBoundingClientRect().height, btn: getComputedStyle(document.querySelector('.btn:not(.btn--sm)') || document.querySelector('.btn')).height })");
    }
    result('first-choices: Comfortable keeps the old sizes, Compact is tighter and never under 36px',
      heights.comfortable.seg === 38 && heights.comfortable.input === 46 && heights.compact.seg >= 36 && heights.compact.seg < 38 && heights.compact.input < 46 && heights.compact.input >= 36, heights);

    /* ------------- the greeting does not move when the real fonts arrive */
    // Fonts 120 ms late, and fonts held back for good and then let in (the page drawn in the stand-ins first), at six widths: the page
    // top, the greeting, its sentence and the box under them are in the same place before and after, to the pixel.
    // The stylesheets are held until the first frame is measured and pictured, so that frame is always drawn from the page's
    // own inline styles (server/lib/critical.js), as on a slow connection.
    {
      await evalIn(browser, s, "(localStorage.removeItem('sentinel:type'), 1)");
      await browser.send('Network.enable', {}, s);
      await browser.send('Network.setCacheDisabled', { cacheDisabled: true }, s);
      await browser.send('Network.setBypassServiceWorker', { bypass: true }, s);
      await browser.send('Fetch.enable', { patterns: ['*.woff2', '*.css'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) }, s);
      const held = [];
      let mode = 'soon';
      let sheets = null;   // the stylesheets asked for while they are held; null lets them through
      browser.on('Fetch.requestPaused', (p, sid) => {
        if (sid !== s) return;
        if (/\.css$/.test(p.request.url)) { if (sheets) sheets.push(p.requestId); else browser.send('Fetch.continueRequest', { requestId: p.requestId }, s).catch(() => {}); return; }
        if (mode === 'never') held.push(p.requestId); else setTimeout(() => browser.send('Fetch.continueRequest', { requestId: p.requestId }, s).catch(() => {}), mode === 'soon' ? 120 : 0);
      });
      const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const g = (q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top * 10) / 10, Math.round(r.width), Math.round(r.height * 10) / 10]; };
        const mark = () => { if (window.__first || !document.querySelector('.page-title h1')) return; window.__first = { top: g('#view'), h1: g('.page-title h1'), p: g('.page-title p'), box: g('[data-quick]'), mask: g('.lux-mask-room, .lux-mask img'), face: document.fonts.check('400 16px Geist') }; };
        // In the frame that first shows the greeting (what a person sees first), not in the microtask that draws it.
        new MutationObserver(() => { if (!window.__first && document.querySelector('.page-title h1')) requestAnimationFrame(mark); }).observe(document, { childList: true, subtree: true });
      })()` }, s);
      const GREET = "(() => { const g = (q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top * 10) / 10, Math.round(r.width), Math.round(r.height * 10) / 10]; }; return { top: g('#view'), h1: g('.page-title h1'), p: g('.page-title p'), box: g('[data-quick]'), mask: g('.lux-mask-room, .lux-mask img'), first: window.__first }; })()";
      // The scroll bar comes when the page grows past the window: up to its own 15 px sideways is that. Its place is not
      // kept free (scrollbar-gutter), which sets popups off centre on short pages and leaves a strip beside their shade.
      const side = (x) => (x > 15.5 ? x : 0);
      const diff = (a, b) => ['top', 'h1', 'p', 'box', 'mask'].map((k) => (a[k] && b[k] ? Math.max(side(Math.abs(a[k][0] - b[k][0])), Math.abs(a[k][1] - b[k][1]),
        // The words' own width is the face's, and the page grows as its lists come; every other size stays.
        k === 'h1' || k === 'p' ? 0 : side(Math.abs(a[k][2] - b[k][2])), k === 'top' ? 0 : Math.abs(a[k][3] - b[k][3])) : 99));
      const moved = [], held5 = [];
      for (const [name, dims, theme] of [['wide', [1920, 1080, false], 'dark'], ['desktop', [1366, 900, false], 'light'], ['laptop', [1000, 800, false], 'dark'], ['tablet', [768, 1024, false], 'light'], ['phone', [390, 844, true], 'light'], ['small phone', [360, 740, true], 'dark']]) {
        await size(dims);
        await media(theme);
        mode = 'soon';
        sheets = [];
        await browser.send('Page.navigate', { url: `${server.base}/app` }, s);
        await until(browser, s, 'window.__first', 25000);
        await shot(browser, s, `greeting-first-frame-${name.replace(' ', '-')}`);
        const late = sheets;
        sheets = null;
        for (const id of late) await browser.send('Fetch.continueRequest', { requestId: id }, s).catch(() => {});
        await until(browser, s, "document.querySelector('[data-recent]')", 25000);
        await evalIn(browser, s, 'document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 900)))');
        const soon = await evalIn(browser, s, GREET);
        const dSoon = soon.first ? diff(soon.first, soon) : [99];
        if (dSoon.some((x) => x > 0.5) || !soon.first) moved.push({ at: name, first: soon.first, last: soon });
        await shot(browser, s, `greeting-fonts-soon-${name.replace(' ', '-')}`);
        // Held for good, then let in.
        mode = 'never';
        held.length = 0;
        await browser.send('Page.navigate', { url: `${server.base}/app` }, s);
        await until(browser, s, "document.querySelector('.page-title h1') && document.querySelector('[data-quick]')", 25000);
        await sleep(500);
        const beforeAll = await evalIn(browser, s, GREET);
        mode = 'now';
        for (const id of held.splice(0)) await browser.send('Fetch.continueRequest', { requestId: id }, s).catch(() => {});
        await evalIn(browser, s, 'document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 700)))');
        const dHeld = diff(beforeAll, await evalIn(browser, s, GREET));
        held5.push(`${name}: ${dHeld.join('/')} px`);
        // Fonts held for good, then let in: any movement at any of the six widths fails.
        if (dHeld.some((x) => x > 0.5)) moved.push({ at: `${name}, fonts held then let in`, before: beforeAll });
      }
      mode = 'now';
      await browser.send('Fetch.disable', {}, s);
      await browser.send('Network.setBypassServiceWorker', { bypass: false }, s);
      await browser.send('Network.setCacheDisabled', { cacheDisabled: false }, s);
      await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, s);
      result('first-choices: whether the real fonts come 120 ms late or after the page has been drawn in the stand-ins, the page top, greeting, sentence, mask and box under them do not move a pixel, at six widths (held5: stand-ins then real faces, per width)', !moved.length, { moved, held5 });
    }

    /* ---------------------------- in the Windows app: the step says the tray line the old notification said */
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: APP }, s);
    await media('dark');
    await evalIn(browser, s, "(localStorage.removeItem('sentinel:first-choices'), localStorage.removeItem('sentinel:type'), 1)");
    await goto(browser, s, `${server.base}/app`);
    await until(browser, s, "document.querySelector('.first')", 20000);
    await sleep(500);
    const app = await evalIn(browser, s, "({ line: (document.querySelector('.first__end p') || {}).textContent || '', calls: window.__calls })");
    result('first-choices: in the Windows app the step says Sentinel stays in the tray, and the app is told the text size',
      /Closing this window leaves Sentinel running in the tray\. Right-click the mask there to quit\./.test(app.line)
      && app.calls.some(([n, v]) => n === 'setType' && v && v.text === 'standard'), app);
    await shot(browser, s, 'first-step-app-desktop-dark');

    result('first-choices: no errors on the page', !errors.length, errors);
  } finally {
    await close();
    await server.stop();
  }
}

module.exports = checkFirstChoices;
