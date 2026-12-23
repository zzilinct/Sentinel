'use strict';
/**
 * Gathers everything the desktop app ships that lives elsewhere in the repo:
 *
 *   shared/   the on-device file scanner and its lists (download protection), chat safety's, text messages' and the
 *             browser checkup's rules, and the after-a-scam steps the tech-support scam shield shows
 *   assets/   icons
 *   bundle/   the whole Sentinel server and website, so the app can run the
 *             product by itself with nothing hosted anywhere
 *   companion-firefox/   the Firefox build of the companion (from build-extension)
 *
 * All four folders are build outputs and git-ignored.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(__dirname, '..');
const SHARED = path.join(APP, 'shared');
const ASSETS = path.join(APP, 'assets');
const BUNDLE = path.join(APP, 'bundle');

// Rewriting a file that has not changed is not harmless: another process may be in the middle of loading it
// (the test files run side by side), and would read it half written.
function copyIfChanged(from, to) {
  try { if (fs.readFileSync(from).equals(fs.readFileSync(to))) return; } catch { /* not there yet */ }
  fs.copyFileSync(from, to);
}

// The test files run side by side and several of them sync: one at a time, or one deletes the Firefox build or the
// bundle while another is copying into it. A lock left by a run that died is taken over after a minute.
const LOCK = path.join(APP, '.sync-lock');
for (let tries = 0; ; tries++) {
  try { fs.mkdirSync(LOCK); break; } catch (err) {
    if (err.code !== 'EEXIST' || tries > 2400) throw err;
    try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 60000) fs.rmSync(LOCK, { recursive: true, force: true }); } catch { /* just released */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}
// A test process can outlive its sync by minutes. Its exit handler must
// never delete the next process's lock, even after a stale-lock takeover.
const owner = path.join(LOCK, require('node:crypto').randomUUID());
fs.writeFileSync(owner, '', { flag: 'wx' });
const unlock = () => {
  process.off('exit', unlock);
  try { fs.unlinkSync(owner); } catch (err) { if (err.code === 'ENOENT') return; throw err; }
  fs.rmdirSync(LOCK);
};
process.once('exit', unlock);

fs.mkdirSync(SHARED, { recursive: true });
fs.mkdirSync(ASSETS, { recursive: true });

for (const file of ['filescan.js', 'plain.js', 'archive.js', 'lists.js', 'brands.js', 'chat.js', 'clickfix.js', 'paywords.js', 'addons.js', 'texts.js', 'email.js', 'sender.js', 'url.js', 'qr.js', 'words.txt.gz', 'wellknown.txt']) {
  copyIfChanged(path.join(ROOT, 'server', 'lib', 'scan', file), path.join(SHARED, file));
}
copyIfChanged(path.join(ROOT, 'web', 'assets', 'js', 'masks.js'), path.join(SHARED, 'masks.js'));
// The look's one table (light, dark, the accents): main.js, the island and every card read the website's own.
copyIfChanged(path.join(ROOT, 'web', 'assets', 'js', 'look.js'), path.join(SHARED, 'look.js'));
copyIfChanged(path.join(ROOT, 'web', 'assets', 'js', 'binary.js'), path.join(SHARED, 'binary.js'));
copyIfChanged(path.join(ROOT, 'web', 'assets', 'js', 'steps.js'), path.join(SHARED, 'steps.js'));
// What a phone number's own digits say (the /number page's rules): texts.js reads a Phone Link sender with it.
copyIfChanged(path.join(ROOT, 'web', 'assets', 'js', 'numbercheck.js'), path.join(SHARED, 'numbercheck.js'));
// The QR reader, for "Check something on screen" (snip.js). shared/qr.js is the server's: what a code does.
copyIfChanged(path.join(ROOT, 'web', 'assets', 'js', 'qr.js'), path.join(SHARED, 'qr-read.js'));
// The type the app's own pages (src/pages) share with the website: the scale and the faces, with their licences.
fs.mkdirSync(path.join(SHARED, 'fonts'), { recursive: true });
for (const file of fs.readdirSync(path.join(ROOT, 'web', 'assets', 'fonts'))) {
  copyIfChanged(path.join(ROOT, 'web', 'assets', 'fonts', file), path.join(SHARED, 'fonts', file));
}

