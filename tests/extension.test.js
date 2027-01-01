'use strict';
/**
 * The companion has to run in two engines from one codebase. These are the rules
 * that make that true, checked on the built packages. (scripts/verify-companion*.js
 * go further and drive real browsers; they need browsers installed, so they are
 * run by hand before a release rather than here.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'extension', 'src');

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const strip = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

let chromium;
let firefox;
test.before(() => {
  const log = console.log;
  console.log = () => {};
  try { require('../scripts/build-extension.js'); } finally { console.log = log; }
  chromium = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
  // The Firefox manifest only exists inside its archive; the desktop sync lays it out as a folder.
  require('../desktop/scripts/sync-shared.js');
  firefox = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'companion-firefox', 'manifest.json'), 'utf8'));
});

test('every script reaches the browser through the shared `ext` namespace, with promises', () => {
  // masks.js is shared with the site; background.firefox.js is generated from the files checked here.
  const scripts = walk(SRC).filter((f) => f.endsWith('.js') && !f.endsWith('masks.js') && !f.endsWith('background.firefox.js'));
  assert.ok(scripts.length >= 8);
  for (const file of scripts) {
    const code = strip(fs.readFileSync(file, 'utf8'));
    const rel = path.relative(ROOT, file);
    assert.doesNotMatch(code, /\bchrome\.(runtime|storage|tabs|action|alarms|notifications|contextMenus|webNavigation|permissions|scripting|windows)\b/, `${rel} uses a bare chrome.* API`);
    // (the one allowed mention is the shim itself: globalThis.browser.runtime ? ...)
    assert.doesNotMatch(code, /(?<!globalThis\.)\bbrowser\.(runtime|storage|tabs)\b/, `${rel} uses a bare browser.* API`);
    if (/\bext\./.test(code)) assert.match(code, /globalThis\.browser && globalThis\.browser\.runtime \? globalThis\.browser : globalThis\.chrome|import \{[^}]*\bext\b[^}]*\} from/, `${rel} uses ext without defining or importing it`);
    // Callback style does not exist on Firefox's promise namespace.
    assert.doesNotMatch(code, /ext\.runtime\.sendMessage\([^()]*,\s*\(?\w*\)?\s*=>/, `${rel} passes a callback to sendMessage`);
    assert.doesNotMatch(code, /ext\.storage\.(sync|local)\.(get|set)\([^()]*,\s*\(?\w*\)?\s*=>/, `${rel} passes a callback to storage`);
  }
});

test('content scripts find the masks in both engines', () => {
  // Firefox runs content scripts in a sandbox: globalThis is not the page's window.
  for (const name of ['serp.js', 'mail.js']) {
    const code = strip(fs.readFileSync(path.join(SRC, 'content', name), 'utf8'));
    assert.match(code, /globalThis\.SentinelMasks/, `${name} must read the masks from globalThis`);
    assert.doesNotMatch(code.replace(/globalThis\.SentinelMasks \|\| window\.SentinelMasks/g, ''), /window\.SentinelMasks/, `${name} reads the masks from window only`);
  }
});

test('the stores take the description: 132 characters at most (Chrome), and no other browser named (Edge)', () => {
  assert.ok(chromium.description.length <= 132, String(chromium.description.length));
  assert.doesNotMatch(chromium.description, /chrome|edge|brave|firefox/i);
});

test('the Chromium package is a Manifest V3 service-worker extension', () => {
  assert.equal(chromium.manifest_version, 3);
  assert.equal(chromium.background.service_worker, 'src/background.js');
  assert.equal(chromium.background.type, 'module');
  assert.ok(chromium.externally_connectable.matches.length >= 1);
  assert.equal(chromium.browser_specific_settings, undefined, 'no Firefox-only keys for Chromium to warn about');
});

test('the Firefox package is an event page with nothing Chromium-only in it', () => {
  assert.equal(firefox.manifest_version, 3);
  assert.equal(firefox.background.service_worker, undefined, 'Firefox has no extension service workers');
  assert.deepEqual(firefox.background.scripts, ['src/background.firefox.js']);
  assert.equal(firefox.background.type, undefined, 'one flattened classic script, no module loader needed');
  assert.equal(firefox.externally_connectable, undefined, 'Firefox does not support it');
  assert.equal(firefox.minimum_chrome_version, undefined);
  assert.match(firefox.browser_specific_settings.gecko.id, /^companion@/);
  assert.ok(firefox.browser_specific_settings.gecko.data_collection_permissions.required.length);
  assert.equal(firefox.options_ui.page, 'src/options.html');

  const bundle = fs.readFileSync(path.join(ROOT, 'desktop', 'companion-firefox', 'src', 'background.firefox.js'), 'utf8');
  assert.doesNotMatch(bundle, /^\s*(import|export)\s/m, 'a classic script cannot import or export');
  assert.doesNotThrow(() => new vm.Script(bundle, { filename: 'background.firefox.js' }), 'it parses as a classic script');
  // Every module background.js imports is in the flattened script, or Firefox stops at the first name it lacks (run 45921431220).
  const background = fs.readFileSync(path.join(SRC, 'background.js'), 'utf8');
  for (const [, file] of background.matchAll(/^import\s+[^;]*from\s+'\.\/lib\/([a-z]+)\.js';/gm)) {
    const exported = [...fs.readFileSync(path.join(SRC, 'lib', `${file}.js`), 'utf8').matchAll(/^export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/gm)].map((m) => m[1]);
    for (const name of exported.slice(0, 1)) assert.match(bundle, new RegExp(`(const|let|function|class)\\s+${name}\\b`), `lib/${file}.js is not in the Firefox bundle`);
  }
  assert.doesNotMatch(strip(bundle), /\bchrome\.(runtime|storage|tabs|action|alarms)\b/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'desktop', 'companion-firefox', 'src', 'background.js')), 'the service worker is not shipped to Firefox');
});

test('pairing works without externally_connectable, and Firefox is asked for site access', () => {
  for (const manifest of [chromium, firefox]) {
    const connect = manifest.content_scripts.find((c) => c.js.includes('src/content/connect.js'));
    assert.ok(connect, 'the /connect content script ships in both packages');
    assert.ok(connect.matches.some((m) => m.includes('/connect')));
  }
  const background = strip(fs.readFileSync(path.join(SRC, 'background.js'), 'utf8'));
  assert.match(background, /content_scripts[\s\S]{0,200}connect\.js/, 'trusted origins come from the connect content script, which both builds carry');
  assert.match(background, /if \(ext\.runtime\.onMessageExternal\)/, 'external messages are optional');
  const popup = strip(fs.readFileSync(path.join(SRC, 'popup.js'), 'utf8'));
  assert.match(popup, /permissions\.request\(\{ origins: \['<all_urls>'\] \}\)/, 'the popup asks for site access the first time');
});

test('the companion unwraps search engines\' links the way the desktop app does (Bing, Google /goto, ads, trackers)', () => {
  const vm = require('vm');
  const src = fs.readFileSync(path.join(SRC, 'content', 'serp.js'), 'utf8');
  const start = src.indexOf('function fromBase64');
  const end = src.indexOf('function isResult');
  assert.ok(start > 0 && end > start);
  const ctx = { URL, TextDecoder, atob: (s) => Buffer.from(s, 'base64').toString('latin1'), location: { href: 'https://www.bing.com/search?q=x', hostname: 'www.bing.com' },
    SEARCH_HOSTS: /(^|\.)(google|bing|duckduckgo|yahoo|brave|ecosia|startpage|mojeek|yandex|googleusercontent|gstatic)\.[a-z.]+$/ };
  vm.createContext(ctx);
  vm.runInContext(`${src.slice(start, end)}; this.realUrl = realUrl;`, ctx);
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const dest = 'https://cheap-pods.example/products/pro?currency=USD';
  const tracker = 'https://clickserve.dartsearch.net/link/click?&&ds_e_adid=1&ds_dest_url=https://shop.example/ip/pods?a=1&wl0=e';
  const cases = [
    [`https://www.bing.com/ck/a?!&&p=85&u=a1${b64('https://www.backmarket.com/en-us/l/airpods/1')}&ntb=1`, null, 'https://www.backmarket.com/en-us/l/airpods/1'],
    [`https://www.bing.com/aclk?ld=e8&u=${b64(encodeURIComponent(dest))}`, null, dest],
    [`https://www.bing.com/aclk?ld=e8&u=${b64(encodeURIComponent(tracker))}`, null, 'https://shop.example/ip/pods?a=1&wl0=e'],
    ['https://www.google.com/goto?url=CAESYwHrOzAV', { innerText: 'Contact Us PayPal https://www.paypal.com › cshelp › contact-us' }, 'https://www.paypal.com/cshelp/contact-us'],
    ['https://www.google.com/goto?url=X', { innerText: 'https://www.paypal.com › signin Deals https://cheap-pods.example › offers' }, 'https://cheap-pods.example/offers'],
    [`https://www.google.com/aclk?sa=l&adurl=${encodeURIComponent(dest)}`, null, dest],
    [`https://duckduckgo.com/l/?uddg=${encodeURIComponent('https://shop.example.net/x')}&rut=abc`, null, 'https://shop.example.net/x'],
    [`https://duckduckgo.com/y.js?ad_domain=cheap-pods.example&u3=${encodeURIComponent('https://www.bing.com/aclick?ld=x')}`, null, 'https://cheap-pods.example/']
  ];
  for (const [href, anchor, want] of cases) assert.equal(ctx.realUrl(href, anchor), want, href.slice(0, 60));
  // Inbox rows are sent as previews (one line, no links), as the desktop app sends them.
  const mail = fs.readFileSync(path.join(SRC, 'content', 'mail.js'), 'utf8');
  assert.equal((mail.match(/email: \{ key, preview: true,/g) || []).length, 2, 'Gmail and Outlook rows are previews');
  // The same answers as the desktop app's own unwrapping.
  const watch = require('../desktop/src/watch.js')._test;
  assert.equal(watch.unwrapResult(new URL(cases[0][0])).href, cases[0][2]);
  assert.equal(watch.unwrapResult(new URL(cases[3][0]), cases[3][1].innerText).href, cases[3][2]);
});

test('hovering a link: the real address behind redirect wrappers, a closed shadow root, and nothing listened to while the companion is off', () => {
  const src = fs.readFileSync(path.join(SRC, 'content', 'hover.js'), 'utf8');
  const start = src.indexOf('function realUrl');
  const end = src.indexOf('/* -------------------------------------------------------------- tip */');
  assert.ok(start > 0 && end > start);
  const ctx = { URL };
  vm.createContext(ctx);
  vm.runInContext(`${src.slice(start, end)}; this.realUrl = realUrl;`, ctx);
  const dest = 'https://paypa1-secure-login.com/account?x=1';
  const base = 'https://forum.example/thread/1';
  const cases = [
    [`https://www.google.com/url?q=${encodeURIComponent(dest)}&sa=D`, dest],
    [`https://l.facebook.com/l.php?u=${encodeURIComponent(dest)}&h=AT0`, dest],
    [`https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(dest)}&data=05`, dest],
    [`https://duckduckgo.com/l/?uddg=${encodeURIComponent(dest)}`, dest],
    ['/thread/2', 'https://forum.example/thread/2'],
    ['https://www.google.com/url?q=javascript:alert(1)', 'https://www.google.com/url?q=javascript:alert(1)'],
    ['javascript:alert(1)', null],
    ['mailto:a@b.example', null]
  ];
  for (const [href, want] of cases) assert.equal(ctx.realUrl(href, base), want, href.slice(0, 60));

  const code = strip(src);
  assert.match(code, /attachShadow\(\{ mode: 'closed' \}\)/);
  assert.match(code, /pointer-events:none/);
  assert.match(code, /prefers-reduced-motion/);
  assert.match(code, /globalThis\.SentinelMasks/);
  assert.doesNotMatch(code, /fetch\(/, 'engine calls stay in the background worker');
  // Listeners go on only once the settings say the companion is on, and come off with it.
  assert.match(code, /toggle\(Boolean\(settings\.enabled\)\)/);
  assert.match(code, /removeEventListener/);
  assert.match(code, /setTimeout\(\(\) => look\(a\), DWELL_MS\)/, 'one check per rest, not per mouse move');
  const top = chromium.content_scripts.find((c) => c.js.includes('src/content/hover.js'));
  assert.ok(top && !top.all_frames && top.js.includes('src/content/masks.js'), 'top frames, with the masks');
  const worker = fs.readFileSync(path.join(SRC, 'background.js'), 'utf8');
  const handler = worker.slice(worker.indexOf("async 'hover-check'"), worker.indexOf("async 'live-email'"));
  assert.match(handler, /fromPage\(sender\)/);
  assert.match(handler, /if \(!settings\.enabled\) return/);
  assert.match(handler, /localVerdict\(url\) \|\| \(!isPrivate && \(cacheGet\('research', key\) \|\| cacheGet\('quick', key\)\)\)/, 'the list comes first and only a normal window can reuse cached answers');
  assert.match(handler, /liveBatch\(\[url\], 'quick'/, 'then the fast check, which keeps to live scanning\'s own limits');
  // The link's words go along for X02 (a link that shows one site and opens another), capped, and never from a
  // private window; a verdict with words is cached apart from the one without.
  assert.match(handler, /const words = !isPrivate && typeof text === 'string' \? text\.replace\(\/\\s\+\/g, ' '\)\.trim\(\)\.slice\(0, 120\) : ''/);
  assert.match(handler, /const key = words \? `\$\{url\}\\n\$\{words\}` : url/);
  // Keyed by the trimmed address the scanner is sent (sendable()), so the scanner finds them.
  assert.match(worker, /if \(hints && hints\[url\] && !isPrivate\) sentHints\[s\] = hints\[url\];/);
  assert.match(worker, /private: isPrivate, \.\.\.withHints \}/);
  assert.match(code, /send\(\{ type: 'hover-check', url, text \}\)/);
});

