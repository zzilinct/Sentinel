'use strict';
/**
 * The companion in a real Firefox beside the installed app, for scripts/live-glue.ps1 -Mode addon (a GitHub-hosted
 * desktop only, never a person's computer). Serves the stand-in Gmail at Gmail's own address, starts Firefox with the
 * Firefox package as a temporary add-on, pairs it with the app, and then waits for orders on 127.0.0.1:47950:
 *   /open?addon=0|1&rows=26|200&shift=0|1   the inbox, with the add-on's email protection off or on
 *   /state                                  how many rows there are, how many the add-on has marked, who has the focus
 * Scrolling, the front window and the pictures are the caller's.
 *   node scripts/live-addon.js <profile folder with a user.js>
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const { marionette, FIREFOX } = require('./verify-companion-firefox');
const { openssl } = require('./verify-web/_companion');

const APP = 'http://127.0.0.1:47821', GMAIL = 'mail.google.com', PORT = 47950;
const ADDON = path.join(__dirname, '..', 'desktop', 'companion-firefox');
const PAGES = path.join(__dirname, 'e2e-inbox');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A certificate for Gmail's address from an authority of our own, made for this run and trusted in this profile only.
 * With a self-signed one Firefox refused the page although the session asked it to accept such (run 52379736578).
 */
