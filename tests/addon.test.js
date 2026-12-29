'use strict';
// Settings, Browser add-on: where its links may lead (desktop/src/addon.js), and what the row says about each browser
// on this computer, never more than is known.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { links } = require('../desktop/src/addon');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const app = require('./fixtures').appScript().replace(/\r\n/g, '\n');
const fn = (name) => { const a = app.indexOf(`function ${name}(`); assert.ok(a >= 0, name); return app.slice(a, app.indexOf('\n  }\n', a) + 4); };
const { addonRows, addonSays } = new Function('ago', `${app.match(/const addonFresh = .*;/)[0]}\n${fn('addonRows')}\n${fn('addonSays')}\nreturn { addonRows, addonSays };`)(() => '5m ago');

test('add-on: only a link on the browser\'s own store, or our signed Firefox file, is used', () => {
  const none = { chrome: '', edge: '', firefox: '', brave: '' };
  const brand = JSON.parse(read('brand.json')).addon;
  assert.deepEqual(Object.keys(brand), ['chrome', 'edge', 'firefox']);
  for (const [id, url] of Object.entries(brand)) assert.equal(links(brand)[id], url, `brand.json ${id} is empty or a link that is used`);
  assert.deepEqual(links(), none);
  assert.deepEqual(links({ chrome: 5, edge: null, firefox: 'soon' }), none);
  const good = { chrome: 'https://chromewebstore.google.com/detail/sentinel/abc', edge: 'https://microsoftedge.microsoft.com/addons/detail/sentinel/abc', firefox: 'https://addons.mozilla.org/firefox/addon/sentinel/' };
  assert.deepEqual(links(good), { ...good, brave: good.chrome }, 'Brave uses the Chrome link');
  const file = 'https://github.com/zzilinct/Sentinel/releases/latest/download/sentinel.xpi';
  assert.equal(links({ firefox: file }).firefox, file);
  for (const bad of ['http://addons.mozilla.org/x', 'https://addons.mozilla.org.example.com/x', 'https://addons.mozilla.org@example.com/x', 'https://addons.mozilla.org:8443/x',
    'https://github.com/someone/Sentinel/releases/x', 'https://github.com/zzilinct/Sentinel/releases/../../../someone/x', 'javascript:alert(1)', '--flag https://addons.mozilla.org/']) {
    assert.equal(links({ firefox: bad }).firefox, '', bad);
  }
  assert.equal(links({ chrome: good.firefox }).chrome, '', 'a store link of another browser');
});

const B = { chrome: 'Google Chrome', edge: 'Microsoft Edge', brave: 'Brave', firefox: 'Firefox', vivaldi: 'Vivaldi', opera: 'Opera', librewolf: 'LibreWolf' };
const info = (ids, over = {}) => ({ embeddedServer: true, browsers: { installed: ids.map((id) => ({ id, name: B[id] })) }, addon: { links: links({ firefox: 'https://addons.mozilla.org/x', ...over.links }), heard: over.heard || [] }, ...over.info });
const add = (device) => ({ kind: 'extension', device, createdAt: 1, lastSeenAt: Date.now() - 60000 });
const DAY = 24 * 60 * 60 * 1000;
const old = (device, days = 12) => ({ ...add(device), lastSeenAt: Date.now() - days * DAY - 60000 });
const states = (i, s) => Object.fromEntries(addonRows(i, s).map((r) => [r.id, r.state]));

test('add-on: "connected" only for a browser it can be tied to', () => {
  assert.deepEqual(states(info(['chrome', 'edge', 'firefox', 'opera']), [add('Edge on Windows')]), { chrome: 'none', edge: 'connected', firefox: 'none' }, 'and only the browsers it is made for');
  assert.deepEqual(states(info(['chrome', 'edge']), [{ ...add('Edge on Windows'), kind: 'web' }]), { chrome: 'none', edge: 'none' }, 'a browser signed in is not an add-on');
  assert.deepEqual(states(info(['edge']), [add('Edge on macOS')]), { edge: 'none' });
  assert.deepEqual(states(info(['chrome', 'brave']), [add('Chrome on Windows')]), { chrome: 'unsure', brave: 'unsure' });
  assert.deepEqual(states(info(['chrome', 'brave'], { heard: ['brave'] }), [add('Chrome on Windows')]), { chrome: 'none', brave: 'connected' });
  assert.deepEqual(states(info(['chrome', 'brave'], { heard: ['brave'] }), [add('Chrome on Windows'), add('Chrome on Windows')]), { chrome: 'unsure', brave: 'connected' });
  assert.deepEqual(states(info(['chrome', 'vivaldi'], { heard: ['chrome'] }), [add('Chrome on Windows')]), { chrome: 'unsure' }, 'Vivaldi says it is Chrome');
  assert.deepEqual(states(info(['firefox', 'librewolf'], { heard: ['firefox'] }), [add('Firefox on Windows')]), { firefox: 'unsure' });
  assert.deepEqual(states(info(['brave'], { heard: ['brave'] }), []), { brave: 'none' }, 'signed out since');
  assert.deepEqual(states(info(['firefox'], { info: { embeddedServer: false } }), [add('Firefox on Windows')]), { firefox: 'account' });
  assert.deepEqual(states(info(['firefox']), null), { firefox: 'unknown' });
  assert.deepEqual(addonRows({}, []), [], 'the browsers are not known yet');
});

