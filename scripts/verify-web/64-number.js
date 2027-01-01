'use strict';
/**
 * number  Check a phone number (/number, web/assets/js/numbercheck.js): opens with no account, and as a person types or
 *         pastes a number the answer on screen changes, on a computer and on a phone, in both themes. It is never
 *         green; a premium-rate number and a one-ring call from the Caribbean say do not call back; an ordinary mobile
 *         says "cannot tell". Every tap target is thumb-sized, the page fits with no sideways scroll, and nothing is
 *         sent while typing (no request carries any part of the number). With the script blocked the same measurement
 *         must fail (the check can see the effect missing). Then, on the real server and signed in, the app's Check page
 *         hands a pasted number to /number (once, and takes it out of storage), the "Check what it says" link brings
 *         the number back to the sender box of the text scan, and the text's result names the number's country.
 *         Numbers are put together here from harmless pieces: invented, not real callers.
 *         Pictures: number-<setup>-<state>.png, number-app-text-result-<setup>.png.
 */
const { sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, typeText, clickSel, startServer, watchErrors, until, STATIC } = require('./_shared');
const fs = require('fs');
const path = require('path');

const SETUPS = [
  { id: 'desk-dark', width: 1366, height: 900, mobile: false, scheme: 'dark' },
  { id: 'phone-light', width: 390, height: 844, mobile: true, scheme: 'light' },
  { id: 'phone-dark-small', width: 360, height: 640, mobile: true, scheme: 'dark' }
];
const join = (...p) => p.join(' ');
const UK_MOBILE = join('+44', '7911', '123456');
const UK_PREMIUM = join('+44', '9061', '234567');
const JAMAICA = join('+1', '876', '234', '5678');

/** What a person sees: the answer's words, its colours, where it sits, and the facts below the field. */
const READ = `(() => {
  const a = document.querySelector('[data-number-answer]');
  const t = (s) => (a.querySelector(s) || {}).textContent || '';
  const r = a.getBoundingClientRect(), plate = a.querySelector('.call__plate'), big = a.querySelector('.call__verdict');
  const rgb = (c) => (c.match(/[\\d.]+/g) || []).map(Number).slice(0, 3);
  const red = getComputedStyle(plate, '::after');
  const input = document.querySelector('#num-in');
  const facts = [...document.querySelectorAll('[data-facts] > div')].map((d) => d.textContent);
  const chips = [...document.querySelectorAll('.call__pick')].map((c) => Math.round(c.getBoundingClientRect().height));
  return { verdict: a.dataset.verdict, big: t('.call__verdict'), reason: t('.call__reason'), next: t('.call__next'), facts: facts.join(' | '), factsShown: !document.querySelector('[data-facts]').hidden,
    red: Number(red.opacity) === 1, seal: Boolean(a.querySelector('svg')), top: Math.round(r.top), bottom: Math.round(r.bottom), screen: innerHeight,
    colours: [rgb(getComputedStyle(big).color), rgb(getComputedStyle(plate).backgroundColor), rgb(red.backgroundImage.slice(Math.max(0, red.backgroundImage.indexOf('rgb'))))],
    field: Math.round(input.getBoundingClientRect().height), fieldFont: parseFloat(getComputedStyle(input).fontSize), chips, wide: document.documentElement.scrollWidth - innerWidth,
    link: !document.querySelector('[data-text-link]').hidden, reportShown: !document.querySelector('[data-report]').hidden, report: document.querySelector('[data-report]').textContent };
})()`;
const noGreen = (m) => m.colours.every(([r, g, b]) => !(g > r + 12 && g > b + 12));
const inView = (m) => m.top >= 0 && m.bottom <= m.screen;
// On a phone the answer must be wholly on screen; on a computer it sits beside the field and may need the page scrolled a little.
const seen = (m, x) => (x.mobile ? inView(m) : m.top < m.screen);

