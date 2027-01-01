'use strict';
/**
 * The desktop app's own rules, checked without Electron: what live scanning is
 * allowed to read and when, which links on a results page get a mark, and that
 * defense never acts on a guess against a program Windows can vouch for.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The app carries a copy of the scanner in desktop/shared. Copy just that if it is not there yet: the full
// sync also rebuilds the companion folders, which tests/extension.test.js does at the same moment in another process.
{
  const shared = path.join(__dirname, '..', 'desktop', 'shared');
  fs.mkdirSync(shared, { recursive: true });
  for (const file of ['filescan.js', 'archive.js', 'lists.js', 'brands.js', 'clickfix.js']) {
    const from = path.join(__dirname, '..', 'server', 'lib', 'scan', file);
    const to = path.join(shared, file);
    let same = false;
    try { same = fs.readFileSync(from).equals(fs.readFileSync(to)); } catch { /* not there yet */ }
    if (!same) fs.copyFileSync(from, to);
  }
}
const watch = require('../desktop/src/watch.js');
const defense = require('../desktop/src/defense.js');
const { fakeStealerExe } = require('./fixtures');
const overlaySandbox = require('./overlay-sandbox');

const ROOT = path.join(__dirname, '..');
// Line endings differ between checkouts (a Windows runner gets CRLF); the rules checked here do not.
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

