'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

require('../desktop/scripts/sync-shared.js');
const rg = require('../desktop/src/remoteguard.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const MIN = 60 * 1000;
const watchSrc = () => require('../desktop/src/watch.js')._test.SCRIPT;

test('remote-control programs are recognised by their process names', () => {
  assert.deepEqual([...rg.toolsRunning(['chrome', 'anydesk', 'screenconnect.windowsclient'])].sort(), ['anydesk', 'screenconnect']);
  assert.equal(rg.toolsRunning(['chrome', 'discord']).size, 0);
  for (const n of rg.PROCESS_NAMES) assert.match(n, /^[a-z0-9_.]{2,40}$/, `${n} is a name the helper accepts`);
});

test('a program already running when Sentinel starts is someone\'s own setup, not a new connection', () => {
  const g = rg.create();
  g.flaggedPage(Date.now());
  assert.deepEqual(g.update(['anydesk']), [], 'the first report is only a starting point');
  assert.deepEqual(g.update(['anydesk']), [], 'still running is not starting');
});

test('a program that starts soon after a flagged page gets a question; long after, it does not', () => {
  const now = Date.now();
  const g = rg.create();
  g.update([]);
  g.flaggedPage(now - 5 * MIN);
  const a = g.update(['teamviewer'], { now });
  assert.equal(a.length, 1);
  assert.equal(a[0].tool.name, 'TeamViewer');
  assert.equal(a[0].reason, 'page');

  const late = rg.create();
  late.update([]);
  late.flaggedPage(now - 31 * MIN);
  assert.deepEqual(late.update(['teamviewer'], { now }), [], 'half an hour later, the page is not the reason');
});

test('a program that starts soon after it was downloaded gets a question, and a trusted one never does', () => {
  const now = Date.now();
  const downloads = [{ name: 'AnyDesk.exe', scannedAt: now - 10 * MIN }, { name: 'holiday.jpg', scannedAt: now - MIN }];
  const g = rg.create();
  g.update([]);
  const a = g.update(['anydesk'], { downloads, now });
  assert.equal(a.length, 1);
  assert.equal(a[0].reason, 'download');

  const old = rg.create();
  old.update([]);
  assert.deepEqual(old.update(['anydesk'], { downloads: [{ name: 'AnyDesk.exe', scannedAt: now - 2 * 60 * MIN }], now }), [], 'downloaded hours ago');

  const mine = rg.create();
  mine.update([]);
  assert.deepEqual(mine.update(['anydesk'], { downloads, trusted: ['anydesk'], now }), [], 'the person said they use it');
  assert.deepEqual(mine.running(['anydesk']), [], 'and it is not counted as running for the bank warning');
  assert.deepEqual(mine.running([]).map((t) => t.id), ['anydesk']);
});

test('a connection in a program with no sign of its own: one more program, or one more connection that stays', () => {
  const now = Date.now();
  const names = ['rustdesk', 'ultraviewer_desktop'];
  const tasks = (rust) => [...Array(rust).keys()].map((i) => `"RustDesk.exe","${10 + i}","Services","0","9,000 K"`).concat('"UltraViewer_Desktop.exe","20","Console","1","9,000 K"', '"chrome.exe","30","Console","1","9,000 K"').join('\r\n');
  // netstat's words are in Windows' own language.
  const net = (links) => ['  TCP    0.0.0.0:80     0.0.0.0:0     ABHÖREN     20', '  TCP    127.0.0.1:81   127.0.0.1:82  HERGESTELLT 20', '  TCP    [::]:80        [::]:0        ABHÖREN     20', '  UDP    0.0.0.0:83     *:*                       20', '  TCP    192.0.2.1:84   192.0.2.9:443 HERGESTELLT 30',
    ...[...Array(links).keys()].map((i) => `  TCP    192.0.2.1:${90 + i}   198.51.100.7:443 HERGESTELLT 20`)].join('\r\n');
  const busy = (rust, links) => rg.counts(tasks(rust), net(links));
  assert.deepEqual(busy(2, 1), { rustdesk: { programs: 2, links: 0 }, ultraviewer: { programs: 1, links: 1 } });
  const start = () => { const g = rg.create(); g.update(names); g.flaggedPage(now); return (rust, links, o) => g.update(names, { now, busy: busy(rust, links), ...o }).map((a) => [a.tool.id, a.session, a.reason]); };

  let look = start();
  for (let i = 0; i < 40; i++) assert.deepEqual(look(2, 1), [], 'running in the background is not a connection');
  for (let i = 0; i < 40; i++) assert.deepEqual(look(i % 4 ? 2 : 1, i % 6 ? 2 : 1), [], 'a program that restarts, or a short errand, is not one either');
  look = start();
  look(2, 1);
  assert.deepEqual(look(3, 1), [], 'one look is not enough');
  assert.deepEqual(look(3, 1), [['rustdesk', true, 'page']]);
  for (let i = 0; i < 10; i++) assert.deepEqual(look(3, 1), [], 'asked about once');
  look = start();
  look(2, 1);
  const both = { rustdesk: { programs: 2, links: 1 } };
  const more = { rustdesk: { programs: 3, links: 2 } };
  const one = start(); one(2, 0, { busy: both });
  assert.deepEqual([...Array(20).keys()].filter(() => one(0, 0, { busy: more }).length), [1], 'a program and a connection more are one question');
  const away = start(); away(2, 1);
  for (const links of [...Array(9).fill(0), ...Array(20).fill(1)]) assert.deepEqual(away(2, links), [], 'the network was away and came back');
  assert.deepEqual([...Array(8).keys()].filter(() => away(2, 2).length), [5], 'and a further connection is still noticed after that');
  // Opening the tool's own window adds a program too: said as a possibility. A sign of the tool's own is said as it is.
  const said = rg.create(); said.update([...names, 'teamviewer']); said.flaggedPage(now);
  for (const n of [2, 3]) said.update([...names, 'teamviewer'], { now, busy: rg.counts(tasks(n), '') });
  assert.deepEqual(said.update([...names, 'teamviewer', 'teamviewer_desktop'], { now, busy: rg.counts(tasks(3), '') }).map((a) => [a.tool.id, a.maybe]).sort(), [['rustdesk', true], ['teamviewer', undefined]]);
  assert.match(read('desktop/src/main.js'), /session: a\.maybe \? 'maybe' : '1'/);
  assert.match(read('desktop/src/pages/guard-page.js'), /q\.get\('session'\) === 'maybe' \? `Someone may have connected to this computer/);
  for (let i = 0; i < 5; i++) assert.deepEqual(look(2, 2), []);
  assert.deepEqual(look(2, 2), [['ultraviewer', true, 'page']]);
  look = start();
  look(2, 1); look(3, 1);
  assert.deepEqual(look(3, 1, { trusted: ['rustdesk'] }), [], 'never for a trusted program');

  const g = rg.create();
  g.update(names);
  assert.equal(g.wantsCounts({ now }), false, 'nothing is counted without a reason to ask');
  g.flaggedPage(now);
  assert.equal(g.wantsCounts({ now }), true);
  assert.equal(g.wantsCounts({ now, trusted: ['rustdesk', 'ultraviewer'] }), false);
  const other = rg.create();
  other.update(['anydesk', 'teamviewer']); other.flaggedPage(now);
  assert.equal(other.wantsCounts({ now }), false, 'nor for programs with a sign of their own');
  // One that has just started opens its own programs first.
  const young = rg.create();
  young.update([]); young.flaggedPage(now); young.update(['rustdesk'], { now });
  for (const n of [1, 2, 3, 3, 3, 3]) assert.deepEqual(young.update(['rustdesk'], { now, busy: rg.counts(tasks(n), '') }), []);
});

test('banks and payment services are recognised by their own domains', () => {
  for (const u of ['https://www.paypal.com/signin', 'https://secure.chase.com/web/auth', 'https://www.onlinebanking.usbank.com/', 'https://www.monzo.com/']) {
    assert.equal(rg.moneySite(u), true, u);
  }
  for (const u of ['https://www.wikipedia.org/', 'https://www.youtube.com/', 'not a url']) assert.equal(rg.moneySite(u), false, u);
  // Banks with no list entry: "bank" or "cu" as a word of the site's own name, or the .bank ending.
  for (const u of ['https://online.river-cu.org/', 'https://www.first-bank.co.uk/', 'https://www.ncb.bank/']) assert.equal(rg.moneySite(u), true, u);
  // "bank" inside another word is news, data or crypto media, not a bank: no warning for someone at work using TeamViewer.
  for (const u of ['https://www.bankrate.com/', 'https://databank.com/', 'https://www.bankless.com/', 'https://www.bank-holidays.example.com/x']) {
    assert.equal(rg.moneySite(u), false, u);
  }
});

test('the shield closes a window only by asking it to close, and only when the person presses the button', () => {
  const watch = require('../desktop/src/watch.js');
  const s = watch._test.SCRIPT;
  assert.ok(s.includes("if ($cmd -eq 'close')"), 'the reader closes on command only');
  assert.ok(s.includes('PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero)'), 'WM_CLOSE, as the close button sends');
  assert.ok(!/SendInput|mouse_event/.test(s), 'nothing typed or clicked in the browser');
  const main = read('desktop/src/main.js');
  assert.match(main, /if \(action === 'close-page'\) \{[\s\S]{0,120}watch\.closeBrowser\(\)/);
  assert.match(main, /handle\('sentinel:guard-action', [^\n]*trustedLocal\);/, 'only Sentinel\'s own page can ask');
  assert.equal((main.match(/watch\.closeBrowser\(/g) || []).length, 1, 'closed from one place only');
  assert.equal((main.match(/endTask\(\[/g) || []).length, 3, 'programs are ended in three places: two behind buttons here, and the ransomware guard');
  assert.match(main, /endTree: \(pid\) => endTask\(\['\/PID', String\(pid\)\]\)/, 'the third ends only the paused program it is given (ransomguard.test.js says when)');
  assert.match(main, /if \(!watch\.status\(\)\.window && await fullscreenInFront\(\)\)/, 'never over a game');
  // The helper that lists browsers looks for these programs too: no new process or timer.
  assert.match(main, /others: \{ names: remoteguard\.PROCESS_NAMES/);
  assert.match(read('desktop/src/browsers.js'), /startProcessWatcher\(heard, extra, ended\)/);
});

test('the shield\'s words are plain, with no em dashes', () => {
  const html = (read('desktop/src/pages/guard.html') + read('desktop/src/pages/guard-page.js'));
  assert.ok(!html.includes('—'), 'no em dash');
  assert.match(html, /Get me out of this page/);
  assert.match(html, /Did someone on the phone ask you to install this\?/);
  assert.match(html, /End the connection/);
  assert.ok(!read('desktop/src/remoteguard.js').includes('—'));
});

test('an installed copy is ended as administrator only through Windows\' own prompt, and only by name', () => {
  const s = rg.adminStopScript(rg.byId.anydesk);
  assert.match(s, /Start-Process powershell\.exe -Verb RunAs /, 'Windows asks the person first');
  assert.match(s, /catch \{ 'cancelled' \}/, 'a refused prompt is told apart');
  const inner = Buffer.from(s.match(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/)[1], 'base64').toString('utf16le');
  assert.equal(inner, "Get-Service -Name 'AnyDesk*' -ErrorAction SilentlyContinue | Stop-Service -Force -ErrorAction SilentlyContinue; taskkill.exe /IM 'anydesk.exe' /T /F");
  const qa = Buffer.from(rg.adminStopScript(rg.byId.quickassist).match(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/)[1], 'base64').toString('utf16le');
  assert.equal(qa, "taskkill.exe /IM 'quickassist.exe' /T /F", 'no service, no Stop-Service');
  for (const t of rg.TOOLS) assert.ok(!t.service || /^[A-Za-z]+\*$/.test(t.service), `${t.id}: a plain service pattern`);
});

test('what tasklist lists is read back into tool ids, so "End the connection" is checked, not assumed', () => {
  const out = '"System Idle Process","0","Services","0","8 K"\r\n"AnyDesk.exe","4120","Services","0","20,000 K"\r\n"chrome.exe","77","Console","1","90,000 K"\r\n';
  assert.deepEqual(rg.namesFromTasklist(out), ['system idle process', 'anydesk', 'chrome']);
  assert.deepEqual([...rg.toolsRunning(rg.namesFromTasklist(out))], ['anydesk']);
  assert.deepEqual(rg.namesFromTasklist(''), []);
});

test('the shield\'s window: a neutral way out first, trusting behind a second step, Escape changes nothing', () => {
  const html = (read('desktop/src/pages/guard.html') + read('desktop/src/pages/guard-page.js'));
  assert.match(html, /<body role="alertdialog" aria-labelledby="title" aria-describedby="[^"]*lead[^"]*">/);
  assert.match(html, /buttons: \[trust\(remote\), \{ label: 'Not now', cancel: true, run: \(\) => act\('dismiss'\) \}, end\]/);
  assert.match(html, /Only if nobody asked you to install it\.<\/b> Sentinel will stop asking about it\./);
  assert.match(html, /e\.key === 'Escape' && cancel && !cancel\.disabled/);
  assert.match(html, /q\.get\('support'\) === '1'/, 'the scare-page words only for a page judged to be one');
  assert.ok(!/Restart the computer to end the connection/.test(html), 'a service starts again with Windows');
  assert.match(html, /Turn off Wi-Fi or unplug the network cable now\./);
  assert.match(html, /act\('end-tool-admin', tool\)/);
  assert.match(html, /act\('recover', 'remote'\)/, 'the done screen links to the recovery guide');
  assert.match((read('desktop/src/pages/warn.html') + read('desktop/src/pages/warn-page.js')), /warnAction\('recover', 'password'\)/);
});

test('main: trusting a program needs the PIN under a parent lock, and the way out takes the keyboard', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /if \(action === 'trust-tool'\) \{[\s\S]{0,300}lock\.guard\(`asking about \$\{tool\.name\} off`, true\)/);
  assert.match(main, /if \(guardMode === 'escape'\) takeKeyboard\(\); else guardWin\.showInactive\(\);/);
  assert.match(main, /function takeKeyboard\(\) \{[\s\S]{0,200}watch\.front\(/);
  assert.ok(watchSrc().includes("if ($cmd -match '^front (\\d{1,20})$') { [SW]::Front("), 'the reader brings a window to the front by its handle only');
  assert.match(main, /badPage = \{ key: escapeKey\(v\.page\), browser: v\.page\.browser, support: Boolean\(v\.support\) \}/, 'keyed on the site');
  assert.match(main, /if \(action === 'recover'\) \{\n\s+\/\/[^\n]*\n\s+closeGuard\(\);\n\s+showWindow\(recoverRoute\(arg, 'remote'\)\);/);
  assert.match(main, /`\$\{inApp \? '\/app\/recover' : '\/recover'\}\?happened=\$\{RECOVER_HAPPENED\.has\(happened\) \? happened : fallback\}`/, 'signed out, the website\'s guide, not a sign-in page');
});

test('a new connection in a program that was already running gets a question too: by its session process, or by its log\'s time', () => {
  const now = Date.now();
  const g = rg.create();
  g.update(['teamviewer', 'anydesk'], { traces: { anydesk: 0 } });
  g.flaggedPage(now - 5 * MIN);
  assert.deepEqual(g.update(['teamviewer', 'anydesk'], { traces: { anydesk: 0 }, now }), [], 'still running, nobody connected');
  const tv = g.update(['teamviewer', 'teamviewer_desktop', 'anydesk'], { traces: { anydesk: 0 }, now });
  assert.deepEqual(tv.map((a) => [a.tool.id, a.session, a.reason]), [['teamviewer', true, 'page']]);
  assert.deepEqual(g.update(['teamviewer', 'teamviewer_desktop', 'anydesk'], { traces: { anydesk: 0 }, now }), [], 'the same connection is asked about once');
  const ad = g.update(['teamviewer', 'anydesk'], { traces: { anydesk: now - 1000 }, now });
  assert.deepEqual(ad.map((a) => [a.tool.id, a.session]), [['anydesk', true]], 'AnyDesk wrote its connection log');
  assert.deepEqual(g.update(['teamviewer', 'anydesk'], { traces: { anydesk: now - 1000 }, now }), []);
  assert.deepEqual(g.update(['teamviewer', 'anydesk'], { traces: { anydesk: now }, now, trusted: ['anydesk'] }), [], 'never for a trusted program');

  // Without a flagged page or a fresh download, a connection is someone's own business, as a start is.
  const calm = rg.create();
  calm.update(['teamviewer']);
  assert.deepEqual(calm.update(['teamviewer', 'teamviewer_desktop'], { now }), []);
  // The first report is a starting point for connections too.
  const first = rg.create();
  first.flaggedPage(now);
  assert.deepEqual(first.update(['teamviewer', 'teamviewer_desktop'], { traces: { anydesk: now }, now }), []);

  const main = read('desktop/src/main.js');
  assert.match(main, /traces: remoteTraces\(\)/);
  assert.match(main, /statSync\(path\.join\(dir, t\.trace\)\)\.mtimeMs/, 'only the log\'s time is read, never what it says');
  assert.match((read('desktop/src/pages/guard.html') + read('desktop/src/pages/guard-page.js')), /Someone connected to this computer through \$\{toolName\}/);
});

test('a word still on its way to the helper when it is ended is no uncaught exception (write EPIPE at every quit)', () => {
  const cp = require('child_process');
  const { EventEmitter } = require('events');
  const { PassThrough } = require('stream');
  const spawnWas = cp.spawn;
  const platformWas = Object.getOwnPropertyDescriptor(process, 'platform');
  const helper = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  cp.spawn = () => helper;
  Object.defineProperty(process, 'platform', { ...platformWas, value: 'win32' });
  try {
    const watching = require('../desktop/src/browsers.js').watch({ onChange() {} });
    watching.stop();
    // Without a listener, emitting it throws, as Node does for the app.
    assert.doesNotThrow(() => helper.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
  } finally { cp.spawn = spawnWas; Object.defineProperty(process, 'platform', platformWas); }
});

test('a download under another name that brings a remote-control program gets a question; one that was already here does not', () => {
  const now = Date.now();
  const statement = (age) => [{ name: 'Statement 2027.exe', scannedAt: now - age }];
  const start = (names, downloads, before = []) => { const g = rg.create(); g.update(before); return { g, a: g.update([...before, ...names], { downloads, now }) }; };
  const hit = start(['screenconnect.clientservice'], statement(2 * MIN)).a;
  assert.deepEqual(hit.map((x) => [x.tool.id, x.reason]), [['screenconnect', 'after']]);
  assert.deepEqual(start(['teamviewer'], statement(11 * MIN)).a, [], 'not long after');
  assert.deepEqual(start(['teamviewer'], [{ name: 'holiday.jpg', scannedAt: now }]).a, [], 'a photo installs nothing');
  assert.deepEqual(start(['quickassist'], statement(MIN)).a, [], 'Quick Assist is part of Windows: no download brought it');
  // Family connecting to a TeamViewer that was here all along, while something else is being downloaded.
  assert.deepEqual(start(['teamviewer_desktop'], statement(MIN), ['teamviewer']).a, []);
  assert.match(read('desktop/src/pages/guard-page.js'), /'after' \? `\$\{what\} a few minutes after you downloaded a program\./, 'and the card does not claim a page was flagged');
});

test('Quick Assist within an hour of the call check saying "Hang up" gets a question, once for that answer', () => {
  const now = Date.now();
  const start = (o = {}, names = ['quickassist'], before = []) => { const g = rg.create(); g.update(before, o); return g.update(names, { now, ...o }).map((a) => a.reason); };
  assert.deepEqual(start({ callAt: now - 59 * MIN }), ['call']);
  assert.deepEqual(start(), [], 'no sign: silent, as before');
  assert.deepEqual(start({ callAt: now - 60 * MIN }), [], 'an old sign');
  assert.deepEqual(start({ callAt: now - MIN, trusted: ['quickassist'] }), [], '"I use this myself"');
  assert.deepEqual(start({ callAt: now - MIN }, ['quickassist'], ['quickassist']), [], 'already running before the sign');
  assert.deepEqual(start({ callAt: now - MIN }, ['anydesk']), [], 'any other program still needs a page or a download');

  const g = rg.create();
  g.update([]);
  assert.deepEqual(g.update(['quickassist'], { callAt: now - MIN, now }).map((a) => [a.tool.id, a.session]), [['quickassist', false]]);
  assert.equal(g.wantsCounts({ now }), false, 'the call is no reason to count connections');
  g.update([], { callAt: now - MIN, now });
  assert.deepEqual(g.update(['quickassist'], { callAt: now - MIN, now }), [], 'opened again after the same answer');
  g.update([]);
  assert.equal(g.update(['quickassist'], { callAt: now, now }).length, 1, 'a new "Hang up"');

  // A page flagged before the question is no second reason; one flagged after it is.
  const p = rg.create();
  const reasons = (at) => { p.update([]); return p.update(['quickassist'], { callAt: now - MIN, now: at }).map((a) => a.reason); };
  p.update([]);
  p.flaggedPage(now - 5 * MIN);
  assert.deepEqual(reasons(now), ['call'], 'both hold: the words about the call');
  assert.deepEqual(reasons(now + MIN), []);
  p.flaggedPage(now + 2 * MIN);
  assert.deepEqual(reasons(now + 3 * MIN), ['page']);

  // Somebody connecting after "Not now" is news: the page flagged before the question still counts for that.
  const c = rg.create();
  const at = (n, busy) => c.update(['quickassist'], { callAt: now - MIN, now: now + n * 15000, busy: busy && { quickassist: busy } }).map((a) => [a.reason, a.session]);
  c.update([]);
  c.flaggedPage(now - 5 * MIN);
  assert.deepEqual(at(0), [['call', false]]);
  for (let i = 1; i < 8; i++) assert.deepEqual(at(i, { programs: 1, links: 0 }), []);
  assert.deepEqual([8, 9].flatMap((i) => at(i, { programs: 2, links: 0 })), [['page', true]]);
});

test('Quick Assist after a call: words that do not accuse a helper', () => {
  const page = read('desktop/src/pages/guard-page.js');
  const words = page.slice(page.indexOf('if (afterCall) {'), page.indexOf("const session = ['1', 'maybe']"));
  assert.match(words, /If someone you know is helping you, that is fine\./);
  assert.match(words, /buttons: \[trust\(remote\), \{ label: 'Not now', cancel: true/);
  assert.ok(!/scam|install/i.test(words));
  assert.match(words, /Microsoft and your bank never call and ask for this\./);
  assert.match(page, /Only if nobody on the phone asked you to open it\./);
  assert.match(read('desktop/src/main.js'), /callAt: pause\.callAt\(\)/);
});

test('a tool a company keeps on its computers is not named at every bank visit, until it gave a reason', () => {
  const now = Date.now();
  const g = rg.create();
  g.update(['ateraagent', 'srserver']);
  assert.deepEqual(g.running(), [], 'there since before');
  g.update([]);
  assert.deepEqual(g.update(['ateraagent'], { downloads: [{ name: 'invoice.msi', scannedAt: now - MIN }], now }).map((x) => x.reason), ['after']);
  assert.deepEqual(g.running().map((t) => t.id), ['atera'], 'installed by a download just now: also named at the bank');
});
