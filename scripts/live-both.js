'use strict';
/**
 * The Windows app and the add-on in one browser: whose marks are on the screen, and is every row marked exactly once?
 * Run by scripts/live-both.ps1 on a GitHub-hosted desktop only. A real Chrome with the add-on, paired with the
 * installed app, on a stand-in results page and a stand-in inbox.
 *
 * The add-on's marks are in the page, so the page says where they are. The app's are on a window above it, so they are
 * found by looking: the test page draws the add-on's marks as nothing (clipped away, in place and still there for
 * every rule of the add-on), so whatever stands in a row's own empty space on the screen can only be the app's. Always,
 * and not only for the picture: a page that repaints makes the app's marks step aside (run 52003188010).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const { OUT, sleep, launch, evalIn, openPage, goto, readPng, report, result } = require('./verify-web/_shared');
const { tlsServer, loadCompanion, pairedOptions } = require('./verify-web/_companion');
const { inbox } = require('./verify-web/72-handover');

const APP = 'http://127.0.0.1:47821';
const HOST = 'www.google.com', GMAIL = 'mail.google.com';
const RESULTS = [
  ['https://www.wikipedia.org/', 'Wikipedia'], ['https://paypa1-secure-login.com/account', 'PayPal: Log in to your account'], ['https://github.com/', 'GitHub'],
  // An address nobody knows with a bank's words for a title: the app sends the title with the address, the add-on does not.
  ['https://quiet-garden-notes.example/login', 'PayPal: Log in to your account'], ['https://www.nasa.gov/', 'NASA'], ['https://nodejs.org/', 'Node.js'],
  ['https://netflix-billing-update.top/', 'Netflix: update your billing'], ['https://www.python.org/', 'Python'], ['https://www.mozilla.org/', 'Mozilla'],
  ['https://www.w3.org/', 'W3C'], ['https://www.debian.org/', 'Debian'], ['https://www.eff.org/', 'EFF'], ['https://go.dev/', 'Go'], ['https://www.sqlite.org/', 'SQLite'], ['https://archive.org/', 'Internet Archive'], ['https://www.gnu.org/', 'GNU']
];
// Titles longer than the band of pixels the app follows a page by (160 px from the titles' left edge). Beside a shorter
// one the app's own mark stands in that band, and it takes it for the page moving: measured on its own, with ?short.
const LONG = ', the official site and home page';
// The corner says where the page is on the screen.
const CORNER = '<style id="hide-ours">.sentinel-masks{clip-path:inset(0 100% 0 0)!important;animation:none!important}</style><i style="position:fixed;z-index:9;left:0;top:0;width:12px;height:12px;background:#f0f"></i><i style="position:fixed;z-index:9;left:12px;top:0;width:12px;height:12px;background:#0ff"></i>';
// The list ends left of the app's corner pill. That unfolds for 4.2 s when a scroll brings more flagged rows, over the place of a mark in
// the row beside it, and was read as the app's mark on that row (352 pixels, all there are, where its mark has 310): 3 of 3 runs.
const LIST = '<style>#box{right:160px!important}</style>';
const serp = (short) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>paypal login - Google Search</title>
  <style>body{font:14px/1.5 Arial,sans-serif;margin:0;background:#fff}#bar{position:sticky;top:0;height:70px;z-index:1;background:#dde}#rso{padding:20px 40px 900px}.g{height:96px}h3{display:inline-block;font-size:20px;line-height:26px;margin:4px 0}</style></head>
  <body>${CORNER}<div id="bar"></div><div id="search"><div id="rso">${RESULTS.map(([u, t]) => `<div class="g"><a href="${u}"><h3>${t}${short ? '' : LONG}</h3></a></div>`).join('')}</div></div></body></html>`;

/** What only Windows can do for this script (live-both.ps1 -Hands), one command at a time. */
function hands() {
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'live-both.ps1'), '-Hands'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = [];
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const w = waiting.shift(); if (w) w(l); });
  const say = (line) => new Promise((resolve) => { waiting.push(resolve); child.stdin.write(`${line}\n`); });
  say.end = () => child.stdin.end();
  return say;
}

/**
 * Down to which row of the screen the app takes the page to be a bar, as it last said (frames.txt). A repaint can make it
 * think a bar taller than it is, and it then draws no mark beside a result there (desktop/src/watch.js Bar, run
 * 52007872114). Such rows are counted apart (cut): that is the reader's fault, not the hand-over's.
 */
