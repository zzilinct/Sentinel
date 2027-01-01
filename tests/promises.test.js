'use strict';
// What the site and the app promise, held against what the shipped code does. A sentence that stops being true fails
// here, and so does a number that no longer matches what it counts.
const fs = require('fs');
const os = require('os');
const path = require('path');
Object.assign(process.env, { NODE_ENV: 'test', FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0', RESEARCH_LITE: '1',
  DB_PATH: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-promises-')), 'sentinel.db') });

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const figures = require('../server/lib/figures');
const engine = require('../server/lib/scan/engine');
const plans = require('../server/lib/plans').publicPlans();
const planbook = require('../web/assets/js/planbook');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const words = (html) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&rsquo;/g, '’').replace(/\s+/g, ' ');
const ALL = ['scam', 'virus', 'malware'];

test('the number of checks counts only those that can answer without opening the page', async () => {
  require('../server/lib/scan/research').setTestFacts('quiet-garden-tools.example', {
    registration: { available: true, registered: true, createdAt: Date.now() - 900 * 86400000, expiresAt: Date.now() + 900 * 86400000, status: [] },
    dns: { resolves: true, addresses: ['203.0.113.9'], mx: true, nameservers: [] },
    http: { ok: false, error: 'not opened', chain: [], tls: null } });
  const v = await engine.scanUrl('https://quiet-garden-tools.example/', { threats: ALL, research: true, mode: 'manual', detail: 'full' });
  assert.equal(v.researched, true);
  const status = Object.fromEntries(v.checklist.items.map((c) => [c.id, c.status]));
  const { ALL_CHECKS } = require('../server/lib/scan/checklist');
  for (const c of ALL_CHECKS.filter(figures.READS_PAGE)) {
    // R10 and R11 read redirects, which only an opened page has.
    if (!['R10', 'R11'].includes(c.id)) assert.equal(status[c.id], 'skip', `${c.id} answers without the page: count it`);
  }
  assert.equal(status.R01, 'pass');
  assert.equal(status.R05, 'pass');
  assert.equal(figures.counts().checks, ALL_CHECKS.filter((c) => !figures.READS_PAGE(c)).length);
});

test('the site asks the code for its numbers and types none', () => {
  const home = read('web/index.html');
  for (const name of ['figure-checks', 'figure-kinds', 'figure-lists', 'figure-threats']) assert.ok(home.includes(`<!-- @include ${name} -->`), name);
  // An include stands where its number will be, so the number before it in the page is not read as its own.
  assert.doesNotMatch(words(home.replace(/<!-- @include [\w-]+ -->/g, 'counted')), /\b\d+ (checks|lists|kinds|sources)\b/);
  assert.doesNotMatch(home, /1,200,000|1200000/);
  // An example's own count leaves out the checks that could not run, or the page would say 117 beside 81.
  assert.doesNotMatch(read('web/assets/js/home.js'), /checks\.total\} checks/);
  const { checks, lists } = figures.counts();
  assert.equal(figures.include('figure-checks'), `<span data-count="${checks}">${checks}</span>`);
  assert.equal(lists, require('../server/lib/scan/feeds').FEEDS.filter((f) => f.kind !== 'files').length);
  assert.match(read('README.md'), new RegExp(`${lists} live public lists`));
  assert.match(read('README.md'), new RegExp(`in ${lists} free, keyless public lists`));
});

test('the threat count is a measured number with its date, or the number of lists when none are loaded', () => {
  const none = words(figures.include('figure-threats', null));
  assert.match(none, new RegExp(`^ ${figures.counts().lists} public lists`));
  assert.match(words(figures.include('figure-threats', { threats: 1181532, on: new Date('2026-12-26T12:00:00Z') })), /1,181,532 .*counted 26 December 2026/);
  assert.equal(figures.measured(), null, 'a few built-in addresses are not a count of the lists');
});

