'use strict';
/**
 * handover  The companion tells the Windows app that its marks are in the page in front, so the app's own stand back
 *           (desktop/src/handover.js; its rules are in tests/handover.test.js). Here: the real companion in a real
 *           browser, paired with the real server, on a stand-in Google results page with a bar that stays at the top.
 *           Then on stand-in Gmail and Outlook lists that scroll and reuse their rows: where the marks stand too.
 *           The app's side of the wire is this server's log, through a stand-in for Electron's process.parentPort.
 */
const fs = require('fs');
const path = require('path');
const { OUT, sleep, result, launch, evalIn, openPage, goto, shot, startServer } = require('./_shared');
const { tlsServer, loadCompanion, workerTarget, pairedOptions, page, MAIL } = require('./_companion');
const { create, pageHash, TTL_MS } = require('../../desktop/src/handover');

const HOST = 'www.google.com', GMAIL = 'mail.google.com', OUTLOOK = 'outlook.live.com';
const RESULTS = [['https://www.wikipedia.org/', 'Wikipedia'], ['https://paypa1-secure-login.com/account', 'PayPal: Log in to your account'], ['https://github.com/', 'GitHub']];
const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>paypal login - Google Search</title>
  <style>body{font:14px/1.5 Arial,sans-serif;margin:0;background:#fff}#bar{position:sticky;top:0;height:70px;z-index:1;background:#dde}#rso{padding:40px 40px 3000px}.g{height:260px}h3{font-size:20px;margin:4px 0}</style></head>
  <body><div id="bar">search bar</div><div id="search"><div id="rso">${RESULTS.map(([u, t]) => `<div class="g"><a href="${u}"><h3>${t}</h3></a></div>`).join('')}</div></div></body></html>`;

/**
 * An inbox of 120 messages, every fifth a listed scam, in a list that scrolls inside the page. The date's cell and the
 * hidden cell of buttons after it are this page's guess at Gmail's; only a real Gmail shows the real ones. "Yesterday"
 * reaches 61 px from the row's end, the longest date the app's place was made for (overlay-page.js spot).
 */
const inbox = (gmail) => page('Inbox', `<style>
    *{box-sizing:border-box}header{height:64px;background:#dde}#box{position:fixed;top:64px;bottom:12px;left:180px;right:16px;overflow:auto;background:#fff}
    table{width:100%;border-collapse:collapse;table-layout:fixed}tr{height:40px}td{padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .from{width:190px}.when{width:96px;text-align:right;font-size:12px;padding-right:8px}.tools{display:none}
    [role=option]{position:relative;height:64px;padding:8px 16px;border-bottom:1px solid #eee;white-space:nowrap}[role=option] div{overflow:hidden;text-overflow:ellipsis}[role=option] time{position:absolute;right:8px;top:32px;font-size:12px}[role=option] .s{margin-right:90px}
  </style><header></header><div id="box">${gmail ? '<table role="grid"><tbody id="list"></tbody></table>' : '<div role="listbox" id="list"></div>'}</div><script>
    const MAIL = ${JSON.stringify(MAIL)}, gmail = ${gmail}, list = document.getElementById('list');
    window.mail = (i) => { const bad = i % 5 === 4, m = MAIL[bad ? 3 + (i % 2) : 0];
      return { bad, name: bad ? m[0] : 'Shop ' + i, address: bad ? m[1] : 'news@garden-shop.example', subject: (bad ? m[2] : 'Weekly deals') + ' ' + i, text: bad ? m[3] : 'New arrivals this week, and a line that goes on for longer than the row is wide so that it is cut off, as most first lines of a message are, at any width of window.', when: i % 3 ? '9:4' + i % 10 + ' AM' : 'Yesterday' }; };
    window.fill = (row, i, when) => { const m = mail(i); row.dataset.bad = m.bad; when = when || m.when;
      if (gmail) { const f = row.querySelector('[email]'); f.setAttribute('email', m.address); f.setAttribute('name', m.name); f.textContent = m.name;
        row.querySelector('.bog').textContent = m.subject; row.querySelector('.y2').textContent = ' - ' + m.text; row.querySelector('.when span').textContent = when; }
      else { row.setAttribute('aria-label', m.name + ' ' + m.subject + ' ' + when + ' ' + m.text); const f = row.querySelector('[title]'); f.title = m.address; f.textContent = m.name; row.querySelector('.s').textContent = m.subject; row.querySelector('time').textContent = when; } };
    for (let i = 0; i < 120; i++) { const row = document.createElement(gmail ? 'tr' : 'div');
      if (gmail) { row.className = 'zA'; row.setAttribute('role', 'row'); row.tabIndex = -1; row.innerHTML = '<td class="from"><div class="yW"><span email=""></span></div></td><td><span class="bog"></span><span class="y2"></span></td><td class="when"><span></span></td><td class="tools">Archive</td>'; }
      else { row.setAttribute('role', 'option'); row.innerHTML = '<div><span title=""></span></div><div class="s"></div><time></time>'; }
      fill(row, i); list.append(row); }
    window.box = document.getElementById('box'); window.rows = [...list.children];
    window.inView = () => { const b = box.getBoundingClientRect(); return rows.filter((r) => { const q = r.getBoundingClientRect(); return q.bottom > b.top && q.top < b.bottom; }); };
    window.markOf = (r) => { const g = [...r.querySelectorAll('.sentinel-masks')], m = g[0] && g[0].getBoundingClientRect(), q = r.getBoundingClientRect(), t = r.querySelector(gmail ? '.when span' : 'time').getBoundingClientRect();
      return { n: g.length, tick: Boolean(g[0] && g[0].dataset.level === 'clear'), bad: r.dataset.bad === 'true', size: m && m.width, end: m && Math.round((q.right - m.left - m.width / 2) * 10) / 10, mid: m && Math.round((m.top + m.height / 2 - q.top - q.height / 2) * 10) / 10, onDate: m && t.top < m.bottom - 3 && t.bottom > m.top + 3 ? Math.round((m.right - t.left) * 10) / 10 : 0 }; };
    window.right = (m) => m.n === 1 && m.tick === !m.bad;
  </script>`);

const right = (m) => m.n === 1 && m.tick === !m.bad;   // the page's own, here too

/** Where the marks stand in a list, through a long scroll and rows reused for other messages, and what the app is told. */
async function checkInbox({ browser, s, name, url, heard }) {
  await goto(browser, s, url);
  const settled = `(async (ms) => { const end = performance.now() + ms; while (performance.now() < end && !inView().map(markOf).every(right)) await new Promise((r) => setTimeout(r, 50)); return inView().map(markOf); })`;
  const placed = await evalIn(browser, s, `${settled}(20000)`);
  await sleep(300);
  await shot(browser, s, `handover-${name.toLowerCase()}`);
  // The app's sizes and place: overlay-page.js spot().
  result(`handover: ${name}: one mark a message, a tick for honest mail and a warning for a scam, its middle 67 px from the row's end and on the row's middle`,
    placed.length > 5 && placed.every((m) => right(m) && Math.abs(m.end - 67) <= 0.5 && Math.abs(m.mid) <= 0.6 && m.size === (m.tick ? 16 : 22)), { rows: placed.length, odd: placed.filter((m) => !right(m) || Math.abs(m.end - 67) > 0.5 || Math.abs(m.mid) > 0.6).slice(0, 3), sizes: [...new Set(placed.map((m) => m.size))] });
  result(`handover: ${name}: no mark runs into its date by more than 6 px`, placed.every((m) => m.onDate <= 6), { most: Math.max(...placed.map((m) => m.onDate)) });

  const mine = () => heard().filter((m) => m.page === pageHash(url));
  for (let i = 0; i < 60 && !mine().length; i++) await sleep(100);
  const [first] = mine();
  const app = create({ level: () => 'all', levels: ['all', 'risky', 'danger'], onChange() {} });
  app.page({ url, browser: 'chrome', private: false });
  if (first) app.drawn(first);
  result(`handover: ${name}: the companion tells the app, and the app stands back`, Boolean(first) && app.standingBack(), { first });

  // The names a row is known by, which the Windows app reads as the message (watch.js). To show that a spoken label in a
  // row does get into them, one is put in the first row by hand.
  const names = async () => (await browser.send('Accessibility.getFullAXTree', {}, s)).nodes.filter((x) => x.role && /^(row|option)$/.test(x.role.value)).map((x) => String((x.name && x.name.value) || ''));
  await evalIn(browser, s, "rows[0].firstElementChild.insertAdjacentHTML('beforeend', '<i id=probe role=img aria-label=\"Sentinel: by hand\"></i>'), true");
  await sleep(300);
  const withProbe = (await names()).filter((x) => x.includes('Sentinel: by hand')).length;
  await evalIn(browser, s, "document.getElementById('probe').remove(), true");
  await sleep(1000);
  const read = await names();
  const spoken = await evalIn(browser, s, "[...document.querySelectorAll('.sentinel-mail-row:not([aria-hidden])')].map((g) => g.getAttribute('aria-description'))");
  result(`handover: ${name}: what a mark says is there for a screen reader and is not in the row's name, which the app reads${name === 'Gmail' ? ' (a label put there by hand is)' : ''}`,
    read.length > 5 && read.some((x) => /Shop/.test(x)) && !read.some((x) => /Sentinel/.test(x)) && spoken.length > 0 && spoken.every((x) => /^Sentinel: /.test(x)) && (name !== 'Gmail' || withProbe === 1), { rows: read.length, withProbe, sample: read[4], spoken: spoken[0] });

  const scroll = await evalIn(browser, s, `(async () => {
    const off = new Set(); let two = 0, steps = 0;
    for (let y = 0; y < box.scrollHeight - box.clientHeight; y += 37) {
      box.scrollTop = y; await new Promise((r) => requestAnimationFrame(r)); steps++;
      for (const m of inView().map(markOf)) { if (m.n > 1) two++; if (m.n) off.add(m.end + ' ' + m.mid); }
    }
    return { steps, two, places: [...off] };
  })()`);
  const after = await evalIn(browser, s, `${settled}(15000)`);
  result(`handover: ${name}: down the whole list every mark keeps its one place in its row, never two, and the messages at the end get theirs`, scroll.two === 0 && scroll.places.length === 1 && after.length > 5 && after.every(right), { ...scroll, end: after.filter((m) => !right(m)).slice(0, 3) });

  // Rows reused as a list does while it scrolls: each takes the next one's message, scams and honest mail changing places.
  const reused = await evalIn(browser, s, `(async () => {
    const wrongOnes = (rows) => rows.map(markOf).filter((m) => m.n && !right(m)).length;
    const view = inView(), still = view[0], used = view.slice(1), was = still.querySelector('.sentinel-masks');
    let kept = 0, wrong = 0, frames = 0;
    for (let k = 1; k <= 12; k++) {
      const old = used.map((r) => r.querySelector('.sentinel-masks'));
      used.forEach((r, i) => fill(r, 200 + i + k));
      await new Promise((r) => requestAnimationFrame(r));   // before this frame is painted
      // A mark the row wears already is its own new one (a message checked before), never the one it wore for the last.
      kept += used.filter((r, i) => old[i] && r.contains(old[i])).length; wrong += wrongOnes(used);
      for (let f = 0; f < 20; f++) { await new Promise((r) => requestAnimationFrame(r)); frames++; wrong += used.map(markOf).filter((m) => m.n && !right(m)).length; }
    }
    const end = performance.now() + 15000;
    while (performance.now() < end && !used.map(markOf).every(right)) { await new Promise((r) => requestAnimationFrame(r)); frames++; wrong += used.map(markOf).filter((m) => m.n && !right(m)).length; }
    return { rows: used.length, times: 12, kept, frames, wrong, settled: used.map(markOf).every(right), still: still.querySelector('.sentinel-masks') === was && Boolean(was) };
  })()`);
  result(`handover: ${name}: a reused row has lost its old mark before its new message is painted, never shows another message's, and gets its own; a row left alone keeps its mark`,
    reused.rows > 4 && reused.kept === 0 && reused.wrong === 0 && reused.settled && reused.still, reused);

  // No room beside the date: words run through the marks' place.
  const tight = await evalIn(browser, s, `(async () => {
    const long = gmail ? 'Thu, 24 Dec' : 'Thursday, 24 December 2026, 9:41 AM', pair = [inView()[1], inView()[2]];
    if (gmail) document.head.insertAdjacentHTML('beforeend', '<style>.when{padding-right:32px!important}</style>');
    fill(pair[0], 301, long); fill(pair[1], 304, long);
    await new Promise((r) => setTimeout(r, 4000));
    return pair.map((r) => { const m = markOf(r), g = r.querySelector('.sentinel-masks'), n = r.querySelector('[email],[title]').getBoundingClientRect(); return { ...m, before: Boolean(g && g.getBoundingClientRect().right <= n.right && g.getBoundingClientRect().left < n.left + 30) }; });
  })()`);
  await shot(browser, s, `handover-${name.toLowerCase()}-tight`);
  const n = mine().length;
  await sleep(4000);
  result(`handover: ${name}: where words run through that place nothing is drawn over them: no tick, a warning stands by the sender's name, and the app is not told to stand back`,
    tight[0].n === 0 && tight[1].n === 1 && !tight[1].tick && tight[1].before && mine().length === n, { tight, more: mine().length - n });
}

async function checkHandover() {
  const sites = await tlsServer([HOST, GMAIL, OUTLOOK], (req, res, host) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(host === HOST ? HTML : inbox(host === GMAIL)); });
  const stub = path.join(OUT, 'handover-parentport.js');
  fs.writeFileSync(stub, "process.parentPort = { postMessage: (m) => console.log('[drawn] ' + JSON.stringify(m)) };\n");
  const sentinel = await startServer('handover', { SENTINEL_DEVICE_ACCOUNTS: '1', NODE_OPTIONS: `--require "${stub.replace(/\\/g, '/')}"` });
  const { browser, close } = await launch([`--host-resolver-rules=${sites.rules}`, '--ignore-certificate-errors']);
  const heard = () => sentinel.log().split('\n').filter((l) => l.startsWith('[drawn] ')).map((l) => JSON.parse(l.slice(8)));
  try {
    // A companion's token as pairing makes it: an account signed in on the app's own server.
    const who = { email: `handover-${Date.now()}@example.com`, password: 'Quiet-Harbour-90210-x' };
    const post = (p, body, cookie) => fetch(`${sentinel.base}/api/v1/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: sentinel.base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    await post('auth/signup', { ...who, firstName: 'Pat', ageConfirmed: true, termsAccepted: true });
    const cookie = String((await post('auth/login', who)).headers.get('set-cookie') || '').split(';')[0];
    // Pro: this server's model may be one Free gets no live answers from, and then only the listed scam is marked, the
    // companion rightly says nothing, and the app's marks stay (run 51656276084).
    await post('billing/plan', { plan: 'pro' }, cookie);
    const { token } = await (await post('auth/client-token', { client: 'extension' }, cookie)).json();
    if (!token) throw new Error('the test server gave no companion token');
    const id = await loadCompanion(browser);
    const opt = await pairedOptions(browser, id, sentinel.base, token);
    const { sessionId: s } = await openPage(browser);

    const url = `https://${HOST}/search?q=paypal+login`;
    await goto(browser, s, url);
    const loaded = Date.now();
    while (!heard().length && Date.now() - loaded < 15000) await sleep(100);
    const took = Date.now() - loaded;
    const [first] = heard();
    result('handover: once its marks are drawn the companion tells the app: this page (as a hash), this browser, one red mark',
      Boolean(first) && first.page === pageHash(url) && first.browser === 'chrome' && first.private === false && first.marks.red === 1 && first.level === 'all' && !JSON.stringify(heard()).includes('google'), { took, first });
    const seen = [];
    const app = create({ level: () => 'all', levels: ['all', 'risky', 'danger'], onChange: (b) => seen.push(b) });
    app.page({ url, browser: 'chrome', private: false });
    if (first) app.drawn(first);
    result('handover: the app, given that very message, stands back', app.standingBack(), { seen });

    let n = heard().length;
    await sleep(8000);
    const beats = heard().length - n;
    result('handover: it goes on saying so, more than once in the time the app waits', beats >= 2 && 8000 / Math.max(1, beats) < TTL_MS, { beats, in: 8000 });

    // The marks and the page: nailed to their titles at every step of a scroll, and under the bar.
    const scroll = await evalIn(browser, s, `(async () => {
      const g = document.querySelectorAll('.sentinel-masks')[0], h = g.closest('h3'), off = new Set();
      let under = null;
      for (let y = 0; y <= 240; y += 7) {
        scrollTo(0, y);
        await new Promise((r) => requestAnimationFrame(r));
        const m = g.getBoundingClientRect();
        off.add(Math.round((m.top - h.getBoundingClientRect().top) * 10) / 10);
        const cx = m.left + m.width / 2, cy = m.top + m.height / 2;
        if (cy > 10 && cy < 60) { const hit = document.elementFromPoint(cx, cy); under = under !== false && hit.id === 'bar'; }
      }
      return { offsets: [...off], under };
    })()`);
    await shot(browser, s, 'handover-under-bar');
    result('handover: while the page scrolls the mark keeps one distance to its title, and goes under a bar that stays at the top', scroll.offsets.length === 1 && scroll.under === true, scroll);
    await evalIn(browser, s, 'scrollTo(0, 0), true');

    // A page that says it itself, every way it has.
    const before = heard().length;
    const fake = await evalIn(browser, s, `(async () => {
      const body = JSON.stringify({ page: 'f'.repeat(64), browser: 'chrome', private: false, marks: { red: 0, orange: 0, yellow: 0 }, level: 'all' });
      const at = ${JSON.stringify(`${sentinel.base}/api/v1/live/drawn`)};
      const out = [];
      for (const o of [{ headers: { 'Content-Type': 'application/json' } }, { mode: 'no-cors', credentials: 'include' }, { headers: { Authorization: 'Bearer made-up-by-the-page-000000' } }])
        out.push(await fetch(at, { method: 'POST', body, ...o, signal: AbortSignal.timeout(3000) }).then((r) => r.type + ' ' + r.status, (e) => e.name));
      postMessage({ type: 'marks-drawn', marks: { red: 0, orange: 0, yellow: 0 }, level: 'all' }, '*');
      // Chrome gives Google's own pages chrome.runtime (for its own extensions), so this page can at least try.
      out.push(await new Promise((r) => {
        try { chrome.runtime.sendMessage(${JSON.stringify(id)}, { type: 'marks-drawn', marks: { red: 0, orange: 0, yellow: 0 }, level: 'all' }, (a) => { void chrome.runtime.lastError; r(a && a.ok ? 'answered' : 'refused'); }); } catch { r('refused'); }
        setTimeout(() => r('refused'), 3000);
      }));
      return out;
    })()`);
    await sleep(1000);
    result('handover: the page itself cannot say it: nothing it sends reaches the app', heard().every((m) => m.page === pageHash(url) && m.marks.red === 1) && heard().length > 0 && !fake.some((r) => / 200$/.test(r)) && fake[3] === 'refused', { fake, during: heard().length - before });

    // A mark the page took away, with a copy of its own in its place.
    await evalIn(browser, s, "document.querySelectorAll('.sentinel-masks').forEach((g) => g.replaceWith(g.cloneNode(true))), true");
    await sleep(500);
    n = heard().length;
    await sleep(TTL_MS + 500);
    result('handover: marks the page replaced with its own do not count: the companion falls silent, and the app\'s are back after its wait', heard().length === n && !app.standingBack() && seen.join() === 'true,false', { more: heard().length - n, seen });

    // Switched off in the companion.
    await goto(browser, s, `${url}&again=1`);
    for (let i = 0; i < 100 && heard().length === n; i++) await sleep(100);
    const spoke = heard().length > n;
    await evalIn(browser, opt.sessionId, 'chrome.storage.sync.set({ enabled: false }).then(() => true)');
    await sleep(1000);
    n = heard().length;
    await sleep(TTL_MS + 500);
    result('handover: switched off, the companion says nothing more', spoke && heard().length === n, { spoke, more: heard().length - n });

    // Another window in front, on the same address: the one behind says nothing (two profiles). A Chrome without a
    // screen calls every window focused (run 51660528811), so the companion's worker is given the answer a real one gives.
    await evalIn(browser, opt.sessionId, 'chrome.storage.sync.set({ enabled: true }).then(() => true)');
    await goto(browser, s, url);
    n = heard().length;
    for (let i = 0; i < 100 && heard().length === n; i++) await sleep(100);
    const inFront = heard().length > n;
    const { sessionId: worker } = await browser.send('Target.attachToTarget', { targetId: (await workerTarget(browser, id)).targetId, flatten: true });
    await evalIn(browser, worker, 'self.realGet = chrome.windows.get, chrome.windows.get = async (...a) => ({ ...(await realGet.apply(chrome.windows, a)), focused: false }), true');
    await sleep(500);
    n = heard().length;
    await sleep(TTL_MS);
    const behind = heard().length - n;
    await evalIn(browser, worker, 'chrome.windows.get = realGet, true');
    await sleep(3500);
    result('handover: a companion whose window is not the one in front says nothing, and speaks again once it is', inFront && behind === 0 && heard().length > n, { inFront, behind, again: heard().length - n });

    // Email: off until asked for.
    const mailUrl = `https://${GMAIL}/mail/u/0/`;
    await goto(browser, s, mailUrl);
    await sleep(3000);
    const off = await evalIn(browser, s, "document.querySelectorAll('.sentinel-masks').length");
    result('handover: email marks are off until the person turns them on', off === 0, { off });
    await evalIn(browser, opt.sessionId, 'chrome.storage.sync.set({ emailProtection: true }).then(() => true)');
    await browser.send('Page.bringToFront', {}, s);
    await checkInbox({ browser, s, name: 'Gmail', url: mailUrl, heard });
    await checkInbox({ browser, s, name: 'Outlook', url: `https://${OUTLOOK}/mail/0/`, heard });
  } finally {
    await close();
    sites.close();
    await sentinel.stop();
  }
}

module.exports = Object.assign(checkHandover, { inbox });