function certificates(dir) {
  const file = (n) => path.join(dir, n);
  const make = (name, lines, by) => {
    fs.writeFileSync(file(`${name}.cnf`), ['[req]', 'distinguished_name=dn', 'x509_extensions=ext', 'prompt=no', '[dn]', `CN=${name}`, '[ext]', ...lines].join('\n'));
    const r = spawnSync(openssl(), ['req', '-x509', '-config', file(`${name}.cnf`), '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '2', '-keyout', file(`${name}.key`), '-out', file(`${name}.pem`), ...(by ? ['-CA', file(`${by}.pem`), '-CAkey', file(`${by}.key`)] : [])], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`openssl could not make a certificate: ${r.stderr}`);
  };
  make('bench-authority', ['basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign']);
  make('gmail-stand-in', ['basicConstraints=critical,CA:FALSE', 'extendedKeyUsage=serverAuth', `subjectAltName=DNS:${GMAIL}`], 'bench-authority');
  return { key: fs.readFileSync(file('gmail-stand-in.key')), cert: fs.readFileSync(file('gmail-stand-in.pem')), authority: fs.readFileSync(file('bench-authority.pem'), 'utf8').replace(/-----[^-]+-----|\s/g, '') };
}

async function main() {
  const profile = process.argv[2];
  const { key, cert, authority } = certificates(profile);
  const sites = https.createServer({ key, cert }, (req, res) => {
    const js = req.url === '/glue.js';
    res.writeHead(200, { 'Content-Type': js ? 'text/javascript' : 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(PAGES, js ? 'glue.js' : 'mail/gmail.html')));
  });
  await new Promise((r) => sites.listen(0, '127.0.0.1', r));
  const mport = 2900 + Math.floor(Math.random() * 300);
  fs.appendFileSync(path.join(profile, 'user.js'), [
    ['marionette.port', mport],
    // Firefox as a person has it: none of the settings automation brings along, which could change how it scrolls.
    ['remote.prefs.recommended', false],
    // Gmail's address is this computer, on the port the server above got; nothing reaches the real one.
    ['network.dns.forceResolve', '127.0.0.1'], ['network.socket.forcePort', `443=${sites.address().port}`], ['network.trr.mode', 5],
    ['network.stricttransportsecurity.preloadlist', false], ['security.cert_pinning.enforcement_level', 0]
  ].map(([k, v]) => `\nuser_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join(''));
  spawn(FIREFOX, ['-no-remote', '-marionette', '-remote-allow-system-access', '-profile', profile], { stdio: 'ignore', env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  let m;
  for (let i = 0; i < 160 && !m; i++) { await sleep(500); m = await marionette(mport).catch(() => null); }
  if (!m) throw new Error('Firefox did not open its Marionette port');
  await m.send('WebDriver:NewSession', {});
  const run = async (script, args = []) => (await m.send('WebDriver:ExecuteAsyncScript', { script: `const done = arguments[arguments.length - 1], b = window.browser || (window.wrappedJSObject && window.wrappedJSObject.browser);\n(async () => { ${script} })().then(done, (e) => done({ error: String(e) }));`, args, sandbox: null })).value;

  const installed = await m.send('Addon:Install', { path: ADDON, temporary: true });
  await m.send('Marionette:SetContext', { value: 'chrome' });
  // Reading sites is asked of the person; here it is granted from the browser's side, as verify-companion-firefox.js does.
  const ext = (await m.send('WebDriver:ExecuteAsyncScript', {
    script: `const [id, authority, done] = arguments;
      (async () => {
        Cc['@mozilla.org/security/x509certdb;1'].getService(Ci.nsIX509CertDB).addCertFromBase64(authority, 'CT,,');
        const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
        const policy = WebExtensionPolicy.getByID(id);
        await ExtensionPermissions.add(id, { permissions: [], origins: ['<all_urls>'] }, policy.extension);
        return { host: policy.mozExtensionHostname, version: policy.extension.version };
      })().then(done, (e) => done({ error: String(e) }));`,
    args: [installed.value || installed, authority], sandbox: 'system'
  })).value;
  if (ext.error) throw new Error(`could not grant site access: ${ext.error}`);
  await m.send('Marionette:SetContext', { value: 'content' });

  // The add-on's own kind of token, as the app's connect page gets it (live-both.js).
  const json = { 'Content-Type': 'application/json', Origin: APP };
  const { token } = await (await fetch(`${APP}/api/v1/auth/device`, { method: 'POST', headers: json, body: '{}' })).json();
  const own = await (await fetch(`${APP}/api/v1/auth/client-token`, { method: 'POST', headers: { ...json, Cookie: `sentinel_session=${token}` }, body: JSON.stringify({ client: 'extension' }) })).json();
  if (!own.token) throw new Error('the app gave no token for the add-on');
  const options = async () => { await m.send('WebDriver:Navigate', { url: `moz-extension://${ext.host}/src/options.html` }); await sleep(1200); };
  await options();
  const paired = await run("await b.storage.local.set({ authToken: arguments[0] }); await b.storage.sync.set({ apiBase: arguments[1] }); const r = await b.runtime.sendMessage({ type: 'refresh' }); return { signedIn: Boolean(r && r.account && r.account.signedIn), plan: r && r.account && r.account.plan ? r.account.plan.id : null };", [own.token, APP]);
  if (!paired || !paired.signedIn) throw new Error(`the companion could not sign in: ${JSON.stringify(paired)}`);
  // Firefox's own question about email, answered yes from the browser's side; what the add-on is told before and after.
  const data = async () => (await run("return { list: (await b.permissions.getAll()).data_collection || null };")).list;
  const chrome = async (script, args) => {
    await m.send('Marionette:SetContext', { value: 'chrome' });
    const r = (await m.send('WebDriver:ExecuteAsyncScript', { script: `const [id, word, done] = arguments; (async () => { ${script} })().then(done, (e) => done({ error: String(e) }));`, args: [installed.value || installed, args || ''], sandbox: 'system' })).value;
    await m.send('Marionette:SetContext', { value: 'content' });
    return r;
  };
  const allow = (word) => chrome(`const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
    await ExtensionPermissions[word](id, { permissions: [], origins: [], data_collection: ['personalCommunications'] }, WebExtensionPolicy.getByID(id).extension); return true;`, word);
  const before = await data();
  // A page the add-on opened for itself would stand in front of the inbox.
  await sleep(3000);
  const here = (await m.send('WebDriver:GetWindowHandle')).value;
  const all = await m.send('WebDriver:GetWindowHandles');
  for (const h of (Array.isArray(all) ? all : all.value).filter((x) => x !== here)) { await m.send('WebDriver:SwitchToWindow', { handle: h, focus: false }); await m.send('WebDriver:CloseWindow'); }
  await m.send('WebDriver:SwitchToWindow', { handle: here, focus: true });

  // Email in a browser that has the switch on (it came by sync) but was not allowed to send it; then allowed, taken back,
  // and allowed again, on one open inbox that is never reloaded. Requests to the app are counted from the browser's side.
  await chrome(`Services.prefs.setStringPref('bench.asked', ''); Services.obs.addObserver({ observe(ch) { try { const u = ch.QueryInterface(Ci.nsIHttpChannel).URI; const w = /live\\/(email|batch)/.exec(u.filePath); if (w && u.port === 47821) Services.prefs.setStringPref('bench.asked', Services.prefs.getStringPref('bench.asked') + w[1] + ' '); } catch (e) {} } }, 'http-on-modify-request'); return true;`);
  const asked = async () => { const s = await chrome("const s = Services.prefs.getStringPref('bench.asked'); Services.prefs.setStringPref('bench.asked', ''); return s;"); const n = (w) => String(s).split(w).length - 1; return `emails asked ${n('email')}, links asked ${n('batch')}`; };
  const marks = () => run("return document.querySelectorAll('.sentinel-masks--mail').length;");
  const rest = (n) => run("const a = document.createElement('a'); a.href = 'https://parcels' + arguments[0] + '.example/track'; a.textContent = 'Track it'; document.body.append(a); a.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); return document.hasFocus();", [n]);
  await run("await b.storage.sync.set({ emailProtection: true }); return true;");
  await m.send('WebDriver:Navigate', { url: `https://${GMAIL}/mail/u/0/?rows=26&shift=0` });
  await asked();
  const step = async (name, n) => { await sleep(5000); const focus = await rest(n); await sleep(3000); console.log(`email permission ${name}: ${await marks()} marks, ${await asked()}, focus ${focus}`); };
  await step('never given', 1);
  for (const [i, word, name] of [[2, 'add', 'given'], [3, 'remove', 'taken back'], [4, 'add', 'given again']]) { const r = await allow(word); if (r !== true) console.log(JSON.stringify(r)); await step(name, i); }
  // The event itself, heard by a page of the add-on while only the email permission is taken back, and what its worker wrote.
  await options();
  const hear = () => run("const at = async () => (await b.storage.local.get('permissionsAt')).permissionsAt || 0; const was = await at(); let heard = 'nothing'; const f = (p) => { heard = JSON.stringify(p); }; b.permissions.onRemoved.addListener(f); window.addEventListener('bench-end', async () => { document.title = heard + ' | worker wrote ' + ((await at()) > was); }, { once: true }); return true;");
  await hear(); await sleep(1000);
  await allow('remove'); await sleep(3000);
  await run("window.dispatchEvent(new Event('bench-end')); return true;"); await sleep(500);
  console.log(`permissions.onRemoved with only email taken back: ${await run('return document.title;')}, left ${JSON.stringify(await data())}`);
  await allow('add');
  await options();
  console.log(`data permissions: before ${JSON.stringify(before)}, after ${JSON.stringify(await data())}`);

  const orders = {
    '/open': async (q) => {
      await options();
      const set = await run(`await b.storage.sync.set({ emailProtection: ${q.get('addon') === '1'} }); return b.storage.sync.get(['emailProtection', 'enabled', 'marksLevel']);`);
      await m.send('WebDriver:Navigate', { url: `https://${GMAIL}/mail/u/0/?rows=${Number(q.get('rows'))}&shift=${Number(q.get('shift'))}` });
      return set;
    },
    '/state': () => run("const rows = [...document.querySelectorAll('tr.zA')]; return { rows: rows.length, marked: rows.filter((r) => r.querySelector('.sentinel-masks')).length, twice: rows.filter((r) => r.querySelectorAll('.sentinel-masks').length > 1).length, focus: document.hasFocus(), dpr: devicePixelRatio };")
  };
  http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let said;
    try { said = orders[u.pathname] ? await orders[u.pathname](u.searchParams) : { error: 'no such order' }; } catch (e) { said = { error: String(e.message || e), page: await run('return document.documentURI.slice(0, 300);').catch(() => null) }; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(said));
  }).listen(PORT, '127.0.0.1', () => console.log(`ready: companion ${ext.version}, plan ${paired.plan}`));
}

main().catch((e) => { console.log(`failed: ${e.message}`); process.exit(1); });