test('the built home page carries the same numbers', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-promises-site-'));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-static.js'), '--out', out], { cwd: ROOT, stdio: 'pipe', env: process.env });
  const home = words(fs.readFileSync(path.join(out, 'index.html'), 'utf8'));
  const n = figures.counts();
  assert.ok(home.includes(` ${n.checks} checks Sentinel can run on a link`) && home.includes(` ${n.kinds} kinds of threat`), 'counted');
  assert.match(home, new RegExp(` ${n.lists} public lists of dangerous sites`));
  // On a device without Windows the page offers what works there: the check in the browser, not a dead button.
  const download = fs.readFileSync(path.join(out, 'download.html'), 'utf8');
  assert.match(download, /<a class="btn btn--lg" href="index\.html#try" data-webapp>/);
});

test('every kind of threat the home page lists is one Sentinel can name', () => {
  const listed = [...read('web/index.html').matchAll(/<span class="kind__icon" data-kind="(\w+)">/g)].map((m) => m[1]);
  assert.equal(listed.length, 16, 'the summary says sixteen');
  // The paste trick is caught on the clipboard (server/lib/scan/clickfix.js), not by a link's checks.
  assert.ok(fs.existsSync(path.join(ROOT, 'server', 'lib', 'scan', 'clickfix.js')));
  assert.deepEqual(listed.filter((k) => k !== 'paste_command' && !figures.kinds().includes(k)), []);
});

test('nothing says Sentinel opens a page for you while the app never does', () => {
  assert.match(read('desktop/src/server.js'), /RESEARCH_ENABLED: '0'/);
  const said = ['web/index.html', 'web/pricing.html', 'web/download.html', 'web/terms.html', 'web/guest.html', 'web/llms.txt'].map((f) => [f, words(read(f))]);
  said.push(['pricing table', words(planbook.ledger(plans, { billingMode: 'disabled' }))]);
  for (const f of ['app.js', 'home.js', 'guest.js', 'app/check.js', 'app/settings.js']) said.push([f, read(`web/assets/js/${f}`).replace(/^\s*\/\/.*$/gm, '')]);
  said.push(['companion settings', words(read('extension/src/options.html'))]);
  for (const [name, text] of said) {
    assert.doesNotMatch(text, /(from|by) (our|Sentinel’s) (own )?servers|visits (the site )?(for you|from)|researche[sd] (the site|as well)|(result|site) (is )?researched|research (on|of|into) (every|the)|phishing kits?\b|its servers also open/i, name);
  }
});

test('the plan each part comes with, on the download page, is the server\'s', () => {
  const rows = Object.fromEntries([...read('web/download.html').matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) => [words(m[1]), m[2]]));
  const from = (has) => ['Every plan', 'Pro and up', 'Max and up', 'Ultimate'][plans.findIndex(has)];
  const row = (start) => Object.entries(rows).find(([k]) => k.startsWith(start))[1];
  assert.equal(row('Masks on scam emails'), from((p) => p.features.emailLive));
  assert.equal(row('Download protection'), from((p) => p.features.liveScanning));
  assert.equal(row('New downloads compared'), 'Every plan');
  assert.match(words(planbook.ledger(plans, { billingMode: 'disabled' })), /Free only compares them with known harmful ones/);
  assert.match(words(read('web/index.html')), /With Pro, Max or Ultimate the Sentinel app looks inside each new download/);
  assert.equal(row('Scan a pasted email'), from((p) => p.features.emailManual));
  assert.equal(row('Look up how old'), from((p) => p.limits.deepScans !== 0));
  assert.equal(row('Marks on every search result'), from((p) => p.features.liveFast));
  assert.equal(row('Scan a file'), from((p) => p.limits.fileScans !== 0));
});

