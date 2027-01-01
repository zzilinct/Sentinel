'use strict';
/* The Windows app's first minutes, and what its cards let a person do about a bad file, page or site. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

test('the app opens on Start scanning until someone has signed in; a browser always gets the form', () => {
  const boot = read('web', 'assets', 'js', 'boot.js');
  const at = boot.indexOf('(function () {\n  if (!window.sentinelDesktop || !window.sentinelDesktop.liveStart');
  const rule = boot.slice(at, boot.indexOf('})();', at) + 5);
  const first = (search, { desktop = true, signedIn = false, pathname = '/login' } = {}) => {
    const dataset = {};
    vm.runInNewContext(rule, { window: desktop ? { sentinelDesktop: { liveStart() {} } } : {}, location: { pathname, search }, URLSearchParams, document: { documentElement: { dataset } },
      localStorage: { getItem: () => (signedIn ? '1' : null) } });
    return 'start' in dataset;
  };
  assert.equal(first('?next=%2Fapp'), true);
  assert.equal(first('', { signedIn: true }), false, 'someone who signed out finds the form');
  assert.equal(first('?start=1', { signedIn: true }), true, 'and can still go without');
  assert.equal(first('', { desktop: false }), false);
  assert.equal(first('', { pathname: '/signup' }), false);
  for (const q of ['?signin=1', '?created=1', '?error=x', '?mfa=x', '?plan=pro']) assert.equal(first(q), false, q);
});

test('Start scanning needs no account: the app starts it with its own, and the page asks the app what is true', () => {
  assert.match(read('desktop', 'src', 'main.js'), /return store\.getSecret\('token'\) \|\| store\.getSecret\('deviceToken'\) \|\| null;/);
  const auth = read('web', 'assets', 'js', 'auth.js');
  assert.match(auth, /await desktop\.liveStart\(\)/);
  assert.match(auth, /on = Boolean\(live && live\.enabled && live\.active\)/, '"is scanning" only when it is');
});

test('a server that cannot send email never promises one', () => {
  assert.match(read('web', 'assets', 'js', 'reset.js'), /if \(c\.verificationAvailable\) return;/);
  assert.match(read('web', 'forgot.html'), /data-no-mail hidden/);
  assert.doesNotMatch(read('web', 'signup.html'), /link we send/);
  assert.match(read('web', 'assets', 'js', 'auth.js'), /if \(res\.verification === 'sent'\) q\.set\('mail', '1'\);/);
});

test('Move to Recycle Bin takes only the file that was checked', async () => {
  const { trashChecked } = require('../desktop/src/scanmenu');
  const { hashStream } = require('../desktop/src/downloads');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-trash-'));
  const file = path.join(dir, 'invoice.txt');
  try {
    fs.writeFileSync(file, 'the file that was checked');
    const checked = { file, sha256: await hashStream(file) };
    const moved = [];
    assert.deepEqual(await trashChecked(checked, async (f) => { moved.push(f); }), { ok: true });
    assert.deepEqual(moved, [path.resolve(file)]);
    assert.deepEqual(await trashChecked(checked, async () => { throw new Error('no Recycle Bin here'); }), { ok: false });
    fs.writeFileSync(file, 'another file under the same name');
    assert.deepEqual(await trashChecked(checked, async (f) => { moved.push(f); }), { ok: false, changed: true });
    fs.unlinkSync(file);
    assert.deepEqual(await trashChecked(checked, async (f) => { moved.push(f); }), { ok: false, changed: true });
    assert.deepEqual(await trashChecked(null, async (f) => { moved.push(f); }), { ok: false });
    assert.equal(moved.length, 1, 'a changed, missing or unnamed file is left alone');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the warning card and its notification speak the plain words, each once', () => {
  const main = read('desktop', 'src', 'main.js');
  assert.match(main, /reasons: \[\.\.\.new Set\(\(v\.reasons \|\| \[\]\)\.map\(\(r\) => r\.plain \|\| r\.text\)\)\]\.slice\(0, 4\)/);
  assert.match(main, /first \? first\.plain \|\| first\.text/);
});