test('the search overlay is a shadow-root overlay that never takes a click, and live hours are only spent on a tab in use', () => {
  const serp = strip(fs.readFileSync(path.join(SRC, 'content', 'serp.js'), 'utf8'));
  assert.match(serp, /attachShadow\(\{ mode: 'closed' \}\)/);
  assert.match(serp, /pointer-events:none/);
  assert.match(serp, /prefers-reduced-motion/);
  assert.match(serp, /visibilityState === 'visible' && document\.hasFocus\(\)/, 'a hidden or unfocused tab asks for nothing');
  assert.match(serp, /if \(!inUse\(\) && message && message\.type && message\.type\.startsWith\('live-'\)\) return/);
  // The content script renders verdicts; it never calls the scanner itself.
  assert.doesNotMatch(serp, /fetch\(/, 'engine calls stay in the background worker');
  assert.doesNotMatch(serp, /sentinel-mask--red[^'"]*['"]\s*\)/, 'red is never assigned by the page script');
});

test('before you pay: the scanner decides, the guard shows a quiet corner note with the words as text', () => {
  const bg = strip(fs.readFileSync(path.join(SRC, 'background.js'), 'utf8'));
  const guard = strip(fs.readFileSync(path.join(SRC, 'content', 'guard.js'), 'utf8'));
  assert.match(bg, /verdict = data\.pay \? \{ \.\.\.data\.verdict, pay: data\.pay \} : data\.verdict/, 'kept with the cached verdict');
  assert.match(bg, /payNote\(details\.tabId, details\.url, String\(verdict\.pay\.text\)\)/);
  assert.match(guard, /setTimeout\(\(\) => sendResponse\(\{ told: true \}\), 3000\);\s+return true;/, 'told once it has stood there');
  assert.match(guard, /msg\.type === 'sentinel:pay' && typeof msg\.text === 'string'/);
  assert.match(guard, /small: true,[\s\S]{0,80}title: 'Before you pay',[\s\S]{0,20}lead: text/, 'a corner note (alarm.js escapes lead), never a block');
});

test('the pay pause is declined on a page the companion flagged, kept only in that page', () => {
  const run = () => {
    let listener = null;
    const shown = [];
    const ctx = {
      chrome: { runtime: { id: 'me', onMessage: { addListener: (f) => { listener = f; } } } },
      document: { body: {}, documentElement: {}, addEventListener() {} },
      location: { hostname: 'shop.example' },
      SentinelAlarm: { show: (o) => shown.push(o.title), leave() {} }
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, 'content', 'guard.js'), 'utf8'), ctx);
    const send = (msg) => { let answer; listener(msg, { id: 'me' }, (r) => { answer = r; }); return answer; };
    return { send, shown };
  };
  const honest = run();
  assert.equal(honest.send({ type: 'sentinel:paypause', kind: 'gift' }), undefined);
  assert.deepEqual(honest.shown, ['A moment before you pay']);

  const flagged = run();
  flagged.send({ type: 'sentinel:flagged' });
  assert.equal(flagged.send({ type: 'sentinel:paypause', kind: 'crypto' }).flagged, true);
  assert.deepEqual(flagged.shown, [], 'nothing drawn over a flagged page');

  // The worker forgets a declined site, and finds a flagged sibling page in its cache by host (background.js).
  const bg = strip(fs.readFileSync(path.join(SRC, 'background.js'), 'utf8'));
  assert.match(bg, /if \(res && res\.flagged\) await sessionSet\(key, null\)/);
  assert.match(bg, /cacheForHost\(hostOf\(details\.url\), isFlagged\)\) return;/);
});

