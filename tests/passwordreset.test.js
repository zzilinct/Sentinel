'use strict';
/**
 * A forgotten password in the Windows app: Windows confirms the person, the app's own server makes a link, and nobody
 * else gets one. Each way someone could misuse it has its own test.
 */
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');
const { execFile } = require('child_process');
const { client, startApp } = require('./fixtures');
const passwordreset = require('../desktop/src/passwordreset');
const parentlock = require('../desktop/src/parentlock');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const OLD = 'Willow-harbour-83Pn';
const NEW = 'Copper-meadow-51Qt';
const KEY = { 'X-Sentinel-Device': 'key-of-this-start' };

let app, config, db, A;
test.before(async () => {
  app = await startApp();
  config = require('../server/config');
  A = require('../server/lib/auth');
  db = A.db;
  config.deviceAccounts = true;
  config.deviceKey = KEY['X-Sentinel-Device'];
});
test.after(() => app.server.close());

let n = 0;
async function person() {
  const email = `forgot${++n}_${Date.now()}@example.com`;
  const c = client(app.base);
  assert.equal((await c.post('/api/v1/auth/signup', { email, password: OLD, firstName: 'Ada', ageConfirmed: true, termsAccepted: true })).status, 201);
  return { email, c, row: () => A.uq.byEmail.get(email) };
}
const login = (c, email, password) => c.post('/api/v1/auth/login', { email, password });
const askLink = (body, options) => client(app.base).post('/api/v1/auth/device-reset', body, options);
const links = () => db.prepare('SELECT COUNT(*) AS n FROM password_resets').get().n;

/** The main process's side, with Windows' answer and the rest as stand-ins that write down what was asked. */
function door(said, { guard = () => {}, issue = async () => 'token' } = {}) {
  const did = [];
  return { did, ask: passwordreset.create({ guard, confirm: async () => { did.push('confirm'); return typeof said === 'function' ? said() : said; },
    issue: async (email) => { did.push(`issue ${email}`); return issue(email); }, open: async (p) => { did.push(`open ${p}`); } }) };
}

test('confirmed by Windows: a new password, every session and older link ended, and the change is there to see', async () => {
  const { email, c } = await person();
  await login(c, email, OLD);
  const addon = (await c.post('/api/v1/auth/client-token', { client: 'extension' })).data.token;
  const older = (await askLink({ email }, { headers: KEY })).data.token;
  let opened = '';
  const ask = passwordreset.create({ guard() {}, confirm: async () => 'Verified', issue: async (e) => (await askLink({ email: e }, { headers: KEY })).data.token, open: async (p) => { opened = p; } });
  assert.deepEqual(await ask(` ${email.toUpperCase()} `), { ok: true });
  const token = new URL(opened, 'http://x').searchParams.get('token');
  assert.ok(token && token !== older);
  const life = db.prepare('SELECT expires_at - created_at AS ms FROM password_resets WHERE token_hash = ?').get(A.sha256(token)).ms;
  assert.ok(life > 0 && life <= 10 * 60 * 1000 + 1000, 'a link for ten minutes');

  const page = client(app.base);
  assert.equal((await page.post('/api/v1/auth/reset', { token, password: 'short' })).status, 400, 'the usual rules for a password stand');
  assert.equal((await page.post('/api/v1/auth/reset', { token, password: NEW })).status, 200);
  assert.equal((await c.get('/api/v1/auth/me')).status, 401, 'the browser is signed out');
  assert.equal((await fetch(`${app.base}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${addon}` } })).status, 401, 'and the add-on');
  for (const used of [token, older]) assert.equal((await page.post('/api/v1/auth/reset', { token: used, password: 'Another-pass-long-9' })).status, 400, 'no link works again');
  assert.equal((await login(client(app.base), email, OLD)).status, 401);
  assert.equal((await login(c, email, NEW)).status, 200);
  const { passwords } = (await c.get('/api/v1/account/sessions')).data;
  assert.equal(passwords.length, 1);
  assert.equal(passwords[0].inApp, true);
  assert.match(read('web', 'assets', 'js', 'app', 'settings.js'), /If one of these was not you/);
});

