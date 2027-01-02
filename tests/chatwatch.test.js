'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

require('../desktop/scripts/sync-shared.js');
// Roblox's log is read from %LOCALAPPDATA%: an empty folder of the test's own, so a Roblox running (or played earlier)
// on the machine running the tests cannot put the reader in a game, nor make it look the game up online.
const HOST_LOCALAPPDATA = process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-chatwatch-'));
test.after(() => {
  fs.rmSync(process.env.LOCALAPPDATA, { recursive: true, force: true });
  if (HOST_LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = HOST_LOCALAPPDATA;
});
const chatwatch = require('../desktop/src/chatwatch.js');
const { onMessage, robloxMessages, readLog, discordContext, judge, SCRIPT, LAUNCH, phonelinkMessages, judgeTexts, textOf, setOpts } = chatwatch._test;

/** The chat reader with a pretend PowerShell: what it was told, and a way to make it speak or die. */
function supervised(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { PassThrough } = require('stream');
  const { EventEmitter } = require('events');
  const spawned = [];
  const states = [];
  const readers = [];
  const spawn = () => {
    const c = new EventEmitter();
    c.told = [];
    c.stdin = { writable: true, on() {}, write: (s) => { c.told.push(s.trim()); } };
    c.stdout = new PassThrough();
    c.kill = () => { c.killed = true; c.emit('exit', null); };
    c.say = async (o) => { c.stdout.write(`${JSON.stringify(o)}\n`); await new Promise((r) => setImmediate(r)); };
    spawned.push(c);
    return c;
  };
  chatwatch.start({ spawn, apps: ['discord', 'roblox'], log() {}, onState: (s) => states.push(s), onReader: (r) => readers.push(r) });
  t.after(() => { chatwatch.stop(); chatwatch.front('explorer', '1'); t.mock.timers.reset(); });
  return { spawned, states, readers, tick: (ms) => t.mock.timers.tick(ms) };
}

test('no chat app in front: no reader at all, and an app whose switch is off is never read', (t) => {
  const s = supervised(t);
  chatwatch.front('explorer', '10');
  chatwatch.front('phoneexperiencehost', '11');
  assert.equal(s.spawned.length, 0);
  chatwatch.front('discord', '12');
  assert.equal(s.spawned.length, 1);
  assert.ok(s.spawned[0].told.includes('front discord 12'), 'told which window, and that is all it reads');
  chatwatch.setApps(['roblox']);
  assert.ok(s.spawned[0].told.includes('front -'), 'its switch turned off while in front: it stops at once');
});

test('a chat reader that dies comes back by itself, and until it does the app says chat is not being watched', async (t) => {
  const s = supervised(t);
  chatwatch.front('discord', '12');
  await s.spawned[0].say({ ready: true });
  await s.spawned[0].say({ app: 'discord', title: 'x', win: [0, 0, 10, 10], items: [] });
  s.states.length = 0;
  s.spawned[0].emit('exit', 1);
  assert.equal(chatwatch.reader(), 'restarting');
  assert.deepEqual(s.states.at(-1), { app: null }, 'its badge goes: nothing is watching');
  s.tick(2999);
  assert.equal(s.spawned.length, 1);
  s.tick(1);
  assert.equal(s.spawned.length, 2, 'back after 3 s');
  assert.ok(s.spawned[1].told.includes('front discord 12'), 'and told where to look');
  await s.spawned[1].say({ ready: true });
  assert.equal(chatwatch.reader(), 'ok');
});

test('a chat reader that keeps dying is said to be stopped, is tried less and less often, and a steady one clears it', async (t) => {
  const s = supervised(t);
  chatwatch.front('discord', '12');
  for (const [i, wait] of [[0, 3000], [1, 6000]]) {
    s.spawned[i].emit('exit', 1);
    assert.equal(chatwatch.reader(), 'restarting');
    s.tick(wait);
    assert.equal(s.spawned.length, i + 2);
  }
  s.spawned[2].emit('exit', 1);
  assert.equal(chatwatch.reader(), 'stopped');
  assert.equal(chatwatch.running(), false, 'the switch may say on; nothing is reading');
  assert.equal(chatwatch.on(), true);
  assert.deepEqual(s.readers, ['restarting', 'stopped']);
  s.tick(11999);
  assert.equal(s.spawned.length, 3);
  s.tick(1);
  assert.equal(s.spawned.length, 4, '12 s');
  await s.spawned[3].say({ ready: true });
  assert.equal(chatwatch.reader(), 'stopped', 'starting is not staying up');
  for (let i = 0; i < 2; i++) { s.tick(25000); await s.spawned[3].say({ alive: true }); }
  s.tick(10000);
  assert.equal(chatwatch.reader(), 'ok');
});

test('a chat reader stuck inside Windows is treated as dead', async (t) => {
  const s = supervised(t);
  chatwatch.front('discord', '12');
  await s.spawned[0].say({ ready: true });
  s.tick(29000);
  await s.spawned[0].say({ alive: true });
  s.tick(29000);
  assert.ok(!s.spawned[0].killed, 'it spoke in time');
  s.tick(1000);
  assert.ok(s.spawned[0].killed);
  assert.equal(chatwatch.reader(), 'restarting');
});

test('asleep nothing is asked of the reader, and ten minutes later it is ended, on purpose, with nothing to report', async (t) => {
  const s = supervised(t);
  chatwatch.front('discord', '12');
  await s.spawned[0].say({ ready: true });
  chatwatch.front('explorer', '10');
  assert.equal(s.spawned[0].told.at(-1), 'front -');
  s.tick(5 * 60 * 1000);
  assert.ok(!s.spawned[0].killed, 'a long silence while asleep is not a fault');
  chatwatch.front('discord', '12');
  chatwatch.front('explorer', '10');
  s.tick(10 * 60 * 1000);
  assert.ok(s.spawned[0].killed);
  assert.equal(chatwatch.reader(), 'ok');
  assert.deepEqual(s.readers, []);
  s.tick(60 * 60 * 1000);
  assert.equal(s.spawned.length, 1, 'not started again until it is needed');
  chatwatch.front('robloxplayerbeta', '13');
  assert.equal(s.spawned.length, 2);
});

test('a dead helper means nobody knows what is in front: said now, and called stopped if it lasts', (t) => {
  const s = supervised(t);
  chatwatch.front('discord', '12');
  chatwatch.front(null);
  assert.equal(chatwatch.reader(), 'restarting');
  assert.ok(s.spawned[0].told.includes('front -'), 'nothing is read on a guess');
  s.tick(60000);
  assert.equal(chatwatch.reader(), 'stopped');
  chatwatch.front('discord', '12');
  assert.equal(chatwatch.reader(), 'ok');
});

test('a reading that arrives after its app left the front is dropped', async (t) => {
  const s = supervised(t);
  chatwatch.front('discord', '12');
  chatwatch.front('explorer', '10');
  s.states.length = 0;
  await s.spawned[0].say({ app: 'discord', title: 'x', win: [0, 0, 10, 10], items: [] });
  assert.equal(s.states.length, 0);
});

test('a window Windows shows as black is told apart from a chat that is closed', () => {
  setOpts({ log() {}, onState() {}, onSeen() {} });
  onMessage({ app: 'roblox', blind: true });
  assert.equal(chatwatch.stats().blind, 'roblox');
  assert.equal(chatwatch.stats().reading, false);
  onMessage({ app: 'roblox', blind: false });
  assert.equal(chatwatch.stats().blind, null);
  assert.match(SCRIPT, /Black = top < 8/);
  assert.match(SCRIPT, /Seen-Black\n\s+if \(\$eye\.blind\) \{ \$lastRows = \$null \}/, 'nothing is read from it, and the next picture is');
});

test('the reader sleeps on its input: it never asks which window is in front, and a game moving behind the chat is not read', () => {
  assert.doesNotMatch(SCRIPT, /Start-Sleep|Get-Process/);
  assert.match(SCRIPT, /\$pending\.Wait\(\$\(if \(\$app\) \{ \$wait \} else \{ -1 \}\)\)/);
  assert.match(SCRIPT, /if \(\[CW\]::GetForegroundWindow\(\) -ne \$h/, 'before each read: still the window in front');
  assert.match(SCRIPT, /b > 235 && m > 235 && c > 235/, 'what is compared is the words');
  assert.match(SCRIPT, /-not \[CW\]::Same\(\$lastRows, \[CW\]::Rows, \$cw\) -or \(\$emptyAt -and/, 'against the copy last read, and a look that found nothing is tried again');
  assert.match(SCRIPT, /\$lastMenu -ne \$false -or \[Math\]::Abs\(\$lum - \$menuLum\)/, 'half the screen is read only when the game dims');
});

test('Roblox\'s chat box: names and messages, wrapped lines joined, and whether the box is open at all', () => {
  const r = robloxMessages([
    { t: '[Stranger123]: hey do u wanna be friends', x: 10, y: 20, w: 300, h: 18 },
    { t: 'Pro_Gamer: gg everyone', x: 10, y: 42, w: 200, h: 18 },
    { t: '[nice_guy]: dont tell your parents we talk, i will', x: 10, y: 64, w: 400, h: 18 },
    { t: 'send you robux tomorrow', x: 10, y: 84, w: 220, h: 18 },
    { t: 'To chat click here or press "/" key', x: 10, y: 300, w: 300, h: 16 }
  ]);
  assert.equal(r.open, true);
  assert.deepEqual(r.messages.map((m) => m.who), ['Stranger123', 'Pro_Gamer', 'nice_guy']);
  assert.equal(r.messages[2].text, 'dont tell your parents we talk, i will send you robux tomorrow');
  // The game behind a closed chat box is not chat.
  assert.equal(robloxMessages([{ t: 'SCORE 1200', x: 0, y: 0, w: 90, h: 20 }, { t: 'Round 3', x: 0, y: 40, w: 60, h: 20 }]).open, false);
});

test('Roblox\'s own log says which game is being played, and when it is left', () => {
  let s = readLog('2026-10-04 [FLog::Output] ! Joining game \'1f2e\' place 4924922222 at 128.116.1.1\n');
  assert.deepEqual(s, { inGame: true, placeId: '4924922222' });
  s = readLog('2026-10-04 [FLog::SingleSurfaceApp] leaveUGCGameInternal\n', s);
  assert.deepEqual(s, { inGame: false, placeId: null });
});

test('Discord\'s title gives the server and channel, or a direct message', () => {
  assert.deepEqual(discordContext('#general | Minecraft builders - Discord'), { channel: 'general', server: 'Minecraft builders', dm: false });
  assert.equal(discordContext('@nice_guy - Discord').dm, true);
});

test('messages are judged in their place, each once, and a flag keeps its place beside the message', () => {
  const ctx = { game: 'Brookhaven 🏡RP', description: 'role play town' };
  const quiet = judge('roblox', 'roblox|1', ctx, [{ who: 'a', text: 'where do you live', x: 0, y: 0, w: 10, h: 10 }]);
  assert.equal(quiet.length, 0, 'a house in the game');
  const flags = judge('roblox', 'roblox|1', ctx, [{ who: 'b', text: "don't tell your parents we talk", x: 5, y: 60, w: 200, h: 18 }]);
  assert.equal(flags.length, 1);
  assert.equal(flags[0].level, 'danger');
  assert.deepEqual(flags[0].rect, { x: 5, y: 60, w: 200, h: 18 });
  const again = judge('roblox', 'roblox|1', ctx, [{ who: 'b', text: "don't tell your parents we talk", x: 5, y: 40, w: 200, h: 18 }]);
  assert.equal(again.length, 1, 'still shown while on screen');
  assert.equal(again[0].rect.y, 40, 'where the message is now');
});

test('chat safety reads only, and keeps nothing: no keys or clicks sent, nothing written, no other program touched', () => {
  assert.doesNotMatch(SCRIPT, /SendInput|keybd_event|mouse_event|PostMessage|SendMessage|WriteProcessMemory|ReadProcessMemory|OpenProcess|CreateRemoteThread|SetWindowsHookEx/i, 'nothing sent to or taken from another program');
  assert.doesNotMatch(SCRIPT, /Out-File|Set-Content|Add-Content|Export-|\.Save\(|WriteAllBytes|WriteAllText/i, 'nothing written to disk');
  assert.equal((SCRIPT.match(/CopyFromScreen/g) || []).length, 1, 'one place copies the screen');
  assert.match(SCRIPT, /\$sb\.Dispose\(\); \$bytes = \$null/, 'and the copy is dropped once read');
  assert.match(SCRIPT, /GetForegroundWindow/, 'only the window in front');
  const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'chatwatch.js'), 'utf8');
  assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), /appendFile|writeFile/, 'nothing about a chat goes to a file');
});