test('the site says what each part does not do, as the code has it', () => {
  const home = words(read('web/index.html'));
  const dl = words(read('web/download.html'));
  const { MAX_FILE_BYTES } = require('../server/lib/scan/filescan');
  for (const page of [home, dl]) {
    assert.ok(page.includes(`file over ${MAX_FILE_BYTES / 1048576} MB`), 'a large file is checked in part');
    assert.doesNotMatch(page, /before a stranger takes over|every browser on the computer|every new download|leave no trace|reads pages behind your logins|now steps in/);
  }
  assert.match(read('web/index.html'), /<li>Free, no card: <!-- @include pricing-free-live --> of watching a week<\/li>/, 'the free minutes come from plans.js');
  // A warning in the inbox is not on Free.
  assert.equal(plans[0].features.emailLive, false);
  assert.match(home, /With Pro, Max or Ultimate, the Sentinel app puts a warning beside messages/);
  // The app's own window asks for an account; the tray needs none.
  assert.match(dl, /system tray, beside the clock, and choose Start scanning/);
  assert.match(read('desktop/src/main.js'), /'Stop scanning' : 'Start scanning'/);
});

test('the terms give the scan history the days the code keeps it', () => {
  const [, days] = /DELETE FROM scan_history WHERE created_at < \?'\)\.run\(t - (\d+) \* day\)/.exec(read('server/lib/db.js'));
  assert.match(read('web/terms.html'), new RegExp(`keeps a ${days}-day scan history`));
});

test('a report says it stays on this computer, and the way to reach us carries nothing of yours', () => {
  for (const f of ['web/assets/js/app/check.js', 'web/assets/js/app/settings.js']) {
    const text = read(f);
    assert.match(text, /kept on this computer\. To tell us too, <a href="https:\/\/github\.com\/zzilinct\/Sentinel\/issues" /, f);
    assert.doesNotMatch(text, /confirmed? .{0,20}for everyone|Sent, thank|Tell us which|Send report/, f);
  }
  for (const f of ['web/index.html', 'web/terms.html', 'web/privacy.html']) assert.doesNotMatch(words(read(f)), /community|for everyone when|confirmed for everyone/i, f);
});

test('what is said about files is true with or without a list of known viruses: they are checked here and not sent', () => {
  for (const f of ['web/index.html', 'web/llms.txt', 'web/privacy.html', 'web/terms.html', 'web/guest.html']) {
    assert.doesNotMatch(words(read(f)), /compared online|fingerprint (is|may be) (ever )?(sent|kept|compared)|known malicious file|against known threats|list of known threats/i, f);
  }
  assert.match(words(read('web/index.html')), /looks inside each new download, on your computer, and asks the antivirus in Windows/);
  // Windows is really asked, wherever the app looks at a file: downloads, Defense and the right-click menu.
  assert.equal((read('desktop/src/main.js').match(/systemScan: windowsScan\.check/g) || []).length, 3);
});

test('no page offers a web app or another device before there is one', () => {
  assert.equal(JSON.parse(read('brand.json')).launched, false, 'once the site has accounts these sentences can come back');
  for (const f of ['web/index.html', 'web/pricing.html', 'web/download.html', 'web/partials/footer.html', 'web/llms.txt']) {
    assert.doesNotMatch(words(read(f)), /web app\b|other devices|uploaded for that check/i, f);
    assert.doesNotMatch(read(f), /href="\/app"/, f);
  }
  assert.doesNotMatch(read('web/assets/js/app/first.js') + read('web/assets/js/look-app.js').replace(/^\s*(\/\/|\*).*$/gm, ''), /your other devices/);
});

test('the inbox examples are what the inbox check really says about those rows', async () => {
  const tile = /<h3>Scam emails, marked<\/h3>[\s\S]*?<\/article>/.exec(read('web/index.html'))[0];
  const rows = [...tile.matchAll(/<div class="t">([^:<]+): (.*?)<\/div><div class="s">(.*?)<\/div><\/div>(?:<span class="m m--(\w+)")?/g)];
  assert.equal(rows.length, 2);
  for (const [, fromName, subject, body, mark] of rows) {
    const v = await engine.scanEmail({ fromName, subject, body }, { threats: ALL, mode: 'live', detail: 'compact', research: false, preview: true });
    assert.equal(v.overall.badge || (v.overall.partial ? undefined : 'clear'), mark, `${fromName}: ${subject}`);
  }
});