test('the reader only works on a browser that is in front and in use, and reads addresses, not pages', () => {
  const s = watch._test.SCRIPT;
  // Not in front, minimised, or nobody at the keyboard: the loop goes round without reading anything.
  // (includes, not match: a failure should not print the whole script)
  assert.ok(s.includes("($browsers -notcontains $fname)) { Off 'not in front'; $pause = $(if ($testName) { 1000 } else { 5000 }); continue }"), 'behind another program: nothing is read');
  assert.ok(s.includes("IsIconic($h)) { Off 'minimised'; continue }"), 'minimised: nothing is read');
  assert.ok(s.includes('IdleMs() -gt 120000'), 'nobody at the keyboard: nothing is read');
  const gates = s.indexOf("Off 'idle'");
  assert.ok(gates > 0 && gates < s.indexOf('FromHandle'), 'every gate comes before the first look inside the window');
  // What it asks Windows for: the address (Value), rectangles, and whether a link is on screen. Never text.
  // The one screen copy: the page follower's band, reduced at once to a brightness number per row (privacy policy).
  const outside = s.replace(/public class Glide \{[\s\S]*?\n\}\n/, '');
  assert.ok(!/TextPattern|HelpText|LegacyIAccessible|Clipboard|CopyFromScreen|BitBlt|GetDC|Screenshot/i.test(outside), 'no page text, no clipboard, no screenshots');
  assert.doesNotMatch(s, /CopyFromScreen/, 'which cannot leave the search box out');
  assert.equal((s.match(/ = GetDC\(/g) || []).length, 1, 'the follower copies the band in one place only');
  assert.ok(/ = GetDC\([\s\S]{0,1100}p\[i\] = s;[\s\S]{0,400}return p;/.test(s), 'and keeps only the row numbers');
  // Names are read in two places only: the message rows of a webmail inbox, which the inbox itself displays, and the
  // links of a search results page (the titles the search engine shows), inside the results-page block.
  const mailBlock = s.indexOf('if ($needRead -and $url -match $mail)');
  const searchBlock = s.indexOf('if ($needRead -and $url -match $search)');
  const names = [...s.matchAll(/(?<!Class)NameProperty/g)].map((m) => m.index);
  assert.ok(names.length >= 1 && mailBlock > 0 && searchBlock > 0 && searchBlock < mailBlock);
  // And a box's own label on a page the app flagged ("Did you type anything?"): is it made for a card number.
  const flagBlock = s.indexOf('# The flagged page: another site');
  const flagEnd = s.indexOf('$isPrivate = $title -match $private');
  const allowed = (i) => i > mailBlock || (i > searchBlock && i < mailBlock) || (i > flagBlock && i < flagEnd) || /\$wordCache\.Add\(\$A::$|\$c\.GetCachedPropertyValue\(\$A::$/.test(s.slice(Math.max(0, i - 60), i)) || s.slice(Math.max(0, i - 80), i).includes('$linkCache.Add($VP::ValueProperty);') || s.slice(Math.max(0, i - 60), i).includes('$editCache.Add($A::IsPasswordProperty);');
  assert.ok(flagBlock > 0 && flagEnd > flagBlock);
  assert.ok(names.every(allowed), 'names are read only for a webmail inbox, a results page\'s links and a flagged page\'s boxes');
  // Private windows are recognised by their title, in many languages. No \b: .NET's word boundary sits after an
  // accented letter, so "Navigation priv\b" never matched French Firefox's "Navigation privée".
  const privateRe = /\$private = '([^']+)'/.exec(s)[1];
  assert.ok(!privateRe.includes('\\b'), 'no word boundaries in the private-window words');
  const isPrivate = new RegExp(privateRe.replace(/\\u([0-9A-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'i');
  for (const title of ['New Tab - Google Chrome (Incognito)', 'Neuer Tab - Google Chrome (Inkognito)', 'Nueva pestaña - Google Chrome (Incógnito)',
    'Nova guia - Google Chrome (Anônima)', 'Nuova scheda - Google Chrome (In incognito)', 'Новая вкладка - Google Chrome (Инкогнито)',
    '新しいタブ - Google Chrome (シークレット)', '新标签页 - Google Chrome (无痕模式)', '새 탭 - Chrome (시크릿 모드)', 'Yeni Sekme - Google Chrome (Gizli)',
    'New tab - [InPrivate] - Microsoft Edge', 'Mozilla Firefox Private Browsing', 'Accueil — Navigation privée de Mozilla Firefox',
    'Mozilla Firefox Privater Modus', 'Navegação privativa do Mozilla Firefox', 'Navigazione anonima di Mozilla Firefox', 'Privénavigatie van Mozilla Firefox',
    'Приватный просмотр Mozilla Firefox', 'Mozilla Firefox プライベートブラウジング', 'Mozilla Firefox 隐私浏览', 'Mozilla Firefox 사생활 보호 모드']) {
    assert.ok(isPrivate.test(title), `a private window: ${title}`);
  }
  for (const title of ['PayPal: Log in - Google Chrome', 'Accueil - Mozilla Firefox', 'Startseite - Microsoft Edge']) assert.ok(!isPrivate.test(title), `an ordinary window: ${title}`);
  // Before you pay: whether the title reads like a checkout leaves the reader, as true or false, never the title.
  assert.ok(s.includes('$pay = [bool]($title -match $checkoutTitle)') && s.includes('; pay = $pay; paykind = $payKind }'), 'a checkout by its title, as a yes or no (and a pay page as its kind)');
  assert.ok(!/title = \$title|\$title\s*}/.test(s), 'the window title itself is never written out');
  for (const b of ['chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'duckduckgo', 'firefox', 'librewolf']) assert.ok(s.includes(`'${b}'`), b);
});

test('a results page gets one mark per outside result; the search engine\'s own links get none', () => {
  const at = (u, y) => ({ u, x: 180, y, w: 420, h: 24 });
  const links = [
    at('https://www.google.com/preferences', 10),
    at('https://accounts.google.com/ServiceLogin', 20),
    at('https://example-recipes.com/best-bread', 200),
    at('https://example-recipes.com/best-bread', 230),            // the same result's second link
    at('https://EXAMPLE-recipes.com/best-bread#reviews', 240),    // and a fragment of it
    at('https://www.youtube.com/watch?v=abc', 300),               // the engine's own property
    at('https://paypa1-secure-login.com/account', 360),
    at('javascript:void(0)', 400)
  ];
  const out = watch._test.resultLinks(links, 'https://www.google.com/search?q=bread');
  assert.deepEqual(out.map((l) => l.u), ['https://example-recipes.com/best-bread', 'https://paypa1-secure-login.com/account']);
  assert.equal(out[0].y, 200, 'the mark goes beside the first link to that address');
  const many = Array.from({ length: 80 }, (_, i) => at(`https://site${i}.example/`, 100 + i * 30));
  assert.equal(watch._test.resultLinks(many, 'https://duckduckgo.com/?q=x').length, 40, 'capped');
});

test('DuckDuckGo: site-name link, title and a grid of sitelinks are one result; the next result from that site is its own', () => {
  // Link boxes as the reader saw them on a real DuckDuckGo page (live e2e run).
  const r = (u, x, y, w, h) => ({ u: `https://${u}`, x, y, w, h });
  const links = [
    r('www.shop.example/help/contact', 85, 253, 298, 19), r('www.shop.example/help/contact', 45, 283, 628, 27),
    r('secure.shop.example/help/article', 60, 362, 255, 63), r('www.shop.example/signin', 360, 362, 255, 63),
    r('www.shop.example/help/personal', 60, 432, 255, 64), r('www.shop.example/help/technical', 360, 432, 255, 64),
    r('www.shop.example/verify', 85, 612, 192, 19), r('www.shop.example/verify', 45, 642, 628, 27)
  ];
  const seen = new Map();
  const out = watch._test.resultLinks(links, 'https://duckduckgo.com/?q=x', seen);
  assert.deepEqual(out.map((l) => [l.u, l.x, l.y]), [['https://www.shop.example/help/contact', 45, 283], ['https://www.shop.example/verify', 45, 642]], 'marks beside the titles');
  // Scrolled: the first title is gone, its sitelinks are still on screen. They went with it; no marks of their own.
  const later = links.slice(4).map((l) => ({ ...l, y: l.y - 420 }));
  assert.deepEqual(watch._test.resultLinks(later, 'https://duckduckgo.com/?q=x', seen).map((l) => l.u), ['https://www.shop.example/verify']);
  // A page that is a sitelink of the first result and a result of its own further down: its sitelink left on screen has
  // no mark, its own title has one (12-ddg-settled of the 1.23.0 run: three results in a row had none).
  const both = [...later, r('www.shop.example/signin', 85, 382, 298, 19), r('www.shop.example/signin', 45, 412, 628, 27)];
  assert.deepEqual(watch._test.resultLinks(both, 'https://duckduckgo.com/?q=x', seen).map((l) => [l.u, l.x]), [['https://www.shop.example/verify', 45], ['https://www.shop.example/signin', 45]]);
  assert.deepEqual(watch._test.resultLinks([r('www.shop.example/signin', 360, 82, 255, 63)], 'https://duckduckgo.com/?q=x', seen), []);
  // A page never seen with its title still gets its mark.
  assert.equal(watch._test.resultLinks(later, 'https://duckduckgo.com/?q=x').length, 2);
});

test('Google results whose shortened addresses come down to one page each keep a mark of their own', () => {
  // The settled long scroll of the first 1.23.1 run: four results, and two of them had no mark.
  const at = (y, id, tail) => ({ u: `https://www.google.com/goto?url=${id}`, n: `Log in to your PayPal account PayPal https://www.paypal.com \u203a signin${tail}`, x: 88, y, w: 335, h: 70 });
  const out = watch._test.resultLinks([at(155, 'A', ' \u203a i-have-a-problem-wi...'), at(301, 'B', ' \u203a help_wallet_personal'), at(448, 'C', ' \u203a i-have-a-problem-wi...')], 'https://www.google.com/search?q=x');
  assert.equal(out.length, 3);
  assert.equal(out[0].u, out[2].u, 'one page, one check');
  assert.equal(new Set(out.map((l) => l.u + l.instance)).size, 3, 'three marks');
  // The same result keeps its mark wherever it scrolls, and whatever left the screen above it.
  assert.equal(watch._test.resultLinks([at(48, 'C', ' \u203a i-have-a-problem-wi...')], 'https://www.google.com/search?q=x')[0].instance, out[2].instance);
});

test('Google results behind its opaque /goto redirect are checked by the address Google shows under the title', () => {
  const { unwrapResult, resultLinks } = watch._test;
  const g = (n) => unwrapResult(new URL('https://www.google.com/goto?url=CAESYwHrOzAV'), n);
  assert.equal(g('Contact Us PayPal https://www.paypal.com › cshelp › contact-us').href, 'https://www.paypal.com/cshelp/contact-us');
  assert.equal(g('Login & Security PayPal https://www.paypal.com › cshelp › topic › help_login_...').href, 'https://www.paypal.com/cshelp/topic', 'shortened parts are left out');
  // The title is the website's own words: an address written in it never wins over the one Google shows.
  assert.equal(g('https://www.paypal.com › signin Deals https://cheap-pods.example › offers').href, 'https://cheap-pods.example/offers');
  assert.equal(g('Read more'), null, 'no address shown: nothing is guessed');
  const out = resultLinks([{ u: 'https://www.google.com/goto?url=X', n: 'Contact Us PayPal https://www.paypal.com › cshelp › contact-us', x: 66, y: 248, w: 282, h: 71 }], 'https://www.google.com/search?q=x');
  assert.deepEqual(out.map((l) => l.u), ['https://www.paypal.com/cshelp/contact-us']);
  assert.equal(out[0].n, undefined, 'the raw name is not passed on');
  assert.equal(out[0].title, 'Contact Us PayPal https://www.paypal.com › cshelp › contact-us', 'the title the results page shows goes along');
  // Three results from one site, as Google lays them out (the reader may deliver ">" for "›"): three marks.
  const three = [248, 396, 544].map((y, i) => ({ u: `https://www.google.com/goto?url=X${i}`, n: `Title ${i} PayPal https://www.paypal.com > cshelp > page${i}`, x: 66, y, w: 300, h: 71 }));
  assert.deepEqual(resultLinks(three, 'https://www.google.com/search?q=x').map((l) => l.u), [0, 1, 2].map((i) => `https://www.paypal.com/cshelp/page${i}`));
  const same = three.map((l) => ({ ...l, n: 'PayPal https://www.paypal.com' }));
  assert.equal(resultLinks(same, 'https://www.google.com/search?q=x').length, 3, 'results far apart stay apart even when they lead to the same page');
  // What the scanner is told about each result: its title and the search, never for a private window.
  const hints = watch._test.hintsFor([{ u: 'https://www.overdrive.com/', title: 'OverDrive: Free ebooks' }], ['https://www.overdrive.com/'], 'https://duckduckgo.com/?q=overdrive+libby');
  assert.deepEqual(hints, { 'https://www.overdrive.com/': { title: 'OverDrive: Free ebooks', query: 'overdrive libby' } });
  assert.match(read('desktop/src/watch.js'), /hints: page\.private \? undefined : hintsFor\(/);
});

test('the search engine\'s own menu (its app, its AI chat) gets no marks; other apps in a store still do', () => {
  const links = [
    { u: 'https://apps.apple.com/app/duckduckgo-private-browser/id663592361', x: 767, y: 352, w: 80, h: 20 },
    { u: 'https://duck.ai/', x: 767, y: 700, w: 60, h: 20 },
    { u: 'https://apps.apple.com/us/app/totally-real-wallet/id1', x: 45, y: 300, w: 500, h: 26 }
  ];
  assert.deepEqual(watch._test.resultLinks(links, 'https://duckduckgo.com/?q=x').map((l) => l.u), ['https://apps.apple.com/us/app/totally-real-wallet/id1']);
});

test('ads are checked too: Bing and Google ad links lead to the advertiser', () => {
  const dest = 'https://cheap-pods.example/products/pro?currency=USD';
  const bing = `https://www.bing.com/aclk?ld=e8abc&u=${Buffer.from(encodeURIComponent(dest)).toString('base64url')}&rlid=1`;
  assert.equal(watch._test.unwrapResult(new URL(bing)).href, dest);
  assert.equal(watch._test.unwrapResult(new URL(`https://www.google.com/aclk?sa=l&adurl=${encodeURIComponent(dest)}`)).href, dest);
  const out = watch._test.resultLinks([{ u: bing, x: 22, y: 300, w: 529, h: 29 }], 'https://www.bing.com/search?q=pods');
  assert.deepEqual(out.map((l) => l.u), [dest]);
  // Through an ad-click tracker to the shop: the shop is what gets checked.
  const tracker = 'https://clickserve.dartsearch.net/link/click?&&ds_e_adid=1&ds_url_v=2&ds_dest_url=https://shop.example/ip/pods?a=1&wl0=e&wl1=o';
  const viaTracker = `https://www.bing.com/aclk?ld=e8x&u=${Buffer.from(encodeURIComponent(tracker)).toString('base64url')}`;
  assert.deepEqual(watch._test.resultLinks([{ u: viaTracker, x: 22, y: 300, w: 529, h: 29 }], 'https://www.bing.com/search?q=pods').map((l) => new URL(l.u).hostname), ['shop.example']);
  // DuckDuckGo's ads wrap Bing's; with nothing to unwrap, the advertiser's site is still checked.
  const ddg = (u3, extra = '') => `https://duckduckgo.com/y.js?ad_domain=cheap-pods.example&ad_provider=bingv7aa${extra}&u3=${encodeURIComponent(u3)}`;
  assert.equal(watch._test.unwrapResult(new URL(ddg(bing.replace('/aclk', '/aclick')))).href, dest);
  assert.equal(watch._test.unwrapResult(new URL(ddg('https://www.bing.com/aclick?ld=x'))).href, 'https://cheap-pods.example/');
  // An ad's sitelinks line up with its title but are much narrower: still one ad, one mark.
  const ad = [
    { u: ddg(bing), x: 45, y: 239, w: 375, h: 33 }, { u: ddg(bing), x: 45, y: 285, w: 471, h: 26 }, { u: ddg(bing), x: 45, y: 321, w: 614, h: 38 },
    { u: ddg('https://www.bing.com/aclick?ld=y', '&x=1'), x: 45, y: 392, w: 153, h: 17 },
    { u: ddg('https://www.bing.com/aclick?ld=z', '&x=2'), x: 215, y: 392, w: 153, h: 17 }
  ];
  assert.equal(watch._test.resultLinks(ad, 'https://duckduckgo.com/?q=pods').length, 1);
});

test('a verdict wears the mask of its worst threat', () => {
  assert.equal(watch._test.worstKind({ threats: { scam: { badge: 'yellow' }, malware: { badge: 'red' }, virus: { badge: null } } }), 'malware');
  assert.equal(watch._test.worstKind({ threats: { scam: { badge: null } } }), 'scam');
  assert.equal(watch._test.worstKind(null), 'scam');
});

test('private windows leave nothing behind: not in history, not in the log, not in the live list', () => {
  const w = read('desktop/src/watch.js');
  assert.match(w, /if \(opts\.onChecked && !page\.private\) opts\.onChecked/, 'the log and the live list are fed only by ordinary windows');
  assert.match(w, /state\.current = page\.private \? \{ browser: page\.browser, url: null, private: true/, 'the address is not kept where the app window can read it');
  assert.ok(w.includes("live/batch', { urls: missing, private: page.private, mode, hints: page.private ? undefined : hintsFor("), 'the server is told the window is private, and gets no titles or search from it');
  assert.ok(w.includes("if (mode === 'delicate' && !page.private) {"), 'a private window gets no quick-then-research pass');
  assert.match(read('server/routes/scan.routes.js'), /const isPrivate = body\.private === true;[\s\S]*recordFlagged: !isPrivate/, 'flagged private results are not written to history');
});

test('the overlay takes no click, key or focus unless the island\'s panel is being used, and is told no addresses', () => {
  const o = read('desktop/src/overlay.js');
  assert.match(o, /focusable: false/);
  assert.match(o, /win\.setIgnoreMouseEvents\(true\);/);
  assert.doesNotMatch(o, /forward: true/, 'that is a mouse hook on the main process: the whole computer\'s mouse waits for it');
  assert.match(o, /showInactive\(\)/);
  assert.doesNotMatch(o, /\.show\(\)/, 'it is only ever shown without activation');
  // The one .focus(): the island's own shortcut, pressed by the person.
  assert.equal((o.match(/\.focus\(\)/g) || []).length, 1);
  assert.ok(o.indexOf('.focus()') > o.indexOf('function keyboard(') && o.indexOf('.focus()') < o.indexOf('function letGo('));
  // Positions and verdicts go to the overlay page. Addresses do not.
  const marks = o.slice(o.indexOf('function setMarks'), o.indexOf('function destroy'));
  assert.doesNotMatch(marks, /\bu:|url/);
  // The overlay page can ask the app for exactly two things, and overlay.js checks who asks and for which action.
  const preload = read('desktop/src/overlay-preload.js');
  assert.doesNotMatch(preload, /invoke/);
  assert.deepEqual(preload.match(/ipcRenderer\.send\('[^']+'/g), ["ipcRenderer.send('overlay:interact'", "ipcRenderer.send('overlay:act'"]);
  assert.match(o, /const mine = \(event\) => Boolean\(win\) && !win\.isDestroyed\(\) && event\.sender === win\.webContents;/);
  assert.match(o, /if \(!mine\(event\) \|\| !ACTIONS\.has\(action\)\) return;/);
});

test('an open browser is never a notification; only a dangerous page or a stopped program is', () => {
  const m = read('desktop/src/main.js');
  assert.doesNotMatch(m, /is open`|browserHint/);
  assert.match(m, /enabled: \(\) => store\.get\('liveScanning', false\)/, 'live scanning is off until Start scanning is pressed');
});

/* ------------------------------------------------------------------ defense */

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-defense-'));
  const threats = [];
  defense._test.configure({
    dataDir: path.join(dir, 'data'), quarantineDir: path.join(dir, 'data', 'quarantine'), downloads: path.join(dir, 'dl'),
    enabled: () => true, api: async () => ({ known: false }), onThreat: (t) => threats.push(t)
  });
  fs.mkdirSync(path.join(dir, 'dl'), { recursive: true });
  return { dir, threats, file: (name, body) => { const p = path.join(dir, 'dl', name); fs.writeFileSync(p, body); return p; } };
}

test('defense: Run key changes are heard, and the poll comes back whenever they cannot be', () => {
  const logs = [];
  sandbox();
  defense._test.configure({ dataDir: os.tmpdir(), log: (t) => logs.push(t) });
  assert.equal(defense._test.runKeys('on'), 'events');
  assert.equal(defense._test.runKeys('changed'), 'events', 'a change is looked at, the mode stays');
  assert.equal(defense._test.runKeys('gone'), 'poll', 'the helper ended: back to the minute poll');
  assert.equal(defense._test.runKeys('on|partial'), 'events');
  assert.equal(defense._test.runKeys('off'), 'poll');
  assert.ok(logs.some((l) => /watched as they change/.test(l)) && logs.some((l) => /every minute, off the main thread \(the helper ended\)/.test(l)), logs.join('\n'));
  const src = read('desktop/src/defense.js');
  const body = src.slice(src.indexOf('async function checkPersistence'));
  assert.ok(!/run\('reg'/.test(body.slice(0, body.indexOf('\n}\n'))),'the Run keys are read in the worker, not on the main thread');
});

test('the running-browsers helper hears Run key changes, read only, armed again before it says so', () => {
  const s = require('../desktop/src/browsers.js')._test.WATCH_SCRIPT;
  assert.match(s, /RegNotifyChangeKeyValue/);
  assert.match(s, /"Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Run"/, 'one escaped backslash per level in the C# string');
  assert.doesNotMatch(s, /RegSetValue|RegDeleteValue|RegCreateKey|KEY_WRITE|0x20006/, 'never written');
  assert.match(s, /if \(!Arm\(keys\[i\], waits\[i\]\)\)[^\n]*\n\s*Clip\.Say\("runkeys:changed"\)/);
  assert.match(s, /elseif \(\$pending\.Result -eq 'runkeys'\) \{ \[SB\.RunKeys\]::Start\(\) \}/);
});

test('defense: its status never waits on the disk (one folder check held the main thread for 4.8 s)', () => {
  sandbox();
  const saved = {};
  for (const k of ['existsSync', 'statSync', 'readdirSync', 'accessSync']) { saved[k] = fs[k]; fs[k] = () => { throw new Error(`${k} on the main thread`); }; }
  try {
    const s = defense.status();
    assert.ok(Array.isArray(s.watched));
  } finally { Object.assign(fs, saved); }
});

// A new download: a signature stops action on a guess but does not wipe it. What starts with Windows signed by its maker
// is not flagged at all (the Squirrel apps test below).
test('defense: a signature stops action on a guess, and does not wipe the guess on a new file (certificates get stolen)', async () => {
  const box = sandbox();
  try {
    const full = box.file('Update.exe', fakeStealerExe());
    defense._test.setSigner(async () => 'Discord Inc.');
    const item = await defense.inspect(full, 'arrived');
    assert.ok(item.badge, 'the warning keeps its colour');
    assert.equal(item.signedBy, 'Discord Inc.');
    assert.ok(fs.existsSync(full), 'the file is where it was');
    assert.equal(box.threats.length, 0, 'and nobody was notified');
    assert.equal(defense.ledger().filter((e) => e.kind === 'threat').length, 0);
    const noted = defense.ledger().find((e) => e.kind === 'noted');
    assert.equal(noted.signedBy, 'Discord Inc.', 'written down with who signed it');
    assert.equal(defense.status().cleanCount, 0, 'not counted as clean');
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: an unsigned program with strong evidence is still stopped, and "possible" is only noted', async () => {
  const box = sandbox();
  try {
    defense._test.setSigner(async () => null);
    const bad = box.file('FreeRobuxGenerator.exe', fakeStealerExe());
    const item = await defense.inspect(bad, 'arrived');
    assert.ok(item.badge === 'red' || item.badge === 'orange', `flagged: ${item.badge}`);
    assert.ok(!fs.existsSync(bad), 'moved out of the way');
    assert.ok(item.quarantined && fs.existsSync(item.quarantined), 'into quarantine, not deleted');
    assert.equal(box.threats.length, 1);

    // The same response code must never run for a yellow verdict.
    const src = read('desktop/src/defense.js');
    const yellow = src.indexOf("if (worst.badge === 'yellow')");
    assert.ok(yellow > 0 && yellow < src.indexOf('return stopAndQuarantine(item, stat)'), 'yellow returns before any response');
    assert.match(src.slice(yellow, yellow + 260), /kind: 'noted'[\s\S]*return item;/);
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('the app window hands a new window to the browser only for https or its own origin, compared as an origin', () => {
  const m = read('desktop/src/main.js');
  const handler = m.slice(m.indexOf('win.webContents.setWindowOpenHandler(({ url })'), m.indexOf("win.on('close'"));
  assert.doesNotMatch(handler, /url\.startsWith\(ORIGIN\)/, '"http://127.0.0.1:47821@elsewhere/" starts with the origin');
  assert.match(handler, /new URL\(url\)\.origin === ORIGIN/);
});

test('defense: only Sentinel itself is exempt; any other program is looked at', async () => {
  const box = sandbox();
  try {
    defense._test.setSigner(async () => null);
    const self = path.join(box.dir, 'Programs', 'Sentinel');
    defense._test.configure({ dataDir: path.join(box.dir, 'data'), quarantineDir: path.join(box.dir, 'data', 'quarantine'), downloads: path.join(box.dir, 'dl'), enabled: () => true, api: async () => ({ known: false }), onThreat: () => {} });
    for (const dir of [self, `${self} Helper`, path.join(box.dir, 'data', 'quarantine-x')]) fs.mkdirSync(dir, { recursive: true });
    assert.equal(await defense.inspect(process.execPath, 'startup entry HKCU Run\\Own'), null, 'Sentinel itself is left alone');
    assert.equal(await defense.checkRunning(process.execPath), null);
    assert.deepEqual([process.execPath, path.join(path.dirname(process.execPath), 'other.exe')].filter(defense.ours), [process.execPath]);
    for (const dir of [self, `${self} Helper`, path.join(box.dir, 'data', 'quarantine-x')]) {
      const next = path.join(dir, 'FreeRobuxGenerator.exe');
      fs.writeFileSync(next, fakeStealerExe());
      const item = await defense.inspect(next, 'startup entry HKCU Run\\Next');
      assert.ok(item && item.badge, `${dir} is looked at like any other folder`);
    }
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: a startup program with warning signs but no proof is left running, and the person decides', async () => {
  const box = sandbox();
  try {
    defense._test.setSigner(async () => null);
    const exe = box.file('MyMacros.exe', fakeStealerExe());
    const item = await defense.inspect(exe, 'startup entry HKCU Run\\MyMacros');
    assert.equal(item.badge, 'orange', 'signs, not proof');
    assert.ok(fs.existsSync(exe), 'not moved');
    const entry = defense.ledger().find((e) => e.name === 'MyMacros.exe');
    assert.equal(entry.kind, 'suspect');
    assert.equal(box.threats.length, 1);
    assert.equal(box.threats[0].suspect, true, 'told, as a suspicion');
    assert.ok(!entry.actions.some((a) => /ended|removed|quarantined/.test(a.did)), 'nothing ended, removed or moved');
    // Then the person chooses to quarantine it.
    await defense.act(entry.id);
    assert.ok(!fs.existsSync(exe), 'quarantined at their request');
    const after = defense.ledger().find((e) => e.id === entry.id);
    assert.equal(after.kind, 'threat');
    assert.ok(after.quarantined);
    // Without proof, a response to a new file never ends a program or removes a startup entry.
    assert.match(read('desktop/src/defense.js'), /if \(item\.gentle\) \{[\s\S]{0,200}return actions;/);
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: whatever it removes can be put back', async () => {
  const box = sandbox();
  try {
    defense._test.setSigner(async () => null);
    const bad = box.file('setup-helper.exe', fakeStealerExe());
    const item = await defense.inspect(bad, 'arrived');
    assert.ok(!fs.existsSync(bad));
    const entry = defense.ledger().find((e) => e.kind === 'threat' && e.name === 'setup-helper.exe');
    await defense.restore(entry.id);
    assert.ok(fs.existsSync(bad), 'the file is back where it was');
    assert.equal(await defense.inspect(bad, 'arrived'), null, 'and it is not judged again once the person has vouched for it');
    assert.ok(item.sha256);
    // A removed startup entry carries everything needed to restore it exactly.
    assert.match(read('desktop/src/defense.js'), /action\.undo = \{ hive, key, name: m\[1\], data: m\[2\]\.trim\(\), type:/);
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

// Discord, Teams, Slack, Spotify, GitHub Desktop and other Squirrel apps start at login through their own Update.exe
// in %LOCALAPPDATA% with arguments; VS Code's user install runs Code.exe from there too. Signed by their makers.
const SQUIRREL = [
  ['Discord', 'Discord\\Update.exe', '--processStart Discord.exe', 'Discord Inc.'],
  ['com.squirrel.Teams.Teams', 'Microsoft\\Teams\\Update.exe', '--processStart "Teams.exe" --process-start-args "--system-initiated"', 'Microsoft Corporation'],
  ['com.squirrel.slack.slack', 'slack\\Update.exe', '--processStart "slack.exe" --process-start-args "--startup"', 'Slack Technologies, LLC'],
  ['Spotify', 'Spotify\\Spotify.exe', '--autostart --minimized', 'Spotify AB'],
  ['GitHubDesktop', 'GitHubDesktop\\Update.exe', '--processStart GitHubDesktop.exe', 'GitHub, Inc.'],
  ['Visual Studio Code', 'Programs\\Microsoft VS Code\\Code.exe', '--startup', 'Microsoft Corporation']
];

test('defense: Discord, Teams, Slack, Spotify, GitHub Desktop and VS Code start untouched and unflagged', async () => {
  const box = sandbox();
  try {
    for (const [entry, rel, , publisher] of SQUIRREL) {
      // The worst case: content that looks like a stealer to the on-device scan. The signature still wins.
      const full = path.join(box.dir, 'Local', rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, fakeStealerExe());
      defense._test.setSigner(async () => publisher);
      const item = await defense.inspect(full, `startup entry HKCU Run\\${entry}`);
      assert.equal(item.badge, null, entry);
      assert.ok(fs.existsSync(full), `${entry}: the program is where it was`);
    }
    assert.equal(box.threats.length, 0, 'nobody was told anything');
    assert.deepEqual(defense.ledger().filter((e) => e.kind !== 'clean').map((e) => e.name), []);
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: a startup program with proof is reported, never changed: the person chooses', async () => {
  const box = sandbox();
  try {
    // A known malicious file (its hash is on a list): evidence, the strongest case there is.
    defense._test.configure({
      dataDir: path.join(box.dir, 'data'), quarantineDir: path.join(box.dir, 'data', 'quarantine'), downloads: path.join(box.dir, 'dl'),
      enabled: () => true, api: async () => ({ known: true, threat: 'malware', name: 'Known stealer' }), onThreat: (t) => box.threats.push(t)
    });
    defense._test.setSigner(async () => null);
    const exe = box.file('Update.exe', Buffer.from('MZ an ordinary-looking program'));
    const item = await defense.inspect(exe, 'startup entry HKCU Run\\Discord');
    assert.equal(item.badge, 'red');
    assert.ok(fs.existsSync(exe), 'not moved');
    const entry = defense.ledger().find((e) => e.name === 'Update.exe');
    assert.equal(entry.kind, 'suspect', 'told, and left for the person to decide');
    assert.deepEqual(entry.actions.map((a) => a.did), ['left as it was']);
    assert.equal(box.threats.length, 1);
    assert.equal(box.threats[0].suspect, true);
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: a partly checked startup entry is looked at again only when it changes, not on every Run key change', { skip: process.platform !== 'win32' && 'startup entries name Windows files, and this one uses real files' }, async () => {
  const box = sandbox();
  const { APPDATA: appdata, ProgramData: programs } = process.env;
  try {
    process.env.APPDATA = path.join(box.dir, 'Roaming'); process.env.ProgramData = path.join(box.dir, 'ProgramData');   // no Startup folder: only the two Run values below
    const macros = box.file('MyMacros.exe', fakeStealerExe());
    const clock = box.file('Clock.exe', Buffer.from('MZ a small clock program'));
    let asked = 0; const doubts = [];
    defense._test.configure({
      dataDir: path.join(box.dir, 'data'), quarantineDir: path.join(box.dir, 'data', 'quarantine'), downloads: path.join(box.dir, 'dl'),
      enabled: () => true, api: async () => ({ known: false }), onThreat: (t) => box.threats.push(t), onOldDoubts: (d) => doubts.push(d.map((x) => x.name)),
      // Windows did not answer, so each file is only partly checked.
      systemScan: async () => { asked++; return 'unavailable'; },
      readRunKeys: async () => [`\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    MyMacros    REG_SZ    "${macros}"\r\n    Clock    REG_SZ    "${clock}" --tray\r\n`, '']
    });
    defense._test.setSigner(async () => null);
    await defense._test.checkPersistence();
    assert.equal(asked, 2, 'both looked at once');
    for (let i = 0; i < 3; i++) await defense._test.checkPersistence();   // three changes to some other Run value
    assert.equal(asked, 2, 'neither looked at again while it is unchanged');
    fs.appendFileSync(clock, ' version 2');
    await defense._test.checkPersistence();
    assert.equal(asked, 3, 'only the one whose file changed is looked at again');
    assert.equal(defense.ledger().filter((e) => e.name === 'MyMacros.exe').length, 1, 'one line for it');
    assert.deepEqual([doubts, box.threats.length], [[['MyMacros.exe']], 0], 'it was there before Sentinel looked: told once, as a doubt about an old entry');
  } finally {
    process.env.APPDATA = appdata; process.env.ProgramData = programs;
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: the ledger never holds the same line twice, and duplicates already saved are cleaned on load', async () => {
  const box = sandbox();
  try {
    defense._test.configure({
      dataDir: path.join(box.dir, 'data'), quarantineDir: path.join(box.dir, 'data', 'quarantine'), downloads: path.join(box.dir, 'dl'),
      enabled: () => true, api: async () => ({ known: false }), onThreat: () => {}, systemScan: async () => 'unavailable'
    });
    defense._test.setSigner(async () => null);
    const exe = box.file('MyMacros.exe', fakeStealerExe());
    await defense.inspect(exe, 'startup entry HKCU Run\\MyMacros');
    const first = defense.ledger().find((e) => e.name === 'MyMacros.exe');
    await defense.inspect(exe, 'startup entry HKCU Run\\MyMacros');
    const lines = defense.ledger().filter((e) => e.name === 'MyMacros.exe');
    assert.equal(lines.length, 1, 'looked at twice, written once');
    assert.equal(lines[0].id, first.id, 'with the same id, so a notification already shown still works');
    defense._test.loadLedger();   // what was still to be written is there
    // A ledger saved by an older version, with the same line three times, newest first.
    const line = { kind: 'suspect', path: exe, name: 'MyMacros.exe', how: 'startup entry HKCU Run\\MyMacros', sha256: 'ab' };
    const saved = [{ id: 'new', at: 3, ...line }, { id: 'old', at: 2, ...line }, { id: 'older', at: 1, ...line, path: exe.toUpperCase() },
      { id: 'did1', at: 2, ...line, kind: 'threat' }, { id: 'did2', at: 1, ...line, kind: 'threat' }];
    fs.writeFileSync(path.join(box.dir, 'data', 'defense.json'), JSON.stringify(saved));
    defense._test.loadLedger();
    assert.deepEqual(defense.ledger().map((e) => e.id), ['new', 'did1', 'did2'], 'the newest kept; what was done stays history');
    assert.equal(JSON.parse(fs.readFileSync(path.join(box.dir, 'data', 'defense.json'), 'utf8')).length, 3, 'and saved cleaned');
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

// Written to disk only on the test machine.
test('defense: a shortcut to a program on another computer is told and left where it is', { skip: !process.env.CI }, async () => {
  const box = sandbox();
  try {
    defense._test.setSigner(async () => null);
    const link = box.file('Planner.url', ['[InternetShortcut]', `URL=${['file:', '', 'files.example.com', 'apps', 'planner.exe'].join('/')}`, ''].join('\r\n'));
    const item = await defense.inspect(link, 'arrived');
    assert.equal(item.badge, 'orange');
    assert.ok(fs.existsSync(link), 'not moved');
    assert.equal(box.threats.length, 1);
    assert.equal(box.threats[0].suspect, true);
    const web = box.file('News.url', '[InternetShortcut]\r\nURL=https://example.com/\r\n');
    assert.equal((await defense.inspect(web, 'arrived')).badge, null);
    assert.equal(box.threats.length, 1, 'an ordinary one is silent');
    // An office's own: a line in the log, no mark, and no notification from either guard.
    const office = box.file('Office.url', ['[InternetShortcut]', `URL=${['file:', '', 'fileserver', 'apps', 'planner.exe'].join('/')}`, ''].join('\r\n'));
    assert.equal((await defense.inspect(office, 'arrived')).badge, null);
    assert.equal(box.threats.length, 1);
    assert.deepEqual(defense.ledger().filter((e) => e.name === 'Office.url').map((e) => [e.kind, e.label]), [['noted', 'Shortcut into your own network']]);
    const downloads = require('../desktop/src/downloads.js');
    const told = []; const lines = [];
    downloads._test.configure({ api: async () => ({ known: false }), embedded: true, systemScan: async () => 'clear', onThreat: (x) => told.push(x), log: (x) => lines.push(x) });
    await downloads._test.scan(office, fs.statSync(office));
    assert.deepEqual(told, []);
    assert.ok(lines.some((l) => /Office\.url.*No threats found.*in your own network/.test(l) && !/fileserver/.test(l)), lines.join('\n'));
  } finally {
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: a file that appears in the Startup folder is a startup entry, never quarantined on its own', async () => {
  const box = sandbox();
  const { APPDATA: appdata, ProgramData: programs } = process.env;
  try {
    process.env.APPDATA = path.join(box.dir, 'Roaming'); process.env.ProgramData = path.join(box.dir, 'ProgramData');
    const startup = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    fs.mkdirSync(startup, { recursive: true });
    const lnk = path.join(startup, 'Helper.exe');
    fs.writeFileSync(lnk, fakeStealerExe());
    defense._test.setSigner(async () => null);
    const item = await defense.inspect(lnk, 'arrived');
    assert.ok(item.badge, 'flagged');
    assert.ok(fs.existsSync(lnk), 'still in the Startup folder');
    assert.equal(defense.ledger().find((e) => e.name === 'Helper.exe').kind, 'suspect');
  } finally {
    process.env.APPDATA = appdata; process.env.ProgramData = programs;
    defense._test.setSigner(null);
    fs.rmSync(box.dir, { recursive: true, force: true });
  }
});

test('defense: Run keys, Startup shortcuts and scheduled tasks are changed only at the person\'s request', () => {
  const src = read('desktop/src/defense.js');
  const respond = src.slice(src.indexOf('async function respond('), src.indexOf('const psq ='));
  assert.match(respond, /const chosen = item\.chosen === true;/);
  assert.match(respond, /if \(chosen\) \{\s*actions\.push\(\.\.\.await removeRunKeys/, 'Run keys');
  assert.match(respond, /if \(\$chosen -and \$dir/, 'Startup shortcuts');
  assert.match(respond, /@\(if \(\$chosen\) \{ Get-ScheduledTask \}\)/, 'scheduled tasks');
  // `chosen` is set only where the person asked: act() and the removal it calls.
  const sets = src.split('\n').filter((l) => /chosen: true/.test(l));
  assert.equal(sets.length, 2, sets.join('\n'));
  assert.ok(sets.every((l) => /const item = \{ path: entry\.path|respond\(\{ path: target/.test(l)), sets.join('\n'));
  const removers = src.split('\n').filter((l) => /removePersistence\(/.test(l) && !/async function/.test(l));
  const acts = src.slice(src.indexOf('async function actOn('), src.indexOf('function stopProgram('));
  assert.equal(removers.length, 2, removers.join('\n'));
  assert.ok(removers.every((l) => acts.includes(l) && l.includes('await removePersistence(entry.path)')), 'only act() removes what starts a file');
  // Nothing else in the desktop app writes to the Run keys or scheduled tasks.
  for (const f of fs.readdirSync(path.join(ROOT, 'desktop', 'src')).filter((n) => n.endsWith('.js') && n !== 'defense.js')) {
    const s = read(`desktop/src/${f}`);
    assert.doesNotMatch(s, /CurrentVersion\\\\Run[^"']*['"][^\n]*\b(add|delete)\b|Unregister-ScheduledTask|Disable-ScheduledTask|StartupApproved/, f);
  }
});

test('a dangerous page in a private window is warned about without naming it anywhere that is kept', () => {
  const m = read('desktop/src/main.js');
  assert.match(m, /item\.private \? 'The page in your private window' : item\.host/, 'the Windows notification (which the notification centre keeps) names no site');
  assert.match(m, /if \(!item\.private\) push\('sentinel:page-threat'/, 'and the app\'s own lists are not told');
});

test('overlapping restarts cannot leave a second reader running, and a refusal stops the reader', () => {
  const w = read('desktop/src/watch.js');
  assert.match(w, /const mine = \+\+generation;[\s\S]*if \(mine !== generation\) return;\n  start\(\);/);
  assert.match(w, /if \(err\.status === 401\) stop\('Sign in to start live scanning'\)/);
  // The week's time used up is no refusal: known dangers are still warned about (weekly.test.js).
  assert.doesNotMatch(w, /live_hours_exhausted'\) stop/);
  // The test hook that reads a named browser instead of the window in front is for development runs only.
  assert.match(read('desktop/src/main.js'), /testProcess: app\.isPackaged \? null : process\.env\.SENTINEL_TEST_PROCESS/);
});

test('an inbox row is split into sender, subject and preview; its state words are dropped', () => {
  const m = watch._test.mailFromRow('unread, PayPal Service, Your account has been limited, 3:45 PM, Verify within 24 hours');
  assert.equal(m.fromName, 'PayPal Service');
  assert.equal(m.from, undefined, 'a displayed name is never sent as the address');
  assert.equal(m.subject, 'Your account has been limited');
  assert.match(m.body, /Verify within 24 hours/);
});

test('an inbox row without a label, its words run together, still gives a subject and all of its text', () => {
  const split = (t) => { const { fromName, subject, body } = watch._test.mailFromRow(t); return [fromName, subject, body]; };
  const words = 'your parcel waits at the depot and will be sent back, unless you answer. '.repeat(4).trim();
  assert.deepEqual(split(`Parcel Desk One parcel for you - ${words} 9:14`), ['Parcel Desk One parcel for you', 'Parcel Desk One parcel for you', `Parcel Desk One parcel for you - ${words} 9:14`], 'a comma in the text splits nothing, and nothing is cut at 120');
  assert.deepEqual(split('Library Your hold is ready 9:14 AM The book you asked for'), ['Library Your hold is ready', 'Library Your hold is ready', 'Library Your hold is ready 9:14 AM The book you asked for'], 'parted by its time');
  assert.deepEqual(split('unread, Shop Weekly deals - New arrivals, now 9:01'), ['Shop Weekly deals', 'Shop Weekly deals', 'Shop Weekly deals - New arrivals, now 9:01']);
  assert.deepEqual(split('unread, Library, Your hold is ready, Sep 24, The book you asked for'), ['Library', 'Your hold is ready', 'Sep 24 The book you asked for'], 'a labelled row as before');
});

test('the reader follows the tab in front and moves marks with the page between reads', () => {
  const s = watch._test.SCRIPT;
  assert.ok(s.includes('$docs = $root.FindAll('), 'every document is considered, not just the first');
  assert.ok(s.includes('if ($d.GetCachedPropertyValue($A::IsOffscreenProperty)) { continue }'), 'background tabs are skipped');
  assert.ok(s.includes("Write-Output ('{\"shift\":{\"dx\":'"), 'page movement is reported between full reads');
  assert.ok(s.includes('$wait = if ([Environment]::TickCount -lt $stillAt) { 8 } elseif ($sinceMove -lt 1500) { 15 } elseif ($sinceMove -lt 10000) { 40 } elseif ($quiet) { 250 } else { 90 }'), 'every 8 ms while it moves, then less and less often while the page is being read');
  assert.ok(s.includes('$stillAt = [Environment]::TickCount + 350'), 'the full read waits until the page has been still for 350 ms');
  assert.ok(s.includes('if ($h -ne $appCheckFor -or ($isApp -and ([Environment]::TickCount - $appCheckAt) -gt 5000))'), 'a browser window taken for an app (no address bar found yet) is looked at again, not left unwatched');
});

test('the updater installs the file it downloaded, into its own folder, and notices an update that did not take', () => {
  const src = read('desktop/src/updater.js');
  assert.match(src, /autoInstallOnAppQuit = false/);
  assert.match(src, /const file = info\.downloadedFile;/);
  assert.match(src, /args\.push\(`\/D=\$\{path\.dirname\(process\.execPath\)\}`\)/);
  // Checked once when it arrives; quitting or shutting down then only starts it (a 125 MB hash inside before-quit
  // could hold up a shutdown), and a sign-out or shutdown leaves it for the next start.
  const ready = src.slice(src.indexOf("autoUpdater.on('update-downloaded'"), src.indexOf("autoUpdater.on('error'"));
  assert.match(ready, /const checked = await sha512\(file\)[\s\S]*if \(checked !== expected\)[\s\S]*clearCache\('checksum mismatch'\)/);
  const inst = src.slice(src.indexOf('async function install('));
  assert.doesNotMatch(inst, /sha512\(/, 'no hashing at install or quit time');
  assert.match(inst, /if \(now\.size !== size \|\| now\.mtimeMs !== mtimeMs\)/, 'a file changed after its check is not run');
  assert.match(src, /app\.on\('session-end', \(\) => \{ sessionEnding = true; \}\);/);
  assert.match(src, /if \(!downloaded \|\| installing \|\| sessionEnding\) return;/);
  assert.match(src, /did not take/);
  assert.match(read('desktop/build/installer.nsh'), /!macro customRemoveFiles/, 'uninstall removes only Sentinel\'s own files');
  assert.doesNotMatch(read('desktop/build/installer.nsh'), /RMDir \/r "\$INSTDIR"(\s|$)/, 'never the whole install folder');
});

// Run 50686032593: one Sentinel process was left, electron-builder's own check did not count it, and the installer went on
// over locked files. Proved end to end by scripts/update-e2e.ps1 -Broken.
test('the installer waits until Sentinel.exe is free, and changes nothing when it never is', () => {
  const nsh = read('desktop/build/installer.nsh');
  const check = nsh.slice(nsh.indexOf('!macro customCheckAppRunning'), nsh.indexOf('!macro customUnInstall'));
  assert.match(check, /!insertmacro sentinelInUse \$R0[\s\S]*\$\{loop\}[\s\S]*SetErrorLevel 2\s+Quit/);
  assert.doesNotMatch(nsh.replace(/^;.*$/gm, ''), /\)\.Count/, 'empty for exactly one process in Windows PowerShell');
});

test('uninstalling leaves no startup entry, no downloaded updates and no uninstaller; an installed update clears its download', () => {
  const nsh = read('desktop/build/installer.nsh');
  const un = nsh.slice(nsh.indexOf('!macro customUnInstall'));
  assert.match(un, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "com\.usesentinel\.desktop"[\s\S]*\$\{endIf\}/);
  assert.match(un, /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run" "com\.usesentinel\.desktop"/);
  assert.match(un, /RMDir \/r "\$LOCALAPPDATA\\sentinel-desktop-updater"/, 'the cache folder updater.js names');
  assert.match(read('desktop/src/updater.js'), /'sentinel-desktop-updater'/);
  assert.match(un, /RMDir \/r "\$LOCALAPPDATA\\sentinel-old-updates"/, 'and the one its old folders are deleted from');
  assert.match(nsh, /Delete "\$INSTDIR\\Uninstall Sentinel\.exe"/);
  // Installed: the downloaded installer goes (tried again half a minute later while the finishing installer holds it),
  // and installer.exe, the base of the next differential download, stays.
  const up = read('desktop/src/updater.js');
  assert.match(up, /if \(attempt\) log\(`updated to \$\{current\}`\);\s*\/\/[^\n]*\n\s*tidy\(/);
  assert.match(up, /const dir = path\.join\(cacheDir\(\), 'pending'\);/);
  assert.match(up, /if \(again\) setTimeout\(\(\) => tidy\(reason, false\), 30 \* 1000\)\.unref\(\);/);
  assert.match(read('desktop/src/main.js'), /store\.getSecret\('token'\) \? '\/app\/scan' : '\/guest'/, 'signed out, Open in Sentinel goes to the guest scan');
  assert.match(read('web/assets/js/guest.js'), /get\('url'\)[\s\S]*requestSubmit\(\)/);
});

test('1.21.5: clearing the downloaded updates survives an installer still holding its file (EPERM), and tries again half a minute later', (t) => {
  const Module = require('module');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-clear-'));
  const cache = path.join(dir, 'sentinel-desktop-updater');
  fs.mkdirSync(path.join(cache, 'pending'), { recursive: true });
  fs.writeFileSync(path.join(cache, 'pending', 'Sentinel-Setup-9.9.9.exe'), 'x');
  const load = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? { app: { getPath: () => dir, getVersion: () => '1.0.0', isPackaged: false } } : load.call(this, req, ...rest); };
  const rename = fs.renameSync;
  const env = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lines = [];
  let calls = 0;
  try {
    delete require.cache[require.resolve('../desktop/src/updater')];
    const updater = require('../desktop/src/updater');
    updater.init({ log: (l) => lines.push(l) });   // wires the log only: the app is not packaged-and-updating in a test
    fs.renameSync = (...a) => { if (++calls === 1) { const e = new Error("EPERM, Permission denied: 'x'"); e.code = 'EPERM'; throw e; } return rename(...a); };
    updater._test.clearCache('a previous install did not take');
    assert.ok(fs.existsSync(cache), 'the first try failed, so the folder is still there');
    assert.match(lines.join('\n'), /could not clear the downloaded updates yet: EPERM/);
    t.mock.timers.tick(30 * 1000);
    assert.equal(calls, 2, 'tried again once');
    assert.ok(!fs.existsSync(cache), 'and the second try cleared it');
    assert.match(lines.join('\n'), /cleared the downloaded updates \(a previous install did not take\)/);
  } finally {
    fs.renameSync = rename;
    Module._load = load;
    if (env === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = env;
    delete require.cache[require.resolve('../desktop/src/updater')];
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a window whose page process ends comes back; a run that did not quit is logged; the tray\'s changes reach the app', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /contents\.on\('render-process-gone'[\s\S]*if \(w === win\) \{ contents\.reload\(\); return; \}[\s\S]*if \(overlay\.revive\(\)\) watch\.keepAbove\(overlay\.handle\(\)\)/);
  assert.match(main, /the last run did not quit normally/);
  assert.match(main, /app\.on\('before-quit'[^\n]*unlinkSync\(runningFile\(\)\)/);
  assert.equal((main.match(/push\('sentinel:settings'/g) || []).length, 5, 'Start with my computer, Auto scanning, what new downloads get, a program the ransomware guard paused, and settings that could be read late');
  assert.match(read('desktop/src/preload.js'), /onSettings: \(callback\) => on\('sentinel:settings', callback\)/);
  assert.match(require('./fixtures').appScript(), /'onDownloadThreat', 'onSettings'\]/);
  const host = read('desktop/src/server-host.js');
  assert.match(host, /Another program is in the way of Sentinel's scanner\. Restart the computer/);
  assert.match(host, /console\.error\(`no free port/, 'the numbers are in the log only');
  assert.doesNotMatch(host, /No free port/);
});

test('the reader starts from a file: its command line stays far under the Windows limit, and a changed file is refused', () => {
  const { readerLaunch, SCRIPT } = watch._test;
  const body = SCRIPT.replace('__TEST_PROCESS__', () => '').replace('__HELPER_DLL__', () => "C:\\Users\\o'brien\\AppData\\Roaming\\Sentinel\\helper.dll");
  const { file, args } = readerLaunch(body, "C:\\Users\\o'brien\\AppData\\Roaming\\Sentinel");
  // A 1.6.5 build (caught before release) passed the whole script as -EncodedCommand: 35,716 characters, and spawn failed with ENAMETOOLONG.
  assert.ok(args.join(' ').length < 4000, `command line is ${args.join(' ').length} characters`);
  const loader = Buffer.from(args[args.length - 1], 'base64').toString('utf16le');
  const hash = require('crypto').createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex').toUpperCase();
  assert.ok(loader.includes(`-ne '${hash}'`), 'the loader checks the file against its own hash');
  assert.ok(loader.includes("o''brien"), 'quotes in the path are escaped');
  assert.ok(file.endsWith('.ps1'));
});

test('the reader reads commands without blocking its own loop', () => {
  const { SCRIPT } = watch._test;
  // [Console]::In is synchronized in Windows PowerShell: its ReadLineAsync blocks, and the reader froze until a command came.
  assert.doesNotMatch(SCRIPT, /\[Console\]::In\b/);
  assert.match(SCRIPT, /New-Object System\.IO\.StreamReader\(\[Console\]::OpenStandardInput\(\)\)/);
});

test('the overlay sits just above the browser, never above everything: menus and other windows cover it', () => {
  const o = read('desktop/src/overlay.js');
  assert.doesNotMatch(o, /setAlwaysOnTop\(true/);
  assert.match(o, /alwaysOnTop: false/);
  assert.match(read('desktop/src/main.js'), /if \(rect\) watch\.keepAbove\(overlay\.handle\(\)\)/);
  const { SCRIPT } = watch._test;
  assert.ok(SCRIPT.includes('public static bool Above(IntPtr overlay, IntPtr browser)'));
  assert.ok(SCRIPT.includes('[void][SW]::Above($overlayH, $h)'), 'kept above the browser on every look');
  assert.ok(SCRIPT.includes('if (woken && SW.Lifts) SW.Again();'), 'and at every picture while the mouse is at work: a press lifts the browser over it');
  assert.ok(SCRIPT.includes('$h = [SW]::Owner([SW]::GetForegroundWindow())'), 'a browser menu in front still means the browser');
});

test('results covered by something the page drew over them (Google\'s apps grid, a sticky bar) get no mark', () => {
  const { SCRIPT } = watch._test;
  assert.ok(SCRIPT.includes('(Covered $l $b)'));
  assert.ok(SCRIPT.includes('$hit.Current.ProcessId -ne $fp'), 'the overlay itself never counts as covering');
  assert.ok(SCRIPT.includes('$recheckAt = $tick + 450'), 'looked at again when focus moves and once its panel has opened');
  assert.ok(SCRIPT.includes('if ([Math]::Abs($lb.Y - $b.Y) -gt 3'), 'a page still moving is never judged');
  assert.ok(SCRIPT.includes('if ($px -lt $hr.Left - 2 -or $px -gt $hr.Right + 2'), 'an answer that is not at the point is not believed');
  assert.ok(SCRIPT.includes("if ($hit.Current.ClassName -cmatch '^(Label|[A-Z][A-Za-z]*Views?|MenuSeparator|Chrome_WidgetWin_\\d+)$') { return $false }"),'the browser\'s own menus and link preview are left to the window order');
});

test('marks ease along with the page every frame instead of jumping at each report', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  assert.match(html, /raf = requestAnimationFrame\(frame\)/);
  const handler = /api\.on\('overlay:shift', function \(p\) \{([\s\S]*?)\n\s*\}\);/.exec(html)[1];
  assert.match(handler, /follow\(p\)/);
  assert.doesNotMatch(handler, /setShift\(p\.dx/, 'never a jump straight to a report, not even with Windows animations off');
  assert.ok(watch._test.SCRIPT.includes(`',"t":' + [SW]::Now()`), 'each report says when it was measured');
});

test('download analysis runs on a worker thread and reports what an in-place scan would', async () => {
  const { Worker } = require('worker_threads');
  const { scanFile } = require('../desktop/shared/filescan');
  const file = path.join(os.tmpdir(), `sentinel-worker-check-${process.pid}.txt`);
  fs.writeFileSync(file, 'Grocery list: eggs, milk, bread.\n');
  try {
    const got = await new Promise((resolve, reject) => {
      const w = new Worker(path.join(__dirname, '..', 'desktop', 'src', 'filescan-worker.js'), { workerData: { file, name: 'list.txt', known: null } });
      w.once('message', (m) => { w.terminate(); resolve(m); });
      w.once('error', reject);
    });
    assert.equal(got.error, undefined, got.error);
    const direct = scanFile(fs.readFileSync(file), 'list.txt', { lookupHash: () => undefined });
    assert.equal(got.report.sha256, direct.sha256);
    assert.deepEqual(got.report.checks.map((c) => [c.id, c.status]), direct.checks.map((c) => [c.id, c.status]));
  } finally { fs.rmSync(file, { force: true }); }
  const d = read('desktop/src/downloads.js');
  assert.match(d, /queue = queue\.then\(\(\) => check\(full, stat\)\)/, 'one download at a time');
  assert.doesNotMatch(d, /buf = fs\.readFileSync\(full\)/, 'the main thread never reads a whole download');
});

test('a file gets no clean verdict it did not earn', async () => {
  const downloads = require('../desktop/src/downloads.js');
  const shape = (v) => [v.badge, v.label, v.looked];

  // Never looked: no report, whatever the reason, and a hash that is not on the list changes nothing.
  assert.deepEqual(shape(downloads.summarize(null, null)), [null, 'Not checked', 'none']);
  assert.match(downloads.summarize(null, null, { failure: { timedOut: true } }).reason, /too long/);
  assert.match(downloads.summarize(null, null, { failure: new Error('EBUSY') }).reason, /could not open/);
  const missing = await downloads.analyze(path.join(os.tmpdir(), 'sentinel-no-such-file'), 'x.exe', null).catch((e) => e);
  assert.ok(missing instanceof Error, 'a worker that cannot read the file is a failure, not an empty report');

  const scanned = { checks: [{ status: 'pass', points: 0, threat: 'virus', detail: 'x' }], evidence: {}, size: 40 };
  assert.deepEqual(shape(downloads.summarize(scanned, null)), [null, 'No threats found', 'all']);
  assert.deepEqual(shape(downloads.summarize({ ...scanned, part: true }, null)), [null, 'Partly checked', 'part']);
  assert.match(downloads.summarize({ ...scanned, part: true }, null).reason, /not the middle/);
  assert.deepEqual(shape(downloads.summarize(scanned, null, { offline: true })), [null, 'Partly checked', 'part'], 'the list was not asked');
  assert.deepEqual(shape(downloads.summarize({ ...scanned, size: 0 }, null)), [null, 'Empty file', 'all']);
  assert.match(read('desktop/src/main.js'), /function fileChecked\(item\) \{\n  if \(!item\.badge && item\.looked !== 'all'\) return;/, '"Files checked" counts only those that were');
  const sealed = { ...scanned, type: 'rar' };
  assert.deepEqual(shape(downloads.summarize(sealed, null)), [null, 'Partly checked', 'part'], 'read to the end, but not opened');
  assert.match(downloads.summarize(sealed, null).reason, /could not see what is inside/);
  const unlisted = { ...scanned, type: 'zip', part: true, checks: [{ id: 'F11', status: 'skip', points: 0, threat: 'virus', detail: 'x' }] };
  assert.match(downloads.summarize(unlisted, null, { offline: true }).reason, /not the middle.*list of known threats.*what is inside/);
  // A list hit stands however little was read.
  assert.deepEqual(shape(downloads.summarize(null, { threat: 'virus', name: 'Bad' })), ['red', 'Virus detected', 'none']);
});

test('with no antivirus running, a clean file still says so, and says plainly that Windows\' own check did not run', () => {
  const downloads = require('../desktop/src/downloads.js');
  const { offlineResult } = require('../desktop/src/scanmenu.js');
  const scanned = { checks: [{ status: 'warn', points: 5, threat: 'virus', detail: 'A minor sign' }], evidence: {}, size: 40 };
  const off = downloads.summarize(scanned, null, { system: 'off' });
  assert.deepEqual([off.badge, off.label, off.looked], [null, 'No threats found', 'all'], 'the same verdict and colour as before');
  assert.equal(off.reason, 'Windows\' own virus check was not available, so only Sentinel\'s checks ran.');
  const shown = offlineResult('D:\\notes.txt', 40, off, scanned);
  assert.deepEqual([shown.badge, shown.why], ['green', off.reason], 'the right-click answer says it');
  assert.match(read('desktop/src/pages/filescan-page.js'), /if \(badge === 'green'\) \{\n\s+lead\.textContent = \['Sentinel found nothing harmful in this file\.', why\]/);
  assert.match(read('desktop/src/pages/filescan-page.js'), /else if \(why && badge !== 'green'\) where\.textContent/, 'the line under a clean answer keeps its wording');
  // Windows answered, or the file was never Windows' to check: nothing extra.
  for (const system of ['clear', 'skipped']) {
    const s = downloads.summarize(scanned, null, { system });
    assert.equal(s.windowsOff, undefined, system);
    assert.equal(offlineResult('D:\\notes.txt', 40, s, scanned).why, '', system);
  }
  // Partly checked for another reason: both are said.
  assert.match(downloads.summarize(scanned, null, { system: 'off', offline: true }).reason, /list of known threats\. Windows' own virus check was not available/);
  // The helper's 'off' reaches the result; it is no longer turned into 'skipped'.
  assert.doesNotMatch(read('desktop/src/windows-scan.js'), /status === 'off' \? 'skipped'/);
});

test('Windows\' own check gets longer for a big file or a cold start, and keeps its turn while Sentinel\'s checks run', () => {
  const { deadline } = require('../desktop/src/windows-scan.js');
  assert.equal(deadline(1, false), 7400, 'a small file, helper running: as before');
  assert.ok(deadline(24 * 1024 * 1024, false) >= 16000, 'a 24 MB file (run 50174717099 ran out of 7 s)');
  assert.ok(deadline(1, true) > deadline(1, false), 'starting PowerShell and the helper counts too');
  assert.ok(deadline(25 * 1024 * 1024, true) <= 30000, 'never an endless wait');
  const d = read('desktop/src/downloads.js');
  assert.match(d, /options\.systemScan\(file, sha256, stat\.size, Promise\.all\(\[own, outerLook\]\)\)/);
});

test('a big archive is read at both ends, says so, and a valid signature is named but does not make it read', async (t) => {
  const downloads = require('../desktop/src/downloads.js');
  const { END_BYTES } = require('../desktop/shared/filescan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-big-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); downloads._test.configure(null); });
  const items = [];
  const threats = [];
  const options = (over = {}) => ({ api: async () => ({ known: false }), onChecked: (i) => items.push(i), onThreat: (i) => threats.push(i), log: () => {}, ...over });
  const big = (name, mb = 30, head = 'PK\x03\x04 inert test data') => {
    const file = path.join(dir, name);
    const fd = fs.openSync(file, 'w');
    fs.writeSync(fd, Buffer.from(head), 0, head.length, 0);
    fs.ftruncateSync(fd, mb * 1024 * 1024);   // sparse, so the test costs no disk
    fs.closeSync(fd);
    return file;
  };
  const scan = (file) => downloads._test.scan(file, fs.statSync(file));

  downloads._test.configure(options());
  let file = big('ZoomInstallerFull.exe');
  await scan(file);
  assert.deepEqual([items[0].badge, items[0].label, items[0].looked], [null, 'Partly checked', 'part']);
  assert.equal(items[0].read, END_BYTES * 2 / fs.statSync(file).size);
  assert.equal(threats.length, 0, 'not a warning: nothing was found');

  downloads._test.configure(options({ signedBy: async () => 'Zoom Video Communications, Inc.' }));
  await scan(big('Installer.exe', 31));
  assert.deepEqual([items[1].looked, items[1].label], ['part', 'Partly checked']);
  assert.match(items[1].reason, /^Signed by Zoom Video Communications, Inc\..*not the middle/);

  // A signature names who signed, and changes no verdict.
  downloads._test.configure(options({ signedBy: async () => 'Stolen Certificate Ltd' }));
  const guess = path.join(dir, 'Invoice.pdf.exe');
  fs.renameSync(big('guess.exe', 32), guess);
  await scan(guess);
  assert.ok(items[2].badge, 'a guess keeps its colour');
  assert.match(items[2].reason, /^Signed by Stolen Certificate Ltd.*hides a \.exe/);
  assert.equal(threats.length, 1, 'and the person is still told');
  items.splice(2, 1);

  downloads._test.configure(options({ api: async () => { throw new Error('offline'); } }));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'Plain notes.');
  await scan(path.join(dir, 'notes.txt'));
  assert.deepEqual([items[2].label, items[2].looked], ['Partly checked', 'part'], 'read in full, but the list could not be asked');
  assert.match(items[2].reason, /read all of it/);
  assert.equal(items[2].read, 1);
});

test('marks move with the wheel the moment it turns, and only while there are marks to move', () => {
  const s = watch._test.SCRIPT;
  assert.ok(s.includes('public class Wheel : System.Windows.Forms.NativeWindow'), 'raw input from a hidden window');
  assert.ok(s.includes('d[0].UsagePage = 1; d[0].Usage = 2;'), 'the mouse only, never the keyboard');
  assert.doesNotMatch(s, /SetWindowsHookEx|WH_KEYBOARD|Usage = 6/, 'no hooks and no keyboard');
  assert.ok(s.includes('if (m.Msg == 0x00FF && Enabled)'), 'nothing is sent unless enabled');
  assert.ok(s.includes('try { [Wheel]::Enabled = [bool]$anchor -or $owed; [Glide]::Enabled = [bool]$anchor -or $owed } catch { }'), 'enabled only while a results page with marks is in front');
  assert.match(s, /function Off\(\$why\) \{ \$script:anchor = \$null; try \{ \[Wheel\]::Enabled = \$false; \[Wheel\]::Area\(0, 0, 0, 0\); \[Glide\]::Enabled = \$false \}/, 'and off the moment it is not (a game in front)');
  // The page follower: only a band of the page, only while something scrolls, and nothing kept.
  assert.ok(s.includes('d[1].UsagePage = 0x0D; d[1].Usage = 0x05;'), 'a touchpad only says fingers are on it');
  assert.ok(s.includes('if (!Enabled || w < 16 || h < 120)'), 'the follower copies nothing unless a results page with marks is in front');
  assert.ok(s.includes('int rest = (woken ? 10 : Quiet ? 1000 : 120)'), 'a few times a second between scrolls (once a second on a quiet page), every picture only while something scrolls');
  // A full read waits for the browser's positions to catch up with the movement the pixels saw.
  assert.ok(s.includes('if ([Environment]::TickCount - [Glide]::LastMove -lt 700 -and ($owed -or [Glide]::Unsure -or [Math]::Abs($readP + $lastDy - [Glide]::Total) -gt 2)) {'));
  assert.ok(s.includes('p[i] = s;'), 'each row of the band is reduced to one brightness number');
  assert.match((read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js')), /api\.on\('overlay:px', function \(p\) \{\s+if \(p && clip && typeof p\.top === 'number'\) setClip\([^\n]*\s+if \(current\.length && p && typeof p\.p === 'number'\) onPixels\(p\);\s+\}\);/);
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  assert.match(html, /api\.on\('overlay:wheel', function \(p\) \{ if \(current\.length && p\) onWheel\(p\); \}\);/);
  assert.match(html, /perNotch = perNotch \* 0\.5 \+ each \* 0\.5/, 'how far a notch moves this browser is learned from its scrolls');
});

test('a movement only the pixels saw is undone: once the page is still, the marks are where its links are', () => {
  const s = watch._test.SCRIPT;
  assert.ok(s.includes('$needRead = $forceRead -or $moved -or $glideOff'), 'pixels the links never followed: read again at once');
  assert.match(s, /if \(\$rest -and \(\$glideOff -or \$moved -or \$wasOwed\)\) \{ \$script:lastDy = 0; \[Glide\]::Right\(\$readP\); Shifted 'settle' \}/);
  assert.equal((s.match(/\} else \{ SameAgain \}/g) || []).length, 2, 'results pages and inboxes both say where the links really are');
  assert.match(s, /if \(\$list\.Count -and \(\$rest -or -not \$banded\)\) \{ \$banded = \$true; try \{ \[Glide\]::Region\(\[int\]\$list\[0\]\.x/, 'an inbox is followed by its own message list');
  // The trace records where the marks came to rest: the last F line says one place twice.
  const still = overlaySandbox({ trace: true });
  still.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  still.run(900, (t) => { if (t === 16) still.send('overlay:px', { dy: -40, p: -40, t: 10 }); });
  assert.match(still.log.filter((l) => l.startsWith('F ')).pop(), / -40\.0 -40\.0$/);
  // live-e2e 43527738258, first attempt: a theme change was read as an 80 px scroll the browser never confirmed.
  const { atRest } = require('../scripts/marks-at-rest.js');
  assert.equal(atRest('M 1 marks 14 fresh ends -\nR 2 1 0.0\nF 3 40.0 80.0\nF 4 79.6 80.0\n').off, 80);
  assert.equal(atRest('M 1 marks 14 fresh ends -\nF 3 40.0 80.0\nF 4 79.6 80.0\nR 5 1 0.0\nF 6 0.0 0.0\n').off, 0);
  assert.equal(atRest('M 1 marks 3 fresh ends 01\nR 2 1 1403.0\nF 3 1402.4 1403.0\nM 4 marks 3 fresh ends 01\n').off, 0, 'new positions start from zero');
  // A new tab over the page: the hidden page's links "moved" 80 px and the marks slid with them for 400 ms. Now the
  // marks go at once, before any of that movement is said.
  assert.match(s, /if \(\(\$dx -ne \$lastDx -or \$dy -ne \$lastDy\) -and \$doc -and \(\$doc\.Current\.IsOffscreen -or \(\$r -and \[Math\]::Abs\(\$doc\.Current\.BoundingRectangle\.Y - \$r\.Y\) -gt 2\)\)\) \{\n(\s+#[^\n]*\n)+\s+\$anchor = \$null; \$owed = \$false; \$lastLinks = ''; \$forceRead = \$true\n\s+Write-Output \(@\{ links = @\(\);/);
  const { tabSwitch } = require('../scripts/marks-at-rest.js');
  assert.equal(tabSwitch('M 1 marks 3 ends 11\n# bing opens\nS 9 9 -80\nR 2 9 -80.0\nF 3 -18.4 -80.0\nM 4 marks 0 fresh ends -\n').slid, 80);
  assert.equal(tabSwitch('M 1 marks 3 ends 11\n# bing opens\nM 4 marks 0 fresh ends -\nR 5 9 -100.0\n').slid, 0);
});

test('the reader waits for the browser to confirm a scroll only as long as a browser takes (the 715d32b trace, replayed)', () => {
  const hold = Number(/\[Environment\]::TickCount - \[Glide\]::LastMove -lt (\d+) -and/.exec(watch._test.SCRIPT)[1]);
  // live-e2e on 715d32b (run 43544707405): the pixels the follower saw (P: tick, dy) and where the browser said the
  // links went (S), counted as the reader counts them, from zero at each read (M). Each time the pixels ran ahead,
  // how long after their last move the browser's positions caught up.
  let total = 0, said = 0, lastMove = 0, ahead = false;
  const lags = [];
  for (const line of read('tests/live-715d32b-frames.txt').split(/\r?\n/)) {
    const f = line.split(' ');
    if (f[0] === 'M') { total = 0; said = 0; ahead = false; continue; }
    if (f[0] === 'P') { total += Number(f[3]); lastMove = Number(f[2]); } else if (f[0] === 'S') said = Number(f[3]); else continue;
    if (Math.abs(total - said) > 20) ahead = true;
    else { if (ahead && f[0] === 'S') lags.push(Number(f[2]) - lastMove); ahead = false; }
  }
  assert.ok(lags.length >= 15, `only ${lags.length} scrolls replayed`);
  // Waiting less than the slowest of them would read the page mid-scroll and send its marks back up.
  assert.ok(Math.max(...lags) < hold, `the browser caught up ${Math.max(...lags)} ms after the pixels; the reader stops waiting at ${hold} ms`);
  // A repaint that only looked like a scroll is read again, and its marks put back, this soon: it was 1.5 s.
  assert.ok(hold <= 700, `the marks stay where a repaint sent them for ${hold} ms`);
});

test('a movement only the pixels saw is put back in view, never by stepping aside', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  // A real scroll of 300 px, which the pixels follow and the browser confirms. Then a theme change repaints the rows:
  // the pixels say 80 px more, the links never moved, and the reader says so (settle) once it has read them again.
  let aside = false;
  const ys = o.run(2000, (t) => {
    if (t >= 10 && t < 26) o.send('overlay:px', { dy: -300, p: -300 });
    if (t >= 100 && t < 116) o.send('overlay:shift', { dx: 0, p: -300, t });
    if (t >= 600 && t < 616) o.send('overlay:px', { dy: -80, p: -380 });
    if (t >= 1400 && t < 1416) o.send('overlay:shift', { dx: 0, p: -300, t, settle: true });
    if (t >= 1400) aside = aside || o.stepAside();
  });
  assert.ok(Math.min(...ys) < -370, 'the marks followed the pixels first');
  assert.ok(Math.abs(ys[ys.length - 1] + 300) < 1, `left at ${ys[ys.length - 1]}, not back on the links at -300`);
  assert.equal(aside, false, 'a correction hid the marks (stepping aside is for real movement)');
  const steps = ys.slice(1).map((y, i) => Math.abs(y - ys[i]));
  assert.ok(Math.max(...steps.slice(Math.ceil(1400 / 16))) <= 25, 'eased back, not one jump');
});

test('a settle that comes while the pixels are still being followed puts the marks back all the same', () => {
  // Run 44409921454: the reader's read happened to fall 45 ms after a paint-only repaint, found every row in place and
  // said so. The overlay took the pixels as the truth for 300 ms more and kept the marks a row low for good.
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  const ys = o.run(1500, (t) => {
    if (t >= 100 && t < 116) o.send('overlay:px', { dy: -40, p: -40 });
    if (t >= 148 && t < 164) o.send('overlay:shift', { dx: 0, p: 0, t, settle: true });
  });
  assert.ok(Math.min(...ys) < -20, 'the marks followed the pixels first');
  assert.ok(Math.abs(ys[ys.length - 1]) < 1, `left at ${ys[ys.length - 1]}, not back on the rows at 0`);
});

test('pixels that move with no wheel, touchpad or button behind them do not carry the marks onto other rows', () => {
  // Run 44834424724: an inbox repainting its rows (no scroll) moved the pixels 40 px, and for 880 ms the scam masks
  // sat on the honest emails beside the scams. Such a run ("lone", watch.js Glide) only makes the marks step aside.
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  const aside = [];
  const ys = o.run(1200, (t) => {
    if (t >= 100 && t < 116) o.send('overlay:px', { dy: -40, p: -40, lone: true });
    if (t >= 980 && t < 996) o.send('overlay:shift', { dx: 0, p: 0, t, settle: true });
    if (t >= 120 && t < 900) aside.push(o.stepAside());
  });
  assert.ok(Math.max(...ys.map(Math.abs)) < 1, `the marks moved to ${Math.min(...ys)} px with pixels nothing confirmed`);
  assert.ok(aside.every(Boolean), 'they stepped aside until the reader spoke');
  const s = read('desktop/src/watch.js');
  assert.match(s, /if \(caused\) Poke\(400\); else \{ lone = true; Watch\(400\); \}/, 'a run with nothing behind it is lone');
  assert.match(s, /\[Glide\]::Real\(\$readP \+ \$dy\)/, 'the browser\'s own positions end it, when they are about that run (tests/live-glue.test.js)');
  const { repaint } = require('../scripts/marks-at-rest.js');
  assert.equal(repaint('K 911 203 x\n# inbox repaint one row up\nP 1000 50 -40\nF 4 -31.6 -40.0\nF 5 -40.0 -40.0\nS 1880 930 0 settle\n').followed, 40, 'live-e2e sees marks that rode the pixels');
});


test('the end-to-end runs ask again of a refused debugging port, and wait for the page after a reload', () => {
  assert.match(read('scripts/desktop-e2e-lib.ps1'), /-notmatch 'ECONNREFUSED'\) \{ break \}; Start-Sleep 2/);
  const qa = read('scripts/desktop-core-qa.ps1');
  assert.match(qa, /\$kept = Until 40 \{ \(Shown '\[data-dl\]'\) -eq 'true' \}/);
  assert.doesNotMatch(qa, /location\.reload\(\), 1'\); Start-Sleep 6/);
});

test('live-e2e makes a repaint that only looks like a scroll, and fails unless the reader puts the marks right in time', () => {
  const { repaint, SETTLE_MS } = require('../scripts/marks-at-rest.js');
  // The test inbox's rows draw the next message's words (the R key) under their own names, sizes and places, and the
  // run reads its trace after. A transform is not used: live-e2e run 43790829184 showed the browser moves the rows too.
  const inbox = read('scripts/e2e-inbox/mail/index.html');
  assert.match(inbox, /var m = mail\[\(i \+ by\) % mail\.length\];/);
  assert.match(inbox, /shown = 1 - shown;\s+draw\(shown\);/);
  assert.doesNotMatch(inbox, /transform:/);
  const run = read('scripts/live-e2e.ps1');
  assert.match(run, /function Repaint\(\$label, \$key = 0x52, \$need = ''\)[\s\S]*?\[K\]::Tap\(\$key\)[^\n]*\n[^\n]*marks-at-rest\.js'\) "\$Out\\frames\.txt" --repaint "the inbox repainted \$label" \$need/);
  // The P key paints the next words over the list (aria-hidden) while every message keeps its own: only a settle can
  // put that right, and the run requires one (run 44401842122: the R key's repaint never reached the settle path).
  assert.match(inbox, /<div id="paint" aria-hidden="true" hidden>/);
  assert.match(inbox, /if \(ev\.key === 'p' \|\| ev\.key === 'P'\) \{ paint\.hidden = !paint\.hidden; return; \}/);
  assert.match(run, /Repaint 'painted over' 0x50 'settle'\r?\nRepaint 'paint gone' 0x50 'settle'/);
  assert.match(read('desktop/src/overlay.js'), /`S \$\{Date\.now\(\)\} \$\{t\} \$\{dy\}\$\{settle \? ' settle' : ''\}`/);
  const head = 'M 1 marks 4 fresh ends -\nR 2 9 0.0\nF 3 0.0 0.0\n# inbox repaint one row up\n';
  // Put right: the pixels saw 41 px, the reader said 0 in 760 ms, the marks eased back onto the rows.
  const ok = repaint(`${head}P 1000 50 -41\nF 4 -41.0 0.0\nS 1760 810 0 settle\nR 5 810 0.0\nF 6 -12.0 0.0\nF 7 0.0 0.0\n`);
  assert.deepEqual([ok.px, ok.ms, ok.moved, ok.off], [-41, 760, false, 0]);
  assert.ok(ok.ms <= SETTLE_MS);
  // Left where the pixels sent them: no settle at all, or one too late, or the marks still a row off.
  assert.equal(repaint(`${head}P 1000 50 -41\nF 4 -41.0 0.0\n`).ms, null);
  assert.ok(repaint(`${head}P 1000 50 -41\nS 2600 1650 0 settle\n`).ms > SETTLE_MS);
  assert.equal(repaint(`${head}P 1000 50 -41\nS 1760 810 0 settle\nF 6 -41.0 0.0\n`).off, 41);
  // Taken for a real scroll (the browser said the rows moved), or never seen by the pixels: nothing proven.
  assert.equal(repaint(`${head}P 1000 50 -41\nS 1200 250 -41\nS 1760 810 0 settle\n`).moved, true);
  assert.equal(repaint(`${head}S 1760 810 0 settle\n`).px, 0);
  // Put right by a fresh read, as live-e2e run 44184416538 did it (its trace, cut short): 847 ms after the overlay's
  // first frame following the pixels, the flagged mark back on its row at 203.
  const traced = 'K 911 203 x\n# inbox repaint one row up\nP 1794952761918 698593 -40\nF 171964.6 0.0 -40.0\nF 172011.5 -40.0 -40.0\nK 911 163 x\nM 172811.9 marks 14 fresh ends -\nK 911 203 x\n';
  const fresh = repaint(traced);
  assert.deepEqual([fresh.via, fresh.ms, fresh.yBefore, fresh.yAfter], ['fresh read', 847, 203, 203]);
  // The cells drawn a row higher with a transform (run 43790829184): the fresh read followed the moved rows, to 165.
  assert.equal(repaint(traced.replace(/K 911 203 x\n$/, 'K 911 165 x\n')).yAfter, 165);
});

test('while the page really moves the marks step aside, and come back in place when it stops (never stuck hidden)', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  assert.match(html, /#marks\.is-moving \{ opacity: 0;/);
  assert.ok(html.includes('if (Math.abs(p.dx - shiftX) + Math.abs(p.p - shiftY) > MOVING_PX) setMoving(true)'));
  // No timer brings them back: that showed them on whatever rows were there by then. The reader's word does, and it
  // always comes once the page rests.
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  o.run(3000, (t) => { if (t === 0) o.send('overlay:px', { dy: 0, p: 0, lone: true }); });
  assert.equal(o.stepAside(), true);
  o.send('overlay:marks', { epoch: 2, p: -600, rest: false, marks: [{ k: 'a', x: 0, y: -600, w: 400, h: 28 }] });
  assert.equal(o.stepAside(), true, 'a read while the page still moves does not say where it is');
  o.send('overlay:shift', { dx: 0, p: -600, settle: true });
  assert.deepEqual([o.stepAside(), o.run(3016)[0]], [false, -600], 'back at once, and in place');
});

test('the reader\'s C# helper compiles (a compile error would stop live scanning entirely)', { skip: process.platform !== 'win32' }, () => {
  const src = /\$src = @"([\s\S]*?)"@/.exec(watch._test.SCRIPT)[1];
  const file = path.join(os.tmpdir(), `sentinel-helper-check-${process.pid}.cs`);
  fs.writeFileSync(file, src, 'utf8');
  try {
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Add-Type -TypeDefinition ([IO.File]::ReadAllText('${file.replace(/'/g, "''")}')) -ReferencedAssemblies System.Windows.Forms, System.Drawing; [Wheel]::Start(); [Glide]::Start(); [SW]::Above([IntPtr]::Zero, [IntPtr]::Zero)`], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /False/);
  } finally { fs.rmSync(file, { force: true }); }
});

test('how far a title reaches: the end of its own line, asked of the browser once per title and once more when the page has settled', { skip: process.platform !== 'win32' }, () => {
  const s = watch._test.SCRIPT.replace(/\r\n/g, '\n');
  const part = s.slice(s.indexOf('$textCond ='), s.indexOf('# Where the browser says the page is.'));
  const ps = `
    Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes
    $A = [System.Windows.Automation.AutomationElement]
    ${part}
    # A stand-in for a Google result: its site, its address, and its title in two pieces on the lowest line.
    $asked = 0
    $boxesOf = @((New-Object System.Windows.Rect 128, 280, 42, 16), (New-Object System.Windows.Rect 128, 300, 290, 14), (New-Object System.Windows.Rect 88, 322, 200, 26), (New-Object System.Windows.Rect 290, 323, 70.4, 25))
    $el = New-Object psobject
    $el | Add-Member ScriptMethod FindAll { $script:asked++; foreach ($r in $boxesOf) { $o = New-Object psobject -Property @{ r = $r }; $o | Add-Member ScriptMethod GetCachedPropertyValue { $this.r }; $o } }
    $b = New-Object System.Windows.Rect 88, 278, 330, 71
    $name = 'Login & Security | PayPal US PayPal https://www.paypal.com'
    $out = @()
    $pageAt = 0; $tick = 100; $reachLeft = 120
    $out += TitleReach $el $b $name; $out += TitleReach $el $b $name; $out += $asked
    $tick = 5000
    $reachLeft = 0; $out += TitleReach $el $b $name; $out += $asked; $out += [int]$staleRead
    $reachLeft = 120; $out += TitleReach $el $b $name; $out += TitleReach $el $b $name; $out += $asked
    $out += TitleReach $el (New-Object System.Windows.Rect 88, 278, 60, 18) 'Images'; $out += $asked
    $boxesOf = @(); $out += TitleReach $el (New-Object System.Windows.Rect 45, 283, 628, 27) 'No boxes'
    $out -join ','`;
  const file = path.join(os.tmpdir(), `sentinel-reach-check-${process.pid}.ps1`);
  fs.writeFileSync(file, ps, 'utf8');
  try {
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    // 273: from 88 to 360.4. Asked once, not again until the page has settled, never beyond a read's allowance.
    assert.equal(r.stdout.trim(), '273,273,1,273,1,1,273,273,2,0,2,0', r.stderr);
  } finally { fs.rmSync(file, { force: true }); }
});

test('the page area changed and the results did not move: the marks, cleared with the old area, are sent again', { skip: process.platform !== 'win32' }, () => {
  const s = watch._test.SCRIPT.replace(/\r\n/g, '\n');
  const from = s.indexOf('  $winKey = "'), part = s.slice(from, s.indexOf('  # A title that turns into a checkout', from));
  assert.ok(from > 0 && part.includes('Write-Output'));
  const ps = `
    Add-Type 'public static class Glide { public static void NewPage(bool search) { } }'
    $h = 1; $isPrivate = $false; $fname = 'chrome'; $url = 'x'; $search = 'y'; $lastWin = ''; $out = @()
    foreach ($w in 1024, 1024, 1000) {
      $r = New-Object psobject -Property @{ X = 0; Y = 87; Width = $w; Height = 633 }
      $told = @(. {
${part}
})
      $out += "$($told.Count):$lastLinks"
      $lastLinks = 'as read'
    }
    $out -join ','`;
  const file = path.join(os.tmpdir(), `sentinel-window-check-${process.pid}.ps1`);
  fs.writeFileSync(file, ps, 'utf8');
  try {
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    // A read is only sent when it differs from the last one: a changed area forgets that one, an unchanged area does not.
    assert.equal(r.stdout.trim(), '1:,0:as read,1:', r.stderr);
  } finally { fs.rmSync(file, { force: true }); }
});

test('the reader is PowerShell without a mistake in it', { skip: process.platform !== 'win32' }, () => {
  const file = path.join(os.tmpdir(), `sentinel-reader-parse-${process.pid}.txt`);
  fs.writeFileSync(file, watch._test.SCRIPT, 'utf8');
  try {
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); "$($e.Count) errors"; $e | ForEach-Object { $_.Message }`], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    assert.match(r.stdout, /^0 errors/, r.stdout + r.stderr);
  } finally { fs.rmSync(file, { force: true }); }
});

test('the page follower lines up a scrolled band of text, and ignores a page that changed without moving', { skip: process.platform !== 'win32' }, () => {
  const src = /\$src = @"([\s\S]*?)"@/.exec(watch._test.SCRIPT)[1];
  const file = path.join(os.tmpdir(), `sentinel-glide-check-${process.pid}.cs`);
  fs.writeFileSync(file, src, 'utf8');
  // A column of "text": rows of varying brightness, like lines of results. Then the same column moved up 37 rows (a
  // scroll down), moved down 12, and a different column altogether (a video changing, not a scroll).
  const ps = `
    Add-Type -TypeDefinition ([IO.File]::ReadAllText('${file.replace(/'/g, "''")}')) -ReferencedAssemblies System.Windows.Forms, System.Drawing
    $r = New-Object Random 7
    $page = [int[]](1..1400 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    $a = $page[200..999]; $up = $page[237..1036]; $down = $page[188..987]
    $other = [int[]](1..800 | ForEach-Object { $r.Next(0, 70000) })
    $s = $false
    $one = [Glide]::Shift($a, $up, 240, [ref]$s); $oneSure = $s
    $two = [Glide]::Shift($a, $down, 240, [ref]$s); $twoSure = $s
    $three = [Glide]::Shift($a, $other, 240, [ref]$s); $threeSure = $s
    $four = [Glide]::Shift($a, $a, 240, [ref]$s); $fourSure = $s
    "$one $oneSure $two $twoSure $three $threeSure $four $fourSure"`;
  try {
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 90000 });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const [one, oneSure, two, twoSure, three, threeSure, four, fourSure] = r.stdout.trim().split(/\s+/);
    assert.deepEqual([one, oneSure], ['37', 'True'], 'content moved up 37 rows');
    assert.deepEqual([two, twoSure], ['-12', 'True'], 'content moved down 12 rows');
    assert.deepEqual([three, threeSure], ['0', 'False'], 'a change that is not a scroll is not taken for one');
    assert.deepEqual([four, fourSure], ['0', 'True'], 'nothing moved');
  } finally { fs.rmSync(file, { force: true }); }
});

test('the helper that watches the front window, the clipboard and for ransomware still fits on a command line', () => {
  // Nothing in it differs between computers: powershell.exe is asked for by name, and the programs are all those there are.
  const { PROCESS_NAMES } = require('../desktop/src/remoteguard.js');
  const args = require('../desktop/src/browsers.js')._test.helperArgs(PROCESS_NAMES);
  for (const n of PROCESS_NAMES) assert.ok(Buffer.from(args[args.length - 1], 'base64').toString('utf16le').includes(`'${n}'`), n);
  const long = ['powershell.exe', ...args].join(' ').length + 1;   // and the zero at its end
  assert.ok(long <= 32767 - 300, `${long} characters of 32767: no helper starts past that`);
});

test('the running-browsers helper answers without starting a process each time, and ends when Sentinel does', { skip: process.platform !== 'win32' }, async (t) => {
  const browsers = require('../desktop/src/browsers.js');
  const child = require('child_process').spawn('powershell.exe', browsers._test.helperArgs(['notepad']), { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  // A failed check must not leave it running: the test file would never end.
  t.after(() => { try { child.kill(); } catch { /* gone */ } });
  // The running browsers, and the window in front as Windows tells it, in either order.
  let heard = '';
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in 30 s: ${heard}`)), 30000);
    const on = (d) => { heard += d; if (/running:/.test(heard) && /front:[^|\r\n]*\|\d+/.test(heard)) { clearTimeout(timer); child.stdout.off('data', on); resolve(heard); } };
    child.stdout.on('data', on);
  });
  assert.match(first, /(^|\n)running:/m);
  assert.match(first, /(^|\n)front:[a-z0-9_.-]*\|\d+/m, 'which window is in front, and whose');
  // Wallet guard asks who wrote the clipboard and how long since a key or the mouse was used.
  let said = '';
  const clip = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer to "clip" in 10 s: ${said}`)), 10000);
    child.stdout.on('data', (d) => { said += d; const m = /clip:[^\r\n]*/.exec(said); if (m) { clearTimeout(timer); resolve(m[0]); } });
    child.stdin.write('clip\n');
  });
  assert.match(clip, /^clip:[a-z0-9_.-]*\|\d+$/);
  // Told "listen", it hears clipboard changes as they happen, from a window of its own.
  const hearing = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer to "listen" in 10 s: ${said}`)), 10000);
    child.stdout.on('data', () => { const m = /clipboard:(on|off)/.exec(said); if (m) { clearTimeout(timer); resolve(m[1]); } });
    child.stdin.write('listen\n');
  });
  assert.equal(hearing, 'on');
  // Told "changes" (wallet guard off), it says only that something was copied, before anything is read.
  said = '';
  child.stdin.write('changes\n');
  for (let i = 0; i < 100 && !/clipboard:on/.test(said); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(said, /clipboard:on/);
  const changed = browsers._test.WATCH_SCRIPT.split('static void Changed() {')[1].split('static string Read()')[0];
  assert.ok(changed.indexOf('if (!words) { done = seq; Say("clipboard:" + seq + "||||" + none); return; }') > 0);
  assert.ok(changed.indexOf('if (!words)') < changed.indexOf('Read()'), 'not read first');
  assert.match(changed, /Read\(\)[\s\S]*o = GetClipboardOwner\(\);[\s\S]*GetWindowThreadProcessId\(o/, 'the program named is the one whose text was read');
  // A copy made through OLE: nobody is told, and nothing is opened, before the program that copies answers (run 53161046112).
  assert.ok(changed.indexOf('if (seq == done) return;') > 0 && changed.indexOf('if (seq == done) return;') < changed.indexOf('Copying('), 'the later steps of a copy already read open nothing');
  const answers = changed.indexOf('while (on && Copying(ref s, ref seen)) Thread.Sleep(50);');
  assert.ok(answers > 0 && answers < changed.indexOf('if (!words)') && answers < changed.indexOf('Read()'));
  // One that does not answer is not taken for done because time went by: only once its text was handed over.
  const copying = browsers._test.WATCH_SCRIPT.split('static bool Copying(')[1].split('static void Changed()')[0];
  assert.match(copying, /SendMessageTimeoutW\(o, 0, o, o, 0, 99, out r\) != IntPtr\.Zero\) return false;[\s\S]*return promised;/);
  assert.doesNotMatch(copying, /TickCount|Stopwatch|GetClipboardData\(13\)/);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.stdin.end();   // Sentinel is gone
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 10000))]);
  if (code === 'still running') child.kill();
  assert.notEqual(code, 'still running', 'it ends by itself when its input closes');
  assert.doesNotMatch(read('desktop/src/browsers.js').split('function watch(')[1], /run\('tasklist'/, 'the watcher does not start tasklist on a timer');
});

test('the reader\'s compiled helper is named after its source, so a new version never loads an old one', () => {
  const w = read('desktop/src/watch.js');
  assert.match(w, /reader-helper-\$\{crypto\.createHash\('sha256'\)\.update\(src\)/);
});

test('scrolling keeps each mark on its own element: marks are keyed by result, never by position', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  assert.match(html, /var nodes = new Map\(\)/);
  assert.match(html, /nodes\.get\(key\)/);
  const w = read('desktop/src/watch.js');
  // The key is a hash: no address reaches the overlay window.
  assert.match(w, /k: markKey\(l\.u\)/);
  assert.match(w, /const markKey = \(u\) => crypto\.createHash\('sha1'\)/);
});

test('search engines\' redirect links are unwrapped to the result they lead to (Bing wraps every result)', () => {
  const { resultLinks } = watch._test;
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const links = [
    { u: `https://www.bing.com/ck/a?!&&p=85641a7c&ptn=3&ver=2&hsh=4&fclid=1f&u=a1${b64('https://www.backmarket.com/en-us/l/airpods/1')}&ntb=1`, x: 22, y: 324, w: 636, h: 29 },
    { u: 'https://www.bing.com/aclk?ld=e8grfr3bFWCl', x: 22, y: 481, w: 465, h: 24 },                       // an ad: cannot be unwrapped
    { u: 'https://www.bing.com/fd/auth/signin/v2?action=interactive', x: 868, y: 319, w: 260, h: 38 },       // the engine's own page
    { u: `https://www.google.com/url?q=${encodeURIComponent('https://example.org/deal')}&sa=U`, x: 20, y: 600, w: 300, h: 20 },
    { u: `https://duckduckgo.com/l/?uddg=${encodeURIComponent('https://shop.example.net/x')}&rut=abc`, x: 20, y: 640, w: 300, h: 20 },
    { u: `https://r.search.yahoo.com/_ylt=A/RV=2/RE=1/RO=10/RU=${encodeURIComponent('https://news.example.com/a')}/RK=2/RS=x-`, x: 20, y: 680, w: 300, h: 20 },
    { u: `https://www.bing.com/ck/a?u=a1${b64('javascript:alert(1)')}`, x: 20, y: 720, w: 300, h: 20 }     // never anything but http(s)
  ];
  const out = resultLinks(links, 'https://www.bing.com/search?q=cheap+airpods+pro+outlet').map((l) => l.u);
  assert.deepEqual(out, ['https://www.backmarket.com/en-us/l/airpods/1', 'https://example.org/deal', 'https://shop.example.net/x', 'https://news.example.com/a']);
});

test('the reader script is valid PowerShell (a syntax slip there silently ends live scanning)', { skip: process.platform !== 'win32' }, () => {
  const { spawnSync } = require('child_process');
  const { SCRIPT } = watch._test;
  const file = path.join(os.tmpdir(), `sentinel-reader-parse-${process.pid}.ps1`);
  fs.writeFileSync(file, SCRIPT.replace('__TEST_PROCESS__', () => '').replace('__HELPER_DLL__', () => ''), 'utf8');
  try {
    // Parsed, never run.
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$t, [ref]$e); $e | ForEach-Object { $_.Message + ' @ line ' + $_.Extent.StartLineNumber }`],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '', `parse errors:\n${r.stdout}`);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('hover a link: the link under the resting pointer gets one mark, through redirect wrappers, never a link within the site', () => {
  const { hoverLink, SCRIPT } = watch._test;
  const box = { x: 100, y: 200, w: 180, h: 22 };
  const scam = 'https://paypa1-secure-login.com/account';
  const page = 'https://forum.example/thread/7';
  assert.deepEqual(hoverLink({ u: scam, ...box }, page), { u: scam, ...box });
  for (const wrapped of [
    `https://www.google.com/url?q=${encodeURIComponent(scam)}&sa=D`,
    `https://l.facebook.com/l.php?u=${encodeURIComponent(scam)}&h=AT0`,
    `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(scam)}&data=05`
  ]) assert.equal(hoverLink({ u: wrapped, ...box }, page).u, scam, wrapped.slice(0, 50));
  assert.equal(hoverLink({ u: 'https://www.forum.example/thread/8', ...box }, page), null, 'a link within the site in front');
  assert.equal(hoverLink({ u: 'javascript:void(0)', ...box }, page), null);
  // A private window keeps no address: its links are still checked.
  assert.equal(hoverLink({ u: scam, ...box }, null).u, scam);

  // The reader asks Windows what is under the pointer only once it has rested, once per place, and never on a
  // results page or an inbox (their links have marks already).
  assert.match(SCRIPT, /if \(\$url -notmatch \$search -and \$url -notmatch \$mail\) \{\s+\$cp = New-Object SW\+PT/);
  assert.match(SCRIPT, /-not \$hoverEl -and \$cur -eq \$lastCur -and \$cur -ne \$hoverTried/);
  assert.equal((SCRIPT.match(/FromPoint\(/g) || []).length, 3, 'one hit test for covered results, one for hover, one for a page that has just stopped');
  assert.match(SCRIPT, /GetPhysicalCursorPos/);

  // Its words (the link's name) go along, capped at 120, for a link that shows one site and opens another (X02);
  // the reader never reads them in a private window, and the app drops them there too.
  assert.equal(hoverLink({ u: scam, ...box, n: '  www.paypal.com \n' }, page).words, 'www.paypal.com');
  assert.equal(hoverLink({ u: scam, ...box, n: 'x'.repeat(300) }, page).words.length, 120);
  assert.equal('words' in hoverLink({ u: scam, ...box }, page), false);
  // Only words that could name a site, as the companion sends them: a headline never leaves the reader.
  assert.equal('words' in hoverLink({ u: scam, ...box, n: 'Read the whole story about this week in the city' }, page), false);
  assert.equal(hoverLink({ u: scam, ...box, n: 'Log in to your account' }, page).words, 'Log in to your account');
  const rule = "/\\w\\.\\w/.test(shown) || (shown && shown.split(' ').length <= 5) ? shown : ''";
  for (const f of ['desktop/src/watch.js', 'extension/src/content/hover.js']) assert.ok(read(f).includes(rule), `${f} uses the same words rule`);
  assert.match(SCRIPT, /if \(\$hn -and -not \$isPrivate\) \{ \$hv\.n = \$hn\.Substring\(0, \[Math\]::Min\(120, \$hn\.Length\)\) \}/);
  assert.match(read('desktop/src/watch.js'), /if \(page\.private\) delete link\.words;/);
  const hints = watch._test.hintsFor([{ u: scam, words: 'www.paypal.com' }], [scam], `hover:abc`);
  assert.deepEqual(hints, { [scam]: { title: '', query: '', text: 'www.paypal.com' } });
});

test('a page left still with nobody at the mouse or keyboard is looked at far less, and any touch ends that at once', () => {
  const { SCRIPT } = watch._test;
  // Quiet only while a page is watched: with no browser in front the reader keeps its single long wait.
  assert.match(SCRIPT, /\$quiet = \$lastWin -ne '' -and \[SW\]::IdleMs\(\) -gt 10000 -and \(\$now - \$lastMoveAt\) -gt 10000 -and \(\$now - \$changedAt\) -gt 10000/);
  assert.match(SCRIPT, /if \(\$quiet -and \$pause -ge 180 -and \$pause -lt 1000\) \{ \$pause = 1000 \}/);
  assert.match(SCRIPT, /\} while \(\$quiet -and \[SW\]::IdleMs\(\) -gt 10000 -and \[Environment\]::TickCount -lt \$until\)/);
  assert.match(SCRIPT, /if \(\$quiet -and \[SW\]::IdleMs\(\) -lt 10000\) \{ \$quiet = \$false;[^\n]*\$until = \[Math\]::Min\(\$until, \$readAt \+ 300\);[^\n]*continue \}/);
  assert.equal((SCRIPT.match(/\$changedAt = \$tick/g) || []).length, 4, 'a new page, a moved window and new links (results and inbox) each restart the quiet clock');
  // The pixel follower: once a second while quiet, woken at once by the wheel, and asleep while there is nothing to follow.
  assert.match(SCRIPT, /if \(\$quiet -and \[Environment\]::TickCount - \$anchorAt -lt 1000\) \{ continue \}/, 'the anchor is asked once a second while quiet');
  assert.ok(SCRIPT.includes('int rest = (woken ? 10 : Quiet ? 1000 : 120)'));
  // 1.21.3: the rest ends the moment anyone touches the mouse or keyboard (Windows' last-input time, every 40 ms), not up to a second later.
  assert.ok(SCRIPT.includes('if (!woken && Quiet) Rest(Math.Max(1, rest)); else if (rest > 0) wake.WaitOne(rest);'));
  assert.match(SCRIPT, /static void Rest\(int ms\) \{[\s\S]*?wake\.WaitOne\(Math\.Min\(40, left\)\)[\s\S]*?if \(SW\.IdleMs\(\) < 10000\) \{ Watch\(500\);[\s\S]*?return; \}/);
  assert.ok(SCRIPT.includes('static void Watch(int ms) { int u = Environment.TickCount + ms; if (u - Until > 0) Until = u; if (System.Threading.Thread.CurrentThread != self) wake.Set(); }'));
  assert.ok(SCRIPT.includes('wake.WaitOne(enabled ? 40 : System.Threading.Timeout.Infinite);'));
  assert.doesNotMatch(SCRIPT, /Thread\.Sleep\(40\)/);
});

test('the reader reads links only when something can have changed, and reuses the page between passes', () => {
  const { SCRIPT } = watch._test;
  assert.match(SCRIPT, /\$needRead = \$forceRead -or \$moved -or \$glideOff -or -not \$anchor -or \$lastCount -eq 0 -or \(\$tick - \$readAt\) -gt \$\(if \(\$quiet\) \{ 30000 \} else \{ 2500 \}\)/);
  assert.match(SCRIPT, /if \(\$needRead -and \$url -match \$search\)/);
  assert.match(SCRIPT, /\$reuse = \$cachedDoc -and \$h -eq \$cachedFor -and \$title -eq \$cachedTitle/);
  // A lost anchor is let go, never followed to an empty rectangle.
  assert.match(SCRIPT, /\$ar\.Width -lt 1 -or \$ar\.Height -lt 1\) \{ \$anchor = \$null; \$owed = \$true \}/);
});

test('Sentinel stays out of the way: below-normal priority, no Temp folder scanning, one startup entry owner', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /function stayInBackground\(\)/);
  assert.match(main, /PRIORITY_BELOW_NORMAL/);
  assert.match(main, /setInterval\(stayInBackground, 30000\)/);
  // Only the copy Windows has on record as installed may point the startup entry at itself.
  assert.match(main, /not the installed copy/);
  assert.match(main, /InstallLocation/);
  // Defense does not watch or sweep the Temp folder (thousands of launcher and browser files, read every 20 s).
  const defense = read('desktop/src/defense.js');
  const folders = defense.slice(defense.indexOf('function folders()'), defense.indexOf('function init('));
  assert.doesNotMatch(folders, /tmpdir|'Temp'/);
  // The reader waits quietly when nothing is followed, and looks only once a second when no browser is in front.
  const { SCRIPT } = watch._test;
  assert.match(SCRIPT, /if \(-not \$anchor\) \{\s+do \{[^}]*if \(\$pendingLine\.Wait\(\[Math\]::Max\(1, \$\(if \(\$quiet\) \{ \[Math\]::Min\(250, \$left\) \} else \{ \$left \}\)\)\)\)/);
  assert.match(SCRIPT, /Off 'not in front'; \$pause = \$\(if \(\$testName\) \{ 1000 \} else \{ 5000 \}\); continue/);
});

test('one mark per website, on its main link: sitelinks and AI-answer citations do not each get a mark', () => {
  const { resultLinks } = watch._test;
  const links = [
    { u: 'https://www.paypal.com/us/home', x: 20, y: 100, w: 420, h: 58 },            // the result: site name + title
    { u: 'https://www.paypal.com/signin', x: 40, y: 170, w: 60, h: 18 },              // sitelinks
    { u: 'https://www.paypal.com/us/webapps/mpp/account-selection', x: 40, y: 200, w: 110, h: 18 },
    { u: 'https://en.wikipedia.org/wiki/PayPal', x: 480, y: 60, w: 70, h: 20 },         // a citation chip in an AI answer
    { u: 'https://en.wikipedia.org/wiki/PayPal', x: 20, y: 700, w: 300, h: 58 },       // and the Wikipedia result itself
    { u: 'https://sites.google.com/view/one', x: 20, y: 800, w: 300, h: 40 },           // shared host: one per page
    { u: 'https://sites.google.com/view/two', x: 20, y: 860, w: 300, h: 40 }
  ];
  const out = resultLinks(links, 'https://www.google.com/search?q=paypal');
  assert.deepEqual(out.map((l) => [l.u, l.y]), [
    ['https://www.paypal.com/us/home', 100],
    ['https://en.wikipedia.org/wiki/PayPal', 700],
    ['https://sites.google.com/view/one', 800],
    ['https://sites.google.com/view/two', 860]
  ]);
});

test('an inbox message exposed twice (row and list item) gets one mark', () => {
  const { distinctRows } = watch._test;
  const rows = [{ u: 'mail:a', x: 0, y: 100, w: 900, h: 40 }, { u: 'mail:a2', x: 220, y: 104, w: 520, h: 30 }, { u: 'mail:b', x: 0, y: 140, w: 900, h: 40 }];
  assert.deepEqual(distinctRows(rows).map((r) => r.u), ['mail:a', 'mail:b']);
});

test('identical previews keep two marks without retaining message text in the overlay list', () => {
  const one = { u: 'mail:one', x: 10, y: 100, w: 600, h: 36, text: 'Example inbox preview' };
  const positions = watch._test.mailPositions([one, { ...one, y: 136 }]);
  assert.equal(new Set(positions.map((p) => p.u + p.instance)).size, 2);
  assert.ok(positions.every((p) => !('text' in p)));
  assert.match(watch._test.SCRIPT, /mailDigest\.ComputeHash\(\[Text.Encoding\]::UTF8\.GetBytes\(\$_\.t\)\)/);
});

test('Start scanning brings the person\'s browser forward first; the gold line never crosses the desktop or a game', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /async function startScanning\(\)/);
  assert.match(main, /browsers\.preferred\(store\.get\('liveBrowser', null\)\)/);
  assert.match(main, /handle\('sentinel:live-start', \(\) => \{ setAutoSession\(false\); return startScanning\(\); \}\)/);
  assert.doesNotMatch(main + read('desktop/src/overlay.js'), /readySweep/);
  const browsers = read('desktop/src/browsers.js');
  assert.match(browsers, /UrlAssociations\\\\https\\\\UserChoice/);
});

test('updates install themselves when nobody is at the computer, browser in front or not, and come back in the tray', () => {
  const main = read('desktop/src/main.js');
  const gate = main.slice(main.indexOf('async function autoInstallSoon()'), main.indexOf('/** "Scan with <browser>"'));
  assert.ok(gate.length > 200);
  // A browser left in front while someone walks away is away too: only the computer's idle time is asked.
  assert.doesNotMatch(gate, /watch\.status\(\)\.window|browsers\.running\(\)/, 'the window in front and the open browsers do not hold an update back');
  assert.match(gate, /if \(idleSeconds < 5 \* 60\) return;/);
  // Tried twice at most, and then nothing more is asked of Windows each minute.
  assert.ok(gate.indexOf("store.get('autoInstallTries'") < gate.indexOf('getSystemIdleTime'), 'the tries are counted before anything is asked');
  assert.match(gate, />= 2\) \{ stopLooking\(\); return; \}/);
  // Looked at each minute only while an update is ready; the new copy starts in the tray, never in front.
  assert.match(gate, /if \(updater\.status\(\)\.status !== 'ready'\) \{ stopLooking\(\); return; \}/);
  assert.doesNotMatch(main, /^ {2}setInterval\(\(\) => autoInstallSoon\(\), 60 \* 1000\)/m, 'no minute timer that runs for ever');
  assert.match(gate, /updater\.install\(\{ relaunch: true, hidden: true \}\)/);
  assert.match(read('desktop/src/updater.js'), /function hiddenMarker\(\)/);
  assert.match(main, /const startHidden = /);
});

test('auto scanning follows the browsers: on when one opens, off when the last one closes (only if it started it)', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /async function autoScanFollow\(running\)/);
  assert.match(main, /else if \(!running\.length && on && autoSession\)/);
  assert.match(main, /mode: \(\) => \(autoSession && Date\.now\(\) >= store\.get\('modeChosenUntil', 0\) \? 'fast' : store\.get\('liveMode', 'fast'\)\)/);
  assert.match(read('desktop/src/preload.js'), /setAutoScan:/);
});

test('the Windows icon is a real multi-size .ico', () => {
  const ico = fs.readFileSync(path.join(ROOT, 'desktop', 'build', 'icon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1, 'icon type');
  assert.ok(ico.readUInt16LE(4) >= 5, 'several sizes');
  assert.match(read('desktop/package.json'), /"icon": "build\/icon\.ico"/);
});

test('"Check links I copy" acts on a single web link only: other clipboard text and file names are left alone', () => {
  const { linkIn } = require('../desktop/src/clipwatch.js')._test;
  assert.equal(linkIn('https://bit.ly/3xYz'), 'https://bit.ly/3xYz');
  assert.equal(linkIn('paypa1-login.com/verify'), 'https://paypa1-login.com/verify');
  assert.equal(linkIn('  https://example.com/a?b=c  '), 'https://example.com/a?b=c');
  for (const t of ['hello world', 'Hi, check https://x.com', 'report.pdf', 'notes.txt', 'invoice.pdf.exe', '192.168.1.1', 'javascript:alert(1)', 'call 555 0100', '']) {
    assert.equal(linkIn(t), null, t);
  }
  const main = read('desktop/src/main.js');
  assert.match(main, /store\.get\('clipboardCheck', false\)/, 'off until the person turns it on');
  assert.doesNotMatch(read('desktop/src/clipwatch.js'), /log\(`[^`]*\$\{url\}/, 'the log never holds the copied link');
});

test('a dangerous result says what to do now, in plain steps for its kind of threat', () => {
  const ui = read('web/assets/js/ui.js');
  assert.match(ui, /function nextSteps\(head, v\)/);
  assert.match(ui, /\$\{nextSteps\(head, v\)\}/);
  for (const kind of ['phishing', 'crypto', 'delivery', 'support', 'paste_command', 'fake_update']) assert.match(ui, new RegExp(`\\b${kind}:`), kind);
});

test('two separate results from one site each keep their mark; only a result\'s own sitelinks share it', () => {
  const { resultLinks } = watch._test;
  const links = [
    { u: 'https://www.paypal.com/us/cshelp/contact-us', x: 22, y: 130, w: 420, h: 58 },
    { u: 'https://www.paypal.com/tc', x: 30, y: 200, w: 90, h: 18 },
    { u: 'https://www.paypal.com/help', x: 30, y: 240, w: 160, h: 18 },
    { u: 'https://www.paypal.com/', x: 22, y: 560, w: 640, h: 58 },
    { u: 'https://www.paypal.com/us/cshelp/article/x', x: 22, y: 720, w: 600, h: 58 }
  ];
  assert.deepEqual(resultLinks(links, 'https://duckduckgo.com/?q=paypal').map((l) => l.y), [130, 560, 720]);
});

test('a reversal at the top moves immediately in the available direction', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '01' });
  const ys = o.run(300, (t) => {
    if (t === 0) o.send('overlay:wheel', { delta: 120 });
    if (t === 64) o.send('overlay:wheel', { delta: -120 });
  });
  assert.equal(ys[3], 0);
  assert.equal(ys.at(-1), -100);
  assert.ok(ys.every((y, i) => !i || y <= ys[i - 1]));
});

test('long, fractional wheel runs retire old steps and small corrections stay visible', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 6, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '11' });
  let total = 0;
  const ys = o.run(12000, (t) => {
    if (t < 11000) {
      for (let i = 0; i < 4; i++) o.send('overlay:wheel', { delta: -1.5 });
      total -= 5;
    }
    if (t === 11968) o.send('overlay:shift', { dx: 0, p: total - 1 });
  });
  assert.ok(ys.every((y, i) => !i || y <= ys[i - 1] + 1e-8));
  assert.ok(Math.abs(ys.at(-1) - total) <= 1);
  assert.equal(o.stepAside(), false);
});