test('another person at an unlocked computer: anything but yes from Windows, and nothing is looked up, made or changed', async () => {
  for (const [said, code] of [['Canceled', 'refused'], ['RetriesExhausted', 'refused'], ['DeviceNotPresent', 'no-pin'], ['NotConfiguredForUser', 'no-pin'], ['DisabledByPolicy', 'failed'], ['DeviceBusy', 'failed'],
    ['Failed', 'failed'], ['', 'failed'], ['verified', 'failed'], ['Verified\nFailed', 'failed'], [undefined, 'failed'], [() => { throw new Error('no PowerShell'); }, 'failed']]) {
    const d = door(said);
    assert.deepEqual(await d.ask('ada@example.com'), { ok: false, code }, String(said));
    assert.deepEqual(d.did, ['confirm'], String(said));
  }
});

test('which addresses have an account is said only after Windows confirmed', async () => {
  const d = door('Verified', { issue: async () => null });
  assert.deepEqual(await d.ask('nobody@example.com'), { ok: false, code: 'no-account' });
  assert.deepEqual(d.did, ['confirm', 'issue nobody@example.com']);
  assert.deepEqual(await door('Verified').ask('not an address'), { ok: false, code: 'address' });
  const { email } = await person();
  const there = await askLink({ email });
  const not = await askLink({ email: 'nobody@example.com' });
  assert.equal(there.status, 403);
  assert.deepEqual([there.status, there.data], [not.status, not.data], 'without the key, the same answer for every address');
});

test('pressing twice asks Windows once', async () => {
  let yes;
  const d = door(() => new Promise((r) => { yes = r; }));
  const first = d.ask('ada@example.com');
  assert.deepEqual(await d.ask('ada@example.com'), { ok: false, code: 'asking' });
  yes('Canceled');
  await first;
  assert.deepEqual(d.did, ['confirm']);
});