function appBar() {
  try { const all = fs.readFileSync(path.join(OUT, 'frames.txt'), 'utf8').match(/^B edge .* pixels -?\d+/gm); return Number(/-?\d+$/.exec(all[all.length - 1])[0]); } catch { return -1; }
}

/** In the page: every row in view, its own mark, and the empty place where the app's mark would be, in page pixels. */
const ROWS = `(() => {
  const mail = location.hostname === '${GMAIL}', top = mail ? 64 : 70, out = [];
  for (const el of document.querySelectorAll(mail ? 'tr.zA' : '#rso h3')) {
    const q = el.getBoundingClientRect(), mid = q.top + q.height / 2;
    if (mid < top + 14 || mid > innerHeight - 24) continue;
    const g = [...el.querySelectorAll('.sentinel-masks')];
    const m = g[0] && g[0].getBoundingClientRect(), mask = g[0] && g[0].querySelector('.sentinel-mask');
    let text = q.right;
    if (!mail) { const r = document.createRange(); const t = [...el.childNodes].find((n) => n.nodeType === 3); if (t) { r.selectNodeContents(t); text = r.getBoundingClientRect().right; } }
    // In the list the app sees no sender address, so it ticks nothing: it owes a mark only to the two scams (1.23.9).
    out.push({ owes: !mail || /limited|declined/i.test(el.querySelector('.bog').textContent), i: out.length, name: (mail ? el.querySelector('.bog') : el).textContent.slice(0, 34), ours: g.length, level: mask ? (/--(red|orange|yellow|clear)/.exec(mask.className) || [])[1] : null,
      at: m && [m.left, m.top, m.width, m.height].map(Math.round),
      place: mail ? [q.right - 78, mid - 11, 16, 22] : [text + 5, mid - 14, 130, 28] });
  }
  return { rows: out, w: innerWidth, h: innerHeight, bar: top };
})()`;