test('a wheel turned where the page cannot move (its end, an inner list) keeps the marks in place', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  // As the live-e2e inbox recorded it: twelve notches 46 ms apart, and the browser saying the list moved by 1 px.
  const wheels = Array.from({ length: 12 }, (_, i) => 10 + i * 46);
  const ys = o.run(1600, (t) => {
    for (const w of wheels) if (t >= w && t < w + 16) o.send('overlay:wheel', { delta: -120 });
    if (t >= 90 && t < 106) o.send('overlay:shift', { dx: 0, p: -1, t });
  });
  assert.ok(Math.min(...ys) >= -201, `ran ${Math.min(...ys).toFixed(0)} px ahead of a page that never moved`);
  // Having found the end, more notches that way do not move the marks at all.
  const again = o.run(2400, (t) => { if (t >= 1700 && t < 1716) o.send('overlay:wheel', { delta: -120 }); });
  assert.ok(Math.min(...again) >= -2, `moved ${Math.min(...again).toFixed(0)} px past the end`);
});

test('nobody said the page can scroll: the marks wait for it to move, and then go with it', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }] });
  // Four quick notches of a page that shows each 30 ms later, seen by the pixels a frame after that.
  let p = 0;
  const page = overlaySandbox.chromium([16, 64, 112, 160], -100, 30);
  const ys = o.run(1400, (t) => {
    if ([16, 64, 112, 160].includes(t)) o.send('overlay:wheel', { delta: -120, t });
    if (page(t - 16) !== p) { const dy = page(t - 16) - p; p += dy; o.send('overlay:px', { dy, p, t: t - 16 }); }
  });
  assert.equal(ys[3], 0, 'nothing is guessed');
  assert.ok(ys.every((y, i) => !i || y <= ys[i - 1]), 'and nothing turns back');
  assert.ok(ys.every((y, i) => i < 6 || Math.abs(y - page(i * 16 + 30)) <= 4), 'on the page all the way');
  assert.equal(ys[ys.length - 1], -400);
});

