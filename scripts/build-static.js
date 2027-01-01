'use strict';
/**
 * Exports web/ as a plain static site, for hosts with no Node server
 * (GitHub Pages and the like).
 *
 *   node scripts/build-static.js [--out dist-static] [--origin https://example.com] [--launched] [--require-lists] [--signed addresses.txt]
 *
 * The marketing pages are the same files the server renders, so the static
 * copy can never drift from the real one:
 *
 *   - `<!-- @include name -->` is expanded exactly as server/lib/http.js does
 *   - root-absolute links become relative, so the site works from a subpath
 *   - extensionless routes (/pricing) become real files (pricing.html)
 *   - the demo verdicts on the home page are computed now and baked in, so
 *     the search demo, mask explorer and Spot-the-scam game still run
 *   - a link to what needs the API (sign-in, the app) is left out before launch,
 *     rather than left to fail against a host that has no API
 *
 * --require-lists (the published build) fails when the public threat lists did
 * not load: the page would show the count typed in its markup as if it were live.
 *
 * --signed names a file with the addresses of the signed Firefox add-ons on the releases, one a line. Firefox's update
 * file and the download page offer the newest; without one, neither offers any.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const planbook = require('../web/assets/js/planbook');
const figures = require('../server/lib/figures');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = path.resolve(ROOT, argOf('--out', 'dist-static'));
const brand = require('../server/lib/brand');
const LAUNCHED = args.includes('--launched') || brand.launched;

const firefox = require('./firefox-manifest');
const SIGNED = argOf('--signed', '') ? firefox.newestSigned(fs.readFileSync(path.resolve(argOf('--signed', '')), 'utf8').split(/\s+/)) : null;

const REQUIRE_LISTS = args.includes('--require-lists');

// Pages the static build ships. The app needs accounts and the scan API, so it
// is not exported: its links point at the real site instead.
const PAGES = ['index.html', 'pricing.html', 'download.html', 'privacy.html', 'terms.html', 'refunds.html', 'recover.html', 'call.html', 'number.html', 'text.html', 'practice.html', '404.html'];
const ASSET_DIRS = ['assets/css', 'assets/js', 'assets/img', 'assets/fonts', 'assets/models'];

/* ------------------------------------------------------------- helpers */

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else fs.copyFileSync(src, dest);
  }
}

function expandIncludes(file, found) {
  const html = fs.readFileSync(file, 'utf8');
  return html.replace(/<!--\s*@include\s+([a-z0-9-]+)\s*-->/g, (_, name) => {
    // A static host has no billing at all, whatever this machine's server would do. Before launch it has no accounts
    // either, so the way in is the app, which is really there, not a Start free button that does nothing.
    const planned = planbook.include(name, require('../server/lib/plans').publicPlans(), 'disabled', LAUNCHED ? undefined : { href: '/download', words: 'Get the app' })
      ?? figures.include(name, found);
    if (planned !== undefined) return planned;
    const partial = path.join(WEB, 'partials', `${name}.html`);
    return fs.existsSync(partial) ? fs.readFileSync(partial, 'utf8') : '';
  });
}

/** Routes the server serves without an extension, and their static filenames. */
const ROUTES = {
  '/': 'index.html',
  '/pricing': 'pricing.html',
  '/download': 'download.html',
  '/privacy': 'privacy.html',
  '/terms': 'terms.html',
  '/refunds': 'refunds.html',
  '/recover': 'recover.html',
  '/call': 'call.html',
  '/number': 'number.html',
  '/text': 'text.html',
  '/practice': 'practice.html'
};

/** Pages that only exist with a server: point them at the live site. */
const NEEDS_SERVER = ['/app', '/login', '/signup', '/forgot', '/reset', '/verify', '/connect', '/guest'];

function rewriteLinks(html, origin, launched) {
  return html.replace(/(href|src|content)="(\/[^"]*)"/g, (whole, attr, url) => {
    // Absolute URLs into the live origin stay absolute (og:url, and so on).
    if (url.startsWith('//')) return whole;

    // Split path from query and hash, so /signup?plan=pro is still /signup.
    const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url);
    const pathPart = m[1];
    const tail = (m[2] || '') + (m[3] || '');
    const keep = (file) => `${attr}="${file}${tail}"`;

    // Anything under a server-only route has to reach the real site. Before
    // launch there is no server to reach, so prelaunch() takes those links out.
    if (NEEDS_SERVER.some((p) => pathPart === p || pathPart.startsWith(p + '/'))) {
      return launched ? `${attr}="${origin}${pathPart}${tail}"` : `${attr}="#" data-soon`;
    }
    if (ROUTES[pathPart]) return keep(ROUTES[pathPart]);
    if (pathPart === '' || pathPart === '/') return keep('index.html');
    // Plain files (assets, downloads) just lose the leading slash.
    return keep(pathPart.replace(/^\//, ''));
  });
}