async function main() {
  const sites = await tlsServer([HOST, GMAIL], (req, res, host) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(host === HOST ? serp(/[?&]short=1/.test(req.url)) : inbox(true).replace('<header>', `${CORNER}${LIST}<header>`).replace('</body>', `<script>rows.forEach((r, i) => { const m = mail(i); r.setAttribute('aria-label', [m.name, m.subject, m.when, m.text].join(', ')); });</script></body>`)); });
  const args = [`--host-resolver-rules=${sites.rules}`, '--ignore-certificate-errors', '--test-type', '--disable-search-engine-choice-screen'];
  const hand = hands();
  const chrome = await launch(args);
  const { browser } = chrome;
  let shots = 0;

  async function open(b) {
    const t = await openPage(b);
    await b.send('Emulation.setFocusEmulationEnabled', { enabled: false }, t.sessionId);   // who is in front is the question here
    return t.sessionId;
  }
  /** One picture: per row, the add-on's mark (from the page) and the app's (from the screen), and the search bar. */
  async function look(s, keep) {
    const seen = await evalIn(s.b, s.id, ROWS);
    const file = path.join(OUT, `look-${String(++shots).padStart(3, '0')}${keep ? `-${keep}` : ''}.png`);
    await hand(`shot ${file}`);
    if (keep) {   // for the eye: what a person sees, with the add-on's marks drawn
      await evalIn(s.b, s.id, "document.getElementById('hide-ours').disabled = true");
      await sleep(150); await hand(`shot ${file.replace('.png', '-as-seen.png')}`);
      await evalIn(s.b, s.id, "document.getElementById('hide-ours').disabled = false");
      await sleep(4000);
    }
    const pic = readPng(fs.readFileSync(file));
    if (!keep) fs.unlinkSync(file);
    const px = (x, y) => { const i = (y * pic.w + x) * pic.bpp; return [pic.px[i], pic.px[i + 1], pic.px[i + 2]]; };
    const is = (x, y, c) => px(x, y).every((v, k) => Math.abs(v - c[k]) < 40);
    let ox = -1, oy = -1;
    for (let y = 0; y < Math.min(300, pic.h) && ox < 0; y++) for (let x = 0; x < 60; x++) if (is(x, y, [255, 0, 255]) && is(x + 8, y + 8, [255, 0, 255]) && is(x + 14, y + 2, [0, 255, 255])) { ox = x; oy = y; break; }
    if (ox < 0) { await hand(`shot ${file.replace('.png', '-no-page.png')}`); throw new Error('the page is not on the screen'); }
    const barAt = appBar();
    const rows = seen.rows.map((r) => {
      const [x0, y0, w, h] = r.place.map(Math.round);
      let n = 0; const tone = { red: 0, amber: 0, green: 0 };
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w && x + ox < pic.w; x++) {
        if (y + oy >= pic.h) continue;
        const [R, G, B] = px(x + ox, y + oy);
        if (R > 225 && G > 225 && B > 225) continue;
        n++;
        if (R > 170 && G < 110 && B < 110) tone.red++; else if (R > 170 && G > 110 && B < 120) tone.amber++; else if (G > R + 40 && G > B) tone.green++;
      }
      // A date's first digit can stand at the edge of a message's place; a mark is far more than that.
      const app = n > 40;
      const [best, most] = Object.entries(tone).sort((a, b) => b[1] - a[1])[0];
      return { ...r, app, n, cut: !app && !r.ours && r.place[1] + oy < barAt, appLevel: app ? (most > 8 ? best : 'other') : null };
    });
    // The search bar, in the lane the marks travel in. The island stands in the middle of the page's top: left out.
    let onBar = 0;
    const lane = seen.rows.length ? [Math.min(...seen.rows.map((r) => r.place[0])), Math.max(...seen.rows.map((r) => r.place[0] + 24))] : [0, 0];
    const bg = px(ox + 4, oy + seen.bar - 6);
    for (let y = 30; y < seen.bar - 2; y++) for (let x = Math.round(lane[0]); x < lane[1]; x++) if (Math.abs(x - seen.w / 2) > 230 && x + ox < pic.w && px(x + ox, y + oy).some((v, k) => Math.abs(v - bg[k]) > 40)) onBar++;
    return { rows, onBar, both: rows.filter((r) => r.app && r.ours).length, none: rows.filter((r) => !r.app && !r.ours && !r.cut).length, bare: rows.filter((r) => r.owes && !r.app && !r.ours && !r.cut).length, cut: rows.filter((r) => r.cut).length, app: rows.filter((r) => r.app).length, ours: rows.filter((r) => r.ours).length, twice: rows.filter((r) => r.ours > 1).length, of: rows.length };
  }
  const brief = (l) => ({ rows: l.of, app: l.app, addon: l.ours, both: l.both, none: l.none, bare: l.bare, ...(l.cut ? { cut: l.cut } : {}) });
  // The pointer moves once at the start and every 20 s, or the app rests (nobody there for two minutes: run
  // 52006001593), and all the time with `nudge`.
  /** Looks again and again for `ms`: how it went, in seconds since the start, written only when it changed. */
  async function follow(s, ms, until, nudge) {
    const t0 = Date.now(), log = []; let last = '', l, moved = 0;
    while (Date.now() - t0 < ms) {
      if (nudge || Date.now() - moved > 20000) { await hand(`point ${6 + (log.length % 2)} 500`); moved = Date.now(); }
      l = await look(s);
      const b = brief(l), k = JSON.stringify(b);
      if (k !== last) { log.push({ s: Math.round((Date.now() - t0) / 100) / 10, ...b, ...(b.both && b.both < b.rows ? { which: l.rows.filter((r) => r.app && r.ours).map((r) => `${r.name}: ${r.n} ${r.appLevel}`) } : {}) }); last = k; }
      if (until && until(l)) break;
      await sleep(150);
    }
    return { log, end: l };
  }
  /** The app's marks are all there, three looks in a row (they step aside while its own opening sweep crosses the page). */
  const steady = () => { let n = 0; return (l) => (n = l.of > 4 && l.rows.every((r) => r.app === r.owes || (r.cut && r.owes)) ? n + 1 : 0) >= 3; };
  const settled = (l) => l.of > 4 && l.ours === l.of;
  const appsOwn = (l) => l.of > 4 && l.both === 0 && l.bare === 0 && l.twice === 0;
  const oneEach = (l) => l.of > 4 && l.both === 0 && l.none === 0 && l.twice === 0;

  try {
    // As a person pairs it: an account on the app's own server, signed in, with Pro as the computer's account has.
    const member = { email: `both-${Date.now()}@example.com`, password: require('crypto').randomBytes(16).toString('hex') };
    const ask = (route, body, cookie = '') => fetch(`${APP}/api/v1/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, Cookie: cookie }, body: JSON.stringify(body) });
    await ask('auth/signup', { ...member, firstName: 'Both', ageConfirmed: true, termsAccepted: true });
    const token = (/sentinel_session=([^;]+)/.exec((await ask('auth/login', member)).headers.get('set-cookie')) || [])[1];
    await ask('billing/plan', { plan: 'pro' }, `sentinel_session=${token}`);
    // The connect page asks for the add-on's own kind of token with the signed-in page's cookie.
    const own = await (await fetch(`${APP}/api/v1/auth/client-token`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP, Cookie: `sentinel_session=${token}` }, body: JSON.stringify({ client: 'extension' }) })).json();
    if (!own.token) throw new Error(`the app gave no token for the add-on: ${JSON.stringify(own).slice(0, 200)}`);
    const id = await loadCompanion(browser);
    const opt = await pairedOptions(browser, id, APP, own.token);
    const set = (v) => evalIn(browser, opt.sessionId, `chrome.storage.sync.set(${JSON.stringify(v)}).then(() => true)`);
    await set({ emailProtection: true });
    const page = { b: browser, id: await open(browser) };
    const front = async (c, p) => { await c.browser.send('Page.bringToFront', {}, p.id).catch(() => {}); const r = await hand(`front ${c.pid}`); await hand('point 6 500'); return r; };
    const pages = [['search', `https://${HOST}/search?q=paypal+login`], ['inbox', `https://${GMAIL}/mail/u/0/`]];

    const alone = {};
    for (const [name, url] of pages) {
      await set({ enabled: false });
      await goto(browser, page.id, url);
      const was = await front(chrome, page);
      const a = await follow(page, 40000, steady());
      const end = await look(page, `${name}-app-alone`);
      alone[name] = end.rows;
      result(`${name}: the app alone marks every row it owes a mark, and no other (so this check can see the app's marks)`, end.of > 4 && end.rows.every((r) => r.app === r.owes) && end.ours === 0, { was, log: a.log, pixels: end.rows.map((r) => r.n) });

      await set({ enabled: true });
      await goto(browser, page.id, `${url}${name === 'search' ? '&' : '?'}again=1`);
      const both = await follow(page, 20000);
      const l = await look(page, `${name}-both`);
      result(`${name}: both running, at rest: every row has one mark, the add-on's`, settled(l) && oneEach(l) && l.app === 0, { log: both.log, asLong: both.log.filter((x) => x.both).length, doubled: l.rows.filter((r) => r.app && r.ours).map((r) => `${r.name}: app ${r.appLevel}, add-on ${r.level}`) });
      const tone = { red: 'red', orange: 'amber', yellow: 'amber', clear: 'green' };
      const differ = end.rows.map((r, i) => ({ name: r.name, app: r.appLevel, addon: l.rows[i] && l.rows[i].level })).filter((r) => tone[r.addon] !== r.app && !(r.app === 'other'));
      // The app sees an inbox row and never the sender's address, so the add-on may say more there. Never less.
      const rank = { green: 0, amber: 1, red: 2 };
      result(`${name}: the add-on, whose marks show, never says less than the app`, differ.every((r) => rank[tone[r.addon]] > (rank[r.app] ?? -1)), { differ, app: end.rows.map((r) => r.appLevel).join(), addon: l.rows.map((r) => r.level).join() });

      await hand('point 500 420'); await hand('wheel 4');
      const moved = await follow(page, 9000);
      const after = await look(page, `${name}-scrolled`);
      result(`${name}: after a scroll: one mark a row, nothing over the bar`, oneEach(after) && after.onBar === 0 && moved.log.every((x) => x.both === 0), { log: moved.log, onBar: after.onBar });

      await set({ enabled: false });
      const off = await follow(page, 16000);
      result(`${name}: the add-on is switched off on an open page: no row the app marks is ever without one, and it ends with one each`, off.log.every((x) => x.bare === 0) && appsOwn(off.end), { log: off.log });
      await look(page, `${name}-addon-off`);
      await set({ enabled: true });
    }

    // Beside short titles, app alone, the pointer moving: said, not judged (it is the reader's, desktop/src/watch.js).
    await set({ enabled: false });
    for (const [what, url] of [['long', pages[0][1]], ['short', `${pages[0][1]}&short=1`]]) {
      await goto(browser, page.id, url);
      await follow(page, 20000, steady());
      const m = await follow(page, 8000, null, true);
      console.log(`INFO  the app alone, ${what} titles, the pointer moving: ${m.log.filter((x) => x.app < x.rows).length} times without all its marks in 8 s`);
    }
    // A window made narrower where the results stay in place: the marks were cleared and never came back (run 52011231244).
    await goto(browser, page.id, pages[0][1]);
    const { windowId } = await browser.send('Browser.getWindowForTarget', {}, page.id);
    const size = (bounds) => browser.send('Browser.setWindowBounds', { windowId, bounds });
    await size({ windowState: 'normal' }); await size({ left: 0, top: 0, width: 1000, height: 700 });
    const wide = await follow(page, 20000, steady());
    await sleep(4000);
    await size({ width: 900 });
    const slim = await follow(page, 10000);
    result('the app alone, the window made narrower and the results still in place: the marks come back', wide.end.app > 4 && slim.end.app + slim.end.cut === slim.end.of && slim.end.of > 4, { before: wide.log, log: slim.log });
    await front(chrome, page);
    await set({ enabled: true });

    // Two profiles, one address: another Chrome without the add-on comes to the front.
    await goto(browser, page.id, pages[0][1]);
    await front(chrome, page);
    const before = await follow(page, 20000, (l) => settled(l) && l.app === 0);
    const second = await launch(args);
    const other = { b: second.browser, id: await open(second.browser) };
    await goto(second.browser, other.id, pages[0][1]);
    const who = await front(second, other);
    const silent = await follow(other, 25000, steady());
    const stay = await follow(other, 8000);
    result('two profiles: in front of a page the add-on had marked, the same address in a browser without the add-on keeps the app\'s marks', before.end.app === 0 && silent.end.app > 0 && silent.end.none === 0 && stay.log.every((x) => x.none === 0), { who, before: before.log, log: silent.log, stay: stay.log });
    await second.close();
    await front(chrome, page);
    const back = await follow(page, 12000, (l) => oneEach(l) && l.app === 0);
    result('two profiles: back in the browser with the add-on, one mark a row again', oneEach(back.end) && back.end.app === 0, { log: back.log });

    // The app goes, and comes back.
    await hand('quit');
    const gone = await follow(page, 8000);
    result('the app quits: the add-on\'s marks stay', gone.log.every((x) => x.none === 0 && x.addon === x.rows), { log: gone.log });
    await goto(browser, page.id, `${pages[0][1]}&app=gone`);
    const without = await follow(page, 12000);
    result('the app is gone and the page is opened again: every row is marked by the add-on', settled(without.end), { log: without.log, addon: without.end.rows.map((r) => r.level).join() });
    const s1 = await hand('start off');
    await goto(browser, page.id, `${pages[0][1]}&app=off`);
    await front(chrome, page);
    const quiet = await follow(page, 20000, settled);
    result('live scanning switched off in the app: the add-on marks every row, the app none', settled(quiet.end) && quiet.end.app === 0, { s1, log: quiet.log });
    await hand('quit');
    const s2 = await hand('start live');
    await front(chrome, page);
    const again = await follow(page, 40000);
    result('the app starts beside a page the add-on has marked: it ends with one mark a row', oneEach(again.end) && again.end.app === 0, { s2, log: again.log });

    // The add-on is taken out of the browser with its marks on the page.
    // Not waited for: the page that asks goes with the add-on and never answers.
    evalIn(browser, opt.sessionId, "chrome.management.uninstallSelf({ showConfirmDialog: false }), true").catch(() => {});
    const out = await follow(page, 18000);
    await look(page, 'addon-removed');
    result('the add-on is removed on an open page: no row is ever without a mark, and it ends with one each', out.log.every((x) => x.none === 0) && oneEach(out.end) && out.end.app > 0, { log: out.log });
  } catch (err) {
    result('the check itself could not run', false, String(err.stack || err));
    await hand(`shot ${path.join(OUT, 'stopped.png')}`);
  } finally {
    hand.end();
    await chrome.close();
    sites.close();
  }
  fs.writeFileSync(path.join(OUT, 'both.json'), JSON.stringify(report, null, 1));
  if (report.some((r) => JSON.stringify(r.detail || '').includes('"cut"'))) console.log('INFO  the app left a result out because it took the page\'s bar to be taller than it is (cut)');
  const bad = report.filter((r) => !r.ok).length;
  console.log(`${report.length - bad} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
}

main();