test('a page that says it has room is followed at full speed, and one at its end not at all', () => {
  const flick = (ends) => {
    const o = overlaySandbox();
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends });
    return o.run(400, (t) => { for (const w of [10, 60, 110, 160]) if (t >= w && t < w + 16) o.send('overlay:wheel', { delta: -120 }); });
  };
  const room = flick('11');
  // Chromium's own curve has such a page at -233 px then (tests/scroll-model.test.js); the old guess ran ahead of it.
  assert.ok(Math.abs(room[13] + 233) < 20, `at ${room[13].toFixed(0)} px 210 ms into a four-notch flick`);
  assert.equal(room[room.length - 1], -400);
  const end = flick('10');
  assert.ok(Math.min(...end) >= -1, 'at its end, the marks stay on their results');
  const top = flick('01');
  assert.equal(top[13], room[13], 'at the top, scrolling down is followed at full speed');
});

test('a browser slow to report during a long scroll does not throw the marks back to the top', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '01' });
  // Fourteen notches 46 ms apart and no word from the browser for almost three seconds (seen on DuckDuckGo).
  const wheels = Array.from({ length: 14 }, (_, i) => 10 + i * 46);
  const ys = o.run(1500, (t) => { for (const w of wheels) if (t >= w && t < w + 16) o.send('overlay:wheel', { delta: -120 }); });
  const lowest = Math.min(...ys);
  assert.ok(lowest < -1300, `followed only to ${lowest.toFixed(0)} px`);
  assert.ok(ys[ys.length - 1] < -1300, `went back to ${ys[ys.length - 1].toFixed(0)} px while the page stayed down`);
});