test('the warnings over an open page scroll instead of being cut in a small window', () => {
  const alarm = fs.readFileSync(path.join(SRC, 'content', 'alarm.js'), 'utf8');
  assert.equal(alarm, fs.readFileSync(path.join(SRC, 'content', 'alarm.page.js'), 'utf8'), 'alarm.page.js is a copy of alarm.js');
  assert.match(alarm, /\.wrap\{position:fixed;inset:0;display:flex;[^}]*overflow-y:auto/);
  assert.match(alarm, /\.panel\{width:min\(560px,100%\);margin:auto;/);
  assert.doesNotMatch(alarm, /\.wrap\{[^}]*place-items/, 'a centred grid cuts a tall panel at both ends');
});

test('a warning that is moved, restyled or drawn over puts itself back above the page, a few times, then says it is gone; an untouched one does nothing', () => {
  const page = (o) => {
    let tick = null, hit = null;
    const over = [], log = [];
    const on = {};
    const wrap = { open: false, up: false, matches() { return this.up; }, addEventListener: (t, f) => { on[t] = f; }, removeAttribute() { this.open = false; },
      showModal() { this.up = this.open = true; log.push('up'); }, close() { this.up = this.open = false; }, showPopover() { this.up = true; log.push('up'); }, hidePopover() { this.up = false; } };
    const root = { activeElement: null, addEventListener() {}, querySelectorAll: () => [], querySelector: (q) => (q === '.wrap' ? wrap : null) };
    class El { constructor() { this.dataset = {}; this.style = { set cssText(v) { El.at.css = v; } }; El.at = this; } getAttribute() { return this.css; } setAttribute(k, v) { this.css = v; }
      appendChild(n) { n.parentNode = this; } remove() { this.parentNode = null; wrap.up = false; } attachShadow() { return root; } }
    class Document { createElement() { return new El(); } }
    const html = new El();
    const document = Object.assign(new Document(), { documentElement: html, querySelectorAll: () => over, elementFromPoint: () => hit });
    const ctx = vm.createContext({ Element: El, Document, document, EventTarget: class {}, CSSStyleDeclaration: class {}, innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: false }), chrome: { storage: { local: { get: async () => ({}) } } },
      addEventListener() {}, setInterval: (f) => { tick = f; return 1; }, clearInterval: () => { tick = null; } });
    vm.runInContext(fs.readFileSync(path.join(SRC, 'content', 'alarm.js'), 'utf8'), ctx);
    let gone = 0;
    const ctl = ctx.SentinelAlarm.show({ title: 'x', gone: () => { gone++; }, ...o });
    const host = El.at;
    hit = host;
    return { host, wrap, over, log, on, ctl, tick: () => tick && tick(), running: () => Boolean(tick), gone: () => gone, cover: (el) => { hit = el; }, html };
  };
  const calm = page({});
  for (let i = 0; i < 20; i++) calm.tick();
  assert.deepEqual([calm.log.length, calm.gone()], [1, 0]);
  calm.ctl.close();
  assert.equal(calm.running(), false, 'closed by the person: nothing looks any more');

  for (const small of [false, true]) {
    const w = page({ small });
    const css = w.host.css;
    assert.match(css, /^all:initial!important;/, 'no style sheet of the page reaches the box');
    w.host.remove(); w.tick();
    assert.ok(w.host.parentNode === w.html && w.wrap.up, 'put back');
    w.host.css = 'opacity:0'; w.tick();
    assert.equal(w.host.css, css);
    w.over.push({}); w.tick(); w.tick();
    assert.equal(w.log.length, 4, 'above what the page opened, once for each time');
    w.wrap.up = false; w.tick();
    w.host.remove(); w.tick();
    assert.equal(w.gone(), 0);
    w.host.remove(); w.tick();
    assert.deepEqual([w.gone(), w.running()], [1, false]);
  }
  const blocked = page({});
  blocked.cover({}); blocked.tick();
  assert.equal(blocked.log.length, 2, 'something else under the middle of the window');
  blocked.wrap.close(); blocked.on.close();
  assert.ok(blocked.wrap.up, 'the browser\'s Escape does not take it away');
});

