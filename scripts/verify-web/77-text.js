'use strict';
/**
 * text  Check a text message (/text, web/assets/js/textcheck.js) on the public website's own files: a pasted parcel text
 *       gets a warning, an ordinary one is not called safe, and nothing pasted is in any request, whose only targets are
 *       the site's own word lists. The answer goes away when the words change, never lies over the box being typed in, and
 *       fits with no sideways scroll, on a computer and on phones, dark and light. The home page leads here in one click,
 *       and the number check hands the sender over. With the scanner's file blocked the page says the check could not
 *       run (the check can see the effect missing). Pictures: text-<setup>-<state>.png.
 */
const { sleep, result, serveFiles, launch, evalIn, openPage, goto, shot, typeText, clickSel, watchErrors, until, STATIC } = require('./_shared');
const fs = require('fs');
const path = require('path');

const SETUPS = [
  { id: 'desk-dark', width: 1366, height: 900, mobile: false, scheme: 'dark' },
  { id: 'desk-light', width: 1366, height: 900, mobile: false, scheme: 'light' },
  { id: 'phone-light', width: 390, height: 844, mobile: true, scheme: 'light' },
  { id: 'phone-dark-small', width: 360, height: 640, mobile: true, scheme: 'dark' }
];
const PARCEL = 'USPS: Your package is on hold due to an unpaid redelivery fee of $1.99. Pay at https://usps-redeliver.top/pay';
const QUIET = 'Royal Mail: your parcel is ready. Details at https://royalmail-parcel-info.com/';
const DINNER = 'Are we still on for dinner on Friday? I can bring the salad';
const WORDS = /redeliver|unpaid|package|dinner|salad|415|royal|parcel/i;

const READ = `(() => {
  const a = document.querySelector('.call__answer'), t = (s) => a.querySelector(s).textContent;
  const r = a.getBoundingClientRect(), box = document.querySelector('#text-in').getBoundingClientRect(), more = a.querySelector('.call__more');
  return { verdict: a.dataset.verdict, big: t('.call__verdict'), reason: t('.call__reason'), next: t('.call__next'), recover: more.hidden ? '' : more.querySelector('a').getAttribute('href'),
    facts: [...document.querySelectorAll('[data-facts] > div')].map((d) => d.textContent).join(' | '), seen: r.top < innerHeight - 80 && r.bottom > 0,
    over: !(r.top >= box.bottom || r.bottom <= box.top || r.left >= box.right || r.right <= box.left), wide: document.documentElement.scrollWidth - innerWidth };
})()`;