/** Once Mozilla has signed the add-on, the download page offers that one instead of the one to load by hand. */
function signedFirefox(html) {
  const swap = (from, to) => { if (!from.test(html)) throw new Error(`download.html: ${from} is gone`); html = html.replace(from, to); };
  swap(/<span data-firefox>[^<]*<\/span>/, 'In Firefox, press the button and say yes when Firefox asks; it then updates itself.');
  swap(/href="[^"]*\/sentinel-companion-firefox\.zip">[^<]*</, `href="${SIGNED.url}">Add to Firefox<`);
  return html;
}

/* --------------------------------------------------- demo data snapshot */

/**
 * Run the real scan engine over the home page's examples and bake the result
 * in, so the static site shows genuine verdicts rather than invented ones.
 */
async function demoSnapshot() {
  // The examples promise known-threat verdicts, so seed the confirmed list the
  // server would have; otherwise the output depends on the build machine's data.
  require('../server/seed').run({ quiet: true });
  const demo = require('../server/routes/demo.routes');
  if (typeof demo.buildExamples !== 'function') return null;
  const data = await demo.buildExamples();
  return data;
}


/**
 * Pre-launch pass: a button or list entry that leads to a server we do not have yet is taken out, and the page says
 * why once at the top. Pale, they still looked like something to press, and did nothing. One inside a sentence cannot
 * just go: the build stops, so its words are put right in the page.
 */