test('an inbox first opened in a background tab is checked once the person looks at it, not never', async () => {
  const src = fs.readFileSync(path.join(SRC, 'content', 'mail.js'), 'utf8');
  const timers = [];
  const on = {};
  const sent = [];
  let focused = false;
  const el = (attrs = {}, kids = {}) => ({ getAttribute: (k) => (k in attrs ? attrs[k] : null), textContent: attrs.text || '', querySelector: (s) => kids[s] || null, querySelectorAll: () => [], isConnected: true, parentElement: { closest: () => null }, getBoundingClientRect: () => ({ width: 0 }) });
  const row = el({}, { 'span[email]': el({ email: 'billing@netflix-billing-update.top', name: 'Netflix', text: 'Netflix' }), '.bog': el({ text: 'Payment declined' }), '.y2': el({ text: '- Update your card' }), '.yW': el() });
  const ctx = {
    window: { addEventListener: (t, f) => { on[`window:${t}`] = f; } },
    document: { visibilityState: 'visible', hasFocus: () => focused, body: {}, querySelector: () => null, querySelectorAll: (s) => (s === 'tr.zA' ? [row] : []), addEventListener: (t, f) => { on[t] = f; } },
    location: { hostname: 'mail.google.com' },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: (f) => { timers.push(f); return timers.length; },
    clearTimeout: () => {},
    SentinelStore: { get: async (defaults) => ({ ...defaults, emailProtection: true }) },
    chrome: { storage: { onChanged: { addListener() {} } }, runtime: { id: 'companion', sendMessage: async (m) => { sent.push(m.type); return { ok: true, may: true, results: [] }; } } }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  ctx.setInterval = () => 1;
  vm.runInContext(fs.readFileSync(path.join(SRC, 'content', 'handover.js'), 'utf8'), ctx);
  vm.runInContext(src, ctx);
  const run = async () => { while (timers.length) { timers.shift()(); await new Promise((r) => setImmediate(r)); } };
  await new Promise((r) => setImmediate(r)); // The asynchronous opt-in check completes in the background.
  await run();
  assert.deepEqual(sent.filter((t) => t !== 'may-mail'), [], 'nothing is asked while the tab is not looked at');
  focused = true;
  on['window:focus']();
  await run();
  assert.deepEqual(sent.filter((t) => t !== 'may-mail'), ['live-email'], 'the inbox is checked as soon as it is looked at');
  // Search results keep what they could not ask for while hidden, for the same moment.
  const serp = strip(fs.readFileSync(path.join(SRC, 'content', 'serp.js'), 'utf8'));
  assert.match(serp, /quick\.locked === 'inactive'\) \{ queue = urls\.concat\(queue\); waiting = true; return; \}/);
});

test('the block page goes where the worker says (companion-door.test.js) and says when the browser may warn once more', () => {
  const block = fs.readFileSync(path.join(SRC, 'block.js'), 'utf8');
  assert.match(block, /location\.replace\(res\.to \|\| url\); else b\.disabled = false;/);
  assert.match(block, /\$\('plain'\)\.hidden = !res\.plain;/);
  assert.match(fs.readFileSync(path.join(SRC, 'block.html'), 'utf8'), /<p class="more-row plain" id="plain" hidden>This address is not a secure one \(http\)\. Your browser may warn you once more before it opens\.<\/p>/);
});

test('1.21.3: marks never add a line to a title of two or more lines either: it keeps its lines and ends in an ellipsis', () => {
  const fs = require('fs');
  const path = require('path');
  const js = fs.readFileSync(path.join(__dirname, '..', 'extension', 'src', 'content', 'serp.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'extension', 'src', 'content', 'sentinel.css'), 'utf8');
  assert.doesNotMatch(js, /was < line \* 1\.6/, 'not only a one-line title');
  assert.match(js, /--sentinel-lines/);
  assert.match(css, /\.sentinel-fit--lines \{[^}]*-webkit-line-clamp: var\(--sentinel-lines\)/);
});

/** mail.js as a browser runs it, in a mail page made of these parts. `answer` is the scanner. */
function mailPage({ hostname, rows = [], one = {}, many = {}, answer, may = true }) {
  const timers = [], sent = [], made = [], watching = [], stored = [];
  const page = { sent, answered: 0, may, clearing: false };
  const ctx = {
    window: { addEventListener() {} }, location: { hostname }, innerWidth: 1200, innerHeight: 800,
    document: { visibilityState: 'visible', hasFocus: () => true, body: {}, querySelector: (s) => one[s] || null,
      querySelectorAll: (s) => (s === 'tr.zA' || /data-convid/.test(s) ? rows : s === '.sentinel-masks--mail' ? (page.clearing ? made.filter((e) => e.dataset.level && !e.gone) : []) : many[s] || (one[s] ? [one[s]] : [])), addEventListener() {},
      createElement: () => { const e = mailEl(); made.push(e); return e; }, createTreeWalker: () => ({ nextNode: () => null }), createRange: () => ({}) },
    NodeFilter: {}, getComputedStyle: () => ({ position: 'relative' }),
    MutationObserver: class { constructor(f) { this.f = f; } observe(node) { if (node === ctx.document.body) watching.push(this.f); } disconnect() {} },
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    SentinelMasks: { shows: () => true, level: () => 'all', tick: () => '', tile: () => '', reasonLine: () => '', SEVERITY: {} },
    SentinelHandover: { drawn() {}, stop(fn) { if (fn) fn(); }, seen: () => true },
    SentinelStore: { get: async (d) => ({ ...d, emailProtection: true }), changed: () => null },
    chrome: { storage: { onChanged: { addListener: (f) => stored.push(f) } }, runtime: { id: 'companion', sendMessage: async (m) => {
      if (m.type === 'may-mail') return { ok: true, may: page.may };
      if (m.type !== 'live-email') return { ok: true };
      const emails = JSON.parse(JSON.stringify(m.emails));
      sent.push(...emails);
      const results = await Promise.all(emails.map(async (e) => ({ key: e.key, verdict: await answer(e) })));
      page.answered = 1;
      return { ok: true, results };
    } } }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'content', 'mail.js'), 'utf8'), ctx);
  /** Lets the page run until what was asked is answered and drawn; `asks: false` when nothing should be asked. */
  page.run = async (asks = true) => {
    page.answered = asks ? 0 : 1;
    for (let i = 0; i < 400 && page.answered < 10; i++) {
      if (page.answered) page.answered++;   // the sweep after the answer draws the mark
      if (timers.length) timers.shift()();
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  page.change = (node) => { for (const f of watching) f([{ target: node, type: 'characterData', addedNodes: [], removedNodes: [] }]); };
  /** The worker wrote these to the browser's storage. */
  page.wrote = async (changes) => { page.clearing = true; for (const f of stored) f(changes, 'local'); await new Promise((r) => setTimeout(r, 20)); page.clearing = false; };
  page.marks = () => made.filter((e) => e.dataset.level && !e.gone).map((e) => e.dataset.level);
  return page;
}
const mailEl = (attrs = {}, find = () => []) => ({
  attrs, dataset: {}, style: { setProperty() {} }, classList: { add() {} }, tagName: 'DIV', get textContent() { return attrs.text || ''; }, set textContent(v) { attrs.text = v; },
  isConnected: true, offsetHeight: 40, offsetWidth: 800, parentElement: { isConnected: true, closest: () => null, appendChild() {} }, parentNode: null,
  getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute() {}, addEventListener() {}, appendChild() {}, append() {}, prepend() {}, remove() { this.gone = true; },
  contains: () => true, closest: () => null, matches: () => false, querySelectorAll: find, querySelector: (s) => find(s)[0] || null,
  getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 40, width: 800, height: 40 })
});

