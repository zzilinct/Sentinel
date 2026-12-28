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
  assert.ok(firefox.permissions.includes('permissions'), 'it must be able to ask for site access');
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
  assert.match(bg, /type: 'sentinel:pay', text: String\(verdict\.pay\.text\)/);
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
    chrome: { storage: { onChanged: { addListener() {} } }, runtime: { id: 'companion', sendMessage: async (m) => { sent.push(m.type); return { ok: true, results: [] }; } } }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  ctx.setInterval = () => 1;
  vm.runInContext(fs.readFileSync(path.join(SRC, 'content', 'handover.js'), 'utf8'), ctx);
  vm.runInContext(src, ctx);
  const run = async () => { while (timers.length) { timers.shift()(); await new Promise((r) => setImmediate(r)); } };
  await new Promise((r) => setImmediate(r)); // The asynchronous opt-in check completes in the background.
  await run();
  assert.deepEqual(sent, [], 'nothing is asked while the tab is not looked at');
  focused = true;
  on['window:focus']();
  await run();
  assert.deepEqual(sent, ['live-email'], 'the inbox is checked as soon as it is looked at');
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

test('an Outlook row is ticked only when its sender\'s real address was read, never for a displayed name', async () => {
  const engine = require('../server/lib/scan/engine');
  // One row through mail.js as a browser runs it, answered by the real scanner: what was sent, and the mark's level.
  const outlook = async (shown, title, more = []) => {
    const timers = [], sent = [], made = [];
    let answered = 0;
    const el = (attrs = {}, find = () => []) => ({
      attrs, dataset: {}, style: { setProperty() {} }, classList: { add() {} }, tagName: 'DIV', textContent: attrs.text || '', isConnected: true, offsetHeight: 40, offsetWidth: 800,
      parentElement: { closest: () => null }, getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute() {}, addEventListener() {},
      appendChild() {}, append() {}, prepend() {}, remove() {}, contains: () => true, closest: () => null,
      querySelectorAll: find, querySelector: (s) => find(s)[0] || null, getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 40, width: 800, height: 40 })
    });
    const spans = [[shown, title], ...more].map(([text, t]) => el({ text, title: t }));
    const row = el({ 'aria-label': `${shown} Choir practice moved to Thursday 9:14 AM Same room as last week, bring the green folder` },
      (s) => (/title\*="@"/.test(s) ? spans.filter((x) => x.attrs.title.includes('@') || /span\[title\]/.test(s)) : s === 'span[title]' ? spans : []));
    const ctx = {
      window: { addEventListener() {} }, location: { hostname: 'outlook.live.com' }, innerWidth: 1200, innerHeight: 800,
      document: { visibilityState: 'visible', hasFocus: () => true, body: {}, querySelector: () => null, querySelectorAll: (s) => (/data-convid/.test(s) ? [row] : []), addEventListener() {},
        createElement: () => { const e = el(); made.push(e); return e; }, createTreeWalker: () => ({ nextNode: () => null }), createRange: () => ({}) },
      NodeFilter: {}, getComputedStyle: () => ({ position: 'relative' }), MutationObserver: class { observe() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} },
      setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
      SentinelMasks: { shows: () => true, level: () => 'all', tick: () => '', tile: () => '', reasonLine: () => '', SEVERITY: {} },
      SentinelHandover: { drawn() {}, stop() {}, seen: () => true },
      SentinelStore: { get: async (d) => ({ ...d, emailProtection: true }), changed: () => null },
      chrome: { storage: { onChanged: { addListener() {} } }, runtime: { id: 'companion', sendMessage: async (m) => {
        if (m.type !== 'live-email') return { ok: true };
        const emails = JSON.parse(JSON.stringify(m.emails));
        sent.push(...emails);
        const results = await Promise.all(emails.map(async (e) => ({ key: e.key, verdict: await engine.scanEmail(e, { mode: 'live', detail: 'compact', research: false, preview: true }) })));
        answered = 1;
        return { ok: true, results };
      } } }
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, 'content', 'mail.js'), 'utf8'), ctx);
    for (let i = 0; i < 400 && answered < 10; i++) {
      if (answered) answered++;   // the sweep after the answer draws the mark
      if (timers.length) timers.shift()(); await new Promise((r) => setTimeout(r, 5)); }
    assert.ok(sent.length, 'the row was checked');
    return { address: sent[0].fromAddress, mark: made.map((e) => e.dataset.level).find(Boolean) || null };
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