async function checkNumber() {
  if (!fs.existsSync(path.join(STATIC, 'number.html'))) throw new Error(`no static build with number.html in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/': STATIC });
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const errors = await watchErrors(browser, s);
    const requests = [];
    browser.on('Network.requestWillBeSent', (p) => requests.push({ url: p.request.url, method: p.request.method, post: p.request.postData || '' }));
    await browser.send('Network.enable', {}, s);
    const ev = (e) => evalIn(browser, s, e);
    const put = async (text, how) => {
      await ev("(() => { const i = document.querySelector('#num-in'); i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-number]').reset(); return true; })()");
      await sleep(80);
      await ev("document.querySelector('#num-in').focus()");
      if (text) await typeText(browser, s, text);
      if (how) await clickSel(browser, s, `input[name=how][value=${how}]`);
      await sleep(200);
      return ev(READ);
    };

    for (const x of SETUPS) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.width, height: x.height, deviceScaleFactor: x.mobile ? 2 : 1, mobile: x.mobile }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: x.mobile, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
      await goto(browser, s, `${files.base}/number.html`, "document.querySelector('[data-number-answer] .call__verdict')");
      await sleep(400);
      const mark = requests.length;

      const empty = await ev(READ);
      await shot(browser, s, `number-${x.id}-empty`);
      result(`number: ${x.id}: the page opens on a true answer with nothing typed and no green`, empty.verdict === 'hold' && empty.big === 'Paste the number.' && empty.top < empty.screen && noGreen(empty) && !empty.factsShown, empty);

      const uk = await put(UK_MOBILE);
      await shot(browser, s, `number-${x.id}-uk-mobile`);
      result(`number: ${x.id}: an ordinary mobile says it cannot tell, shows its country and kind of line, says who has it cannot be known, and is never green`,
        uk.verdict === 'hold' && uk.big === 'Cannot tell from the number.' && /does not make the caller safe/.test(uk.reason) && !/abroad/.test(uk.reason) && /the United Kingdom \(\+44\)/.test(uk.facts) && /A mobile number/.test(uk.facts) && /Cannot be known/.test(uk.facts) && noGreen(uk) && seen(uk, x) && uk.link, uk);   // the way to the website's own message check (77-text.js)

      const prem = await put(UK_PREMIUM);
      await shot(browser, s, `number-${x.id}-premium`);
      result(`number: ${x.id}: a premium-rate number says do not call it back, in red with a shape`, prem.verdict === 'hangup' && prem.big === 'Do not call it back.' && /premium-rate/.test(prem.reason) && prem.red && prem.seal && noGreen(prem) && seen(prem, x), prem);

      const ring = await put(JAMAICA, 'missed');
      await shot(browser, s, `number-${x.id}-one-ring`);
      result(`number: ${x.id}: one ring from a number that looks American but is in Jamaica says do not call back, and why`,
        ring.verdict === 'hangup' && /"one ring" scams/.test(ring.reason) && /Jamaica \(\+1 876\)/.test(ring.facts) && /Do not call it back/.test(ring.next) && ring.red && seen(ring, x), ring);

      const text = await put(UK_MOBILE, 'text');
      result(`number: ${x.id}: a text from a number says not to tap or reply, and where to report it`, /Do not tap a link or reply/.test(text.next) && /7726/.test(text.report) && text.reportShown, text);

      const thumb = await ev(READ);
      result(`number: ${x.id}: the field and the choices are thumb-sized, the field will not zoom a phone, and the page fits with no sideways scroll`,
        thumb.field >= 48 && thumb.fieldFont >= 16 && thumb.chips.every((h) => h >= 48) && thumb.wide <= 1, { field: thumb.field, font: thumb.fieldFont, chips: thumb.chips, wide: thumb.wide });
      await put('');
      const sent = requests.slice(mark).filter((r) => r.method !== 'GET' || /%2B|\+44|9061%20|7911%20|%20234567|%20123456/.test(r.url) || r.post);
      result(`number: ${x.id}: nothing was sent while a number was typed: no request but plain GETs, none carrying a digit of it`, !sent.length, sent);
    }

    // Someone who gave a code, card or password is told so in the big words on red, whatever the number looks like, in the
    // call check's own words for the same thing, with the number's own answer below (Nothing yet is chosen to start with).
    const SAID = "({ verdict: document.querySelector('.call__answer').dataset.verdict, big: document.querySelector('.call__verdict').textContent, next: document.querySelector('.call__next').textContent, red: getComputedStyle(document.querySelector('.call__plate'), '::after').opacity === '1', own: (document.querySelector('[data-own]') || {}).textContent || '', guide: (document.querySelector('[data-guide]:not([hidden]) a') || { getAttribute() {} }).getAttribute('href') || '', wide: document.documentElement.scrollWidth - innerWidth })";
    for (const x of [SETUPS[0], SETUPS[2]]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.width, height: x.height, deviceScaleFactor: x.mobile ? 2 : 1, mobile: x.mobile }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
      await goto(browser, s, `${files.base}/call.html`, "document.querySelector('[data-call-answer] .call__verdict')");
      await clickSel(browser, s, 'input[name=did][value=card]');
      await clickSel(browser, s, 'input[name=did][value=secret]');
      await sleep(400);
      const onCall = await ev(SAID);
      await clickSel(browser, s, '.call [type=reset]');
      await goto(browser, s, `${files.base}/number.html`, "document.querySelector('[data-number-answer] .call__verdict')");
      const gave = {};
      for (const [id, text, how] of [['ordinary', UK_MOBILE, ''], ['premium', UK_PREMIUM, ''], ['one-ring', JAMAICA, 'missed'], ['bank', UK_MOBILE, 'bank'], ['nothing-typed', '', '']]) {
        await put(text, how);
        await clickSel(browser, s, 'input[name=did][value=gave]');
        await sleep(300);
        gave[id] = await ev(SAID);
        await shot(browser, s, `number-${x.id}-gave-${id}`);
      }
      result(`number: ${x.id}: "I gave a code, card or password" says "Call your bank now." on red with the call check's own steps, and the number's answer below`,
        onCall.big === 'Call your bank now.' && Object.entries(gave).every(([id, g]) => g.verdict === 'hangup' && g.red && g.big === onCall.big && g.next === onCall.next && /recover.*happened=card,password,code/.test(g.guide) && g.wide <= 1 && (id === 'nothing-typed' ? !g.own : /^The number itself: ./.test(g.own))), { onCall, gave });
    }

    // "Share this page", here and on the call check: the share sheet gets the page's public address and nothing else, with
    // a number typed and a query in the address bar; where there is no sheet it is copied, and where that fails it is shown.
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, s);
    for (const [name, fill] of [['number', `(() => { const i = document.querySelector('#num-in'); i.value = ${JSON.stringify(UK_MOBILE)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`], ['call', "document.querySelector('input[name=ask]').click(); true"]]) {
      await goto(browser, s, `${files.base}/${name}.html?from=someone`, "document.querySelector('[data-call-answer][data-verdict]')");
      await ev(fill);
      const press = async (setup) => {
        await ev(`(() => { window.handed = []; ${setup}; document.querySelector('[data-share] button').scrollIntoView({ block: 'center', behavior: 'instant' }); return true; })()`);
        await sleep(200);
        await clickSel(browser, s, '[data-share] button');
        await sleep(300);
        return ev("({ handed: window.handed, said: document.querySelector('[data-share] [role=status]').textContent, wide: document.documentElement.scrollWidth - innerWidth })");
      };
      const give = (k, f) => `Object.defineProperty(navigator, '${k}', { configurable: true, value: ${f} })`;
      const sheet = await press(give('share', '(d) => { window.handed.push(d); return Promise.resolve(); }'));
      const closed = await press(give('share', "() => Promise.reject(new DOMException('closed', 'AbortError'))"));
      const copied = await press(`${give('share', 'undefined')}; ${give('clipboard', '{ writeText: async (t) => { window.handed.push(t); } }')}`);
      await shot(browser, s, `${name}-share-copied`);
      const refused = await press(give('clipboard', "{ writeText: () => Promise.reject(new Error('no')) }"));
      const home = new RegExp(`^https://[^?#]+/${name}$`);
      result(`number: "Share this page" on /${name} hands over the page's public address and nothing typed, or copies it and says so, or shows it`,
        sheet.handed.length === 1 && Object.keys(sheet.handed[0]).join() === 'url' && home.test(sheet.handed[0].url) && sheet.said === '' && closed.said === ''
        && copied.handed.length === 1 && home.test(copied.handed[0]) && copied.said === 'Address copied.' && home.test(refused.said) && [sheet, copied, refused].every((m) => m.wide <= 1), { sheet, closed, copied, refused });
    }

    // 1.22.5: the page is reached from the home page in one click, from its "Help for the moments that go wrong" section.
    // The static build writes /number as number.html, so links are matched by "number" in their address.
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, s);
    await goto(browser, s, `${files.base}/index.html`, "document.querySelector('#new a[href*=\"number\"]')");
    const links = await ev("({ inNew: document.querySelectorAll('#new a[href*=\"number\"]').length, inFooter: document.querySelectorAll('.footer a[href*=\"number\"]').length })");
    await ev("(() => { document.querySelector('#new .kind a[href*=\"number\"]').scrollIntoView({ block: 'center' }); return true; })()");
    await sleep(300);
    await clickSel(browser, s, '#new .kind a[href*="number"]');
    const landed = await until(browser, s, "/number/.test(location.pathname) && Boolean(document.querySelector('#num-in'))", 15000);
    result('number: the home page links to the number check from its new-tools section and its footer, and one click opens it', links.inNew >= 2 && links.inFooter === 1 && Boolean(landed), { links, landed });

    // The control: with the script blocked the same measurement cannot find the answer, so the checks above would fail.
    await browser.send('Network.setBlockedURLs', { urls: ['*numbercheck.js*'] }, s);
    await goto(browser, s, `${files.base}/number.html`, 'document.readyState === "complete"');
    await sleep(500);
    const blind = await ev("Boolean(document.querySelector('[data-number-answer] .call__verdict'))");
    result('number: with the script taken away the answer is not there, so the checks above fail without the effect', !blind, { blind });
    await browser.send('Network.setBlockedURLs', { urls: [] }, s);
    result('number: no console errors on the page', !errors.length, errors);
  } finally { await close(); files.server.close(); }

  /* ------------------------------------- the app: Check hands a number over, and takes the sender back */
  {
  const server = await startServer('number');
  const { base } = server;
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const errors = await watchErrors(browser, s);
    const ev = (e) => evalIn(browser, s, e);
    const api = (p, body) => ev(`fetch('/api/v1${p}', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async (r) => ({ status: r.status }))`);
    await goto(browser, s, `${base}/login`);
    const email = `number-${Date.now()}@example.com`;
    const password = 'Number-Check-Lamp-2026';
    const a = await api('/auth/signup', { email, password, firstName: 'Sam', ageConfirmed: true, termsAccepted: true });
    const b = await api('/auth/login', { email, password });
    if (a.status !== 201 || b.status !== 200) throw new Error(`the test account could not sign in: ${a.status} ${b.status}`);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, s);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
    await goto(browser, s, `${base}/app/check`, "document.querySelector('[data-check-text]')");
    await ev("(() => { const t = document.querySelector('[data-check-text]'); t.focus(); return true; })()");
    await typeText(browser, s, UK_MOBILE);
    await sleep(200);
    const asks = await ev("Boolean(document.querySelector('.ask__call a[href=\"/app/number\"]'))");
    result('number: the app\'s Check page (the desktop app shows the same page) links to the number check', asks, { asks });
    const says = await ev("document.querySelector('[data-says]').textContent");
    await clickSel(browser, s, '.ask__go');
    const there = await until(browser, s, "location.pathname === '/app/number' && document.querySelector('#num-in') && document.querySelector('#num-in').value", 15000);
    const kept = await ev("({ handed: sessionStorage.getItem('sentinel:number'), big: document.querySelector('.call__verdict').textContent, input: document.querySelector('#num-in').value })");
    result('number: the app\'s Check page opens the number check with the pasted number already in it, and the hand-over is taken out of storage', /here on this device/.test(says) && there === UK_MOBILE && kept.handed === null && kept.big === 'Cannot tell from the number.', { says, there, kept });

    await clickSel(browser, s, 'input[name=did][value=gave]');
    await sleep(300);
    const gave = await ev("({ big: document.querySelector('.call__verdict').textContent, verdict: document.querySelector('.call__answer').dataset.verdict, guide: document.querySelector('[data-guide] a').getAttribute('href') })");
    await shot(browser, s, 'number-app-gave-phone');
    result('number: in the app too, a code, card or password given away says "Call your bank now." on red, with the app\'s own recovery guide', gave.big === 'Call your bank now.' && gave.verdict === 'hangup' && gave.guide === '/app/recover#happened=card,password,code', gave);

    await clickSel(browser, s, '[data-text-link] a');
    await until(browser, s, "location.pathname === '/app/check' && document.querySelector('[data-check-text]')", 15000);
    const from = await ev("({ from: document.querySelector('[name=from]').value, handed: sessionStorage.getItem('sentinel:from') })");
    await ev("(() => { document.querySelector('[data-check-text]').focus(); return true; })()");
    await typeText(browser, s, 'Hello, is this Linda?');
    await sleep(250);
    await clickSel(browser, s, '.ask__go');
    const out = await until(browser, s, "document.querySelector('[data-text-result]') && document.querySelector('[data-text-result] .result__sub').textContent", 30000);
    await shot(browser, s, 'number-app-text-result-phone');
    result('number: "Check what it says" brings the number to the sender box, and the text\'s result names the number\'s country', from.from === UK_MOBILE && from.handed === null && /a phone number from the United Kingdom \(\+44\)/.test(out || ''), { from, out });
    result('number: no console errors in the app', !errors.length, errors);
  } finally { await close(); await server.stop(); }
  }
}

module.exports = checkNumber;