test('an Outlook row is ticked only when its sender\'s real address was read, never for a displayed name', async () => {
  const engine = require('../server/lib/scan/engine');
  // One row, answered by the real scanner: what was sent, and the mark's level.
  const outlook = async (shown, title, more = []) => {
    const spans = [[shown, title], ...more].map(([text, t]) => mailEl({ text, title: t }));
    const row = mailEl({ 'aria-label': `${shown} Choir practice moved to Thursday 9:14 AM Same room as last week, bring the green folder` },
      (s) => (/title\*="@"/.test(s) ? spans.filter((x) => x.attrs.title.includes('@') || /span\[title\]/.test(s)) : s === 'span[title]' ? spans : []));
    const page = mailPage({ hostname: 'outlook.live.com', rows: [row], answer: (e) => engine.scanEmail(e, { mode: 'live', detail: 'compact', research: false, preview: true }) });
    await page.run();
    assert.ok(page.sent.length, 'the row was checked');
    return { address: page.sent[0].fromAddress, mark: page.marks()[0] || null };
  };
  const read = { address: 'news@hillchoir.example', mark: 'clear' }, not = { address: '', mark: null };
  assert.deepEqual({
    'its address was read': await outlook('Hill Choir', 'news@hillchoir.example'),
    'no address in the row': await outlook('Hill Choir', 'Hill Choir'),
    'a name with an at sign': await outlook('Choir @ Hill', 'Choir @ Hill'),
    'a title that only holds an address': await outlook('Hill Choir', 'Choir practice, ask news@hillchoir.example'),
    'a title that repeats what is shown, which the sender may have chosen': await outlook('news@hillchoir.example', 'news@hillchoir.example'),
    'two different addresses': await outlook('Hill Choir', 'news@hillchoir.example', [['Choir practice', 'other@elsewhere.example']])
  }, {
    'its address was read': read, 'no address in the row': not, 'a name with an at sign': not, 'a title that only holds an address': not,
    'a title that repeats what is shown, which the sender may have chosen': not, 'two different addresses': not
  });
});

test('an opened Outlook email: a displayed name is never taken for the sender\'s address, so it cannot silence the wording', async () => {
  const engine = require('../server/lib/scan/engine');
  const words = 'We noticed unusual activity. Pay the $499 security fee with gift cards today and send us the codes, or your account will be closed.';
  // `from`: whether the page has a line labelled From, or only a titled name.
  const opened = async (shown, title, { from = true, more = [] } = {}) => {
    const line = mailEl({ text: shown, title, ...(from ? { 'aria-label': `From: ${shown}` } : {}) });
    const titled = [line, ...more.map(([text, t]) => mailEl({ text, title: t }))].filter((x) => (x.attrs.title || '').includes('@'));
    const one = { '[aria-label="Message body"], div[role="document"]': mailEl({ text: words }), '[role="heading"][aria-level="2"], .allowTextSelection span[title]': mailEl({ text: 'Your account' }) };
    if (from) one['[aria-label^="From:"]'] = line;
    one['[aria-label^="From:"], span[title*="@"]'] = from ? line : titled[0];
    const page = mailPage({ hostname: 'outlook.live.com', one, many: { 'span[title*="@"]': titled }, answer: (e) => engine.scanEmail(e, { mode: 'live', detail: 'compact', research: false }) });
    await page.run();
    const [{ fromAddress, fromName }] = page.sent;
    return { fromAddress, fromName, level: page.marks()[0] || null };
  };
  const known = await opened('Hill Choir', 'news@hillchoir.example');
  assert.deepEqual([known.fromAddress, known.fromName], ['news@hillchoir.example', 'Hill Choir'], 'the real address is read as before');
  for (const [shown, title, more] of [
    ['service@paypal.com', 'service@paypal.com'],
    ['PayPal service@paypal.com', 'PayPal service@paypal.com'],
    ['PayPal', 'PayPal (service@paypal.com)'],
    ['PayPal', 'service@paypal.com', { from: false, more: [['Desk', 'desk@elsewhere.example']] }]
  ]) {
    const got = await opened(shown, title, more);
    assert.equal(got.fromAddress, '', title);
    assert.ok(['orange', 'red'].includes(got.level), `${title}: ${got.level}`);
  }
});