test('a web page, an add-on, another program or another Windows account gets no link from the local address', async () => {
  const { email, c } = await person();
  await login(c, email, OLD);
  const before = links();
  const refused = async (what, r) => { assert.equal((await r).status, 403, what); };
  await refused('a web page', askLink({ email }, { origin: 'https://example.com', headers: KEY }));
  await refused('an add-on', askLink({ email }, { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }));
  await refused('Sentinel\'s own page in a browser, signed in', c.post('/api/v1/auth/device-reset', { email }));
  await refused('another program, or another Windows account, guessing', askLink({ email }, { headers: { 'X-Sentinel-Device': 'another' } }));
  config.deviceKey = '';
  await refused('a server that was given no key', askLink({ email }, { headers: { 'X-Sentinel-Device': '' } }));
  config.deviceKey = KEY['X-Sentinel-Device'];
  // A browser asks first whether a page may send the key's header: no.
  const pre = await fetch(`${app.base}/api/v1/auth/device-reset`, { method: 'OPTIONS', headers: { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' } });
  assert.doesNotMatch(pre.headers.get('access-control-allow-headers') || '', /x-sentinel-device/i);
  assert.equal(links(), before);
  config.deviceAccounts = false;
  assert.equal((await askLink({ email }, { headers: KEY })).status, 404, 'the website has no such way in');
  config.deviceAccounts = true;
});

test('a phone on the network: refused even with the key, and the app listens on this computer alone', async () => {
  const { email } = await person();
  const security = require('../server/lib/security');
  const before = links();
  config.trustProxy = true;   // the test's way to arrive from another address
  try { assert.equal((await askLink({ email }, { headers: { ...KEY, 'X-Forwarded-For': '192.168.1.20' } })).status, 403); } finally { config.trustProxy = false; }
  assert.equal(links(), before);
  assert.equal(security.clientIp({ headers: { 'x-forwarded-for': '127.0.0.1' }, socket: { remoteAddress: '192.168.1.20' } }), '192.168.1.20', 'a made-up forwarded address counts for nothing');
  assert.match(read('desktop', 'src', 'server-host.js'), /process\.env\.HOST = '127\.0\.0\.1';/);
  // A name of a stranger's own, pointed at this computer.
  const port = new URL(app.base).port;
  const status = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/v1/auth/device-reset', headers: { Host: `evil.example:${port}`, ...KEY } }, (res) => { res.resume(); resolve(res.statusCode); });
    r.on('error', reject); r.end('{}');
  });
  assert.equal(status, 421);
});

test('the app answers only its own window on its own address', () => {
  const main = read('desktop', 'src', 'main.js');
  assert.match(main, /handle\('sentinel:reset-password', \(email\) => \(embedded && process\.platform === 'win32' \? askPasswordReset\(email\) : \{ ok: false, code: 'failed' \}\)\);/, 'with the ordinary check of who calls');
  const at = main.indexOf('function trusted(event) {');
  const win = {};
  const trusted = vm.runInNewContext(`${main.slice(at, main.indexOf('\n}', at) + 2)}; trusted`, { ORIGIN: 'http://127.0.0.1:47821', URL, win, BrowserWindow: { fromWebContents: (s) => s } });
  assert.equal(trusted({ sender: win, senderFrame: { url: 'http://127.0.0.1:47821/forgot' } }), true);
  for (const url of ['https://example.com/forgot', 'http://127.0.0.1:47822/forgot', 'http://127.0.0.1:47821@example.com/', 'file:///C:/forgot.html']) assert.equal(trusted({ sender: win, senderFrame: { url } }), false, url);
  assert.equal(trusted({ sender: {}, senderFrame: { url: 'http://127.0.0.1:47821/forgot' } }), false, 'another window');
});

test('with the parent lock on, the PIN comes before Windows is asked', async () => {
  const kept = {};
  const lock = parentlock.create({ get: (k, d) => (kept[k] === undefined ? d : kept[k]), set: (k, v) => { kept[k] = v; } });
  lock.set('4821');
  const guard = () => { lock.guard('a new Sentinel password', true, ['ask for', 'Asked for']); lock.relock(); };
  const d = door('Verified', { guard });
  assert.deepEqual(await d.ask('ada@example.com'), { ok: false, code: 'locked' });
  assert.deepEqual(d.did, []);
  lock.unlock('4821');
  assert.deepEqual(await d.ask('ada@example.com'), { ok: true });
  assert.equal(lock.locked(), true, 'the PIN opened this and nothing else');
  lock.unlock('4821');
  assert.ok(lock.status().record.some((e) => e.text === 'Tried to ask for a new Sentinel password without the PIN'));
  assert.match(read('desktop', 'src', 'main.js'), /guard: \(\) => \{ lock\.guard\('a new Sentinel password', true, \['ask for', 'Asked for'\]\); lock\.relock\(\);/);
});

test('two-step sign-in stays on, and the address is not called confirmed', async () => {
  const { email, row } = await person();
  A.uq.setTotp.run(A.encryptSecret(require('../server/lib/security').newTotpSecret()), 1, row().id);
  const { token } = (await askLink({ email }, { headers: KEY })).data;
  assert.equal((await client(app.base).post('/api/v1/auth/reset', { token, password: NEW })).status, 200);
  assert.equal(row().totp_enabled, 1);
  assert.equal(row().email_verified_at, null);
  const r = await login(client(app.base), email, NEW);
  assert.equal(r.data.twoFactorRequired, true);
  assert.equal(r.headers.get('set-cookie'), null);
});

test('the computer\'s own account never gets a password', async () => {
  assert.equal((await client(app.base).post('/api/v1/auth/device', {}, { headers: KEY })).status, 200);
  assert.deepEqual((await askLink({ email: ' This-Computer@sentinel.local ' }, { headers: KEY })).data, { token: null });
});

test('the page offers it only in the app; a browser keeps the plain truth', () => {
  const js = read('web', 'assets', 'js', 'reset.js');
  assert.match(js, /if \(info && info\.embeddedServer && info\.platform === 'win32'\)/);
  assert.match(js, /Sentinel cannot send emails yet, so it cannot send you a link to choose a new password\./);
  assert.match(read('web', 'forgot.html'), /<p class="auth__fine" data-windows hidden>/);
});

// The real script, on GitHub's Windows machines only: they have no PIN, so Windows must be reached and must not say yes.
// Never on a person's computer, where it would put a box on the screen.
test('the script reaches Windows, and a computer without a PIN gets no yes', { skip: !(process.env.GITHUB_ACTIONS && process.platform === 'win32') }, async () => {
  const said = await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(passwordreset.SCRIPT, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 60000 }, (err, out) => (err ? reject(err) : resolve(String(out).trim()))));
  console.log(`Windows said: ${said}`);
  assert.match(said, /^(DeviceNotPresent|NotConfiguredForUser|DisabledByPolicy)$/);
});