function prelaunch(html) {
  html = html.replace(/[ \t]*<li>\s*<a [^>]*\bdata-soon\b[^>]*>(?:(?!<\/a>)[^])*<\/a>\s*<\/li>\r?\n?/g, '')
    .replace(/[ \t]*<a [^>]*class="btn[^>]*\bdata-soon\b[^>]*>(?:(?!<\/a>)[^])*<\/a>\r?\n?/g, '')
    // A list left with nothing in it goes with its heading: the footer's Account column.
    .replace(/[ \t]*<div>\s*<h2[^>]*>[^<]*<\/h2>\s*<ul>\s*<\/ul>\s*<\/div>\r?\n?/g, '');
  const dead = /<a [^>]*\bdata-soon\b[^>]*>[^]{0,60}/.exec(html);
  if (dead) throw new Error(`a link that needs the server, inside a sentence: ${dead[0]}`);

  const banner = '<div class="prelaunch" role="status">'
    + '<b>Early version.</b> You can download the Windows app and the browser add-on today. Accounts aren&rsquo;t open yet, and links and texts are checked in your browser. '
    + '<span class="prelaunch__more">Everything else is the real product: the verdicts on this page come from Sentinel&rsquo;s own engine.</span>'
    + '</div>';
  // Sits in normal flow at the top of <main>, so it clears the fixed header
  // rather than hiding underneath it.
  html = html.replace(/<body(\s[^>]*)?>/, (_, attrs) => {
    const a = attrs || '';
    return a.includes('class="')
      ? `<body${a.replace(/class="([^"]*)"/, 'class="$1 has-prelaunch"')}>`
      : `<body${a} class="has-prelaunch">`;
  });
  return html.replace(/(<main[^>]*>)/, `$1\n${banner}`);
}

/* ------------------------------------------- the fast check, in the browser */

// "Try a link" and "Check a text message" with no server: server/lib/scan/offline.js, texthere.js and what they
// require, wrapped as CommonJS modules in one script. Node's built-ins get only what these modules use them for. Built
// from the engine's own files at every build, so the website cannot drift from the app (tests/offline.test.js and
// tests/textpage.test.js compare the two).
const ENGINE_MODULES = ['brands', 'lists', 'url', 'kinds', 'link-checks', 'borrowed', 'checklist', 'verdict', 'offline',
  'qr', 'sender', 'safeaccount', 'email', 'texts', 'slowscam', 'textanswer', 'texthere'];
// server/lib/scan/numbercheck.js only passes this file on.
const ENGINE_FILES = { numbercheck: path.join(WEB, 'assets', 'js', 'numbercheck.js') };

function engineBundle() {
  const dir = path.join(ROOT, 'server', 'lib', 'scan');
  const modules = [...ENGINE_MODULES, ...Object.keys(ENGINE_FILES)].map((name) => `'./${name}': function (module, exports, require, __dirname) {\n`
    + `${fs.readFileSync(ENGINE_FILES[name] || path.join(dir, `${name}.js`), 'utf8')}\n}`).join(',\n');
  return `/* Generated by scripts/build-static.js from server/lib/scan - do not edit. */
(() => {
'use strict';
const wordsUrl = new URL('../data/words.txt.gz', document.currentScript.src).href;
// The most linked-to sites (url.js popularSites): elle.com is not Zelle here either.
const popularUrl = new URL('../data/wellknown.txt.gz', document.currentScript.src).href;
let words = '';
let popular = '';
const builtins = {
  '../../config': { isProd: true },
  // Only urlKey hashes, for exact-address list lookups, which do not run here.
  crypto: { createHash() { throw new Error('No hashing here'); } },
  // url.js reads only wellknown.txt this way; the word list comes through zlib.
  fs: { readFileSync: (file) => (file === 'wellknown.txt' ? popular : null) },
  path: { join: (...parts) => parts[parts.length - 1] },
  // url.js unpacks its word list with these; the list is fetched and unpacked before the first check.
  zlib: { gunzipSync: () => ({ toString: () => words }) }
};
const sources = {
${modules}
};
/** A fresh set of the engine's modules. url.js keeps its word list once read, so a set made without one is thrown away. */
function loader() {
  const loaded = {};
  return function load(name) {
    if (name in builtins) return builtins[name];
    if (!loaded[name]) {
      const module = { exports: {} };
      loaded[name] = module;
      sources[name](module, module.exports, load, '');
    }
    return loaded[name].exports;
  };
}
async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // A host may send it already unpacked (Content-Encoding: gzip); only a gzip file starts 1f 8b.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes);
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
let ready = null;
let engine = null;
/** The engine once its two lists are here. Could they not be fetched, it runs without them and says so (partial: true);
    the next check fetches them again rather than running without them for the rest of the visit. */
function withEngine(run) {
  const got = ready || (ready = Promise.all([fetchText(wordsUrl), fetchText(popularUrl)])
    .then(([w, p]) => { words = w; popular = p; return true; }, () => { ready = null; return false; }));
  return got.then((ok) => {
    const v = run(ok ? (engine = engine || loader()) : loader());
    return ok || v.ok === false ? v : { ...v, partial: true };
  });
}
window.SentinelEngine = {
  /** The fast check of one address, here in the browser: the same shape as the server's demo scan, plus local: true. */
  scan: (raw) => withEngine((load) => load('./offline').scanAddress(raw)),
  /** One pasted text ({ from, text }), here in the browser: the shape of the app's text scan (server/lib/scan/textanswer.js). */
  text: (m) => withEngine((load) => load('./texthere').here(m))
};
})();
`;
}

/* ------------------------------------------------------------- build */

async function main() {
  const origin = argOf('--origin', LAUNCHED ? brand.origin : brand.site).replace(/\/$/, '');
  // --launched forces the live wiring even while brand.json says otherwise.
  const launched = LAUNCHED;

  require('./release-note').assertInStep();

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  for (const dir of ASSET_DIRS) {
    const from = path.join(WEB, dir);
    if (fs.existsSync(from)) copyDir(from, path.join(OUT, dir));
  }
  // For search engines and AI crawlers, pointed at wherever this build lands.
  for (const extra of ['robots.txt', 'sitemap.xml', 'llms.txt']) {
    const from = path.join(WEB, extra);
    if (fs.existsSync(from)) fs.writeFileSync(path.join(OUT, extra), brand.toSite(fs.readFileSync(from, 'utf8'), origin));
  }
  fs.writeFileSync(path.join(OUT, firefox.UPDATE_FILE), firefox.updateFile(SIGNED));
  console.log(`  firefox add-on  ${SIGNED ? `${SIGNED.version}, signed` : 'none signed: the update file offers nothing'}`);
  // GitHub Pages otherwise treats leading-underscore paths as Jekyll sources.
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

  let snapshot = null;
  try {
    snapshot = await demoSnapshot();
    console.log(`  demo verdicts   ${Object.keys(snapshot.serp).length} searches, ${snapshot.game.length} game links`);
  } catch (err) {
    if (REQUIRE_LISTS) throw err;
    console.warn(`  demo verdicts   skipped (${err.message})`);
  }
  const found = figures.measured();
  if (REQUIRE_LISTS && !found) throw new Error('the public lists did not load, so this build must not be published');

  // Links the pages' scripts write (/recover on the number check) start at the host's root, which under a folder
  // (/Sentinel/) is another site. Put right as one is pressed; what only the app has leads to the app.
  const home = new URL(`${origin}/`).pathname;
  const links = home === '/' ? '' : `(() => { const home = ${JSON.stringify(home)}, pages = ${JSON.stringify(ROUTES)};
  const right = (e) => {
    const a = e.target.closest && e.target.closest('a[href^="/"]'), m = a && /^(\\/(?!\\/)[^?#]*)([^]*)$/.exec(a.getAttribute('href'));
    if (m && !m[1].startsWith(home)) a.setAttribute('href', home + (pages[m[1]] ? pages[m[1]] + m[2] : 'download.html'));
  };
  for (const t of ['pointerdown', 'click']) document.addEventListener(t, right, true); })();\n`;

  const config = `/* Generated by scripts/build-static.js - do not edit. */\n` +
    `window.SENTINEL_STATIC = ${JSON.stringify({ origin, launched, builtAt: Date.now() })};\n` + links +
    (snapshot ? `window.SENTINEL_DEMO = ${JSON.stringify(snapshot)};\n` : '');
  fs.mkdirSync(path.join(OUT, 'assets', 'js'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'assets', 'js', 'static.js'), config);
  fs.writeFileSync(path.join(OUT, 'assets', 'js', 'engine.js'), engineBundle());
  fs.mkdirSync(path.join(OUT, 'assets', 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'server', 'lib', 'scan', 'words.txt.gz'), path.join(OUT, 'assets', 'data', 'words.txt.gz'));
  fs.writeFileSync(path.join(OUT, 'assets', 'data', 'wellknown.txt.gz'), require('zlib').gzipSync(fs.readFileSync(path.join(ROOT, 'server', 'lib', 'scan', 'wellknown.txt')), { level: 9 }));
  console.log(`  link checker    assets/js/engine.js, runs in the visitor's browser`);

  // With no lists loaded the home page says how many lists there are, and quotes no count of what is on them.
  console.log(found ? `  threat count    ${found.threats}` : '  threat count    none: the lists are not loaded (npm run feeds), so the page gives no figure');

  for (const page of PAGES) {
    const file = path.join(WEB, page);
    if (!fs.existsSync(file)) continue;
    let html = expandIncludes(file, found);
    // Absolute brand URLs (og:url, og:image) point wherever this build lands.
    html = brand.toSite(html, origin);
    html = rewriteLinks(html, origin, launched);
    if (!launched) html = prelaunch(html);
    if (SIGNED && page === 'download.html') html = signedFirefox(html);

    // The config has to land before boot.js, the first script that reads it.
    const tag = '<script src="assets/js/static.js"></script>';
    const boot = '<script src="assets/js/boot.js"></script>';
    html = html.includes(boot) ? html.replace(boot, `${tag}\n${boot}`) : html.replace('</head>', `${tag}\n</head>`);
    // A static host sends no security headers of its own, so the page carries what a meta tag can: the same
    // content policy as the server's pages, and no full addresses leaked to other sites.
    const csp = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
      "img-src 'self' data: blob:", `connect-src 'self' blob: ${origin} https://api.github.com`, "object-src 'none'", "base-uri 'none'",
      `form-action 'self' ${origin}`].join('; ');
    html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="referrer" content="strict-origin-when-cross-origin">`);
    // The website is not the app: installed from here it would open an address that does not exist.
    html = html.replace(/<link rel="manifest"[^>]*>\s*/, '');
    // The host shows this page at whatever address was asked for, folders deep too, where a relative link points nowhere:
    // its links start from the site's own folder (/Sentinel/ on GitHub Pages).
    if (page === '404.html') html = html.replace(/(href|src)="(?!#|\/|[a-z]+:)/g, `$1="${new URL(`${origin}/`).pathname}`);
    fs.writeFileSync(path.join(OUT, page), html);
    console.log(`  ${page.padEnd(15)} ${(html.length / 1024).toFixed(1)} KB`);
  }

  console.log(`\nStatic site written to ${path.relative(ROOT, OUT)}/`);
  console.log(`Preview: npx serve ${path.relative(ROOT, OUT)}   (or any static server)`);
}

if (require.main === module) main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });

module.exports = { engineBundle };