test('an opened Outlook email: nothing inside the message says who sent it, or takes the real address away', async () => {
  const BODY = '[aria-label="Message body"], div[role="document"]', FROM = '[aria-label^="From:"]', TITLED = 'span[title*="@"]';
  const opened = async ({ from = null, around = [], inside = [], insideFrom = null }) => {
    const body = mailEl({ text: 'Pay the $499 security fee with gift cards today and send us the codes, or your account will be closed.' });
    const put = (list, el) => list.map(([text, title, label]) => Object.assign(mailEl({ text, title, ...(label ? { 'aria-label': label } : {}) }), el ? { closest: (s) => (s === BODY ? el : null) } : {}));
    const mine = put(inside, body), fake = insideFrom && put([insideFrom], body)[0], real = from && put([from])[0], shown = put(around);
    const lines = [real, fake].filter(Boolean);
    const page = mailPage({ hostname: 'outlook.live.com', one: { [BODY]: body, [FROM]: lines[0] || null }, many: { [FROM]: lines, [TITLED]: [real, ...shown, fake, ...mine].filter(Boolean) },
      answer: () => ({ threats: {}, reasons: [], overall: { badge: null } }) });
    await page.run();
    return [page.sent[0].fromAddress, page.sent[0].fromName];
  };
  const brand = ['PayPal', 'service@paypal.com'], desk = ['Desk', 'desk@elsewhere.example'];
  assert.deepEqual(await opened({ inside: [brand] }), ['', ''], 'no line of its own: an address written in the message is not the sender\'s');
  assert.deepEqual(await opened({ around: [desk], inside: [brand] }), ['desk@elsewhere.example', 'Desk'], 'and does not cancel the real one');
  assert.deepEqual(await opened({ insideFrom: [...brand, 'From: PayPal'] }), ['', ''], 'a From line written in the message is not one');
  assert.deepEqual(await opened({ from: [...desk, 'From: Desk'], inside: [brand] }), ['desk@elsewhere.example', 'Desk']);
});

/** One Gmail row whose parts are `m`, counting how often its sender is looked at. */
function gmailRowOf(m) {
  const looks = { n: 0 };
  const sender = mailEl({ text: m.fromName, name: m.fromName });
  sender.getAttribute = (k) => { looks.n++; return { email: m.fromAddress, name: m.fromName }[k] || null; };
  const parts = { 'span[email]': [sender], '.bog': [mailEl({ text: m.subject })], '.y2': [mailEl({ text: m.body })], '.yW': [mailEl()] };
  const row = mailEl({}, (s) => parts[s] || []);
  row.matches = (s) => s === 'tr.zA';
  return { row, looks };
}
const PARCEL = { fromAddress: 'desk@parcels.example', fromName: 'Parcel Desk', subject: 'One parcel', body: 'Pay the fee' };
const red = () => ({ threats: { scam: { badge: 'red', label: 'Scam' } }, reasons: [], overall: { badge: 'red' } });

test('mail is not even read while the browser does not allow it, and marks and memory go when that is taken back', async () => {
  const no = gmailRowOf(PARCEL);
  const synced = mailPage({ hostname: 'mail.google.com', rows: [no.row], answer: red, may: false });
  await synced.run(false);
  assert.deepEqual([no.looks.n, synced.sent.length], [0, 0], 'switched on in another browser, never allowed here');
  const yes = gmailRowOf(PARCEL);
  const page = mailPage({ hostname: 'mail.google.com', rows: [yes.row], answer: red });
  await page.run();
  assert.deepEqual([page.marks(), page.sent.length], [['red'], 1]);
  page.may = false;
  await page.wrote({ permissionsAt: { newValue: 1 } });
  assert.deepEqual(page.marks(), [], 'its marks go');
  const before = yes.looks.n;
  page.change(yes.row);
  await page.run(false);
  assert.deepEqual([page.marks(), page.sent.length, yes.looks.n - before], [[], 1, 0], 'nothing is remembered, read again or sent');
});

test('newer threat lists: a message coming back into view is asked about again', async () => {
  const other = { ...PARCEL, subject: 'Practice' };
  for (const list of ['intel', 'listEtag']) {
    let now = PARCEL;
    const part = (f) => { const e = mailEl(); Object.defineProperty(e, 'textContent', { get: () => f(now) }); e.getAttribute = (k) => ({ email: now.fromAddress, name: now.fromName }[k] || null); return e; };
    const parts = { 'span[email]': [part((m) => m.fromName)], '.bog': [part((m) => m.subject)], '.y2': [part((m) => m.body)], '.yW': [mailEl()] };
    const row = mailEl({}, (s) => parts[s] || []);
    row.matches = (s) => s === 'tr.zA';
    const page = mailPage({ hostname: 'mail.google.com', rows: [row], answer: red });
    await page.run();
    now = other; page.change(row); await page.run();
    assert.equal(page.sent.length, 2);
    for (const f of [{ live: {} }, { [list]: { newValue: 1 } }]) {
      await page.wrote(f);
      now = now === PARCEL ? other : PARCEL;
      page.change(row);
      assert.deepEqual(page.marks(), f.live ? ['red'] : [], f.live ? 'any other write changes nothing' : `${list}: not from memory`);
    }
    await page.run();
    assert.equal(page.sent.length, 3, list);
  }
});