test('the page is followed by a link in its middle, never a header link that hides and comes back', () => {
  const s = watch._test.SCRIPT;
  assert.ok(s.includes('$midY = $r.Top + $r.Height / 2'));
  assert.ok(s.includes('[Math]::Abs($b.Y - $midY) -lt [Math]::Abs($fy - $midY)'), 'the anchor is the link nearest the middle');
  assert.ok(s.includes("ends = $ends"), 'each read says whether the page can still scroll');
});

test('settings are swapped in whole, never left half written', () => {
  const store = require('../desktop/src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-store-'));
  try {
    store.init(dir, { isEncryptionAvailable: () => false });
    store.set('liveScanning', true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).liveScanning, true);
    assert.ok(!fs.existsSync(path.join(dir, 'settings.json.tmp')), 'no leftover temporary file');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the mouse is only asked for while a browser page is in front, and a failing reader slows down', () => {
  const s = watch._test.SCRIPT;
  assert.ok(s.includes('bool want = Enabled || watching;\n    if (want == Registered) return;') && s.includes('watching = w > 0;'), 'registration follows the page');
  assert.ok(s.includes('d[i].Flags = 0x1; d[i].Target = IntPtr.Zero;'), 'and is removed (RIDEV_REMOVE) when off');
  assert.ok(s.includes('static System.Windows.Forms.Timer sync;'), 'the timer is held for the life of the process');
  const src = read('desktop/src/watch.js');
  assert.match(src, /Math\.min\(300000, 3000 \* 2 \*\* Math\.max\(0, quickExits - 1\)\)/);
});