for (const size of [16, 32, 48, 128, 256, 512]) {
  const src = path.join(ROOT, 'extension', 'icons', `icon${size}.png`);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(ASSETS, `icon${size}.png`));
}
const big = path.join(ASSETS, 'icon512.png');
if (fs.existsSync(big)) fs.copyFileSync(big, path.join(ASSETS, 'icon.png'));
// Windows: every size in one .ico (made by scripts/make-icons.js), for the taskbar, title bar and Alt+Tab.
const ico = path.join(APP, 'build', 'icon.ico');
if (fs.existsSync(ico)) fs.copyFileSync(ico, path.join(ASSETS, 'icon.ico'));

/* ------------------------------------------------ the embedded server */

// The bundle is source and static files only. Installers are far too large
// to carry inside another installer, and the running app never needs them.
const SKIP = (rel) => /\.(exe|dmg|AppImage|msi|tmp)$/i.test(rel) || /(^|[\\/])\.DS_Store$/.test(rel);

/** `skip(rel)` leaves out anything else a particular tree should not carry. */
function copyTree(from, to, skip = () => false, rel = '') {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const childRel = rel ? path.join(rel, entry.name) : entry.name;
    if (SKIP(childRel) || skip(childRel)) continue;
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest, skip, childRel);
    else fs.copyFileSync(src, dest);
  }
}

/* ------------------------------------------------- firefox companion */

// build-extension.js writes the Firefox manifest into its archive only; lay the
// same files out as a folder so the app can point Firefox at it.
const FF = path.join(APP, 'companion-firefox');
const EXT = path.join(ROOT, 'extension');
// The Firefox folder and the bundle are rebuilt only when what they are made from changed: another test file may be
// reading them right now, and deleting them under it failed the run.
const STAMP = path.join(APP, '.sync-stamp');
const sources = () => {
  let files = 0, newest = 0;
  for (const dir of ['server', 'web', 'extension', 'brand.json', 'package.json'].map((d) => path.join(ROOT, d))) {
    const list = fs.statSync(dir).isDirectory() ? fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath || e.path, e.name)) : [dir];
    for (const f of list) {
      // ZIPs and temporary outputs are generated concurrently by the
      // companion tests. Neither is part of the desktop bundle.
      if (SKIP(f) || f.startsWith(path.join(ROOT, 'web', 'downloads') + path.sep)) continue;
      files++;
      newest = Math.max(newest, fs.statSync(f).mtimeMs);
    }
  }
  return `${files}:${newest}`;
};
const made = sources();
let fresh = false;
try { fresh = fs.readFileSync(STAMP, 'utf8') === made && fs.existsSync(path.join(FF, 'manifest.json')) && fs.existsSync(path.join(BUNDLE, 'package.json')); } catch { /* never synced */ }
if (!fresh) {
fs.rmSync(FF, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
if (!fs.existsSync(path.join(EXT, 'src', 'background.firefox.js'))) require(path.join(ROOT, 'scripts', 'build-extension.js'));
copyTree(EXT, FF);
fs.rmSync(path.join(FF, 'src', 'background.js'), { force: true });
{
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  const brand = JSON.parse(fs.readFileSync(path.join(ROOT, 'brand.json'), 'utf8'));
  delete manifest.minimum_chrome_version;
  delete manifest.externally_connectable;
  manifest.background = { scripts: ['src/background.firefox.js'] };
  delete manifest.incognito;
  manifest.browser_specific_settings = { gecko: { id: `companion@${brand.apexDomain}`, strict_min_version: '128.0', data_collection_permissions: { required: ['browsingActivity', 'websiteContent'] } } };
  fs.writeFileSync(path.join(FF, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

fs.rmSync(BUNDLE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
copyTree(path.join(ROOT, 'server'), path.join(BUNDLE, 'server'));
// web/downloads/ holds the companion zips the website offers; the app never serves them,
// and bundling them would ship them inside the installer.
copyTree(path.join(ROOT, 'web'), path.join(BUNDLE, 'web'), (rel) => rel === 'downloads');
fs.copyFileSync(path.join(ROOT, 'brand.json'), path.join(BUNDLE, 'brand.json'));
// The server reads its own version from here.
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(BUNDLE, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, private: true }, null, 2));
fs.writeFileSync(STAMP, sources());
}

const count = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).length;
console.log(`  desktop: shared scanner and icons synced; server bundle has ${count(BUNDLE)} files`);
unlock();