test('nothing the scanner or a page says reaches the companion\'s own pages as markup', () => {
  const file = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
  assert.match(file('content/serp.js'), /<span>\$\{Number\(th\.score\) \|\| 0\}\/100<\/span>/);
  assert.match(file('content/serp.js'), /\$\{Number\(v\.checklist\.failed\) \+ Number\(v\.checklist\.warned\)\} of \$\{Number\(v\.checklist\.total\) - Number\(/);
  const popup = file('popup.js');
  const left = vm.runInNewContext(`${popup.slice(popup.indexOf('  function timeLeftText'), popup.indexOf('  /** One quiet line under the answer'))}; timeLeftText`);
  for (const odd of ['<b>9</b>', '10<b>']) assert.doesNotMatch(left(odd, odd), /</);
  assert.equal(left(30, 120), '1.5 of 2 hours left');
  assert.match(popup, /const left = Number\(state\.account\.usage\.linkScans\.limit\) - Number\(/);
});

test('an opened Gmail email: the address comes from Gmail\'s own field, and a name that looks like one stays a name', async () => {
  const sender = mailEl({ email: 'x@elsewhere.example', name: 'service@paypal.com', text: 'service@paypal.com' });
  const message = mailEl({}, (s) => ({ '.gD[email]': [sender], '.a3s': [mailEl({ text: 'Hello' })] }[s] || []));
  const page = mailPage({ hostname: 'mail.google.com', one: { 'h2.hP': mailEl({ text: 'Hello' }) }, many: { '.adn.ads': [message] }, answer: () => ({ threats: {}, reasons: [], overall: { badge: null } }) });
  await page.run();
  assert.deepEqual([page.sent[0].fromAddress, page.sent[0].fromName], ['x@elsewhere.example', 'service@paypal.com']);
});

test('a reused inbox row gets the verdict of a message already checked at once, and never another message\'s', async () => {
  const scam = { fromAddress: 'desk@parcels.example', fromName: 'Parcel Desk', subject: 'One parcel', body: 'Pay the fee' };
  const honest = { fromAddress: 'news@hillchoir.example', fromName: 'Hill Choir', subject: 'Practice', body: 'Thursday' };
  let now = scam;
  const part = (f) => { const e = mailEl(); Object.defineProperty(e, 'textContent', { get: () => f(now) }); e.getAttribute = (k) => ({ email: now.fromAddress, name: now.fromName }[k] || null); return e; };
  const parts = { 'span[email]': [part((m) => m.fromName)], '.bog': [part((m) => m.subject)], '.y2': [part((m) => m.body)], '.yW': [mailEl()] };
  const row = mailEl({}, (s) => parts[s] || []);
  row.matches = (s) => s === 'tr.zA';
  const same = (e, m) => Object.keys(m).every((k) => e[k] === m[k]);
  const page = mailPage({ hostname: 'mail.google.com', rows: [row], answer: (e) => ({ threats: same(e, scam) ? { scam: { badge: 'red', label: 'Scam' } } : {}, reasons: [], overall: { badge: same(e, scam) ? 'red' : null } }) });
  const show = (m) => { now = m; page.change(row); };
  await page.run();
  assert.deepEqual([page.marks(), page.sent.length], [['red'], 1]);
  show(honest);
  assert.deepEqual(page.marks(), [], 'another message: the old mark goes in the same frame and none is guessed');
  await page.run();
  assert.deepEqual([page.marks(), page.sent.length], [['clear'], 2], 'and it is checked');
  show(scam);
  assert.deepEqual(page.marks(), ['red'], 'seen before: its own mark, in the same frame');
  show(honest);
  assert.deepEqual(page.marks(), ['clear']);
  await page.run(false);
  assert.deepEqual([page.marks(), page.sent.length], [['clear'], 2], 'nothing is asked again');
  let asked = 2;
  for (const [from, change] of [[scam, { fromAddress: 'desk@parcels2.example' }], [scam, { fromName: 'Parcel Desk ' + 'II' }], [scam, { subject: 'One parcel.' }], [scam, { body: 'Pay the fee now' }],
    [honest, { fromAddress: 'news@hillch0ir.example' }], [honest, { fromName: 'Hill choir' }], [honest, { subject: 'practice' }], [honest, { body: 'Friday' }]]) {
    show(from);
    assert.deepEqual(page.marks(), [from === scam ? 'red' : 'clear']);
    show({ ...from, ...change });
    assert.deepEqual(page.marks(), [], `${JSON.stringify(change)}: no verdict carried over`);
    await page.run();
    assert.equal(page.sent.length, ++asked, `${JSON.stringify(change)}: a new check`);
    assert.ok(same(page.sent.at(-1), { ...from, ...change }));
  }
});

test('the short digest that tells messages apart is SHA-256', () => {
  const src = fs.readFileSync(path.join(SRC, 'content', 'mail.js'), 'utf8');
  const digest = vm.runInNewContext(`${src.slice(src.indexOf('  const primes = []'), src.indexOf('  // All that is sent about a message'))}; digest`);
  for (let n = 0; n < 200; n++) {
    const s = Array.from({ length: n }, (_, i) => String.fromCharCode((i * 7919 + n * 31) & 0xffff)).join('');
    assert.equal(digest(s), require('crypto').createHash('sha256').update(Buffer.from(s, 'utf16le').swap16()).digest('hex'));
  }
});

test('Firefox: only a file with Mozilla\'s signature files, our id and the version in its name is offered', async () => {
  const { notOurs, pick } = require('../scripts/signed-firefox');
  // A zip as small as one can be: stored files, no checksums (nothing here reads them).
  const zip = (files) => {
    const parts = [], table = [];
    let at = 0;
    for (const [name, text] of Object.entries(files)) {
      const n = Buffer.from(name), body = Buffer.from(text), head = Buffer.alloc(30), row = Buffer.alloc(46);
      head.writeUInt32LE(0x04034b50, 0); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(body.length, 22); head.writeUInt16LE(n.length, 26);
      row.writeUInt32LE(0x02014b50, 0); row.writeUInt32LE(body.length, 20); row.writeUInt32LE(body.length, 24); row.writeUInt16LE(n.length, 28); row.writeUInt32LE(at, 42);
      parts.push(head, n, body); table.push(row, n); at += 30 + n.length + body.length;
    }
    const end = Buffer.alloc(22), rows = Buffer.concat(table), count = Object.keys(files).length;
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(rows.length, 12); end.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, rows, end]);
  };
  const signature = { 'META-INF/manifest.mf': 'x', 'META-INF/mozilla.sf': 'x', 'META-INF/mozilla.rsa': 'x' };
  const manifest = (version, id = 'companion@usesentinel.net') => ({ 'manifest.json': JSON.stringify({ version, browser_specific_settings: { gecko: { id } } }) });
  const good = zip({ ...manifest('1.7.0'), ...signature });
  assert.equal(notOurs(good, '1.7.0'), '');
  assert.match(notOurs(zip(manifest('1.7.0')), '1.7.0'), /not signed by Mozilla/);
  assert.match(notOurs(zip({ ...manifest('1.7.0', 'other@example.com'), ...signature }), '1.7.0'), /not ours/);
  assert.match(notOurs(good, '1.8.0'), /not the 1\.8\.0/);
  assert.match(notOurs(Buffer.from('not a zip'), '1.7.0'), /cannot be read/);
  const at = (v) => `https://github.com/zzilinct/Sentinel/releases/download/v1/sentinel-companion-firefox-${v}.xpi`;
  const said = [];
  const load = async (url) => (url === at('1.7.0') ? good : url === at('1.8.0') ? zip(manifest('1.8.0')) : Promise.reject(new Error('status 404')));
  assert.equal(await pick([at('1.7.0'), at('1.9.0'), at('1.8.0')], load, (l) => said.push(l)), at('1.7.0'), 'the newest that holds up');
  assert.deepEqual([said.length, /1\.9\.0.*404/.test(said[0]), /1\.8\.0.*not signed/.test(said[1])], [2, true, true]);
  assert.equal(await pick([at('1.8.0')], load, () => {}), '');
});

test('Firefox: email is sent only once the person allowed it, asked for by the switch itself', async () => {
  const gecko = firefox.browser_specific_settings.gecko;
  assert.equal(gecko.strict_min_version, '140.0', 'the first Firefox that asks about data itself');
  assert.deepEqual(gecko.data_collection_permissions, { required: ['browsingActivity', 'websiteContent'], optional: ['personalCommunications'] });
  const ff = require('../scripts/firefox-manifest');
  // For good once a version is signed: Mozilla knows the add-on by the id, and installed copies ask only this address.
  assert.deepEqual([gecko.id, gecko.update_url], ['companion@usesentinel.net', 'https://zzilinct.github.io/Sentinel/firefox-updates.json']);
  assert.equal(chromium.update_url, undefined, 'the stores update their own copies');
  assert.deepEqual(JSON.parse(ff.updateFile(ff.newestSigned([]))), { addons: { [gecko.id]: { updates: [] } } }, 'nothing signed, nothing offered');
  const at = (tag, v) => `https://github.com/zzilinct/Sentinel/releases/download/${tag}/sentinel-companion-firefox-${v}.xpi`;
  const newest = ff.newestSigned(['', at('v1.24.0', '1.6.9'), at('v1.25.0', '1.6.10'), at('v1.26.0', '1.7.0').replace('zzilinct', 'other'), at('v1.27.0', '1.8')]);
  assert.deepEqual(newest, { version: '1.6.10', url: at('v1.25.0', '1.6.10') }, 'by number, and only from our own releases');
  assert.deepEqual(JSON.parse(ff.updateFile(newest)).addons[gecko.id].updates, [{ version: '1.6.10', update_link: newest.url, applications: { gecko: { strict_min_version: '140.0' } } }]);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  // The settings page and the real store, in a browser that asks (Firefox) or does not.
  const open = async ({ scheme, granted = [], yes, on = false }) => {
    const box = { emailProtection: on }, asked = [];
    const els = {};
    const el = (id) => (els[id] ||= { id, type: id === 'emailProtection' ? 'checkbox' : 'text', style: {}, checked: false, value: '', on: {}, addEventListener(t, f) { (this.on[t] ||= []).push(f); }, querySelectorAll: () => [] });
    const area = { get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in box).map((x) => [x, box[x]])), set: async (o) => { Object.assign(box, o); } };
    const ctx = { document: { getElementById: el }, location: {}, setTimeout, URL, SentinelSay: { protection: () => ({}), who: () => '' },
      chrome: { runtime: { getURL: (p) => `${scheme}://x/${p}`, sendMessage: async () => null }, storage: { sync: area, local: area },
        permissions: { getAll: async () => (scheme === 'moz-extension' ? { permissions: [], origins: [], data_collection: granted } : { permissions: [], origins: [] }),
          request: async (p) => { asked.push(JSON.parse(JSON.stringify(p))); if (yes) granted.push(...p.data_collection); return yes; } } } };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, 'lib', 'store.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, 'options.js'), 'utf8'), ctx);
    await settle();
    const box2 = el('emailProtection');
    return { box, asked, shown: () => box2.checked, may: () => ctx.SentinelStore.mayMail(),
      flip: async (to) => { box2.checked = to; for (const f of box2.on.change) f(); const straight = asked.length; await settle(); return straight; } };
  };
  const no = await open({ scheme: 'moz-extension', yes: false });
  assert.equal(await no.flip(true), 1, 'asked within the press itself, or Firefox refuses to ask');
  assert.deepEqual([no.asked[0], no.shown(), no.box.emailProtection, await no.may()], [{ data_collection: ['personalCommunications'] }, false, false, false]);
  const yes = await open({ scheme: 'moz-extension', yes: true });
  await yes.flip(true);
  assert.deepEqual([yes.shown(), yes.box.emailProtection, await yes.may()], [true, true, true]);
  await yes.flip(false);
  assert.deepEqual([yes.asked.length, yes.box.emailProtection], [1, false], 'switching off asks nothing');
  const synced = await open({ scheme: 'moz-extension', yes: true, on: true });
  assert.deepEqual([synced.shown(), await synced.may()], [false, false], 'on in another browser, not allowed in this one: off here');
  const chrome = await open({ scheme: 'chrome-extension', yes: false });
  await chrome.flip(true);
  assert.deepEqual([chrome.asked.length, chrome.shown(), chrome.box.emailProtection, await chrome.may()], [0, true, true, true], 'no such question in Chrome');
});