test('defense never acts on a guess: unreadable files need Defender to say so, and act() re-checks the file', () => {
  const src = read('desktop/src/defense.js');
  assert.match(src, /if \(!\(await defenderCaught\(full\)\)\) return null;/);
  assert.match(src, /if \(!now \|\| \(entry\.sha256 && now !== entry\.sha256\)\) throw/);
  assert.match(src, /Export-ScheduledTask/, 'a removed task can be restored');
  assert.ok(read('desktop/src/downloads.js').includes('if (!now || now !== item.sha256) throw'));
  assert.match(read('desktop/src/main.js'), /if \(await fullscreenInFront\(process\.platform === 'win32'\)\) return;/, 'no update over a fullscreen game, nor when Windows cannot say');
  // Asked of the helper that already runs, not of a PowerShell that compiles C# each time (once a minute until 1.21.1).
  assert.doesNotMatch(read('desktop/src/main.js'), /SHQueryUserNotificationState\(out int s\)/, 'main.js starts no PowerShell to ask about full screen');
  assert.ok(require('../desktop/src/browsers.js')._test.WATCH_SCRIPT.includes("$pending.Result -eq 'busy'"), 'the helper answers "busy"');
});

test('a wheel turned over something that does not scroll: the reader\'s confirmation puts the marks back', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: [{ k: 'a', x: 0, y: 0, w: 400, h: 28 }], ends: '11' });
  const ys = o.run(1600, (t) => {
    for (const w of [10, 60, 110]) if (t >= w && t < w + 16) o.send('overlay:wheel', { delta: -120 });
    // Half a second after the last notch the reader says where the page is: it never moved.
    if (t >= 640 && t < 656) o.send('overlay:shift', { dx: 0, p: 0, t });
  });
  assert.ok(Math.min(...ys) < -200, 'the wheel was followed at once');
  assert.ok(Math.abs(ys[ys.length - 1]) < 1, `left at ${ys[ys.length - 1].toFixed(0)} px instead of on the results`);
  assert.ok(watch._test.SCRIPT.includes('if ($lw -ne $confirmedWheel -and [Environment]::TickCount - $lw -gt 500)'));
});

