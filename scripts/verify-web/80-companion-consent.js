'use strict';
/**
 * companion-consent  The companion asks before it reads anything, in a real headless Chrome with the real server behind
 *                    a relay that notes every request.
 *   1. Installed: its settings page opens by itself with the question alone. Until the yes, a search page gets no mark, a
 *      listed site is not held, and neither the scanner nor the threat list is asked for anything.
 *   2. "Not now": still nothing, and the popup says it is off, with the way back to the question.
 *   3. Yes: the same search page is marked, and the listed site is stopped. Taken back: nothing again.
 *   4. The three store pictures (docs/stores/LISTING.md), 1280 x 800: search results, the warning page, email marks. All
 *      names, sites and mails in them are invented; the marks and the warning are what the companion really drew.
 */
const http = require('http');
const { sleep, result, launch, evalIn, openPage, goto, shot, startServer, until, clickSel, pressKey, ROOT, OUT } = require('./_shared');
const { tlsServer } = require('./_companion');
const { listFile } = require('../engine-bundle');
const fs = require('fs');
const path = require('path');

const LISTED = 'harbour-parcel-fee.example';
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>
  body{font:16px/1.5 "Segoe UI",Arial,sans-serif;margin:0;background:#fff;color:#1f2328}.bar{padding:20px 60px;border-bottom:1px solid #e3e6ea;font-size:20px}.bar b{display:inline-block;min-width:420px;padding:8px 18px;border:1px solid #cfd4da;border-radius:22px;font-weight:400}
  main{padding:26px 60px}.g{margin:0 0 30px;max-width:720px}h3{display:inline;font-size:22px;font-weight:500;color:#1a4fa3}a{text-decoration:none;color:inherit}cite{font-style:normal;color:#4b5563;font-size:14px}p{margin:4px 0 0}
  table{border-collapse:collapse;width:100%}td{padding:15px 12px;border-bottom:1px solid #e3e6ea}.yX{width:250px;font-weight:600}.y2{color:#5b6470}.note{color:#4b5563;margin:0 0 14px}</style></head><body>${body}</body></html>`;
const RESULTS = [
  ['www.harbour-parcels.example', 'Harbour Parcels: track a delivery', 'Enter your parcel number to see where it is today.'],
  [LISTED, 'Harbour Parcels: pay your delivery fee', 'Your parcel is waiting. Pay the small fee now to have it delivered.'],
  ['forum.lakeside-town.example', 'Was this parcel message real?', 'Three neighbours had the same text last week. Here is how to tell.'],
  ['www.lakeside-post.example', 'Lakeside Post: opening hours', 'Collect a parcel from Monday to Saturday, 9 to 5.']
];
const SEARCH = page('harbour parcels delivery - Search', `<div class="bar"><b>harbour parcels delivery</b></div><main id="search"><div id="rso">${RESULTS.map(([host, title, text]) =>
  `<div class="g" data-hveid="CA1"><div><a href="https://${host}/page" data-ved="2ah"><h3 class="LC20lb">${title}</h3><div><cite>${host}</cite></div></a><p>${text}</p></div></div>`).join('')}</div></main>`);
const MAILS = [
  ['Maya Lindqvist', 'maya@lakeside-town.example', 'Saturday walk', 'Ten o’clock at the bridge? I will bring coffee.'],
  ['Rowan Achterberg', 'rowan.achterberg@fast-mail.example', 'Are you free?', 'I need you to buy gift cards today and send me the codes. Keep it secret.'],
  ['Lakeside Library', 'desk@lakeside-library.example', 'Your book is ready', 'You can collect it until Friday.'],
  ['Tomas Okafor', 'tomas@okafor-garden.example', 'Photos of the garden', 'The roses came up well this year.'],
  ['Lakeside Supply', 'office@lakeside-supply.example', 'Your invoice', 'Thank you for your order.', 'Invoice for June.pdf.exe'],
  ['Choir', 'news@lakeside-choir.example', 'New rehearsal time', 'We start at half past seven from next week.']
];
const INBOX = page('Inbox', `<div class="bar">Inbox</div><main role="main"><p class="note">Marks beside emails need the Pro plan or higher, and are off until you turn them on.</p><table><tbody>${MAILS.map(([name, address, subject, text, file]) =>
  `<tr class="zA"><td class="yX"><div class="yW"><span email="${address}" name="${name}">${name}</span></div></td><td><span class="bog">${subject}</span><span class="y2"> - ${text}</span>${file ? `<div class="brd"><div class="brc" role="listitem" title="${file}"><span>${file}</span></div></div>` : ''}</td></tr>`).join('')}</tbody></table></main>`);

async function checkCompanionConsent() {
  const sentinel = await startServer('companion-consent', { SENTINEL_DEVICE_ACCOUNTS: '1' });
  const asked = [];
  const file = listFile([{ host: LISTED, threat: 'scam' }]);
  const relay = http.createServer((req, res) => {
    asked.push(req.url);
    if (req.url === '/threats.bin') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(file); return; }
    const up = http.request(sentinel.base + req.url, { method: req.method, headers: { ...req.headers, host: new URL(sentinel.base).host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  const via = `http://127.0.0.1:${relay.address().port}`;
  const web = await tlsServer(['www.google.com', 'mail.google.com', ...RESULTS.map((r) => r[0])], (req, res, host) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(host === 'www.google.com' ? SEARCH : host === 'mail.google.com' ? INBOX : page('Harbour Parcels', '<main><h1>Pay your delivery fee</h1></main>'));
  });
  const { browser, close } = await launch([`--host-resolver-rules=${web.rules}`, '--ignore-certificate-errors']);
  try {
    const json = { 'Content-Type': 'application/json', Origin: sentinel.base };
    const { token } = await (await fetch(`${sentinel.base}/api/v1/auth/device`, { method: 'POST', headers: json, body: '{}' })).json();
    const about = () => asked.filter((u) => /\/(live|scan|report|sites)\b|threats\.bin/.test(u));
    const { id } = await browser.send('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension'), ask: true });
    const options = `chrome-extension://${id}/src/options.html`;

    /* 1. The question, by itself. */
    let own = null;
    for (let i = 0; i < 60 && !own; i++) { await sleep(250); own = (await browser.send('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && t.url.startsWith(options)); }
    result('companion-consent: installed, its page with the question opens by itself', Boolean(own));
    const opt = await openPage(browser);
    const o = opt.sessionId;
    const openOptions = () => goto(browser, o, options, 'document.body.dataset.agreed');
    await openOptions();
    // Paired already, as somebody who had it before the question existed: nothing may use that before the yes.
    await evalIn(browser, o, `(async () => { await chrome.storage.local.set({ authToken: ${JSON.stringify(token)}, listUrl: ${JSON.stringify(`${via}/threats.bin`)} }); await chrome.storage.sync.set({ apiBase: ${JSON.stringify(via)} }); await chrome.runtime.sendMessage({ type: 'refresh' }); })()`);
    await openOptions();
    await sleep(500);
    const seen = () => evalIn(browser, o, `(() => { const on = (e) => e && e.getClientRects().length > 0; return { title: document.getElementById('headline').textContent, groups: [...document.querySelectorAll('h2')].filter(on).map((h) => h.textContent),
      buttons: [...document.querySelectorAll('#data button')].filter(on).map((b) => b.textContent), wide: document.documentElement.scrollWidth > innerWidth }; })()`);
    const size = (s, width, height) => browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, s);
    const looks = {};
    for (const [name, w, h] of [['desktop', 1280, 1100], ['phone', 360, 740]]) for (const scheme of ['dark', 'light']) {
      await size(o, w, h);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, o);
      await sleep(300);
      looks[name] = await seen();
      await shot(browser, o, `companion-consent-${name}-${scheme}`);
    }
    result('companion-consent: the page is the question alone, with a yes and a "Not now", and fits a phone', looks.desktop.title === 'Sentinel is off until you say yes' && String(looks.desktop.groups) === 'What Sentinel reads'
      && String(looks.desktop.buttons) === 'Yes, turn Sentinel on,Not now' && !looks.phone.wide, looks);

    // The answers are in sight before anything is scrolled, and at the end of the page they lie over no text.
    const bar = {};
    for (const [w, h] of [[1280, 720], [360, 640]]) {
      await size(o, w, h);
      await openOptions();
      await sleep(500);
      const at = bar[`${w}x${h}`] = await evalIn(browser, o, `(async () => {
        const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
        const yes = document.getElementById('askYes'), no = document.getElementById('askNo'), said = document.getElementById('askSaid'), strip = document.getElementById('askBar');
        const inside = (e) => { const r = box(e); return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.bottom > r.top; };
        const first = { scrolled: scrollY, yes: inside(yes), no: inside(no), chosen: document.activeElement === yes || document.activeElement === no };
        scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        await new Promise((r) => setTimeout(r, 300));
        const text = strip.previousElementSibling;
        const end = { textClear: box(text).bottom <= box(strip).top && box(text).bottom > 0, noteClear: box(said).top >= box(strip).bottom && inside(said) };
        scrollTo({ top: 0, behavior: 'instant' });
        return { first, end };
      })()`);
      await sleep(300);
      await shot(browser, o, `companion-consent-first-view-${w}`);
      at.keys = [];
      for (let i = 0; i < 8; i++) { await pressKey(browser, o, 'Tab'); await sleep(60); at.keys.push(await evalIn(browser, o, 'document.activeElement.id')); }
    }
    result('companion-consent: both answers are inside the window before any scrolling, at 1280 x 720 and 360 x 640; none is chosen beforehand, Tab reaches both, and the last lines scroll clear of them',
      Object.values(bar).every((b) => b.first.scrolled === 0 && b.first.yes && b.first.no && !b.first.chosen && b.end.textClear && b.end.noteClear && b.keys.includes('askYes') && b.keys.includes('askNo')), bar);

    const tab = await openPage(browser);
    const s = tab.sessionId;
    await size(s, 1280, 800);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, s);
    const search = () => goto(browser, s, 'https://www.google.com/search?q=harbour+parcels+delivery');
    const quiet = async () => {
      await search();
      await sleep(3000);
      const marks = await evalIn(browser, s, "document.querySelectorAll('.sentinel-masks, .sentinel-mask').length");
      await goto(browser, s, `https://${LISTED}/page`);
      await sleep(1500);
      return { marks, at: await evalIn(browser, s, 'location.href'), asked: about() };
    };
    const isQuiet = (q) => q.marks === 0 && q.at === `https://${LISTED}/page` && q.asked.length === 0;
    const before = await quiet();
    result('companion-consent: before the yes no result is marked, no page is held, and nothing is asked of the scanner or the list', isQuiet(before), before);

    /* 2. Not now. */
    await clickSel(browser, o, '#askNo');
    const later = await until(browser, o, "/stays off/.test(document.getElementById('askSaid').textContent)", 10000);
    const gone = await evalIn(browser, o, "(() => { const r = document.getElementById('askSaid').getBoundingClientRect(); return document.getElementById('askBar').getClientRects().length === 0 && r.top >= 0 && r.bottom <= innerHeight; })()");
    const after = await quiet();
    const pop = await openPage(browser);
    await goto(browser, pop.sessionId, `chrome-extension://${id}/src/popup.html`, "document.getElementById('ask')");
    await size(pop.sessionId, 360, 480);
    const popup = await evalIn(browser, pop.sessionId, "document.getElementById('view').innerText.replace(/\\s+/g, ' ')");
    const badge = await evalIn(browser, o, 'chrome.action.getBadgeText({})');
    await shot(browser, pop.sessionId, 'companion-consent-popup');
    await browser.send('Target.closeTarget', { targetId: pop.targetId });
    result('companion-consent: "Not now" keeps it quiet, with no badge, the answers go and what was chosen is said in sight, and the popup says it is off and leads back to the question', Boolean(later) && gone && isQuiet(after) && badge === '' && /off until you say yes/.test(popup) && /See what it reads/.test(popup), { later, gone, after, badge, popup });

    /* 3. Yes, and the yes taken back. */
    await openOptions();
    await clickSel(browser, o, '#askYes');
    await until(browser, o, "document.body.dataset.agreed === 'yes'", 30000);
    await until(browser, o, "chrome.storage.local.get('listEtag').then((x) => 'listEtag' in x)", 20000);
    await search();
    const marked = await until(browser, s, `(() => { const n = document.querySelectorAll('.sentinel-masks').length; return n >= ${RESULTS.length} && document.querySelector('.sentinel-mask--red') ? n : 0; })()`, 30000);
    await sleep(1500);
    await shot(browser, s, 'store-1-search-results');
    await goto(browser, s, `https://${LISTED}/page`, "document.getElementById('pass') && document.getElementById('pass').onclick");
    await sleep(2500);
    await shot(browser, s, 'store-2-warning-page');
    const stopped = await evalIn(browser, s, "location.href.includes('/src/block.html')");
    result('companion-consent: after the yes the results are marked, the listed one red, and the listed site is stopped', marked >= RESULTS.length && stopped && about().length > 0, { marked, stopped, asked: about() });

    /* 4. Email marks: Pro, and the switch. */
    const plan = await fetch(`${sentinel.base}/api/v1/billing/plan`, { method: 'POST', headers: { ...json, Authorization: `Bearer ${token}` }, body: JSON.stringify({ plan: 'pro' }) });
    await evalIn(browser, o, "chrome.storage.sync.set({ emailProtection: true }).then(() => chrome.runtime.sendMessage({ type: 'refresh' })).then(() => true)");
    await goto(browser, s, 'https://mail.google.com/mail/u/0/');
    const mails = await until(browser, s, "document.querySelectorAll('.sentinel-masks').length >= 6 && document.querySelectorAll('.sentinel-masks').length", 30000);
    await sleep(1500);
    await shot(browser, s, 'store-3-email-marks');
    const levels = await evalIn(browser, s, "[...document.querySelectorAll('tr.zA')].map((r) => [...r.querySelectorAll('.sentinel-mask')].map((m) => m.className).join(' '))");
    result('companion-consent: the invented inbox has its marks, a warning on the gift card mail and on the mail with a program for an invoice, none on the first', plan.ok && Boolean(mails) && /red|orange/.test(levels[1]) && /red|orange/.test(levels[4]) && !/red|orange|yellow/.test(levels[0]), { plan: plan.status, mails, levels });
    const sizes = ['store-1-search-results', 'store-2-warning-page', 'store-3-email-marks'].map((n) => { const b = fs.readFileSync(path.join(OUT, `${n}.png`)); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; });
    result('companion-consent: the three store pictures are 1280 x 800', sizes.every((x) => x === '1280x800'), { sizes });

    await openOptions();
    await clickSel(browser, o, '#askBack');
    await until(browser, o, "document.body.dataset.agreed === 'no'", 30000);
    const had = about().length;
    asked.length = 0;
    const back = await quiet();
    result('companion-consent: the yes taken back, it is quiet again', isQuiet(back), { had, back });
  } finally {
    await close();
    web.close();
    relay.close();
    await sentinel.stop();
  }
}

module.exports = checkCompanionConsent;