module.exports = async function checkText() {
  if (!fs.existsSync(path.join(STATIC, 'text.html'))) throw new Error(`no static build with text.html in ${STATIC}: run npm run build:static`);
  const files = await serveFiles({ '/Sentinel/': STATIC, '/': STATIC });   // a link a script writes goes to the public site's own folder
  const { browser, close } = await launch();
  try {
    const { sessionId: s } = await openPage(browser);
    const errors = await watchErrors(browser, s);
    const requests = [];
    browser.on('Network.requestWillBeSent', (p) => requests.push({ url: p.request.url, post: p.request.postData || '' }));
    await browser.send('Network.enable', {}, s);
    const ev = (e) => evalIn(browser, s, e);
    const check = async (text, from = '') => {
      await clickSel(browser, s, '.call--text [type=reset]');
      await ev("document.querySelector('#text-in').focus()");
      await typeText(browser, s, text);
      if (from) { await ev("document.querySelector('#text-from').focus()"); await typeText(browser, s, from); }
      await clickSel(browser, s, '.call--text [type=submit]');
      await until(browser, s, "document.querySelector('.call__answer').dataset.verdict !== 'idle' || /could not run/.test(document.querySelector('.call__verdict').textContent)", 20000);
      await sleep(600);
      return ev(READ);
    };

    for (const x of SETUPS) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width: x.width, height: x.height, deviceScaleFactor: x.mobile ? 2 : 1, mobile: x.mobile }, s);
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: x.mobile, maxTouchPoints: 5 }, s);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: x.scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }, s);
      await goto(browser, s, `${files.base}/text.html`, "window.SentinelEngine && document.querySelector('.call__answer .call__verdict').textContent");
      await sleep(400);
      const before = requests.length;
      const empty = await ev(READ);
      await shot(browser, s, `text-${x.id}-empty`);
      const scam = await check(PARCEL, '+1 (415) 555-0199');
      await shot(browser, s, `text-${x.id}-scam`);
      await ev("document.querySelector('#text-in').focus()");
      await typeText(browser, s, ' ');
      const edited = await ev(READ);
      const careful = await check(QUIET);
      await shot(browser, s, `text-${x.id}-careful`);
      const plain = await check(DINNER);
      await shot(browser, s, `text-${x.id}-ordinary`);
      result(`text: ${x.id}: a parcel text is a warning with what to do and the way to the recovery guide, and its link is named`, /^(callback|hangup)$/.test(scam.verdict) && /scam|dangerous/i.test(scam.big) && /Do not tap the link/.test(scam.next) && /recover#happened=card,password/.test(scam.recover) && /usps-redeliver\.top/.test(scam.facts), scam);
      result(`text: ${x.id}: quiet words with a suspicious link say to be careful with it, and why`, careful.verdict === 'hold' && careful.big === 'Be careful with the link in this text.' && /^royalmail-parcel-info\.com: Uses "royalmail"/.test(careful.reason) && /^Do not tap the link/.test(careful.next) && /Suspicious/.test(careful.facts) && careful.seen && !careful.over && careful.wide <= 1, careful);
      result(`text: ${x.id}: an ordinary text gets no warning, and is not called safe`, plain.verdict === 'clear' && plain.big === 'We cannot tell from this text.' && /does not mean it is safe/.test(plain.reason) && !plain.recover, plain);
      result(`text: ${x.id}: another letter typed takes the answer away`, empty.verdict === 'idle' && edited.verdict === 'idle' && edited.big === empty.big && !edited.facts, edited);
      result(`text: ${x.id}: the answer is in sight, never over the message, and nothing is wider than the screen`, scam.seen && plain.seen && [empty, scam, plain].every((m) => !m.over && m.wide <= 1), { empty, scam, plain });
      const sent = requests.slice(before);
      result(`text: ${x.id}: no request carries a word of the message, and only the site's own word lists are fetched`, sent.length > 0 && sent.every((r) => !WORDS.test(r.url + r.post) && r.url.startsWith(`${files.base}/assets/data/`)), sent.map((r) => r.url));
    }

    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }, s);
    await goto(browser, s, `${files.base}/Sentinel/text.html`, "window.SentinelEngine && document.querySelector('#text-in')");
    const HELD = "(() => { const a = document.querySelector('.call__answer'); return { text: document.querySelector('#text-in').value, from: document.querySelector('#text-from').value, verdict: a.dataset.verdict, page: document.querySelector('.call-page').textContent }; })()";
    const shown = await check(PARCEL, '+1 (415) 555-0199');
    const asksBefore = requests.length;
    await clickSel(browser, s, '.call__more a');
    const guide = await until(browser, s, "document.querySelector('[data-recover-picks] input:checked') && { at: location.pathname + location.hash, ticks: [...document.querySelectorAll('[data-recover-picks] input:checked')].map((i) => i.value).join() }", 15000);
    const told = requests.slice(asksBefore).filter((r) => /happened/.test(r.url + r.post));
    result('text: the recovery guide opens with what fits ticked, and no request says what that was', guide && guide.at === '/Sentinel/recover.html#happened=card,password' && guide.ticks === 'card,password' && !told.length, { guide, told });
    await goto(browser, s, `${files.base}/Sentinel/recover.html?happened=code`, "document.querySelector('[data-recover-picks] input:checked')");
    result('text: an older link to the guide, with a ?, still ticks', await ev("document.querySelector('[data-recover-picks] input[value=code]').checked"));
    await ev('history.go(-2); true').catch(() => {});
    await until(browser, s, "/text/.test(location.pathname) && document.querySelector('#text-in') && document.querySelector('.call__answer')", 15000);
    await sleep(800);
    const back = await ev(HELD);
    result('text: Back shows nothing of the message, its sender or the answer', shown.verdict !== 'idle' && !back.text && !back.from && back.verdict === 'idle' && !/usps-redeliver/.test(back.page), { shown: shown.verdict, back });
    await goto(browser, s, `${files.base}/Sentinel/number.html`, "document.querySelector('#num-in')");
    await ev("document.querySelector('#num-in').focus()");
    await typeText(browser, s, '+1 415 555 0199');
    await clickSel(browser, s, '[data-text-link] a');
    const from = await until(browser, s, "/text/.test(location.pathname) && document.querySelector('#text-from') && document.querySelector('#text-from').value", 15000);
    const left = await ev("sessionStorage.getItem('sentinel:from')");
    result('text: the number check hands over who it was from, once', from === '+1 415 555 0199' && left === null, { from, left });
    await goto(browser, s, `${files.base}/index.html`, "document.querySelector('#new .kind a[href*=\"text\"]')");
    await ev("(() => { document.querySelector('#new .kind a[href*=\"text\"]').scrollIntoView({ block: 'center' }); return true; })()");
    await sleep(300);
    await shot(browser, s, 'text-home-link');
    await clickSel(browser, s, '#new .kind a[href*="text"]');
    result('text: one click from the home page opens it', Boolean(await until(browser, s, "/text/.test(location.pathname) && Boolean(document.querySelector('#text-in'))", 15000)));
    result('text: no console errors', !errors.length, errors);

    await browser.send('Network.setBlockedURLs', { urls: ['*engine.js*'] }, s);
    await goto(browser, s, `${files.base}/text.html`, "document.querySelector('#text-in')");
    await sleep(500);
    const blind = await check(PARCEL);
    result('text: with the scanner taken away it says the check could not run, and gives no verdict', blind.verdict === 'idle' && /could not run/.test(blind.big), blind);
  } finally { await close(); files.server.close(); }
};