test('add-on: what each state says, word for word', () => {
  const say = (i, s) => addonRows(i, s).map((r) => `${r.short}: ${addonSays(r)}`);
  assert.deepEqual(say(info(['chrome', 'edge', 'brave', 'firefox'], { links: { firefox: '' } }), []), [
    'Chrome: Not in the browser\'s store yet.', 'Edge: Not in the browser\'s store yet.', 'Brave: Not in the browser\'s store yet.', 'Firefox: Not ready yet: Firefox must sign it first.']);
  assert.deepEqual(say(info(['firefox']), []), ['Firefox: No add-on connected.']);
  assert.deepEqual(say(info(['firefox']), null), ['Firefox: Sentinel could not look up whether an add-on is connected.']);
  assert.deepEqual(say(info(['edge']), [add('Edge on Windows')]), ['Edge: Connected. Last active 5m ago.']);
  assert.deepEqual(say(info(['chrome', 'brave']), [add('Chrome on Windows')])[0], 'Chrome: An add-on is connected in Google Chrome or Brave. Sentinel cannot tell which.');
  assert.deepEqual(say(info(['firefox'], { info: { embeddedServer: false } }), [add('Firefox on Windows')]), ['Firefox: An add-on in Firefox is signed in to your account. It may be on another computer.']);
});

test('add-on: one not active for a day is "last seen", also when it was heard since the app started, and still keeps the Overview\'s card away', () => {
  const say = (i, s) => addonRows(i, s).map((r) => `${r.old}: ${addonSays(r)}`);
  const day = new Date(Date.now() - 12 * DAY - 60000).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
  assert.deepEqual(say(info(['edge']), [old('Edge on Windows')]), [`true: Last seen on ${day}.`]);
  for (const id of ['edge', 'firefox', 'brave', 'chrome']) {
    const s = old(`${{ edge: 'Edge', firefox: 'Firefox' }[id] || 'Chrome'} on Windows`);
    assert.deepEqual(say(info([id], { heard: [id === 'edge' ? 'msedge' : id] }), [s]), [`true: Last seen on ${day}.`], `${id}, heard before, then silent`);
  }
  assert.deepEqual(say(info(['edge']), [old('Edge on Windows'), add('Edge on Windows')]), ['false: Connected. Last active 5m ago.'], 'an old sign-in beside a live one');
  assert.deepEqual(say(info(['chrome', 'brave']), [old('Chrome on Windows')])[1], `true: An add-on in Google Chrome or Brave was last seen on ${day}. Sentinel cannot tell which.`);
  assert.deepEqual(say(info(['firefox'], { info: { embeddedServer: false } }), [old('Firefox on Windows')]), [`true: An add-on in Firefox, signed in to your account, was last seen on ${day}.`]);
});

test('add-on: any add-on signed in, however old, keeps the Overview\'s card away', async () => {
  const ask = async (sessions) => {
    let asks = 0;
    const askAddon = new Function('desktop', 'asked', 'addonRows', 'addonSessions', 'askOnce', 'navigate', `return async ${fn('askAddon')}`)(
      { openAddon() {}, info: async () => info(['firefox']) }, () => false, addonRows, async () => sessions, () => { asks++; }, () => {});
    await askAddon({ isConnected: true });
    return asks;
  };
  assert.equal(await ask([]), 1);
  assert.equal(await ask([{ ...add('Firefox on Windows'), kind: 'web' }]), 1);
  assert.equal(await ask([add('Firefox on Windows')]), 0);
  assert.equal(await ask([old('Firefox on Windows', 80)]), 0);
  assert.equal(await ask(null), 0, 'not known: not asked');
});

test('add-on: the page names a browser, the app supplies the address', () => {
  const main = read('desktop/src/main.js');
  assert.match(read('desktop/src/preload.js'), /openAddon: \(id\) => ipcRenderer\.invoke\('sentinel:addon-open', String\(id\)\)/);
  assert.match(main, /handle\('sentinel:addon-open', \(id\) => \{[^}]*Object\.hasOwn\(all, id\) \|\| !all\[id\]\) throw[^}]*browsers\.openIn\(id, all\[id\]\);/);
  assert.match(read('desktop/src/browsers.js'), /async function openIn\(id, url\) \{[\s\S]{0,220}return launch\(b, \[url\]\);/);
  assert.match(main, /addon: \{ links: addonLinks\(\), heard: handover\.heard\(\) \}/);
});

test('add-on: an extra, never a need, with no numbers promised', () => {
  const at = app.indexOf("id: 'browser-addon'");
  const words = app.slice(at, app.indexOf("appSwitch({ id: 'copied-links'", at)) + fn('askAddon');
  assert.match(words, /An optional extra\. Sentinel works without it\./);
  assert.match(words, /need Pro or higher/);
  assert.match(words, /Firefox then asks your permission before the add-on reads email/);
  assert.match(words, /checks nothing until you have said yes to what it reads, also when it says connected here/);
  assert.match(words, /'Not tried yet:', 'the inboxes of Gmail and Outlook, on the real sites\.'/);
  assert.doesNotMatch(words, /\d ?%|percent|\u2014/);
  assert.match(fn('askAddon'), /asked\('addon'\)[\s\S]*some\(\(r\) => r\.link\)[\s\S]*s\.kind === 'extension'/, 'only with a link, only while none is connected, never twice');
});