test('live scanning looks settled: the corner island quietens after a moment, and a result\'s mark sits by its title', () => {
  const html = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  assert.match(html, /\.corner\.is-on\.is-rested:not\(\.is-flagged\) \{ opacity: \.86;/, 'quieter');
  assert.match(html, /restTimer = setTimeout\(function \(\) \{ corner\.classList\.add\('is-rested'\); if \(!panelOpen\) fit\(\); \}, 4200\);/, 'and folded into its mask');
  // A Bing result: the site-name block, then the title, then a description that is also a link and wider.
  const out = watch._test.resultLinks([
    { u: 'https://www.bestbuy.com/site/airpods', n: 'Bestbuy https://www.bestbuy.com', x: 22, y: 343, w: 336, h: 46 },
    { u: 'https://www.bestbuy.com/site/airpods', n: 'Clearance AirPods Deals - Best Buy', x: 22, y: 390, w: 312, h: 24 },
    { u: 'https://www.bestbuy.com/site/airpods', n: 'Shop AirPods deals today, with free shipping on orders over $35 and more', x: 22, y: 420, w: 640, h: 44 }
  ], 'https://www.bing.com/search?q=airpods');
  assert.equal(out.length, 1);
  assert.equal(out[0].y, 390, 'beside the title, not the site name or the description');
});

test('a start that breaks inside a require still leaves its reason in app.log and tells the person', async () => {
  const Module = require('module');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-boot-'));
  for (const f of ['boot.js', 'logs.js']) fs.copyFileSync(path.join(__dirname, '..', 'desktop', 'src', f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'main.js'), "require('./boot').appLog('main loading'); require('./missing-on-purpose');\n");
  const shown = [];
  let exitCode = null;
  const fake = {
    app: { getPath: () => dir, whenReady: () => Promise.resolve(), exit: (code) => { exitCode = code; } },
    dialog: { showErrorBox: (title, body) => shown.push({ title, body }) }
  };
  const load = Module._load;
  const before = { u: process.listeners('uncaughtException'), r: process.listeners('unhandledRejection') };
  Module._load = function (req, ...rest) { return req === 'electron' ? fake : load.call(this, req, ...rest); };
  try {
    require(path.join(dir, 'boot.js'));
    await new Promise((r) => setImmediate(r));
  } finally {
    Module._load = load;
    for (const [ev, keep] of [['uncaughtException', before.u], ['unhandledRejection', before.r]]) {
      for (const l of process.listeners(ev)) if (!keep.includes(l)) process.removeListener(ev, l);
    }
  }
  const log = fs.readFileSync(path.join(dir, 'logs', 'app.log'), 'utf8');
  assert.match(log, /main loading/, 'main.js logs through boot.js');
  assert.match(log, /could not start: Error: Cannot find module '\.\/missing-on-purpose'/);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Sentinel could not start');
  assert.match(shown[0].body, /app\.log/);
  assert.equal(exitCode, 1);
  assert.equal(require('../desktop/package.json').main, 'src/boot.js', 'the app starts from boot.js');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the corner island, chat cards and shield window lay nothing out as they move, once, never in a loop', () => {
  const overlay = (read('desktop/src/pages/overlay.html') + read('desktop/src/pages/overlay-page.js'));
  const chat = (read('desktop/src/pages/chat.html') + read('desktop/src/pages/chat-page.js'));
  // The shield's window (and every other warning card) is drawn and moved by the shared card (pages/card.js).
  const guard = (read('desktop/src/pages/guard.html') + read('desktop/src/pages/guard-page.js')) + read('desktop/src/pages/card.js');
  // Over games and browsers: nothing in these windows animates forever.
  assert.doesNotMatch(overlay, /infinite/);
  assert.doesNotMatch(chat, /infinite/);
  assert.doesNotMatch(guard, /infinite/);
  // The island opens by its clip: one shape from three numbers, the words never scaled, never by animating width.
  assert.match(overlay, /\.isl__rim, \.isl__sheet \{[^}]*clip-path: inset\(calc\(280px - var\(--h\) \* 1px\)[^}]*transition: clip-path \.5s var\(--spring\);/);
  assert.doesNotMatch(overlay + chat + guard, /transition:[^;]*\b(width|height|left|top|box-shadow)\b/);
  // It still steps aside from the pointer, over its whole open width.
  assert.match(overlay, /corner\.classList\.toggle\('is-shy', x > left - 60 && y > top - 60\);/);
  // A calm version for reduced motion, in each window: the app's Motion Off, which reduced motion also sets (pages/motion.js).
  for (const html of [overlay, chat, guard]) assert.match(html, /:root\[data-motion="off"\] \{/);
});

test('boot() does not hide the tech-support scam shield behind a local "remote": a flagged page still logs and warns', () => {
  const main = read('desktop/src/main.js');
  const boot = main.slice(main.indexOf('async function boot()'), main.indexOf('\n}\n', main.indexOf('async function boot()')));
  assert.match(boot, /remote\.flaggedPage\(\)/);
  assert.doesNotMatch(boot, /\b(const|let|var) remote\b/);
});

test('1.21.3: the wallet look-alike note is photographed in the notification centre, both themes, and counted in Windows own list', () => {
  const e2e = read('scripts/desktop-e2e.ps1');
  assert.match(e2e, /Shot "wallet-lookalike-notification-\$\(\$round\[2\]\)"/);
  assert.match(e2e, /\[K\]::keybd_event\(0x5B, 0, 0, \[UIntPtr\]::Zero\); \[K\]::Tap\(0x4E\)/, 'Win+N');
  assert.match(e2e, /Check 'wallet-lookalike-notification' \(\$listed\.Count -eq 2\)/);
});

test('no text says a plan leaves out the comparison with known threats, and what does come with Pro is said to, as the plans have it', () => {
  const [free, pro] = require('../server/lib/plans').publicPlans();
  assert.deepEqual([free.features.liveScanning, pro.features.liveScanning], [false, true]);
  assert.doesNotMatch(read('desktop/src/downloads.js'), /not in the Free plan|plan_required/);
  const routes = read('server/routes/scan.routes.js');
  for (const name of ['file-hash', 'archive-hashes', 'running-hash']) {
    const at = routes.indexOf(`router.post('/api/v1/live/${name}'`);
    assert.ok(at > 0, name);
    assert.doesNotMatch(routes.slice(at, routes.indexOf('\n  });', at)), /plan_required|features\./, `${name} is on every plan`);
  }
  assert.match(read('web/download.html'), /<td>Download protection: [^<]+<\/td><td>Pro and up<\/td>/);
  assert.match(read('web/assets/js/app/settings.js'), /Download protection comes with Pro, Max and Ultimate\./);
});

test('run guard windows: every finding that can open one is said in one everyday sentence, and the log keeps the exact words', () => {
  const { summarize } = require('../desktop/src/downloads.js');
  const { scanFile } = require('../server/lib/scan/filescan');
  const ids = [...new Set([...read('server/lib/scan/filescan.js').matchAll(/add\('(F\d+)'/g)].map((m) => m[1]))];
  assert.ok(ids.length >= 14, `found only ${ids.length}`);
  for (const id of ids) {
    const s = summarize({ checks: [{ id, threat: 'malware', status: 'fail', points: 70, detail: 'engine wording' }], evidence: { virus: null, malware: null }, size: 9 }, null);
    assert.equal(s.badge, 'orange');
    assert.equal(s.reason, 'engine wording', id);
    assert.ok(s.plain && s.plain !== s.reason && /^[A-Z].*\.$/.test(s.plain), `${id} has no plain sentence: ${s.plain}`);
  }
  const other = summarize({ checks: [{ id: 'F99', threat: 'malware', status: 'fail', points: 70, detail: 'engine wording' }], evidence: { virus: null, malware: null }, size: 9 }, null);
  assert.equal(other.plain, 'engine wording', 'a finding without a sentence keeps the engine\'s own words');
  for (const source of ['sentinel', 'windows', 'archive']) for (const threat of ['virus', 'malware']) {
    const s = summarize(null, { threat, name: 'Some.Name', source });
    assert.equal(s.reason, 'Some.Name');
    assert.ok(s.plain.endsWith('.') && !s.plain.includes('Some.Name'), `${source}: ${s.plain}`);
  }
  // The real thing: a program that mentions where passwords are kept is said to mention them, not to steal them.
  const s = summarize(scanFile(fakeStealerExe(), 'a.exe'), null);
  assert.match(s.reason, /credential stores/);
  assert.equal(s.plain, 'This program refers to several places where passwords or wallet data are stored.');
  const main = read('desktop/src/main.js');
  assert.equal((main.match(/why: String\(item\.plain \|\| item\.reason/g) || []).length, 2, 'both windows use it');
});

test('the still page\'s limit lets every run of this code pass and fails a steady rise of half', () => {
  const ps = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'live-e2e.ps1'), 'utf8');
  assert.match(ps, /\$scan = \[math\]::Round\(\(\$s1\.cycles - \$s0\.cycles\) \/ \[K\]::Rate\(\) \/ \(\$s1\.at - \$s0\.at\) \* 100, 2\)/, 'judged by cycles, not by ticks of 15.6 ms');
  const limit = Number(/\$stillFailed = \$scan -gt ([\d.]+)/.exec(ps)[1]);
  assert.ok(limit <= 1.5, 'never looser than it was');
  // Runs 52003736864, 52007236874, 52007266604 and 52007295816, 1.23.5's code: percent of one core, the server left out.
  for (const run of [0.9, 0.8, 0.9, 0.85]) {
    assert.ok(run * 1.2 < limit, `${run} passes, with room`);
    assert.ok(run * 1.5 > limit, `half as much again as ${run} does not`);
  }
});