/** The names mail.js reads in one row, and its mark, answered by the real scanner. chips: [selector it answers to, attributes]. */
async function rowFiles(hostname, chips) {
  const engine = require('../server/lib/scan/engine');
  const gmail = hostname === 'mail.google.com';
  const made = chips.map(([is, attrs]) => ({ is, el: mailEl(attrs) }));
  for (const { el } of made) { el.checkVisibility = () => !el.attrs.hidden; el.closest = () => null; }
  const from = mailEl({ text: 'Harbour Dental', name: 'Harbour Dental', email: 'desk@harbour.example', title: 'desk@harbour.example' });
  const parts = gmail ? { 'span[email]': [from], '.bog': [mailEl({ text: 'Your invoice' })], '.y2': [mailEl({ text: 'Thank you' })], '.yW': [mailEl()] } : { '[title*="@"]': [from], 'span[title]': [from] };
  const row = mailEl({ 'aria-label': 'Harbour Dental Your invoice Thank you' }, (s) => parts[s] || made.filter((m) => s.split(', ').includes(m.is)).map((m) => m.el));
  row.matches = (s) => s === 'tr.zA';
  const page = mailPage({ hostname, rows: [row], answer: (e) => engine.scanEmail(e, { mode: 'live', detail: 'compact', research: false, preview: true }) });
  await page.run();
  const mark = page.marks()[0] || null;
  return { names: page.sent[0].attachments, mark: mark && mark !== 'clear' ? 'warned' : mark };
}

test('Gmail\'s list: the file names on a row\'s chips are read and judged; one cut short or "+2" is never guessed, and gets no tick', async () => {
  const chip = (title, text = 'Attachment: ' + title, more = {}) => ['.brc', { title, text, ...more }];
  const of = (...chips) => rowFiles('mail.google.com', chips);
  assert.deepEqual(await of(chip('Bill for June.pdf.exe')), { names: ['Bill for June.pdf.exe'], mark: 'warned' });
  assert.deepEqual(await of(chip('Bill for June.pdf')), { names: ['Bill for June.pdf'], mark: 'clear' });
  assert.deepEqual(await of(['.brc', { text: 'Attachment: Bill.html' }]), { names: ['Bill.html'], mark: 'warned' }, 'no title: the words on it');
  for (const cut of ['Bill for June.pd…', 'Bill for June.pdf...', '+2']) assert.deepEqual(await of(chip('Terms.pdf'), chip(cut, cut)), { names: ['Terms.pdf'], mark: null }, cut);
  assert.deepEqual(await of(chip('Bill.pdf.exe'), chip('+2', '+2')), { names: ['Bill.pdf.exe'], mark: 'warned' }, 'what is known still warns');
  assert.deepEqual(await of(chip('Bill.pdf.exe', '', { hidden: true })), { names: [], mark: 'clear' }, 'the compact view hides them: not read');
});

test('Outlook\'s list: the file names a row shows are read, never the sender\'s own name or address', async () => {
  const of = (...chips) => rowFiles('outlook.live.com', chips);
  assert.deepEqual(await of(['[role="listitem"]', { 'aria-label': 'Bill for June.pdf.exe Open 120 KB' }]), { names: ['Bill for June.pdf.exe'], mark: 'warned' });
  assert.deepEqual(await of(['button', { title: 'Bill for June.pdf' }]), { names: ['Bill for June.pdf'], mark: 'clear' });
  assert.deepEqual(await of(['button', { title: 'desk@harbour.com' }], ['button', { 'aria-label': 'Harbour Dental' }], ['button', { title: 'Delete' }]), { names: [], mark: 'clear' });
  assert.deepEqual(await of(['[data-attachment-id]', { title: 'Bill for Ju…' }]), { names: [], mark: null });
});