test('the chat reader\'s PowerShell parses', { skip: process.platform !== 'win32' }, () => {
  const file = path.join(os.tmpdir(), `sentinel-chat-parse-${process.pid}.ps1`);
  fs.writeFileSync(file, SCRIPT, 'utf8');
  try {
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e) { $e | ForEach-Object { $_.Message + ' @ ' + $_.Extent.StartLineNumber } } else { 'parsed' }`], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.stdout.trim(), 'parsed', r.stdout + r.stderr);
  } finally { fs.rmSync(file, { force: true }); }
});

test('the chat reader starts, its output arrives while it runs, and waiting for a command does not stop its loop', { skip: process.platform !== 'win32' }, async () => {
  // As the reader does: a read of the next command is started, and the loop goes on while none has come.
  const script = "Write-Output 'up'; $p = $in.ReadLineAsync(); Write-Output ('got ' + $p.Result); $p = $in.ReadLineAsync(); Write-Output ('waiting ' + $p.Wait(1)); Start-Sleep 30";
  const ps = require('child_process').spawn('powershell.exe', LAUNCH, { windowsHide: true });
  let out = '';
  ps.stdout.on('data', (d) => { out += d; });
  ps.stdin.write(`${Buffer.from(script, 'utf8').toString('base64')}\napps discord\n`);
  try {
    for (let i = 0; i < 300 && !/waiting/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, /up\s+got apps discord\s+waiting False/);
  } finally { ps.kill(); }
});

test('a warning by Roblox\'s chat box stays when the Esc menu opens or closes', () => {
  const states = [];
  setOpts({ log: () => {}, onState: (st) => states.push(st) });
  try {
    onMessage({ app: 'roblox', win: [0, 0, 1000, 700], area: [0, 0, 450, 350], lines: [{ t: '[Player1]: free robux at robux-gen.top', x: 24, y: 70, w: 380, h: 20 }] });
    assert.equal(states.at(-1).flags.length, 1);
    onMessage({ app: 'roblox', menu: false });
    assert.equal(states.at(-1).flags.length, 1, 'the menu message must not wipe the warning');
  } finally { setOpts(null); }
});

test('Phone Link read with the text recogniser: who it is with, received texts with their lines joined, sent ones and times left out', () => {
  const pane = [300, 0, 700, 800];
  const r = phonelinkMessages([
    { t: '+1 (415) 555-0199', x: 330, y: 20, w: 160, h: 20 },
    { t: 'USPS: Your package is on hold due to an', x: 330, y: 200, w: 300, h: 18 },
    { t: 'unpaid redelivery fee. Pay at usps-fee.top/p', x: 330, y: 221, w: 310, h: 18 },
    { t: '10:42 AM', x: 330, y: 245, w: 60, h: 14 },
    { t: 'who is this?', x: 860, y: 300, w: 100, h: 18 },
    { t: 'Send a message', x: 330, y: 760, w: 120, h: 18 }
  ], pane);
  assert.equal(r.who, '+1 (415) 555-0199');
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].text, 'USPS: Your package is on hold due to an unpaid redelivery fee. Pay at usps-fee.top/p');
  assert.equal(textOf('Is this Jessica? 10:42 AM'), 'Is this Jessica?');
});

test('texts are judged once, their links checked by address only and privately, and a dangerous link raises the warning', async () => {
  const calls = [];
  let answer;
  const answered = new Promise((resolve) => { answer = resolve; });
  setOpts({ log: () => {}, onState: () => {}, api: async (p, body) => { calls.push([p, body]); answer(); return { byUrl: { [body.urls[0]]: { host: 'shop-orders.top', overall: { badge: 'red', label: 'Confirmed scam' }, reasons: [{ text: 'Listed as phishing' }] } } }; } });
  const msg = { text: 'Your order is ready, details at https://shop-orders.top/a', x: 1, y: 2, w: 3, h: 4 };
  assert.equal(judgeTexts('+1 415 555 0199', [msg]).length, 0, 'the words alone are ordinary');
  await answered;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/v1/live/batch');
  assert.deepEqual(calls[0][1], { urls: ['https://shop-orders.top/a'], private: true, mode: 'fast', purpose: 'texts' });
  const flags = judgeTexts('+1 415 555 0199', [msg]);
  assert.equal(calls.length, 1, 'checked once');
  assert.equal(flags.length, 1);
  assert.equal(flags[0].level, 'danger');
  assert.deepEqual(flags[0].rect, { x: 1, y: 2, w: 3, h: 4 });
  setOpts(null);
});

/** One text with one link through the whole Phone Link road, the link checked by `verdict`. */
async function oneText(text, verdict) {
  const counts = [];
  setOpts({ log: () => {}, onState: () => {}, onCounted: (c) => counts.push(c), api: async (p, body) => ({ byUrl: Object.fromEntries(body.urls.map((u) => [u, verdict(u)])) }) });
  try {
    const before = chatwatch.stats().phonelink.flagged;
    const msg = { text, x: 1, y: 2, w: 3, h: 4 };
    assert.deepEqual(judgeTexts('Corner Shop', [msg]), [], 'the words alone are ordinary');
    await new Promise((resolve) => setImmediate(resolve));
    return { flags: judgeTexts('Corner Shop', [msg]), counts, flagged: chatwatch.stats().phonelink.flagged - before };
  } finally { setOpts(null); }
}
const verdictOf = (badge, id, text) => (u) => ({ ok: true, host: new URL(u).host, overall: { badge, label: 'Suspicious' }, reasons: text ? [{ id, threat: 'scam', text }] : [] });
const { scanAddress } = require('../server/lib/scan/offline');

test('Phone Link: a text whose link is only suspicious gets the Check page\'s caution, in yellow, and no pay pause', async () => {
  const text = 'Your order is ready, details at https://parcel-tracking-example.top/x';
  const { flags, counts, flagged } = await oneText(text, scanAddress);
  assert.equal(flags.length, 1);
  const { rect, app, ...said } = flags[0];
  assert.deepEqual(rect, { x: 1, y: 2, w: 3, h: 4 });
  assert.equal(app, 'phonelink');
  assert.deepEqual(said, require('../server/lib/scan/texthere').here({ text }).flag, 'the same answer as on the Check page');
  assert.equal(said.title, 'Be careful with the link in this text');
  assert.equal(said.level, 'warn', 'never as a proven scam');
  assert.equal(flagged, 1);
  assert.deepEqual(counts, [{ checked: 1, flagged: 0, mild: false }, { checked: 0, flagged: 1, mild: true }]);
  // The card: yellow for this one, orange for a likely scam. The pay pause hears only of the latter.
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', f), 'utf8');
  assert.match(src('chatoverlay.js'), /f\.link \? \{ mild: true \}/);
  assert.match(src('pages/chat-page.js'), /mild: '#f5c542'/);
  assert.match(src('main.js'), /c\.flagged && !c\.mild\) \{ tally\('chat_flagged', c\.flagged\); pause\.sign\('chat'\); \}/);
  const orange = await oneText('Your order is ready, details at https://orders-example.top/y', verdictOf('orange', 'U22', 'Uses a brand name'));
  assert.equal(orange.flags[0].title, 'This text links to a risky site');
  assert.equal(orange.flags[0].link, undefined);
  assert.equal(orange.counts[1].mild, false);
});

test('Phone Link: an honest company\'s link stays without a word, and so does a site the person marked as safe', async () => {
  for (const url of ['https://www.fedex.com/track/12', 'https://tracking.dpd.de/p/1', 'https://www.boots.com/orders/5', 'https://bit.ly/3xYzAb', 'https://www.smile-dental-practice.co.uk/confirm?id=48213', 'https://cafe-sonne.de/r/aX9kQ']) {
    const r = await oneText(`Your order is ready, details at ${url}`, scanAddress);
    assert.deepEqual(r.flags, [], url);
    assert.equal(r.flagged, 0, url);
  }
  // Marked as safe: the scanner answers with no colour (engine.js shape), whatever it found.
  assert.deepEqual((await oneText('Your order is ready, details at https://parcel-tracking-example.top/safe', verdictOf(null, 'U10', 'A cheap ending'))).flags, []);
  // A real bank's name is near the listed copy of it. Nobody asked, so that alone is not said here.
  assert.deepEqual((await oneText('Your order is ready, details at https://honest-bank.example/a', verdictOf('yellow', 'C01', 'Nearly the same name as known phishing site honestbank.example'))).flags, []);
  assert.equal((await oneText('Your order is ready, details at https://honest-bank.example/b', verdictOf('yellow', 'U25', 'Address uses: verify'))).flags.length, 1);
});

test('Phone Link: sent or received by which side a bubble leans on, in a wide or a narrow window', () => {
  const r = phonelinkMessages([
    { t: 'Ann', x: 20, y: 10, w: 40, h: 20 },
    // A long received message that spans most of the conversation.
    { t: 'Your toll balance is overdue, pay today at ezpass-fee.top/p or a fee of $50 is added', x: 16, y: 200, w: 300, h: 18 },
    // A sent message on two lines: its short last line starts on the left of its bubble, not of the conversation.
    { t: 'Who is this? I do not owe any', x: 120, y: 260, w: 236, h: 18 },
    { t: 'toll', x: 120, y: 281, w: 30, h: 18 }
  ], [0, 0, 360, 700]);
  assert.deepEqual(r.messages.map((m) => m.text), ['Your toll balance is overdue, pay today at ezpass-fee.top/p or a fee of $50 is added']);
  assert.equal(chatwatch._test.receivedSide(16, 316, 0, 360), true);
  assert.equal(chatwatch._test.receivedSide(120, 356, 0, 360), false);
});

test('Phone Link: nothing is read off the Messages tab, and links that could not be checked are said so', async () => {
  const states = [];
  setOpts({ log: () => {}, onState: (s) => states.push(s), api: async () => { throw Object.assign(new Error('Too many links to check in a minute. Wait a moment, then try again.'), { status: 429 }); } });
  try {
    onMessage({ app: 'phonelink', win: [0, 0, 800, 600], items: [], noTab: true });
    assert.equal(states.at(-1).indicator, false);
    assert.equal(chatwatch.stats().phonelink.otherTab, true);
    judgeTexts('+1 415 555 0199', [{ text: 'Your order is ready at https://shop-orders.top/b', x: 1, y: 2, w: 3, h: 4 }]);
    await new Promise((resolve) => setImmediate(resolve));
    const s = chatwatch.stats().phonelink;
    assert.equal(s.unchecked, 1);
    assert.match(s.why, /Too many links/);
  } finally { setOpts(null); }
});

test('joining a Roblox game after its chat was read changes the overlay at once, and so does leaving', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-roblox-'));
  const was = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  const states = [];
  setOpts({ log: () => {}, onState: (st) => states.push(st) });
  try {
    const logs = path.join(dir, 'Roblox', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const log = path.join(logs, '0.0.1_test_Player_last.log');
    fs.writeFileSync(log, '2026-10-09 [FLog::Output] Roblox app started\n');
    await chatwatch._test.followLog();
    onMessage({ app: 'roblox', win: [0, 0, 1000, 700], area: [0, 0, 450, 350], lines: [{ t: '[Player2]: hi', x: 24, y: 70, w: 120, h: 20 }] });
    assert.equal(states.at(-1).inGame, false);
    const n = states.length;
    fs.appendFileSync(log, "2026-10-09 [FLog::Output] ! Joining game 'x' place 123 at 10.0.0.1\n");
    await chatwatch._test.followLog();
    assert.equal(states.length, n + 1, 'a new state, without a new message');
    assert.equal(states.at(-1).inGame, true);
    fs.appendFileSync(log, '2026-10-09 [FLog::SingleSurfaceApp] leaveUGCGameInternal\n');
    await chatwatch._test.followLog();
    assert.equal(states.at(-1).inGame, false);
  } finally {
    setOpts(null);
    if (was === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phone Link: a link check that failed after a site was marked is made again a minute later, not at every look', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = 0; let fails = false; let badge = 'yellow';
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  setOpts({ log: () => {}, onState: () => {}, api: async (p, body) => { asked++; if (fails) throw Object.assign(new Error('Too many links'), { status: 429 }); return { byUrl: Object.fromEntries(body.urls.map((u) => [u, verdictOf(badge, 'U25', 'Address uses: verify')(u)])) }; } });
  try {
    const msg = { text: 'Your order is ready, details at https://verify-parcel.example/again', x: 1, y: 2, w: 3, h: 4 };
    const look = async () => { judgeTexts('Corner Shop', [msg]); await tick(); return judgeTexts('Corner Shop', [msg]).length; };
    const before = chatwatch.stats().phonelink.unchecked;
    assert.equal(await look(), 1);
    fails = true; badge = null;
    chatwatch.forgetLinks();
    assert.equal(await look(), 1, 'not known yet');
    await look();
    assert.equal(asked, 2, 'not asked at every look');
    assert.equal(chatwatch.stats().phonelink.unchecked, before + 1);
    fails = false;
    t.mock.timers.tick(60001);
    assert.equal(await look(), 0, 'asked again, and gone');
    assert.deepEqual([asked, chatwatch.stats().phonelink.unchecked], [3, before]);
  } finally { setOpts(null); }
});

test('Phone Link: a site marked as safe loses its card at the next look, and gets it back when unmarked; counted once', async () => {
  let safe = false;
  const counts = [];
  let asked = 0;
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  setOpts({ log: () => {}, onState: () => {}, onCounted: (c) => counts.push(c), api: async (p, body) => { asked++; const v = verdictOf(safe ? null : 'yellow', 'U25', 'Address uses: verify'); return { byUrl: Object.fromEntries(body.urls.map((u) => [u, v(u)])) }; } });
  try {
    const msg = { text: 'Your order is ready, details at https://verify-parcel.example/marked', x: 1, y: 2, w: 3, h: 4 };
    const look = async () => { judgeTexts('Corner Shop', [msg]); await tick(); return judgeTexts('Corner Shop', [msg]).length; };
    assert.equal(await look(), 1);
    assert.equal(await look(), 1);
    assert.equal(asked, 1, 'asked once while nothing changed');
    safe = true;
    chatwatch.forgetLinks();
    assert.equal(await look(), 0, 'marked as safe');
    safe = false;
    chatwatch.forgetLinks();
    assert.equal(await look(), 1, 'unmarked');
    assert.equal(asked, 3);
    assert.equal(counts.filter((c) => c.flagged).length, 1);
    assert.equal(counts.reduce((n, c) => n + c.checked, 0), 1);
  } finally { setOpts(null); }
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', ...f.split('/')), 'utf8');
  assert.match(read('server/routes/scan.routes.js'), /postMessage\(\{ type: 'site-marked' \}\)/);
  assert.match(read('desktop/src/server.js'), /'site-marked'\) \{ if \(hooks\.onSiteMarked\)/);
  assert.match(read('desktop/src/main.js'), /onSiteMarked: \(\) => chatwatch\.forgetLinks\(\)/);
});

test('the warnings drawn are the strongest, then the newest', () => {
  const Module = require('module');
  const load = Module._load;
  Module._load = function (name, ...rest) { return name === 'electron' ? {} : load.call(this, name, ...rest); };
  let firstSix;
  try { ({ firstSix } = require('../desktop/src/chatoverlay')); } finally { Module._load = load; }
  const mild = (n) => ({ level: 'warn', link: true, n });
  const drawn = firstSix([mild(0), { level: 'danger', n: 1 }, mild(2), mild(3), { level: 'warn', n: 4 }, mild(5), mild(6), mild(7)]);
  assert.deepEqual(drawn.map((f) => f.n), [1, 4, 7, 6, 5, 3]);
});

/** The cards chat-page.js puts on a page of 1024 x 720, each 130 px tall: [title, top]. */
function drawCards(flags) {
  let onState;
  const shown = new Set();
  const element = () => ({ classList: { toggle() {} }, style: {}, offsetHeight: 130, appendChild(el) { shown.add(el); }, remove() { shown.delete(this); } });
  const named = {};
  const document = { body: {}, getElementById: (id) => named[id] || (named[id] = element()), createElement: element };
  const window = { SentinelMasks: { svg: () => '' }, sentinelChat: { onState: (f) => { onState = f; } }, innerWidth: 1024, innerHeight: 720 };
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'pages', 'chat-page.js'), 'utf8'), { window, document, Map, Math, Boolean, String });
  const state = { app: 'phonelink', indicator: true, flags: flags.map((f) => ({ family: 'scam', detail: '', advice: '', ...f, rect: { x: 300, y: f.y, w: 400, h: 60 } })) };
  onState(state); onState(state);   // a second look moves nothing
  return [...shown].map((el) => [/<b>(.*?)<\/b>/.exec(el.innerHTML)[1], Number(/top:(-?\d+)px/.exec(el.style.cssText)[1])]);
}
test('a caution gives way: a real warning stands at its own text, and no card lies on another', () => {
  assert.deepEqual(drawCards([{ title: 'red', level: 'danger', y: 200 }, { title: 'yellow', level: 'warn', mild: true, y: 140 }]), [['red', 200]], 'no room beside the red one');
  assert.deepEqual(drawCards([{ title: 'red', level: 'danger', y: 300 }, { title: 'yellow', level: 'warn', mild: true, y: 100 }]), [['red', 300], ['yellow', 100]]);
  // Two cautions close together are both seen: the second goes round the first.
  const two = drawCards([{ title: 'new', level: 'warn', mild: true, y: 280 }, { title: 'old', level: 'warn', mild: true, y: 200 }]).sort((a, b) => a[1] - b[1]);
  assert.deepEqual(two.map((c) => c[0]), ['old', 'new']);
  assert.ok(two[1][1] >= two[0][1] + 138, JSON.stringify(two));
  // At the bottom of the window the second goes above the first, where it used to be pushed back onto it.
  const low = drawCards([{ title: 'red', level: 'danger', y: 690 }, { title: 'orange', level: 'warn', y: 640 }, { title: 'orange 2', level: 'warn', y: 620 }]).sort((a, b) => a[1] - b[1]);
  assert.equal(low.length, 3);
  for (let i = 1; i < low.length; i++) assert.ok(low[i][1] >= low[i - 1][1] + 138, JSON.stringify(low));
});
