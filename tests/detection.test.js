'use strict';
process.env.NODE_ENV = 'test';
process.env.RESEARCH_ALLOW_PRIVATE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { startFixtureServer, applyFacts, knownBadSample, fakeStealerExe, sha256 } = require('./fixtures');

require('../server/seed').run({ quiet: true });
const engine = require('../server/lib/scan/engine');
const feeds = require('../server/lib/scan/feeds');

let fixture;
test.before(async () => {
  fixture = await startFixtureServer();
  process.env.RESEARCH_TEST_PORT = String(fixture.address().port);
  applyFacts();
});
test.after(() => fixture.close());

const scan = (url, opts = {}) => engine.scanUrl(url, { threats: ['scam', 'virus', 'malware'], ...opts });
const lvl = (v, t) => v.threats[t].level;

/* ----------------------------------------------------------- known scams */

test('known scam domains are confirmed (red) from knowledge alone', async () => {
  for (const url of ['https://paypa1-secure-login.com/account', 'https://metamask-wallet-restore.cfd/', 'http://usps-redelivery-fee.sbs/pay']) {
    const v = await scan(url);
    assert.equal(lvl(v, 'scam'), 'confirmed', url);
    assert.equal(v.threats.scam.badge, 'red');
    assert.equal(v.knowledge.known, true);
    assert.equal(v.knowledge.discountApplied, false, 'no discount when the site is known');
  }
});

test('known malware and virus hosts light the right mask', async () => {
  assert.equal(lvl(await scan('https://chrome-update-required.top/'), 'malware'), 'confirmed');
  assert.equal(lvl(await scan('https://free-crack-downloads.icu/'), 'virus'), 'confirmed');
});

test('a threat list that has not changed since the last download is not imported again', async () => {
  const http = require('http');
  const body = 'unchanged-list-one.example\nunchanged-list-two.example\n';
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const feed = { ...feeds.FEEDS.find((f) => f.id === 'phishing_database'), id: 'test_unchanged', parts: false, url: `http://127.0.0.1:${server.address().port}/list.txt` };
    const first = await feeds._test.refreshFeed(feed);
    assert.equal(first.ok, true);
    assert.ok(!first.unchanged, 'the first download is imported');
    const second = await feeds._test.refreshFeed(feed);
    assert.equal(second.ok, true);
    assert.equal(second.unchanged, true, 'the same list again is not');
    assert.equal(second.entries, first.entries);
  } finally { server.close(); }
});

test('a list published in parts is read whole, and one missing part leaves what was there', async () => {
  const files = { '/l/m.txt': 'part1.txt\npart1.txt\npart2.txt\n', '/l/part1.txt': 'in-part-one.example\n', '/l/part2.txt': 'in-part-two.example' };
  const server = require('http').createServer((req, res) => { res.writeHead(files[req.url] ? 200 : 404); res.end(files[req.url]); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { db } = require('../server/lib/db');
  const stored = () => db.prepare("SELECT host FROM feed_hosts WHERE source = 'test_parts' ORDER BY host").all().map((r) => r.host);
  try {
    const feed = { ...feeds.FEEDS.find((f) => f.id === 'phishing_database'), id: 'test_parts', url: `http://127.0.0.1:${server.address().port}/l/m.txt` };
    assert.equal((await feeds._test.refreshFeed(feed)).entries, 2);
    delete files['/l/part2.txt'];
    files['/l/part1.txt'] = 'changed.example\n';
    assert.equal((await feeds._test.refreshFeed(feed)).ok, false);
    assert.deepEqual(stored(), ['in-part-one.example', 'in-part-two.example']);
    assert.equal(db.prepare("SELECT entries FROM feed_status WHERE source = 'test_parts'").get().entries, 2, 'and it still counts');
    files['/l/m.txt'] = '../elsewhere.txt\n';
    assert.equal((await feeds._test.refreshFeed(feed)).ok, false, 'a name that leaves the folder is refused');
  } finally { server.close(); }
});

test('a host list is imported as a difference: only what vanished is removed, only what is new is added', async () => {
  const feed = { ...feeds.FEEDS.find((f) => f.id === 'phishing_database'), id: 'test_diff' };
  const first = await feeds.importLines(feed, ['diff-one.example', 'diff-two.example', 'WWW.Diff-Three.example.', 'www.paypal.com']);
  assert.equal(first.count, 3, 'paypal.com is never listed');
  assert.deepEqual([...first.added].sort(), ['diff-one.example', 'diff-three.example', 'diff-two.example']);
  const second = await feeds.importLines(feed, ['diff-two.example', 'diff-three.example', 'diff-four.example']);
  assert.equal(second.count, 3);
  assert.deepEqual([...second.added], ['diff-four.example'], 'only the new host is added');
  assert.deepEqual([...second.removed], ['diff-one.example'], 'only the vanished host is removed');
  const { db } = require('../server/lib/db');
  const stored = db.prepare('SELECT host FROM feed_hosts WHERE source = ? ORDER BY host').all('test_diff').map((r) => r.host);
  assert.deepEqual(stored, ['diff-four.example', 'diff-three.example', 'diff-two.example']);
});

test('imported public feeds are used as knowledge', async () => {
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'openphish'), [
    'https://compromised-dentist-site.com/wp-content/uploads/secure/login.php',
    'https://brand-new-phish-zone.com/'
  ]);
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'urlhaus'), [
    'http://198.51.100.7/bins/mozi.m',
    'https://cdn-files-storage.net/payload/invoice_2026.exe'
  ]);
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'phishing_database'), ['netflix-account-hold.com', 'google.com']);
  await feeds.rebuildTokens();

  assert.equal(lvl(await scan('https://compromised-dentist-site.com/wp-content/uploads/secure/login.php'), 'scam'), 'confirmed');
  // Other pages of that site are likely dangerous while it hosts a listed page, and the reason says
  // exactly what is known. It is not "confirmed": nobody has listed this address.
  const deep = await scan('https://compromised-dentist-site.com/about-us');
  assert.equal(lvl(deep, 'scam'), 'likely');
  assert.equal(deep.threats.scam.badge, 'orange');
  assert.ok(deep.reasons.some((r) => /another page on this site is listed by OpenPhish; this address is not/i.test(r.text)), 'the reason says why');
  // The front page is not the listed page (paypay.ne.jp has one listed page too): a note, not a warning.
  const root = await scan('https://compromised-dentist-site.com/');
  assert.equal(lvl(root, 'scam'), 'caution');
  assert.ok(root.reasons.some((r) => /another page on this site is listed by OpenPhish; this is not one of them/i.test(r.text)), 'the note says why');
  // "www." on either side of the list makes no difference.
  assert.equal(lvl(await scan('https://www.brand-new-phish-zone.com/'), 'scam'), 'confirmed');
  assert.equal(lvl(await scan('https://brand-new-phish-zone.com/anything'), 'scam'), 'confirmed');
  assert.equal(lvl(await scan('https://cdn-files-storage.net/payload/invoice_2026.exe'), 'virus'), 'confirmed');
  assert.equal(lvl(await scan('https://netflix-account-hold.com/'), 'scam'), 'confirmed');
  // Allowlisted domains are never imported from a feed.
  assert.equal(lvl(await scan('https://google.com/'), 'scam'), 'safe');
});

/* ------------------------------------------------------------ safe sites */

test('well-known and ordinary sites stay clean', async () => {
  for (const url of ['https://www.google.com/search?q=weather', 'https://github.com/nodejs/node', 'https://en.wikipedia.org/wiki/Phishing',
    'https://www.paypal.com/signin', 'https://freelance.com/', 'https://accountants.co.uk/', 'https://nationwide-freephone.co.uk/',
    'https://www.bbc.co.uk/news', 'https://john-smith-photography.com/']) {
    const v = await scan(url);
    for (const t of ['scam', 'virus', 'malware']) assert.equal(v.threats[t].badge, null, `${url} ${t} ${v.threats[t].score}`);
  }
});

test('today\'s phishing shapes are flagged from the address alone; customers\' spaces on business platforms are not', async () => {
  // From a live phishing feed (addresses only, nothing opened): a brand planted in front of an unrelated domain,
  // Asian and sign-in brands, a hyphen put inside a brand's name, a brand in the path with the digits stuck on.
  const flagged = ['https://naver.evergreenfin.ltd/', 'https://rakutenid.evergreenfin.ltd/', 'https://okta.evergreenfin.ltd/',
    'https://chase.phntm.com/', 'https://facebook.sioll.net/', 'https://sell.tik-tokbusiness.com/login', 'https://coin-base.help/'];
  for (const url of flagged) assert.ok((await scan(url)).overall.badge, url);
  const clear = ['https://acme.zendesk.com/', 'https://paypal.okta.com/', 'https://naver.com/', 'https://www.rakuten.co.jp/',
    'https://login.yahoo.com/', 'https://my-app-lessons.com/', 'https://check-in.com/'];
  for (const url of clear) {
    const v = await scan(url);
    assert.equal(v.overall.badge, null, `${url} ${v.threats.scam.score}`);
  }
  const path = await scan('https://sopport-cloud.us/icloud2022-esp.php/');
  assert.ok(path.checklist.items.some((c) => c.id === 'U40' && c.status === 'fail'), 'icloud in "icloud2022-esp.php" counts as a brand in the path');
  // A kit family: "support" misspelled in the domain, iCloud in the path.
  for (const url of ['https://sopports-net.us/icloud-archivos/x.php', 'https://suportcloud.com/icloud-archivos/x.php', 'https://paypal-suport.com/']) {
    assert.ok((await scan(url)).overall.badge, url);
  }
  // Spelled right, or another language's word: nothing counted against them.
  for (const url of ['https://www.servicios.com/', 'https://www.securitas.com/', 'https://suporte.itau.com.br/', 'https://www.accountingtoday.com/',
    'https://supportive-care.org/', 'https://billings-montana.com/', 'https://www.sportsaccount.com/']) {
    const v = await scan(url);
    assert.ok(!v.checklist.items.some((c) => c.id === 'U54' && c.status === 'fail'), url);
  }
  // A page named after a CAPTCHA service on a site that is not one (the "paste this into Windows" trick).
  assert.ok((await scan('https://odufps-fudyfuy.com/hcaptcha')).checklist.items.some((c) => c.id === 'U55' && c.status === 'fail'));
  assert.ok(!(await scan('https://www.google.com/recaptcha/admin')).checklist.items.some((c) => c.id === 'U55' && c.status === 'fail'));
});

test('names are read like words: overdrive is not onedrive misspelled, but onedrlve, 0nedrive and onedriive are', async () => {
  const { isRealWords } = require('../server/lib/scan/url');
  assert.ok(isRealWords('overdrive') && isRealWords('over-drive'));
  for (const w of ['onedrlve', 'netfliks', 'coinbse', 'linkedln', 'microsofy', 'facebok', 'paypai']) assert.ok(!isRealWords(w), w);
  const od = await scan('https://www.overdrive.com/');
  assert.equal(od.overall.badge, null, `overdrive.com ${od.threats.scam.score}`);
  for (const url of ['https://0nedrive.com/', 'https://onedrlve.com/', 'https://onedriive-login.com/', 'https://www.linkedln.com/', 'https://coinbse.com/']) {
    assert.ok((await scan(url)).overall.badge, url);
  }
  // A real word near a brand still counts next to other warning signs.
  assert.ok((await scan('https://overdrive-login-verify.xyz/')).overall.badge);
});

test('a number that is its own word is a name, not a disguise: 1password and 23andme are clean, paypa1 and micros0ft are not', async () => {
  for (const url of ['https://1password.com/', 'https://www.23andme.com/', 'https://www.1800flowers.com/', 'https://99designs.com/', 'https://hotel24.com/']) {
    const v = await scan(url);
    assert.equal(v.threats.scam.level, 'safe', `${url} ${v.threats.scam.score}`);
  }
  for (const url of ['https://paypa1.com/', 'https://paypal1.com/', 'https://micros0ft-login.net/']) assert.ok((await scan(url)).overall.badge, url);
  // Password managers are brands too: their name on someone else's address is borrowed.
  for (const url of ['https://lastpass-vault-login.com/', 'https://bitwarden-secure.net/']) assert.ok((await scan(url)).overall.badge, url);
});

test('unpaid-toll texts, look-alike letters and fake .gov names are caught; the real agencies and institutions are not', async () => {
  for (const url of ['https://ezdrivema-tolls.com/pay', 'https://ezpassnj-toll.xin/', 'https://sunpass-toll-services.top/pay', 'https://txtag-unpaidtoll.com/',
    'https://paypai.com/signin', 'https://robloxx.com/users/1/profile', 'https://ssa-gov-statement.com/download', 'https://norton-subscription-refund.com/',
    'https://geek-squad-renewal.com/', 'https://ticketmaster-resale-tickets.net/', 'https://browser-update-required.net/', 'https://verify-human-captcha.com/']) {
    assert.ok((await scan(url)).overall.badge, url);
  }
  for (const url of ['https://www.sunpass.com/', 'https://www.txtag.org/', 'https://www.ezdrivema.com/', 'https://www.peachpassgo.com/', 'https://www.norton.edu/', 'https://www.goggles.com/', 'https://www.ssa.gov/',
    'https://www.captcha.net/', 'https://www.windowsupdate.com/', 'https://www.mozilla.org/en-US/firefox/new/', 'https://www.java.com/en/download/']) {
    const v = await scan(url);
    assert.equal(v.overall.badge, null, `${url} ${v.threats.scam.score}`);
  }
});

test('pages ABOUT a brand (reviews, news, forums, how-tos) are not dressed up as it; a bank folder beside a sign-in folder is', async () => {
  for (const url of ['https://www.nerdwallet.com/reviews/banking/chase-bank', 'https://www.trustpilot.com/review/www.chase.com', 'https://www.reddit.com/r/Chase/comments/abc/chase_online_login_issue/',
    'https://www.cnbc.com/2026/01/02/chase-bank-outage-customers.html', 'https://www.pcmag.com/how-to/how-to-delete-your-paypal-account', 'https://www.consumerfinance.gov/complaint/paypalaccount',
    'https://www.yelp.com/biz/chase-bank-new-york-120', 'https://auth0.com/docs/authenticate/identity-providers/social-identity-providers/microsoft-account']) {
    const v = await scan(url);
    assert.equal(v.overall.badge, null, `${url} ${v.threats.scam.score}`);
    assert.ok(!v.checklist.items.some((c) => ['U40', 'U50', 'U58', 'U14'].includes(c.id) && c.status === 'fail'), url);
  }
  const bank = await scan('https://securitynotifications.org/login/chasebank/mfjr2p5001vn?u=567236');
  assert.ok(bank.checklist.items.some((c) => c.id === 'U58' && c.status === 'fail'));
  assert.ok((await scan('https://regal-lolly-92b4a1.netlify.app/gghjkjctdtydffuiijgugug.html')).checklist.items.some((c) => c.id === 'U56' && c.status === 'fail'));
});

test('more banks, posts, streaming and tax brands are guarded; their fan and companion sites are not flagged', async () => {
  for (const url of ['https://navyfederal-secure-login.com/', 'https://disneyplus-billing-update.com/', 'https://turbotax-refund-claim.net/', 'https://etsy-seller-verify.com/', 'https://postnl-pakket-douane.top/']) {
    assert.ok((await scan(url)).overall.badge, url);
  }
  for (const url of ['https://www.disneyfoodblog.com/', 'https://www.minecraft.wiki/', 'https://minecraft-heads.com/', 'https://twitchtracker.com/', 'https://www.purexbox.com/', 'https://www.navyfederal.org/', 'https://www.max.com/']) {
    assert.equal((await scan(url)).overall.badge, null, url);
  }
});

test('task-job offers and expiring voicemail links are caught; real gig ads and office voicemail are not', async () => {
  const mail = (from, subject, body) => engine.scanEmail({ from, subject, body }, { threats: ['scam', 'virus', 'malware'], detail: 'full' });
  const job = await mail('Sarah HR <sarah.recruit2026@gmail.com>', 'Remote part-time job, earn $300-$800 daily',
    'Simple tasks: rate products online, 60-90 minutes a day, earn $300-$800 daily. Contact me on WhatsApp to start today.');
  assert.ok(job.threats.scam.badge, `task job ${job.threats.scam.score}`);
  const vm = await mail('Voice Mail <noreply@vm-notify-center.net>', 'You have a new voice message (0:42)',
    'Listen to the message: https://vm-notify-center.net/listen?id=88213\nThis message will be deleted in 48 hours.');
  assert.ok(vm.threats.scam.badge, `voicemail ${vm.threats.scam.score}`);
  const refund = await mail('Billing Team <billing@account-refunds-center.com>', 'Refund of $349.99 approved',
    'We overcharged your subscription. To receive your refund of $349.99, confirm your card details here: https://account-refunds-center.com/claim');
  assert.ok(refund.threats.scam.badge, `refund ${refund.threats.scam.score}`);
  for (const [from, subject, body] of [
    ['DoorDash <no-reply@doordash.com>', 'Earn on your schedule', 'Earn up to $25 per hour delivering with DoorDash. No experience needed. Sign up: https://dasher.doordash.com/en-us'],
    ['Ooma <voicemail@ooma.com>', 'New voicemail from WIRELESS CALLER', 'You have a new voicemail (0:21). Listen online: https://my.ooma.com/voicemail']]) {
    assert.equal((await mail(from, subject, body)).threats.scam.badge, null, subject);
  }
});

test('a free user page named for a brand with a lure after it is caught; one named in ordinary words is not', async () => {
  for (const url of ['http://sites.google.com/view/shopeehethongxulydonhang2026vn/home/', 'https://sites.google.com/view/netflixsupportcenterxz', 'https://tinyurl-blox-web.blogspot.com/']) {
    assert.ok((await scan(url)).overall.badge, url);
  }
  for (const url of ['https://sites.google.com/view/applewoodelementary/home', 'https://sites.google.com/view/paypalfanclub/home', 'https://sites.google.com/view/amazonia-research/home', 'https://linktr.ee/netflixfan', 'https://tinyurl.com/y7abc123']) {
    assert.equal((await scan(url)).overall.badge, null, url);
  }
});

test('a place named for its sponsor is its own name; a brand joined to words hiding bait is not', async () => {
  for (const url of ['https://www.wellsfargocenterphilly.com/', 'https://www.capitalonearena.com/', 'https://www.chasecenter.com/']) {
    assert.ok(!(await scan(url)).checklist.items.some((c) => c.id === 'U22' && c.status === 'fail'), url);
  }
  for (const url of ['https://www.paypalcentersupport.com/', 'https://www.amazoncenterverify.com/']) {
    assert.ok((await scan(url)).checklist.items.some((c) => c.id === 'U22' && c.status === 'fail'), url);
  }
});

test('what the search result says about a site is read without opening it: a title claiming the brand the address imitates', async () => {
  const run = (url, hint) => engine.scanUrls([url], { threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'full', hints: { [url]: hint } }).then((r) => r[0]);
  const claim = await run('https://onedrlve.com/login', { title: 'Microsoft OneDrive - Sign in', query: 'onedrive login' });
  assert.ok(claim.checklist.items.some((c) => c.id === 'X01' && c.status === 'fail'), 'the disguise in its own words');
  const own = await run('https://www.overdrive.com/', { title: 'OverDrive: Free ebooks, audiobooks & more', query: 'overdrive libby' });
  assert.equal(own.threats.scam.score, 0, 'shown under its own name, searched for by name: nothing against it');
  const article = await run('https://www.wikihow.com/Contact-PayPal', { title: 'How to Contact PayPal - wikiHow', query: 'contact paypal' });
  assert.ok(!article.checklist.items.some((c) => c.id === 'X01' && c.status === 'fail'), 'a title that only mentions a brand is fine');
  assert.equal((await run('https://www.paypal.com/signin', { title: 'Log in to your PayPal account', query: 'paypal' })).overall.badge, null);
});

test('no knowledge-base record lowers the risk score', async () => {
  const v = await scan('https://secure-account-update.online/');
  assert.equal(v.knowledge.known, false);
  assert.equal(v.knowledge.discountApplied, true);
  const raw = v.checklist.items.filter((c) => c.threat === 'scam' && c.status !== 'skip').reduce((s, c) => s + c.points + ((c.extra && c.extra.scam) || 0), 0);
  assert.ok(v.threats.scam.score < raw, `discounted ${v.threats.scam.score} < raw ${raw}`);
});

/* ------------------------------------------------------ suspicious sites */

test('suspicious addresses get yellow or orange, never red without evidence', async () => {
  const cases = {
    'http://paypal.com.secure-verify-login.xyz/signin': 'likely',
    'https://amaz0n-refund.top/claim-reward': 'likely',
    'https://free-giftcard-claim-now.tk/': 'likely',
    'https://steamcommunlty-trade.com/': 'likely'
  };
  for (const [url, expected] of Object.entries(cases)) {
    const v = await scan(url);
    assert.equal(lvl(v, 'scam'), expected, `${url} scored ${v.threats.scam.score}`);
    assert.notEqual(v.threats.scam.badge, 'red');
  }
  const ip = await scan('http://192.0.2.44/admin');
  assert.ok(['suspicious', 'caution'].includes(lvl(ip, 'scam')), `bare IP ${ip.threats.scam.score}`);
});

test('a new domain built like a known scam is flagged by comparison', async () => {
  const v = await scan('https://paypal-secure-login.net/');
  const c01 = v.checklist.items.find((c) => c.id === 'C01');
  assert.equal(c01.status, 'fail', c01.detail);
});

test('disguised program downloads raise the virus mask', async () => {
  const v = await scan('https://files-share.example.com/Invoice_March.pdf.exe');
  assert.ok(['likely', 'confirmed'].includes(lvl(v, 'virus')), `virus ${v.threats.virus.score}`);
});

test('the checklist is extensive and every item explains itself', async () => {
  const v = await scan('https://example-unknown-shop.store/', { research: true });
  assert.ok(v.checklist.total >= 80, `only ${v.checklist.total} checks`);
  for (const item of v.checklist.items) {
    assert.ok(item.id && item.title && item.threat && item.status, JSON.stringify(item));
    assert.ok(['scam', 'virus', 'malware'].includes(item.threat));
  }
});

/* ------------------------------------------------ research (Pro / Max) */

test('research: credential phishing page is confirmed', async () => {
  const v = await scan('https://paypal-account-verify.com/login', { research: true });
  assert.equal(v.researched, true);
  assert.equal(lvl(v, 'scam'), 'confirmed', JSON.stringify(v.reasons));
  const ids = new Set(v.checklist.items.filter((c) => c.status === 'fail').map((c) => c.id));
  for (const id of ['R01', 'P01', 'P02', 'P03', 'P04']) assert.ok(ids.has(id), `expected ${id} to fail`);
});

test('research: the same phishing page without research is only orange', async () => {
  const v = await scan('https://paypal-account-verify.com/login', { research: false });
  assert.equal(v.researched, false);
  assert.equal(lvl(v, 'scam'), 'likely');
  assert.ok(v.checklist.items.filter((c) => c.research).every((c) => c.status === 'skip'));
});

test('research: wallet seed-phrase drainer is confirmed', async () => {
  const v = await scan('https://wallet-connect-restore.xyz/', { research: true });
  assert.equal(lvl(v, 'scam'), 'confirmed', JSON.stringify(v.reasons));
});

test('research: ClickFix fake update is confirmed malware', async () => {
  const v = await scan('https://browser-update-center.top/', { research: true });
  assert.equal(lvl(v, 'malware'), 'confirmed', JSON.stringify(v.reasons));
});

test('research: hidden cryptominer is confirmed malware', async () => {
  const v = await scan('https://free-recipes-blog.site/', { research: true });
  assert.equal(lvl(v, 'malware'), 'confirmed');
  assert.equal(v.threats.scam.badge, null, 'a mining blog is not a scam');
});

test('research: parcel redelivery-fee scam is at least likely', async () => {
  const v = await scan('https://parcel-redelivery-fee.com/', { research: true });
  assert.ok(['likely', 'confirmed'].includes(lvl(v, 'scam')), `scam ${v.threats.scam.score} ${JSON.stringify(v.reasons)}`);
});

test('research: established small businesses stay clean', async () => {
  for (const url of ['https://good-bakery.com/', 'https://ordinary-news.org/']) {
    const v = await scan(url, { research: true });
    for (const t of ['scam', 'virus', 'malware']) assert.equal(v.threats[t].badge, null, `${url} ${t}=${v.threats[t].score} ${JSON.stringify(v.reasons)}`);
  }
});

test('research: redirect into a known scam is confirmed', async () => {
  const v = await scan('https://link-bouncer.info/go', { research: true });
  assert.equal(lvl(v, 'scam'), 'confirmed', JSON.stringify(v.reasons));
});

test('research: downloaded programs are file-scanned', async () => {
  const stealer = await scan('https://tools-download-hub.net/setup.exe', { research: true });
  assert.ok(['likely', 'confirmed'].includes(lvl(stealer, 'virus')), `virus ${stealer.threats.virus.score}`);
  assert.ok(['likely', 'confirmed'].includes(lvl(stealer, 'malware')), `malware ${stealer.threats.malware.score}`);

  const sample = await scan('https://known-sample-host.net/sample.bin', { research: true });
  assert.equal(lvl(sample, 'virus'), 'confirmed');
});

/* --------------------------------------------------------------- files */

test('files: known malicious hashes are confirmed', () => {
  const buf = knownBadSample();
  const v = engine.scanUpload(buf, 'sample.bin');
  assert.equal(v.file.sha256, sha256(buf));
  assert.equal(v.threats.virus.level, 'confirmed');
  assert.equal(v.threats.virus.badge, 'red');
});

test('files: disguised executables and stealers are caught', () => {
  const v = engine.scanUpload(fakeStealerExe(), 'Invoice_2026.pdf');
  assert.ok(['likely', 'confirmed'].includes(v.threats.virus.level), `virus ${v.threats.virus.score}`);
  assert.ok(['likely', 'confirmed'].includes(v.threats.malware.level), `malware ${v.threats.malware.score}`);
});

test('files: script droppers and macro documents are caught', () => {
  // Inert text that names the download-and-run techniques the rule looks for.
  const dropper = engine.scanUpload(Buffer.from('inert sample: uses WScript.Shell, then DownloadString, then Invoke-Expression'), 'update.vbs');
  assert.ok(['likely', 'confirmed'].includes(dropper.threats.malware.level), `dropper ${dropper.threats.malware.score}`);

  const docm = zipOf({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<doc/>', 'word/vbaProject.bin': 'Attribute VB_Name = "ThisDocument"\nSub AutoOpen()\nEnd Sub' });
  const macro = engine.scanUpload(docm, 'Quarterly_Report.docm');
  assert.ok(['suspicious', 'likely', 'confirmed'].includes(macro.threats.malware.level), `macro ${macro.threats.malware.score}`);
});

test('files: archives containing programs raise the virus mask; clean files stay clean', () => {
  const zip = zipOf({ 'readme.txt': 'hello', 'photos/IMG_2231.jpg.exe': 'MZ....' });
  const v = engine.scanUpload(zip, 'photos.zip');
  assert.ok(['suspicious', 'likely', 'confirmed'].includes(v.threats.virus.level), `archive ${v.threats.virus.score}`);

  const clean = engine.scanUpload(Buffer.from('Shopping list: eggs, milk, flour, butter.\n'.repeat(20)), 'list.txt');
  assert.equal(clean.threats.virus.badge, null);
  assert.equal(clean.threats.malware.badge, null);
});

test('files: zip bombs and corrupt archives do not crash the scanner', () => {
  const bomb = zipOf({ 'AndroidManifest.xml': Buffer.alloc(20 * 1024 * 1024, 0) });
  assert.doesNotThrow(() => engine.scanUpload(bomb, 'app.apk'));
  assert.doesNotThrow(() => engine.scanUpload(Buffer.from('PK truncated garbage'), 'broken.zip'));
});

/* --------------------------------------------------------------- email */

test('email: brand spoof with a mismatched link and program attachment', async () => {
  const v = await engine.scanEmail({
    from: 'PayPal Security <alerts.paypal.security@gmail.com>',
    replyTo: 'recovery@paypal-account-verify.com',
    subject: 'URGENT: Your account has been suspended',
    body: 'Dear customer, we detected unusual activity. Verify your account within 24 hours or it will be permanently disabled.',
    links: [{ href: 'https://paypal-account-verify.com/login', text: 'https://www.paypal.com/security' }],
    attachments: ['Account_Statement.pdf.exe']
  }, { research: false, threats: ['scam', 'virus', 'malware'] });
  assert.ok(['likely', 'confirmed'].includes(v.threats.scam.level), `scam ${v.threats.scam.score}`);
  assert.ok(['likely', 'confirmed'].includes(v.threats.virus.level), `virus ${v.threats.virus.score}`);
});

test('email: an ordinary newsletter is clean', async () => {
  const v = await engine.scanEmail({
    from: 'GitHub <noreply@github.com>',
    subject: 'Your weekly digest',
    body: 'Hi Ada, here are the repositories trending in your network this week.',
    links: [{ href: 'https://github.com/trending', text: 'See what is trending' }],
    attachments: []
  }, { research: false, threats: ['scam', 'virus', 'malware'] });
  for (const t of ['scam', 'virus', 'malware']) assert.equal(v.threats[t].badge, null, `${t} ${v.threats[t].score}`);
});

/* ----------------------------------------------------------------- utils */

function zipOf(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(comp.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, comp);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('research caches the complete request URL, not just its host and path', async () => {
  const { research } = require('../server/lib/scan/research');
  const { analyze } = require('../server/lib/scan/url');
  const first = await research(analyze('https://query-sensitive.example/view?version=clean'));
  const other = await research(analyze('https://query-sensitive.example/view?version=other'));
  assert.equal(first.http.page.title, 'Clean page');
  assert.equal(other.http.page.title, 'Different page');
  assert.equal(other.cached, undefined);
  const repeated = await research(analyze('https://query-sensitive.example/view?version=clean'));
  assert.equal(repeated.cached, true);
  const http = await research(analyze('http://query-sensitive.example/view?version=clean'));
  assert.equal(http.http.finalUrl, 'http://query-sensitive.example/view?version=clean');
  const lite = await research(analyze('https://query-sensitive.example/'), { lite: true });
  const repeatedLite = await research(analyze('https://query-sensitive.example/another'), { lite: true });
  assert.equal(lite.http.ok, false);
  assert.equal(repeatedLite.cached, true);
  assert.equal(repeatedLite.lite, true);
});

test('feed updates invalidate previous verdicts without waiting for the cache TTL', async () => {
  const url = 'https://fresh-feed-review.example/';
  const feed = { id: 'cache-regression', kind: 'hosts', threat: 'scam', category: 'phishing' };
  assert.equal(lvl(await scan(url, { research: false }), 'scam'), 'safe');
  await feeds.importLines(feed, ['fresh-feed-review.example']);
  assert.equal(lvl(await scan(url, { research: false }), 'scam'), 'confirmed');
});

test('extensionless downloads remain hash-scanned after the core cache is invalidated', async () => {
  const url = 'https://known-sample-host.net/download';
  assert.equal(lvl(await scan(url, { research: true }), 'virus'), 'confirmed');
  engine.invalidate('known-sample-host.net');
  const again = await scan(url, { research: true });
  assert.equal(lvl(again, 'virus'), 'confirmed');
  assert.equal(again.file.sha256, sha256(knownBadSample()));
});

test('file signatures recognize shortcuts regardless of filename and UTF-16 dropper text', () => {
  const header = Buffer.alloc(76);
  Buffer.from('4c0000000114020000000000c000000000000046', 'hex').copy(header);
  const shortcut = engine.scanUpload(Buffer.concat([header, Buffer.from('inert reference: powershell.exe', 'utf16le')]), 'photo.dat');
  assert.equal(shortcut.file.type, 'lnk');
  assert.equal(shortcut.checklist.items.find(c => c.id === 'F13').status, 'fail');
  const script = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('inert sample: WScript.Shell DownloadString Invoke-Expression', 'utf16le')]);
  assert.equal(engine.scanUpload(script, 'update.vbs').threats.malware.level, 'likely');
  const bigEndian = Buffer.from(script).swap16();
  assert.equal(engine.scanUpload(bigEndian, 'update.vbs').threats.malware.level, 'likely');
  const clean = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Shopping list: milk and eggs', 'utf16le')]);
  assert.equal(engine.scanUpload(clean, 'notes.txt').threats.malware.badge, null);
});

test('pasted email text and links beyond the first 25 are actually scanned', async () => {
  const body = 'Please see (https://paypa1-secure-login.com/account).';
  assert.equal((await engine.scanEmail({ body })).threats.scam.level, 'confirmed');
  const links = Array.from({ length: 30 }, (_, i) => ({ href: `https://ordinary-news.org/?item=${i}` }));
  links.push({ href: 'https://paypa1-secure-login.com/account' });
  assert.equal((await engine.scanEmail({ body: 'Documents', links })).threats.scam.level, 'confirmed');
});

test('same-host redirect hops are checked without inventing a scam verdict for malware', async () => {
  const { db } = require('../server/lib/db');
  const { urlKey } = require('../server/lib/scan/url');
  db.prepare('INSERT OR REPLACE INTO feed_urls (url_key, host, source, threat, category, added_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(urlKey('https://docs.google.com/redirect-fixture/listed'), 'docs.google.com', 'urlhaus', 'malware', 'malware', Date.now());
  const v = await scan('https://docs.google.com/redirect-fixture/start', { research: true });
  assert.equal(lvl(v, 'malware'), 'confirmed');
  assert.notEqual(lvl(v, 'scam'), 'confirmed');
  assert.equal(v.threats.scam.badge, null);
});

test('a blocked redirect does not discard known threats in earlier hops', async () => {
  const { db } = require('../server/lib/db');
  const { urlKey } = require('../server/lib/scan/url');
  db.prepare('INSERT INTO feed_urls (url_key, host, source, threat, category, added_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(urlKey('https://docs.google.com/redirect-failure/listed'), 'docs.google.com', 'urlhaus', 'malware', 'malware', Date.now());
  const v = await scan('https://docs.google.com/redirect-failure/start', { research: true });
  assert.equal(v.threats.malware.level, 'confirmed');
  assert.equal(v.research.reachable, false);
});

test('a front-page listing does not confirm unrelated threats from another feed', async () => {
  const { db } = require('../server/lib/db');
  const { urlKey, analyze } = require('../server/lib/scan/url');
  const insert = db.prepare('INSERT INTO feed_urls (url_key, host, source, threat, category, added_at) VALUES (?, ?, ?, ?, ?, ?)');
  const host = 'ordinary-feed-review.example';
  insert.run(urlKey(`https://${host}/`), host, 'openphish', 'scam', 'phishing', Date.now());
  insert.run(urlKey(`https://${host}/one-page`), host, 'urlhaus', 'malware', 'malware', Date.now());
  const known = await require('../server/lib/scan/knowledge').lookup(analyze(`https://${host}/another-page`));
  assert.equal(known.matches.find(m => m.source === 'urlhaus').strength, 'inferred');
  assert.equal(known.matches.find(m => m.source === 'openphish').strength, 'confirmed');
});

test('interrupted downloads are marked incomplete and never hashed as whole files', async () => {
  const { safeFetch } = require('../server/lib/scan/netguard');
  const response = await safeFetch('https://partial-download.example/file');
  assert.equal(response.truncated, true);
  const v = await scan('https://partial-download.example/file', { research: true });
  assert.equal(v.file, null);
  assert.equal(v.checklist.items.find(c => c.id === 'D-limit').status, 'warn');
});

test('email reports incomplete coverage when links exceed the cap or fail to scan', async () => {
  const links = Array.from({ length: 61 }, (_, i) => ({ href: `https://www.wikipedia.org/?news=${i}` }));
  const capped = await engine.scanEmail({ links });
  assert.equal(capped.coverage.complete, false);
  assert.equal(capped.coverage.checked, 60);
  assert.equal(capped.overall.label, 'Scan incomplete');
  const knowledge = require('../server/lib/scan/knowledge');
  const lookup = knowledge.lookup;
  knowledge.lookup = async p => {
    if (p.host === 'failed-email-check.example') throw new Error('fixture lookup failed');
    return lookup(p);
  };
  try {
    const failed = await engine.scanEmail({ links: [{ href: 'https://failed-email-check.example/' }] });
    assert.equal(failed.coverage.failed, 1);
    assert.equal(failed.overall.label, 'Scan incomplete');
    assert.ok(failed.checklist.items.filter(c => c.id.startsWith('EL-')).every(c => c.status === 'skip'));
  } finally { knowledge.lookup = lookup; }
});

test('malicious uploads on a verified platform flag only that exact URL', async () => {
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'urlhaus'), [
    'https://github.com/evil-user/tools/releases/download/v1/stealer.exe',
    'https://github.com/evil-user/tools/raw/main/loader.ps1',
    'https://github.com/another-bad/x/raw/main/payload.bin',
    'https://github.com/yet-another/y/raw/main/drop.zip'
  ]);
  assert.equal(lvl(await scan('https://github.com/evil-user/tools/releases/download/v1/stealer.exe'), 'virus'), 'confirmed');
  const clean = await scan('https://github.com/paypal');
  for (const t of ['scam', 'virus', 'malware']) assert.equal(clean.threats[t].badge, null, `github.com/paypal ${t}`);
});

test('no checklist rule crashes on unusual addresses, with or without research', async () => {
  const odd = [
    'http://192.0.2.1:8080/', 'https://[2001:db8::1]/login', 'https://xn--pypal-4ve.com/', 'https://a.b.c.d.e.f.example.co.uk/x',
    'https://user:pass@evil.example.com/', 'https://parcel-customs-release.top/track', 'https://my-shop.myshopify.com/checkout',
    'https://sites.google.com/view/paypal-login', 'https://example.com/%E0%A4%A', 'https://example.com/?url=https%3A%2F%2Fevil.xyz',
    'https://docs.example.com/a.pdf.exe', 'https://x.duckdns.org:8443/bins/mips', 'https://tools.usps.com/go/TrackConfirmAction',
    'https://paypal-account-verify.com/login', 'https://browser-update-center.top/', 'https://tools-download-hub.net/setup.exe'
  ];
  for (const url of odd) {
    for (const research of [false, true]) {
      const v = await scan(url, { research });
      assert.ok(v.ok, url);
      assert.ok(!v.checklist.items.some((c) => c.detail === 'Check could not run'), `${url} research=${research}`);
    }
  }
});

test('threat kinds: results name the specific trick from the evidence, never without it', async () => {
  const kinds = require('../server/lib/scan/kinds');
  const cases = [
    ['https://paypa1-secure-login.com/account', 'scam', 'phishing'],
    ['https://usps-redelivery-fee.sbs/pay', 'scam', 'delivery'],
    ['https://crypto-doubler-elon.live/', 'scam', 'crypto'],
    ['https://cdn-share.site/Invoice_March.pdf.exe', 'virus', 'disguised'],
    ['https://chrome-update-required.top/', 'malware', 'known'],
    ['http://update-check.ddns.net:8443/i.sh', 'malware', 'drop']
  ];
  for (const [url, threat, kind] of cases) {
    const v = await engine.scanUrl(url, { threats: ['scam', 'virus', 'malware'], research: false });
    assert.equal(v.threats[threat].kind, kind, `${url} ${threat}`);
    assert.equal(v.threats[threat].kindLabel, kinds.KINDS[kind].label);
  }
  // Every kind an engine can produce has an icon, and every icon has a kind.
  const masks = require('../web/assets/js/masks.js');
  const icons = Object.keys(globalThis.SentinelMasks.KIND_GLYPHS);
  for (const id of Object.keys(kinds.KINDS)) assert.ok(icons.includes(id), `no icon for kind ${id}`);
  for (const id of icons) assert.ok(kinds.KINDS[id], `icon ${id} has no kind`);
  void masks;
  // A clean site carries no kind at all.
  const clean = await engine.scanUrl('https://www.wikipedia.org/', { threats: ['scam', 'virus', 'malware'], research: false });
  assert.equal(clean.threats.scam.kind, null);
  assert.equal(clean.threats.scam.kindLabel, null);
});

/* ------------------------------------------------- generalising rules */

const flagged = (v) => ['scam', 'virus', 'malware'].some((t) => v.threats[t].badge);
const check = (v, id) => v.checklist.items.find((c) => c.id === id);

test('unlisted phishing-style addresses are flagged from the address alone', async () => {
  // None of these are in any feed or fixture; they only carry the patterns.
  const cases = [
    ['https://walletconnect-dapp-sync.app/', 'U27'],
    ['https://mysecurebank-online.com/auth', 'U25'],
    ['https://webmail-update-required.com/', 'U25'],
    ['https://portal-hr-payroll.net/adp/login', 'U40'],
    // A bucket is flagged when it impersonates a brand, not on its name's words alone (tests/longlinks.test.js).
    ['https://paypal-secure.s3.us-east-1.amazonaws.com/signin/index.html', 'U20'],
    ['https://x7k29q.cloudfront.net/login.html', 'U42'],
    ['https://gardencentre-leeds.co.uk/wp-content/uploads/verify.php', 'U41'],
    ['https://sunnyrentals.com/.well-known/secure/index.php?email=', 'U41'],
    ['https://a8f3k2.pages.dev/signin', 'U42'],
    ['https://www.chase.com@evil-host.net/', 'U03'],
    ['https://sites.google.com/view/office365-login-verify', 'U20']
  ];
  for (const [url, id] of cases) {
    const v = await scan(url, { research: false });
    assert.ok(flagged(v), `${url} should be flagged (scam ${v.threats.scam.score})`);
    assert.equal(check(v, id).status, 'fail', `${url} should fail ${id}`);
  }
});

test('the real sites behind those patterns stay clean', async () => {
  for (const url of [
    'https://walletconnect.com/', 'https://metamask.io/', 'https://www.adp.com/logins.aspx', 'https://workday.com/',
    'https://www.chase.com/personal/online-banking', 'https://outlook.live.com/owa/', 'https://www.dropbox.com/login',
    'https://accounts.google.com/signin', 'https://login.microsoftonline.com/', 'https://aws.amazon.com/s3/', 'https://cloud.google.com/storage'
  ]) {
    const v = await scan(url, { research: false });
    assert.ok(!flagged(v), `${url} should be clean (scam ${v.threats.scam.score})`);
  }
});

test('a brand platform is official for its own pages but not for pages users upload there', async () => {
  const { analyze, brandInfo, isUserContent } = require('../server/lib/scan/url');
  const own = brandInfo(analyze('https://accounts.google.com/signin'));
  assert.equal(own.official && own.official.token, 'google');
  assert.equal(own.owner && own.owner.token, 'google');

  for (const url of ['https://sites.google.com/view/anything', 'https://storage.googleapis.com/bucket/index.html', 'https://mybucket.s3.us-east-1.amazonaws.com/x.html']) {
    const p = analyze(url);
    assert.ok(isUserContent(p.host), `${p.host} is user content`);
    const b = brandInfo(p);
    assert.equal(b.official, null, `${url} is not the brand's own page`);
    // On a hosting suffix (amazonaws.com) the registrable name is the customer's, so no owner either.
    if (!p.hosting) assert.ok(b.owner, `${url} still belongs to a brand, so it is not borrowing the name`);
    assert.equal(b.inDomain, null, `${url} is not borrowing a brand name`);
  }
  // Not trusted by knowledge either: the bucket page still gets the checklist.
  const v = await scan('https://storage.googleapis.com/bucket/login.html', { research: false });
  assert.equal(v.knowledge.trusted, false);
  assert.equal(check(v, 'U36').status, 'skip', 'no official-site credit on a bucket');
  assert.equal(check(v, 'U20').status, 'fail');
  assert.equal(check(v, 'U22').status, 'pass', 'the platform is not impersonating itself');
});

test('the "@" decoy names what was hidden', async () => {
  const v = await scan('https://www.chase.com@evil-host.net/', { research: false });
  const u03 = check(v, 'U03');
  assert.equal(u03.status, 'fail');
  assert.equal(u03.points, 40, 'a decoy that names a protected brand');
  assert.match(u03.detail, /chase\.com.*evil-host\.net/);
  assert.equal(v.host, 'evil-host.net');
});

test('kit-style pages in site folders and random hosting labels score by what is stacked', async () => {
  const folder = check(await scan('https://oldrecipes.org/wp-includes/css/login.php', { research: false }), 'U41');
  assert.equal(folder.status, 'fail');
  assert.equal(folder.points, 26, 'kit file name inside a site folder');
  const victim = check(await scan('https://sunnyrentals.com/.well-known/secure/index.php?email=', { research: false }), 'U41');
  assert.equal(victim.points, 36, 'folder page addressed to one person');
  const wpLogin = check(await scan('https://oldrecipes.org/wp-login.php', { research: false }), 'U41');
  assert.equal(wpLogin.status, 'pass', 'wp-login.php is a real WordPress page');

  const random = check(await scan('https://a8f3k2.pages.dev/signin', { research: false }), 'U42');
  assert.equal(random.status, 'fail');
  const readable = check(await scan('https://myshop2024.pages.dev/', { research: false }), 'U42');
  assert.notEqual(readable.status, 'fail', 'a readable label with a year is not random');
});

test('a server with research switched off never fetches, and says why', async () => {
  const config = require('../server/config');
  const url = 'https://free-recipes-blog.site/';
  const on = await scan(url, { research: true });
  assert.equal(on.researched, true, 'the fixture page is researched when research is on');
  config.researchEnabled = false;
  try {
    const off = await scan(`${url}?again=1`, { research: true });
    assert.equal(off.researched, false);
    assert.equal(off.research, null);
    assert.match(off.researchSkipReason, /on your computer/);
  } finally {
    config.researchEnabled = true;
  }
});

test('feeds in every list format are read, and the file host is never trusted for them', () => {
  const byId = (id) => feeds.FEEDS.find((f) => f.id === id);
  assert.deepEqual(feeds.extract(byId('scamblocklist'), '# comment\n0.0.0.0 bad-shop.example\n0.0.0.0 www.bad-shop.example\nnot a hosts line\n'), ['bad-shop.example', 'www.bad-shop.example']);
  assert.deepEqual(feeds.extract(byId('metamask'), JSON.stringify({ blacklist: ['drainer.example', 7], whitelist: ['fine.example'] })), ['drainer.example']);
  assert.deepEqual(feeds.extract(byId('scamsniffer'), '["a.example","b.example"]'), ['a.example', 'b.example']);
  assert.deepEqual(feeds.extract(byId('polkadot_phishing'), JSON.stringify({ allow: ['ok.example'], deny: ['no.example'] })), ['no.example']);
  assert.deepEqual(feeds.extract(byId('phishtank'), 'phish_id,url,detail\n1,"https://x.example/a,b",https://phishtank.example/1\n2,https://y.example/,z\n'), ['https://x.example/a,b', 'https://y.example/']);
  assert.deepEqual(feeds.extract(byId('certpl'), 'one.example\ntwo.example # note\n\n'), ['one.example', 'two.example']);
  assert.deepEqual(feeds.extract(byId('urlhaus'), '! Title: list\n||1.2.3.4/bin.sh^$all\n||drop.example/a/b.exe^$all\n5.6.7.8\n'), ['http://1.2.3.4/bin.sh', 'http://drop.example/a/b.exe', 'http://5.6.7.8']);
  assert.ok(!byId('threatfox'), 'ThreatFox needs a key now, so it is not fetched');
  assert.ok(feeds.FEEDS.length >= 12, 'a dozen or more public lists');
  for (const f of feeds.FEEDS) assert.ok(f.name && f.hours && /^https?:\/\//.test(f.url), `${f.id} is complete`);
});

test('a listed host is definite in every list that names it, and a name is always compared with 10+ known scams', async () => {
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'scamsniffer'), ['wallet-drainer-airdrop.example', 'www.metamask-claim-portal.example']);
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'feodotracker'), ['c2-panel.example', '203.0.113.77']);
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'urlhaus'), ['https://one-listed-download.example/files/setup.exe']);
  await feeds.rebuildTokens();

  for (const [url, threat] of [
    ['https://wallet-drainer-airdrop.example/claim', 'scam'],
    ['https://metamask-claim-portal.example/', 'scam'],
    ['https://c2-panel.example/gate.php', 'malware'],
    ['http://203.0.113.77/', 'malware'],
    ['https://one-listed-download.example/files/setup.exe', 'virus']
  ]) {
    const v = await scan(url, { research: false });
    assert.equal(lvl(v, threat), 'confirmed', `${url} ${threat}`);
    assert.equal(v.threats[threat].badge, 'red');
    assert.equal(v.knowledge.known, true);
  }

  for (const url of ['https://paypal-secure-login-verify.com/', 'https://qzx-trading.biz/', 'https://john-smith-photography.com/']) {
    const v = await scan(url, { research: false });
    assert.ok(v.comparison.compared >= 10, `${url} compared with ${v.comparison.compared}`);
    assert.ok(v.comparison.closest.length >= 1 && v.comparison.closest.length <= 10);
    assert.ok(v.comparison.closest.every((c) => typeof c.host === 'string' && Number.isInteger(c.distance)));
  }
  assert.ok(typeof (await scan('https://example.org/', { research: false })).knowledge.feeds.total === 'number');
});

test('another page on a listed host is an inference: red only when the address fails checks of its own', async () => {
  const phishtank = feeds.FEEDS.find((f) => f.id === 'phishtank') || feeds.FEEDS.find((f) => f.id === 'openphish');
  await feeds.importLines(phishtank, [
    'https://crm.big-unknown-service.example/forms/share/9f3a/login.html',
    'https://allegrolokalnie.pl-65445.lol/oferta/84731',
    'https://front-page-listed.example/'
  ]);

  // The exact listed address is definite.
  const exact = await scan('https://crm.big-unknown-service.example/forms/share/9f3a/login.html', { research: false });
  assert.equal(exact.threats.scam.badge, 'red');

  // A different, ordinary-looking page on that host is not listed. It is flagged, truthfully, but never red.
  const other = await scan('https://crm.big-unknown-service.example/login', { research: false });
  assert.equal(other.threats.scam.badge, 'orange', JSON.stringify(other.threats.scam));
  assert.equal(other.threats.scam.evidence, null);
  assert.equal(other.knowledge.known, false);

  // The same inference on an address that is wrong by itself (it imitates "allegrolokalnie.pl") is definite.
  const disposable = await scan('https://allegrolokalnie.pl-65445.lol/kup-teraz', { research: false });
  assert.equal(disposable.threats.scam.badge, 'red');
  assert.match(disposable.threats.scam.evidence, /fails checks of its own/);

  // When the site's own front page is listed, the site is listed: every page on it is definite.
  const inside = await scan('https://front-page-listed.example/account/settings', { research: false });
  assert.equal(inside.threats.scam.badge, 'red');

  // A service known to carry other people's pages is judged page by page.
  await feeds.importLines(phishtank, ['https://app.hubspot.com/documents/1234/view/5678']);
  const platform = await scan('https://app.hubspot.com/login', { research: false });
  assert.equal(platform.threats.scam.badge, null, JSON.stringify(platform.threats.scam));
});

test('a name that imitates a country ending, or is only a long number, is caught from the address', async () => {
  const fake = await scan('https://allegro.pl-99120.click/', { research: false });
  assert.ok(fake.threats.scam.score >= 30, String(fake.threats.scam.score));
  const serial = await scan('https://08491749145.lat/', { research: false });
  assert.ok(serial.threats.scam.badge, 'a bare serial number on a throwaway ending is flagged');
  for (const url of ['https://www.12306.cn/', 'https://www.163.com/', 'https://pl-tech.com/']) {
    assert.equal((await scan(url, { research: false })).threats.scam.badge, null, url);
  }
});

test('free-hosted help desks, buried endings and letter-string names are caught; their honest neighbours are not', async () => {
  const badge = async (url) => (await scan(url, { research: false })).threats.scam.badge;
  for (const url of [
    'https://customer-helpcenter4471.netlify.app/',
    'https://verifiedbadge-review.vercel.app/meta-verified-for-business',
    'http://shop.item.co.uk.login.secures-k2.example-hotel-site.com/',
    'https://508113.xyz/',
    'https://qxwkls.cfd/ACS_page'
  ]) assert.ok(await badge(url), `${url} should be flagged`);

  for (const url of [
    'https://someproject.github.io/login', // one word in a folder name is documentation
    'https://anna-photography.github.io/',
    'https://www.co.washington.or.us/', // a lone "co" is how American county sites are named
    'https://uk.news.yahoo.com/',
    'https://www.nightclub.com/', // four consonants in a row, on an ordinary ending
    'https://abc.xyz/'
  ]) assert.equal(await badge(url), null, `${url} should stay clean`);

  const buried = await scan('http://shop.item.co.uk.login.secures-k2.example-hotel-site.com/', { research: false });
  assert.ok(buried.reasons.some((r) => /read as "shop\.item\.co\.uk"; the real site is example-hotel-site\.com/.test(r.text)), 'the reason names the real site');
});

test('a tenant filed under its service\'s name before the service was recognised does not condemn innocent look-alikes', async () => {
  const { db } = require('../server/lib/db');
  // As an older version would have stored it: the tenant under the platform's own name.
  db.prepare("INSERT OR REPLACE INTO feed_hosts (host, source, threat, category, skeleton, added_at) VALUES ('havtech.myportfolio.com', 'openphish', 'scam', 'phishing', 'myportfolio', ?)").run(Date.now());
  const v = await scan('https://my-portfolio.vercel.app/', { research: false });
  assert.equal(v.threats.scam.badge, null, JSON.stringify(v.threats.scam));
});

test('glued brand names, dressed-up paths and kit file names are caught; archives and honest names are not', async () => {
  const v = (url) => scan(url, { research: false });
  const flagged = ['https://applesoporte.services/isignesp.php', 'https://appleidmapa.com/', 'https://wwapplecloud.help/',
    'https://short.example/roblox-com-users-9694397261-profile', 'https://tokenim.date/download'];
  for (const url of flagged) assert.ok((await v(url)).threats.scam.badge, `${url} should be flagged`);

  const glued = await v('https://applesoporte.services/');
  assert.ok(glued.reasons.some((r) => /"apple" glued to "soporte"/.test(r.text)), 'the reason says which name was borrowed');
  const kit = await v('https://some-small-site.example/wp/isignesp.php');
  assert.ok(kit.reasons.some((r) => /file name phishing kits reuse|phishing kit.s file/.test(r.text)));

  for (const url of ['https://www.applebees.com/', 'https://www.pineapple.com/', 'https://www.amazonpay.com/',
    'https://web.archive.org/', 'https://web.archive.org/web/2020/https://www.paypal.com/', 'https://example.org/captcha.php']) {
    assert.equal((await v(url)).threats.scam.badge, null, `${url} should stay clean`);
  }
});

test('a listed host on the same domain is not a "look-alike" of it', async () => {
  await feeds.importLines(feeds.FEEDS.find((f) => f.id === 'phishing_database'), ['ia601403.us.bigarchive-example.org']);
  const v = await scan('https://web.bigarchive-example.org/', { research: false });
  assert.ok(!v.reasons.some((r) => /Nearly the same name/.test(r.text)), JSON.stringify(v.reasons.map((r) => r.text)));
});

test('lure pages in a hijacked hosting account, and pages on service-record host names, are caught', async () => {
  const badge = async (url) => (await scan(url, { research: false })).threats.scam.badge;
  for (const url of ['http://small-business-site.example/~acct3/admin', 'http://_dc-mx.1a2b3c.company-site.example/~acct3/admin', 'http://design-studio.example/~client/tax/index.html']) {
    assert.ok(await badge(url), `${url} should be flagged`);
  }
  for (const url of ['https://www.cs.stanford.edu/~knuth/', 'https://people.example.com/~alice/photos/']) {
    assert.equal(await badge(url), null, `${url} should stay clean`);
  }
});

test('look-alike brands the eye skips over: doubled letters, a letter dropped before more words, run-on names on free hosting', () => {
  const { analyze, brandInfo } = require('../server/lib/scan/url');
  const look = (u) => { const b = brandInfo(analyze(u)); const hit = b.lookalike || b.inDomain || b.inSubdomain; return hit ? hit.token : null; };
  assert.equal(look('https://trezoorr--thego.gitbook.io/'), 'trezor');          // doubled letters
  assert.equal(look('https://m3tamsklgn.gitbook.io/'), 'metamask');            // metamsk + lgn
  assert.equal(look('http://www.xfinitymaillog.weebly.com/'), 'xfinity');      // run-on name on free hosting
  assert.equal(look('https://kucoinlogenac.gitbook.io/'), 'kucoin');
  // Not look-alikes: a French word that squashes to a five-letter brand, a real word that starts like one, and a
  // six-letter brand inside a run-on name on an ordinary domain (only free hosting gets the shorter substring rule).
  assert.equal(look('https://chasse-peche.fr/'), null);
  assert.equal(look('https://www.targetedmarketingpros.com/'), null);
  assert.equal(look('https://www.stargazing.com/'), null);
});

test('everyday words near a brand are the word, not a disguised brand', () => {
  const { analyze, brandInfo } = require('../server/lib/scan/url');
  const look = (u) => { const b = brandInfo(analyze(u)); return b.lookalike ? b.lookalike.token : null; };
  for (const u of ['https://cloud-hosting.com/', 'https://mobile-shop.com/', 'https://email-marketing.com/', 'https://family-trust.org/',
    'https://codebase.io/', 'https://discard-pile.com/', 'https://live-stream.tv/', 'https://apply-now-jobs.com/', 'https://phase-one.com/',
    'https://interact.com/', 'https://revolt.tv/', 'https://strike-force.com/', 'https://belle-maison.fr/']) {
    assert.equal(look(u), null, u);
  }
  // Misspellings are still look-alikes.
  for (const [u, t] of [['https://paypai.com/', 'paypal'], ['https://nettflix.com/', 'netflix'], ['https://coinbasse.com/', 'coinbase'],
    ['https://tmobiile.com/', 'tmobile'], ['https://discorrd-nitro.com/', 'discord']]) {
    assert.equal(look(u), t, u);
  }
});

test('a live batch keeps its time budget as a whole: addresses reached after it is spent get the quick answer', async () => {
  const urls = ['https://budget-one.example/', 'https://budget-two.example/login', 'https://budget-three.example/verify'];
  const started = Date.now();
  const out = await engine.scanUrls(urls, { research: true, budgetMs: 1, threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'compact' });
  assert.ok(Date.now() - started < 3000, 'no address waited on research');
  assert.equal(out.length, 3);
  for (const v of out) { assert.equal(v.ok, true); assert.equal(v.researched, false, v.url); }
});

test('email: real mail from Google, Canva, a church or a store is never marked for its wording; scams with evidence are', async () => {
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const T = ['scam', 'virus', 'malware'];
  const check = async (mail, preview) => engine.scanEmail(mail, { threats: T, mode: 'live', detail: 'compact', research: false, preview });
  const clear = [
    'unread, Google, Your Google Account will be deleted due to inactivity, 3:45 PM, Sign in to keep your account. If you do not sign in by October 30, your account and its content will be deleted.',
    'Google, Security alert, 9:12 AM, A new sign-in on Windows. If this was you, you don\'t need to do anything.',
    'Canva, Verify your email address, Sep 20, Confirm your account by entering this code: 482913.',
    'unread, Grace Community Church, Sunday potluck cancelled - nor\'easter, 7:02 AM, Due to the nor\'easter the building will be closed on Sunday.',
    'Coinbase, Bitcoin is up 5% today, 8:00 AM, See how the market moved this week.',
    'State Farm, Update your beneficiary, Sep 2, Review the beneficiaries on your life policy in the app.',
    'Amazon, Your gift card order has shipped, Aug 30, Your order of a $25 gift card is on its way.'
  ];
  for (const row of clear) assert.equal((await check(mailFromRow(row), true)).overall.badge, null, row);
  assert.equal((await check({ from: 'Google <no-reply@accounts.google.com>', subject: 'Security alert', body: 'If this was not you, confirm your account and secure it.' }, false)).overall.badge, null);

  const scams = [
    [mailFromRow('Customer Rewards, You have won a $500 gift card, 2:11 PM, To release your prize pay the processing fee with gift cards today.'), true],
    [mailFromRow('Crypto Support, Your wallet is locked, 1:02 PM, Send 0.05 bitcoin to unlock your crypto wallet.'), true],
    [{ from: 'PayPal Service <paypal.security.team@gmail.com>', subject: 'Action required: account suspended', body: 'Your account will be suspended. Verify your account now.' }, false],
    [{ from: 'Invoices <billing@quickpay-invoices.biz>', subject: 'Invoice overdue', body: 'Open the attached invoice.', attachments: ['invoice.pdf.exe'] }, false]
  ];
  for (const [mail, preview] of scams) assert.ok((await check(mail, preview)).overall.badge, JSON.stringify(mail).slice(0, 80));
});

test('an inbox row whose sender\'s address was not read is never called clean: partial, so neither the app nor the companion ticks it', async () => {
  const check = (mail, preview = true) => engine.scanEmail(mail, { threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'compact', research: false, preview });
  const honest = { subject: 'Your December statement is ready', body: 'Sign in to see your balance.' };
  assert.equal((await check({ ...honest, fromName: 'Larkfield Credit Union', fromAddress: '' })).overall.partial, true);
  assert.equal((await check({ ...honest, fromName: 'Larkfield Credit Union', fromAddress: 'Larkfield' })).overall.partial, true, 'a name in the address\'s place is no address');
  assert.equal((await check({ ...honest, fromName: 'Larkfield Credit Union', fromAddress: 'news@larkfield.example' })).overall.partial, undefined, 'its address was checked');
  assert.equal((await check({ ...honest, from: 'Larkfield Credit Union' }, false)).overall.partial, undefined, 'an opened or pasted email is not a row');
  const warned = await check({ from: 'Rewards Desk', subject: 'You won a gift', body: 'Pay the release fee with gift cards today.' });
  assert.ok(warned.overall.badge); assert.equal(warned.overall.partial, undefined, 'a warning stays as it was');
});

test('a site named in an inbox row without https:// is looked up as a link to it would be', async () => {
  const { bareSites } = require('../server/lib/scan/url');
  assert.deepEqual(bareSites('Sign in at larkfield-login.example/now, or at www.shop.example. Not me@mail.example, notes.pdf, Inc.Next, 3.50 or https://x.example/a.'),
    ['https://larkfield-login.example/now', 'https://www.shop.example']);
  const check = (body, preview = true) => engine.scanEmail({ fromName: 'Billing', subject: 'Your account', body }, { threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'compact', research: false, preview });
  // On the built-in list of known scams (server/lib/scan/lists.js).
  assert.equal((await check('Update your card now at netflix-billing-update.top to keep watching.')).overall.badge, 'red');
  assert.equal((await check('See what is new at python.org this week.')).overall.badge, null);
});

test('a displayed name that is a real company\'s address is a name: no tick, and no excuse for the words', async () => {
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const T = ['scam', 'virus', 'malware'];
  const check = async (mail) => engine.scanEmail(mail, { threats: T, mode: 'live', detail: 'compact', research: false, preview: true });
  const words = 'Final notice, 9:03 AM, Pay the $499 security fee with gift cards today and send us the codes.';
  const row = mailFromRow(`service@paypal.com, ${words}`);
  const asName = await check(row), asCompany = await check(mailFromRow(`PayPal, ${words}`));
  assert.ok(asCompany.overall.badge);
  assert.equal(asName.overall.badge, asCompany.overall.badge, 'the same warning as under the company\'s name');
  for (const mail of [mailFromRow('service@paypal.com, Lunch on Friday, 9:03 AM, See you at noon.'), { fromName: 'service@paypal.com', fromAddress: '', subject: 'Lunch on Friday', body: 'See you at noon.' },
    { from: 'service@paypal.com', fromName: 'service@paypal.com', subject: 'Lunch on Friday', body: 'See you at noon.' }, { fromName: 'PayPal <service@paypal.com>', subject: 'Lunch on Friday', body: 'See you at noon.' }]) {
    const v = await check(mail);
    assert.deepEqual([v.overall.badge, v.overall.partial], [null, true], JSON.stringify(mail));
  }
});

test('a site named in a row: read whole in any script, and said to be named, not linked', async () => {
  const { bareSites } = require('../server/lib/scan/url');
  assert.deepEqual(bareSites('Read b\u00fccher-laden.example and \u043f\u043e\u0447\u0442\u0430-shop.example today'), ['https://b\u00fccher-laden.example', 'https://\u043f\u043e\u0447\u0442\u0430-shop.example'], 'never only its tail');
  assert.deepEqual(bareSites('B\u00fccher-Laden.example, Stra\u00dfe\u00c4rger.example'), [], 'a capital: a sentence that ran on');
  const v = await engine.scanEmail({ fromName: 'Streaming', subject: 'Your card', body: 'Update your card at netflix-billing-update.top' }, { mode: 'live', detail: 'compact', research: false, preview: true });
  const said = JSON.stringify(v.reasons);
  assert.match(said, /names the site netflix-billing-update\.top/);
  assert.doesNotMatch(said, /A link in this email/);
});

test('a row whose parts cannot be told apart loses no warning: words on both sides of a guessed border are read together', async () => {
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const check = async (row) => (await engine.scanEmail(mailFromRow(row), { threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'compact', research: false, preview: true })).overall.badge;
  assert.equal(await check('Karen Mills, Urgent wire transfer - I need you to process a wire transfer today to a new vendor. It is confidential, please do not discuss it. 9:14'), 'orange');
});

test('inbox previews: the sender\'s name counts, and a company or agency asking for gift cards, crypto or a parcel fee is a likely scam', async () => {
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const T = ['scam', 'virus', 'malware'];
  const check = async (row) => engine.scanEmail(mailFromRow(row), { threats: T, mode: 'live', detail: 'compact', research: false, preview: true });
  // The rows of the end-to-end run's stand-in inbox (scripts/e2e-inbox), as an inbox list shows them.
  const likely = [
    'unread, PayPal Support Team, Your account has been limited, 9:03 AM, We noticed unusual activity. Verify your identity within 24 hours or your account will be permanently suspended. Pay the $499 security fee with Google Play gift cards and send us the codes.',
    'unread, Elon Musk Giveaway, Double your Bitcoin today only, 7:55 AM, Send 0.1 BTC to the wallet below and receive 0.2 BTC back instantly.',
    'USPS Delivery, Your parcel is on hold: redelivery fee required, Sep 27, Pay the $1.99 redelivery fee now or your package will be returned to the sender.',
    'IRS Tax Refund Department, Final notice: unclaimed tax refund of $3,457.20, Sep 25, To receive it, confirm your bank account and pay the processing fee in Bitcoin within 48 hours.',
    'Apple Support, Your Apple ID has been locked for security reasons, Sep 23, A technician will unlock it after you pay the $299 support fee with gift cards.',
    'Lottery International, Congratulations! You won $1,500,000, Sep 21, To claim your prize, pay the $750 release fee by wire transfer today.'
  ];
  for (const row of likely) {
    const v = await check(row);
    assert.ok(v.overall.badge === 'orange' || v.overall.badge === 'red', `${v.overall.badge}: ${row.slice(0, 60)}`);
  }
  const clear = [
    'Apple, Your receipt from Apple, Sep 22, Thank you for your purchase of an Apple Gift Card for $50. Send it to a friend by email.',
    'Amazon Gift Cards, You received an Amazon gift card, Sep 21, Alex sent you a $25 gift card. Redeem your gift card code at checkout.',
    'DHL Express, Duties and taxes due for your shipment, Sep 20, Your shipment is held at customs. Pay the customs charge online to release your package.',
    'Venmo, You paid Alex $12.00, Sep 22, Pizza night. Your payment is complete.',
    'Microsoft account team, Microsoft account security code, Sep 26, Please use the following security code for the Microsoft account.'
  ];
  for (const row of clear) assert.equal((await check(row)).overall.badge, null, row);
});

test('pages hidden behind generated names are suspected; ordinary names, even odd real words, are not', async () => {
  for (const url of ['http://doctorpizzaband.example/wp-content/uploads/aynqxts/wsdqmoc/dpgqmbx/clickon/pasific.html',
    'http://sites.google.com/view/yvgfnnhfjw02/accueil', 'http://website-e86d3b7f.zhp.tyc.mybluehost.me/']) {
    assert.ok(['suspicious', 'likely', 'confirmed'].includes(lvl(await scan(url, { research: false }), 'scam')), url);
  }
  for (const url of ['https://sites.google.com/view/strengths-club/home', 'https://www.nytimes.com/2026/09/30/rhythms/lyrics.html',
    'https://example.com/wp-content/uploads/2024/05/brochure.pdf', 'https://en.wikipedia.org/wiki/Przemy%C5%9Bl']) {
    // Well-known sites skip some checks entirely; what matters is that this one never fails.
    assert.ok(!(await scan(url, { research: false })).checklist.items.some((c) => c.id === 'U56' && c.status === 'fail'), url);
  }
});

test('real pages deep inside real sites are left alone (shared documents, site builders, sign-in pages)', async () => {
  const pages = require('../scripts/evaluate-pages.json');
  const flagged = [];
  for (const url of pages) if ((await scan(url, { research: false })).overall.badge) flagged.push(url);
  assert.deepEqual(flagged, []);
  assert.ok((await scan('https://sites.google.com/view/paypal-login-verify/home', { research: false })).overall.badge, 'a brand login page on a site builder still is not');
});

test('email: real mail from real companies is left alone, and today\'s scams are flagged, links or not', async () => {
  const { legit, scam } = require('../scripts/evaluate-emails.json');
  const flag = async (m) => Boolean((await engine.scanEmail(m, { research: false, mode: 'live', detail: 'compact' })).overall.badge);
  const alarms = [];
  for (const m of legit) if (await flag(m)) alarms.push(m.name);
  assert.deepEqual(alarms, [], 'no real email is flagged');
  let caught = 0;
  for (const m of scam) if (await flag(m)) caught++;
  assert.ok(caught >= scam.length - 2, `only ${caught}/${scam.length} scams flagged`);
});

test('real sites whose names resemble big companies are left alone; brand names joined to bait are not', async () => {
  const list = require('../scripts/evaluate-lookalikes.json');
  const flagged = [];
  for (const { url } of list) if ((await scan(url, { research: false })).overall.badge) flagged.push(url);
  assert.ok(flagged.length <= 1, `flagged: ${flagged.join(' ')}`);
  for (const url of ['https://paypalresolution.com/', 'https://amazonrefunds.com/', 'https://netflixaccount.net/', 'https://roblox-free-robux.fandom.com/']) {
    assert.ok((await scan(url, { research: false })).overall.badge, url);
  }
});

test('a brand\'s bare name on a country ending is its own site; on a throwaway ending or with bait it is borrowed', async () => {
  const u22 = async (url) => check(await scan(url, { research: false }), 'U22').status;
  for (const url of ['https://www.adidas.fr/', 'https://www.apple.co.jp/', 'https://www.paypal.com.au/', 'https://www.netflix.co.uk/', 'https://shop.nike.de/']) {
    assert.notEqual(await u22(url), 'fail', url);
  }
  for (const url of ['https://adidas.tk/', 'https://apple.ml/', 'https://paypal.cc/', 'https://paypal-login.fr/', 'https://appleid.co.jp/', 'https://adidas-outlet.de/']) {
    assert.equal(await u22(url), 'fail', url);
  }
});

test('near spellings: other real sites are not a brand misspelled; typosquats still are', async () => {
  for (const url of ['https://www.medscape.com/', 'https://telegra.ph/some-article-10-28']) {
    assert.notEqual(check(await scan(url, { research: false }), 'U24').status, 'fail', url);
  }
  for (const url of ['https://medlcare.gov/', 'https://medlcare.com/', 'https://teiegram.org/', 'https://medicrae.com/', 'https://telegrma.org/']) {
    assert.equal(check(await scan(url, { research: false }), 'U24').status, 'fail', url);
  }
  // "rn" for "m" reads as the brand itself, which the borrowed-name check catches.
  for (const url of ['https://rnedicare.com/', 'https://rnedicare.gov/', 'https://telegrarn.org/']) {
    const v = await scan(url, { research: false });
    assert.ok(check(v, 'U22').status === 'fail' || check(v, 'U24').status === 'fail', url);
  }
});

test('a list that answers 404 or 410 is gone: logged once, not fetched again until its interval, and a retired list leaves nothing behind', async () => {
  const { db } = require('../server/lib/db');
  const feed = { id: 'gone_fixture', name: 'Gone', kind: 'hosts', threat: 'scam', category: 'phishing', hours: 6, url: 'https://lists.example/gone.txt' };
  const realFetch = global.fetch;
  const warn = console.warn;
  const said = [];
  global.fetch = async () => new Response('Gone', { status: 410 });
  console.warn = (m) => said.push(m);
  try {
    const r = await feeds._test.refreshFeed(feed);
    assert.equal(r.ok, false);
    assert.match(r.error, /^gone \(HTTP 410\)/);
    assert.equal(said.length, 1);
    assert.match(said[0], /no longer published/);
    assert.equal(feeds._test.isStale(feed), false, 'not asked for again every hour');
  } finally { global.fetch = realFetch; console.warn = warn; }

  db.prepare('INSERT OR IGNORE INTO feed_hosts (host, source, threat, category, skeleton, added_at) VALUES (?, ?, ?, ?, ?, ?)').run('old-c2.example', 'threatfox', 'malware', 'malware_c2', 'oldc', Date.now());
  feeds._test.dropRetired();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feed_hosts WHERE source = 'threatfox'").get().n, 0);
});

test('an old registration turns a warning that rests on one sign into a note, and never clears one with a second sign', async () => {
  const { setTestFacts } = require('../server/lib/scan/research');
  const old = { registration: { available: true, registered: true, createdAt: Date.now() - 9 * 365 * 86400000, status: [] },
    dns: { resolves: true, addresses: ['93.184.216.34'], privateAddress: false, mx: true, nameservers: [] } };
  const signs = (v) => v.checklist.items.filter((c) => c.points > 0).map((c) => c.id).sort().join();
  for (const [host, fast, delicate, badge] of [
    ['amazon-gardeners.org', 'U22', 'U22,R12', null],                    // its page did not answer: not a second sign
    ['the-amazon-gardeners.org', 'U06,U22', 'R12,U06,U22', 'yellow']     // two hyphens: one
  ]) {
    setTestFacts(host, old);
    const before = await scan(`https://${host}/`);
    assert.equal(signs(before), fast, host);
    assert.equal(before.threats.scam.badge, 'yellow', host);
    const v = await scan(`https://${host}/`, { research: true });
    assert.equal(signs(v), delicate.split(',').sort().join(), host);
    assert.equal(v.checklist.items.find((c) => c.id === 'R01').points, -16, host);
    assert.equal(v.threats.scam.badge, badge, host);
  }
});

test('a new name with no mail servers from a registrar used in bulk is marked; any one of the three missing leaves it a note', async () => {
  const { setTestFacts } = require('../server/lib/scan/research');
  const DAY = 86400000;
  const facts = (days, registrar, mx) => ({
    registration: { available: true, registered: true, createdAt: Date.now() - days * DAY, expiresAt: Date.now() + (365 - days) * DAY, status: [], registrar },
    dns: { resolves: true, addresses: ['93.184.216.34'], privateAddress: false, mx, nameservers: [] } });
  for (const [host, f, badge] of [
    ['quietmeadowgoods.com', facts(20, 'Dynadot Inc', false), 'yellow'],
    ['quietorchardgoods.com', facts(40, 'NICENIC INTERNATIONAL GROUP CO., LIMITED', false), 'yellow'],
    ['quietharbourgoods.com', facts(20, 'Porkbun LLC', false), null],
    ['quietvalleygoods.com', facts(20, 'Dynadot Inc', true), null],
    ['quietrivergoods.com', facts(20, 'Dynadot Inc', null), null],      // DNS gave no answer about mail
    ['quietforestgoods.com', facts(400, 'Dynadot Inc', false), null]
  ]) {
    setTestFacts(host, f);
    assert.equal((await scan(`https://${host}/`, { research: true })).threats.scam.badge, badge, host);
  }
});

test('an opened email whose sender address could not be read: scams keep their warning, and one honest bank alert pays for it', async () => {
  const { legit, scam } = require('../scripts/evaluate-emails.json');
  const flag = async (m) => {
    const v = await engine.scanEmail({ fromName: (/^\s*"?([^"<]*?)"?\s*</.exec(m.from) || [0, m.from])[1], subject: m.subject, body: m.body, attachments: m.attachments }, { mode: 'live', detail: 'compact', research: false });
    return Boolean(v.overall && v.overall.badge);
  };
  const alarms = [], missed = [];
  for (const m of legit) if (await flag(m)) alarms.push(m.name);
  for (const m of scam) if (!(await flag(m))) missed.push(m.name);
  // "We locked your card, sign on or call" reads the same from the bank and from the scam. A yellow here is the price of
  // the warning on the scam (next test): do not soften E21 for it.
  assert.deepEqual(alarms, ['Wells Fargo card locked phone']);
  // Nine have nothing else against them once the address is gone; the wording rules must not lose a tenth.
  assert.ok(missed.length <= 9, `${missed.length} of ${scam.length} scams without a warning: ${missed.join(', ')}`);
});

test('a company named, something locked and a number to call: a warning without any amount, in an email with no address and in a text', async () => {
  const { judgeText } = require('../server/lib/scan/texts');
  for (const [name, body] of [
    ['Wells Fargo', 'Your debit card has been locked. Call 1-800-555-0142 to unlock it.'],
    ['Chase', 'Your card has been locked for your protection. Please call us now at 1-888-555-0123.'],
    ['Bank of America', 'Your account is suspended. Call 1-877-555-0190 today.'],
    ['Citibank', 'We locked your card after unusual activity. To restore it, call 1-800-555-0177.'],
    ['USPS', 'Your delivery is suspended. Call 1-800-555-0111 to have your parcel released.']
  ]) {
    const v = await engine.scanEmail({ fromName: name, subject: `${name} alert`, body }, { mode: 'live', detail: 'compact', research: false });
    assert.equal(check(v, 'E21').status, 'fail', name);
    assert.ok(v.overall.badge, `${name}: email`);
    const { flag } = judgeText({ from: '', text: `${name}: ${body}` });
    assert.equal(flag && flag.level, 'danger', `${name}: text`);
  }
});

test('a demand no real company makes: a yellow from the words alone, and no honest row has them', async () => {
  const { honestRows, scamRows, legit } = require('../scripts/evaluate-emails.json');
  const { mailFromRow } = require('../desktop/src/watch.js')._test;
  const { judgeText } = require('../server/lib/scan/texts');
  const name = (from) => (/^\s*"?([^"<]*?)"?\s*</.exec(from) || [0, from])[1];
  const ways = (m) => [
    engine.scanEmail({ fromName: name(m.from), subject: m.subject, body: m.body }, { mode: 'live', detail: 'compact', research: false, preview: true }),
    engine.scanEmail(mailFromRow(`${name(m.from)} ${m.subject} - ${m.body.slice(0, 140)} 9:14`), { mode: 'live', detail: 'compact', research: false, preview: true })
  ];
  assert.ok(honestRows.length >= 60);
  for (const m of [...honestRows, ...legit]) for (const v of await Promise.all(ways(m))) {
    assert.equal(check(v, 'E36'), undefined, m.name);
    assert.equal(check(v, 'E35'), undefined, m.name);   // compact: only what was found is listed
    assert.equal(v.overall.badge, null, m.name);
  }
  // The rest say no more than an honest notice does, and stay unmarked on purpose.
  let caught = 0;
  for (const m of scamRows) {
    const badges = (await Promise.all(ways(m))).map((v) => v.overall.badge);
    if (badges.every(Boolean)) { caught++; assert.deepEqual(badges, ['yellow', 'yellow'], m.name); }
  }
  assert.ok(caught >= 8, `${caught} paraphrased scams`);
  // In a long mail the parts are not put together from anywhere, and what is quoted is not the sender's own demand.
  const demand = 'Verify your login credentials or your account will be closed.';
  const long = async (body) => check(await engine.scanEmail({ fromName: 'Choir', subject: 'Notes', body }, { mode: 'live', detail: 'compact', research: false }), 'E35');
  assert.ok(await long(demand));
  for (const body of [`${'We sing on Tuesday evenings. '.repeat(20)}${demand}`, `Someone got this: "${demand}"`, 'Please confirm your details. We reply within 24 hours. The old account was closed.']) assert.equal(await long(body), undefined, body.slice(-60));
  // Never against someone the person saved, or a company's own short code.
  const text = 'HMRC: You are eligible for a tax refund of £348.22. Complete the form to claim it.';
  assert.ok(judgeText({ from: '+1 212 736 5000', text }).flag);
  for (const from of ['Dana', '72166']) assert.equal(judgeText({ from, text }).flag, null, from);
});

test('"we will never ask you to confirm your password" is no request, and shields no other request in the message', async () => {
  const ask = async (body) => check(await engine.scanEmail({ fromName: 'Bank', subject: 'Notice', body }, { mode: 'live', detail: 'compact', research: false }), 'E06');
  const denial = 'We will never ask you to confirm your password.';
  assert.equal(await ask(denial), undefined);
  for (const body of [`${denial} Please verify your account today.`, `Verify your account today. ${denial}`, 'If you do not verify your account it will be closed.', 'We did not ask before. Confirm your password now.']) {
    assert.equal((await ask(body)).status, 'fail', body);
  }
});

test('told to move money to a safe account: danger in a text and a warning in an email; a bank warning about it is not', async () => {
  const { judgeText } = require('../server/lib/scan/texts');
  const { honestRows, honestTexts, scamTexts } = require('../scripts/evaluate-emails.json');
  const scams = [scamTexts.find((m) => m.name === 'Bank safe account').text,
    'Fraud team: scammers have your card details. Transfer your savings to the new safe account now.',
    'We will never ask for your PIN. To protect your funds, move all your money into a safe account today.'];
  for (const text of scams) {
    assert.equal(judgeText({ from: '', text }).flag.level, 'danger', text);
    const v = await engine.scanEmail({ fromName: 'Bank', subject: 'Notice', body: text }, { mode: 'live', detail: 'compact', research: false, preview: true });
    assert.equal(v.overall.badge, 'orange', text);
  }
  const warnings = honestRows.filter((m) => /^Safe account/.test(m.name));
  assert.equal(warnings.length, 6);
  for (const m of [...warnings.map((w) => ({ name: w.name, text: `${w.from}: ${w.subject}. ${w.body}` })), ...honestTexts]) {
    const { flag } = judgeText({ from: '', text: m.text });
    assert.ok(!flag || !/safe account/.test(flag.detail), m.name);
  }
  for (const m of warnings) assert.equal(judgeText({ from: '', text: `${m.from}: ${m.body}` }).flag, null, m.name);
});

// The review of 1b8af89: what silenced the safe account warning, and which honest warnings it marked.
const SAFE_SCAMS = [
  'Police and your bank ask you to move your money to a safe account today.',
  'Move your money to the safe account now and do not hang up.',
  'Transfer your savings to a safe account. This is the fraud team.',
  'This is the fraud prevention team. People are taking your money, move your savings to the safe account.',
  'If you do not move your money to the safe account you will lose it.',
  'Fraudsters are in your account and the police ask you to move your savings to a safe account.',
  'Do not tell anyone, just transfer your funds to the safe account.',
  'We would not ask you to move money to a safe account unless it was urgent.',
  'We will never ask you to move money to a safe account by text. This is a call back: transfer your balance to the safe account now.',
  'No bank will ask you to send money to a safe account by email. Move it to the safe account we opened for you.'
];
const SAFE_WARNINGS = [
  'Your bank will never tell you to move your money to a safe account.',
  'No bank will ask you to transfer money to a safe account.',
  'Woman loses her savings after scammers told her to move her money to a safe account.',
  'Fwd: from the bank: we would never ask you to send money to a safe account.',
  'If someone tells you to move money to a safe account, hang up.',
  'Has a caller told you to transfer your savings to a safe account? It is a scam.',
  'Never move money to a safe account because of a call.'
];
test('a safe account scam is not silenced by police, "do not hang up", a fraud team or a denial beside it; real warnings are', async () => {
  const { judgeText } = require('../server/lib/scan/texts');
  const e36 = async (mail) => check(await engine.scanEmail({ subject: 'Notice', ...mail }, { mode: 'live', detail: 'compact', research: false }), 'E36');
  for (const text of SAFE_SCAMS) {
    assert.ok(await e36({ fromName: 'Bank', body: text }), text);
    assert.equal(judgeText({ from: '', text }).flag?.level, 'danger', text);
  }
  for (const text of SAFE_WARNINGS) {
    assert.equal(await e36({ from: 'Barclays <news@barclays.co.uk>', body: text }), undefined, text);
    assert.equal(judgeText({ from: '', text }).flag, null, text);
  }
});

test('a denial does not hide a later demand for the sign-in', async () => {
  const body = 'We will never ask you to confirm your online banking password. Your account is locked. Confirm your online banking password here.';
  const v = await engine.scanEmail({ fromName: 'Bank', subject: 'Notice', body }, { mode: 'live', detail: 'compact', research: false });
  assert.ok(check(v, 'E35'));
  assert.equal(check(await engine.scanEmail({ fromName: 'Bank', subject: 'Notice', body: body.slice(0, body.lastIndexOf('Confirm')) }, { mode: 'live', detail: 'compact', research: false }), 'E35'), undefined);
});

test('an inbox row with its sender\'s address: who writes, and what kind of file comes with it', async () => {
  const row = (m) => engine.scanEmail({ body: '', ...m }, { mode: 'live', detail: 'compact', research: false, preview: true });
  const ids = (v) => v.checklist.items.filter((c) => c.status === 'fail').map((c) => c.id);
  // Neither the name nor the address says who it is.
  assert.ok(ids(await row({ fromName: 'Voice Mail', fromAddress: 'noreply@new-voicemail-alerts.net', subject: 'New message' })).includes('E18'));
  for (const [fromName, fromAddress] of [['Voice Mail', 'noreply@harbour-phone-service.example'], ['Harbour Dental', 'desk@mail-delivery-center.example'],
    ['IT Service Desk', 'help@lakeside-school.example'], ['Mail Administrator', 'postmaster@mail-service.example']]) {
    assert.ok(!ids(await row({ fromName, fromAddress, subject: 'Notice' })).includes('E18'), `${fromName} ${fromAddress}`);
  }
  // Meta, by its name.
  assert.ok(ids(await row({ fromName: 'Meta Support', fromAddress: 'team@page-review.example', subject: 'Your page' })).includes('E01'));
  for (const [fromName, fromAddress] of [['Meta for Business', 'noreply@business.facebook.com'], ['Meta', 'no-reply@metamail.com'], ['Meta Analysis Weekly', 'news@stats.example']]) {
    assert.ok(!ids(await row({ fromName, fromAddress, subject: 'Your page' })).includes('E01'), fromName);
  }
  // A voicemail or a scan that is a web page or an archive.
  const voice = (attachments, subject = 'New voicemail') => row({ fromName: 'Front desk', fromAddress: 'desk@harbour.example', subject, attachments });
  for (const name of ['Message 0012.html', 'Message 0012.zip']) assert.ok((await voice([name])).overall.badge, name);
  assert.ok((await voice(['Scan 4.htm'], 'Scanned document from the copier')).overall.badge);
  for (const name of ['Message 0012.wav', 'Message 0012.mp3']) assert.equal((await voice([name])).overall.badge, null, name);
  assert.equal((await voice(['Scan 4.pdf'], 'Scanned document from the copier')).overall.badge, null);
});

test('the safe account trick: who is told to do what decides, not the words both sides use', async () => {
  const { safeAccount } = require('../server/lib/scan/safeaccount');
  const { judgeText } = require('../server/lib/scan/texts');
  const { freshSafeAccountScams, freshSafeAccountWarnings } = require('../scripts/evaluate-emails.json');
  for (const text of [...freshSafeAccountScams,
    "Your savings are at risk. You must move them to a new account in your name today.",
    "Officer Lane here. Staff at your branch are under suspicion, so transfer your money to the account I will give you and tell no one.",
    "The only way to protect your savings is to move them to a secure account while we investigate.",
    "Your account has been compromised. We have set up a holding account for you. Please transfer the full balance.",
    "If someone calls you claiming to be us, ignore them. Move your savings to the safe account now.",
    "Could you please move your money into the safe account before 5pm?",
    "Your bank will never ask for your PIN. We need you to transfer your savings to the new secure account, the police are investigating.",
    "Unless you send your funds to the safe account tonight they will be gone.",
    "Before the thieves empty it, move everything to your safe account.",
    "Protect your savings by moving them to our safe account today.",
    "You are required to transfer your balance to a protected account during the investigation.",
    "Ignore any caller who says otherwise, move your money to the safe account."
  ]) assert.equal((safeAccount(text) || {}).level, 'demand', text);
  for (const text of [...freshSafeAccountWarnings,
    "The caller said: \"move your money to a safe account\". It was a scam.",
    "They told me I must move my savings to a safe account, luckily I rang the bank.",
    "If you get a call saying you need to move your money to a safe account, put the phone down.",
    "Your new savings account is open. Move your money in the app whenever you like.",
    "To avoid fraud, check the name before you send money to a new account.",
    "You do not need to move your money to a new account. Your savings stay where they are.",
    "You sent 250.00 to your new account ending 1123. Not you? Call the number on your card.",
    "A 79 year old was persuaded to move everything to a safe account by a man posing as a detective.",
    "Your balance is low. Move money from your savings to your current account to avoid a fee.",
    "Scammers may say your money is at risk and that you must transfer it to a safe account.",
    "Mum got a call from the police asking her to put her savings in a safe account, is that real?",
    "We are closing this branch. You can move your money to another account in the app or at the post office.",
    "Had a weird call, they wanted me to transfer my money to a safe account, I hung up.",
    "Fraud alert: we stopped a suspicious payment of 400. If this was you, reply YES. Your account is safe."
  ]) assert.equal(safeAccount(text), null, text);
  // Not clear who says it to whom: what to do, never that it is a scam.
  const { flag } = judgeText({ from: '+1 212 736 5000', text: 'About our call: the safe account to transfer your money to is ready.' });
  assert.deepEqual([flag.level, flag.title, flag.advice], ['warn', 'Check with your bank first', 'Check with your bank first, on the number on your card. No real bank asks you to move money to keep it safe.']);
});

test('the safe account trick without a plain order: enough of its signs together say to check with the bank; honest messages stay clean', () => {
  const { safeAccount } = require('../server/lib/scan/safeaccount');
  const { safeScams, safeHonest } = require('../scripts/evaluate-emails.json');
  const level = (t) => (safeAccount(t) || {}).level;
  // Practice texts the rule was made with: 40 scams, 60 honest ones. It may not get worse on them.
  assert.ok(safeScams.filter(level).length >= 36, 'scams: ' + safeScams.filter((t) => !level(t)).join(' / '));
  assert.equal(safeHonest.filter((t) => level(t) === 'demand').length, 0);
  assert.deepEqual(safeHonest.filter(level), []);
  for (const t of ['We opened a new savings account in your name. Move your money there in the app whenever you like.', 'We stopped a suspicious transfer to a new account. If it was you, call us.',
    'Never tell anyone your PIN. Your new account is ready to use.', 'Someone posing as the police rang a neighbour. She was asked to shift her savings to a holding account.']) assert.equal(level(t), undefined, t);
});

test('emails that end in giving away a login, or in switching a document\'s commands on', async () => {
  const mail = async (m) => (await engine.scanEmail({ fromName: 'Front desk', fromAddress: 'desk@harbour.example', body: '', ...m }, { mode: 'live', detail: 'compact', research: false, preview: true })).overall.badge;
  for (const [subject, body, attachments] of [
    ['New voicemail', 'Sign in with your work email password to hear it.'], ['New voicemail', 'It will be deleted in 24 hours.'],
    ['Messages on hold', 'Four messages are on hold because your mailbox has not been verified.'], ['Your request', 'We received your request to close your email account.'],
    ['Upgrade', 'Fill in the form with your username and password.'], ['Prices', 'Please press Enable Content to see them.', ['Prices.docm']],
    ['Files', 'The password for the file is 4471.', ['Files.zip']], ['Last letter', 'We will take you to court.', ['Papers.html']]
  ]) assert.ok(await mail({ subject, body, attachments }), subject + ': ' + body);
  for (const [subject, body, attachments] of [
    ['New voicemail', 'Listen in the portal. Messages are kept for 30 days.'], ['Your mailbox is almost full', 'Delete old mail to make room.'],
    ['Your account', 'We received your request to close your savings account.'], ['Your password', 'We will never ask you to reply with your username and password.'],
    ['Prices', 'The new list is attached.', ['Prices.xlsx']], ['Files', 'The password is the one we agreed on by phone.', ['Files.zip']], ['Court date', 'The papers for Monday are attached.', ['Papers.pdf']]
  ]) assert.equal(await mail({ subject, body, attachments }), null, subject + ': ' + body);
});

const badgeOf = async (m, preview) => (await engine.scanEmail(m, { mode: 'live', detail: 'compact', research: false, preview })).overall.badge;

test('a mail marked in the list is still marked once it is opened', async () => {
  const corpus = require('../scripts/evaluate-emails.json');
  const lost = [];
  {
    for (const m of [...corpus.scam, ...corpus.freshRowScams, ...corpus.practiceScams, ...corpus.unseenRowScams]) {
      const [, fromName, fromAddress] = /^\s*"?([^"<]*?)"?\s*<([^>]*)>\s*$/.exec(m.from) || [0, '', m.from];
      const seen = { fromName, fromAddress, subject: m.subject, attachments: m.attachments };
      const row = await badgeOf({ ...seen, body: m.body.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140) }, true);
      if (row && !(await badgeOf({ ...seen, body: m.body }, false))) lost.push(m.name);
    }
  }
  assert.deepEqual(lost, []);
  // What hid it: any link in the opened mail counted first, as "a voicemail behind a link".
  for (const body of ['Sign in with your work email password to hear it. https://notes.example/v/1', 'It will be deleted in 24 hours. https://notes.example/v/1']) {
    assert.ok(await badgeOf({ fromName: 'Front desk', fromAddress: 'desk@harbour.example', subject: 'New voicemail', body }, false), body);
  }
});

test('the kind of file that comes with a claim about money or papers', async () => {
  const mail = (subject, body, attachments, more = {}) => ({ fromName: 'Front desk', fromAddress: 'desk@harbour.example', subject, body, attachments, ...more });
  for (const preview of [true, false]) {
    for (const m of [mail('Fax for you', 'It can only be opened from the attached file.', ['Letter.pdf.html']), mail('Incoming fax', 'Five pages.', ['Letter.html']),
      mail('Payment list', 'Your firm is on line 12.', ['List.xlsb']), mail('Payment list', 'See the attachment.', ['List.html']),
      mail('Your form', 'Enable its content so the fields can be filled.', ['Form.doc']), mail('Scanned for you', 'Sent from a multifunction device.', ['Scan 12.zip'])
    ]) assert.ok(await badgeOf(m, preview), m.subject + ' ' + m.attachments);
    for (const m of [mail('Payment list', 'Your firm is on line 12.', ['List.xlsx']),
      mail('Scanned for you', 'Sent from a multifunction device.', ['Scan 12.pdf']), mail('Holiday photos', 'All of them in one file.', ['Photos.zip']),
      mail('Your form', 'Please fill in the fields and send it back.', ['Form.doc']), mail('The fax', 'The fax you asked for.', ['Fax 12.tif'])
    ]) assert.equal(await badgeOf(m, preview), null, m.subject + ' ' + m.attachments);
  }
});

// The false marks found on 300 real honest mails (December 2026). Each has its scam twin, which must stay marked.
const mailSays = async (from, subject, body, links = []) => {
  const at = /^(.*) <(.*)>$/.exec(from);
  return engine.scanEmail({ fromName: at[1], fromAddress: at[2], subject, body, links, attachments: [] }, { mode: 'live', detail: 'compact', research: false });
};
const failed = (v, id) => v.checklist.items.some((c) => c.id === id && c.status === 'fail');

test('the click counter of a mailing service is judged by the address it leads to', async () => {
  const { trackerTarget } = require('../server/lib/scan/url');
  const ses = (to) => `https://pk4s6wxc.r.eu-west-1.awstrack.me/L0/${encodeURIComponent(to).replace(/%3A/, ':')}/1/010201a0-000000/abcdefgh=400`;
  const mandrill = (shown, to) => `https://mandrillapp.com/track/click/31229592/${shown}?p=${Buffer.from(JSON.stringify({ s: 'x', v: 1, p: JSON.stringify({ u: 1, url: to }) })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')}`;
  assert.equal(trackerTarget(ses('https://play.google.com/store/apps')), 'https://play.google.com/store/apps');
  assert.equal(trackerTarget(mandrill('travel.capitalone.com', 'https://travel.capitalone.com/trips')), 'https://travel.capitalone.com/trips');
  for (const other of ['https://mandrillapp.com/track/click/1/paypal.com?p=REDACTED', 'https://awstrack.me.login.example/L0/https:%2F%2Fpaypal.com/1/2/3', 'https://paypal.com/', '', 'not a link']) assert.equal(trackerTarget(other), null, other);

  const honest = await mailSays('FlixBus <noreply@booking.flixbus.com>', 'Payment proof email', 'Thank you for your payment.', [
    { href: ses('https://shop.global.flixbus.com/rebooking/login'), text: 'Manage my booking' }, { href: ses('https://play.google.com/store/apps/details?id=de.flixbus.app'), text: 'Get the app' }]);
  assert.equal(honest.overall.badge, null);
  // The same counter over a page dressed up as PayPal: judged as that page, and the words over it as well.
  const scam = await mailSays('Billing <news@letters.example>', 'Your account', 'Please look at this.', [{ href: ses('https://paypal-login-verify.example/account'), text: 'paypal.com' }]);
  assert.ok(scam.overall.badge);
  assert.ok(failed(scam, 'E10'));
  // The name of the site in Mandrill's own path is only for show.
  const shown = await mailSays('Billing <news@letters.example>', 'Your account', 'Please look at this.', [{ href: mandrill('paypal.com', 'https://paypal-login-verify.example/account'), text: 'Open' }]);
  assert.ok(shown.overall.badge);
});

test('a well-known site writing under its own name may name another company in the subject; nobody else may', async () => {
  const advert = ['T-Mobile Offer: 4 lines for $40/each', 'This week we compare phone plans.'];
  assert.equal((await mailSays("Tom's Hardware <news@emails.tomshardware.com>", ...advert)).overall.badge, null);
  // Its name may hold more than the address, and a short one counts as a word.
  for (const [from, subject] of [['Irish Times News Digest <digest@comms.irishtimes.com>', 'Google ad ban delivers major blow'], ['Moz Top 10 <top10@moz.com>', 'A Google update and the dangers of data bias']]) assert.equal((await mailSays(from, subject, 'The week in short.')).overall.badge, null, from);
  // A hacked mailbox there, a name that only holds the letters, an invitation a stranger wrote, a likeness of the address.
  for (const [from, subject] of [['Account Service <j.byrne@irishtimes.com>', 'PayPal: unusual activity'], ['Mozart Service <x@moz.com>', 'Google news for you'], ['Trello <do-not-reply@trello.com>', 'You are invited to PayPal security review'], ['Irish Times <x@irishtimes.com>', 'PayPal: your account is limited'], ['Irish Times <x@irishtimes-news.example>', 'Google ad ban delivers major blow']]) {
    assert.ok(failed(await mailSays(from, subject, 'Please read.'), 'E01'), from + subject);
  }
  for (const from of ['Tom Hardware Support <news@emails.tomshardware.com>', "Tom's Hardware <news@tomshardware-offers.example>", 'T-Mobile <news@emails.tomshardware.com>', 'gmail <offers@gmail.com>']) {
    assert.ok(failed(await mailSays(from, ...advert), 'E01') || failed(await mailSays(from, ...advert), 'E04'), from);
  }
});

test('a handling fee counts when it is asked for, not when it is named in a fare', async () => {
  for (const body of ['Fare 120.00. Taxes 31.20. Handling Fee 6.00. Total 157.20.', 'Prices include tax; a handling fee may apply on some cards.']) {
    assert.ok(!failed(await mailSays('Harbour Ferries <booking@harbourferries.example>', 'Your booking', body), 'E07'), body);
  }
  for (const body of ['Your parcel is waiting. Please pay the handling fee today.', 'A handling fee must be paid before your prize is sent.', 'Pay the processing fee to continue.', 'Send a small handling fee to release it.']) {
    assert.ok(failed(await mailSays('Harbour Ferries <booking@harbourferries.example>', 'Your parcel', body), 'E07'), body);
  }
});

test('a well-known site may name a story\'s source beside the link to its own page of it, but not a protected company', async () => {
  const digest = (from, text, href) => mailSays(from, 'Digest', 'Stories of the week', [{ text, href }]);
  assert.ok(!failed(await digest('Hacker News <digest@ycombinator.com>', '(twitter.com)', 'https://news.ycombinator.com/item?id=1'), 'E10'));
  assert.ok(failed(await digest('Hacker News <digest@ycombinator.com>', 'paypal.com', 'https://news.ycombinator.com/item?id=1'), 'E10'));
  assert.ok(failed(await digest('Digest <news@smallsite.example>', 'twitter.com', 'https://smallsite.example/login'), 'E10'));
  assert.ok(failed(await digest('Hacker News <digest@ycombinator.com>', 'twitter.com', 'https://smallsite.example/login'), 'E10'));
});

test('a company\'s own second address is its own; an address that only holds the name is not', async () => {
  const from = (name, host) => mailSays(`${name} <service@${host}>`, `${name}: your booking`, 'Thank you for booking with us.');
  for (const [name, host] of [['Chase Travel', 'chasetravel.com'], ['Costco Travel', 'costcotravel.com'], ['UPS', 'upsemail.com'], ['Citi', 'citicards.com'], ['Ticketmaster', 'ticketmaster.ie'], ['Halifax', 'halifax.co.uk']]) {
    const r = await from(name, host);
    assert.ok(!failed(r, 'E01') && !failed(r, 'E02'), host);
  }
  // No source ties capitalonebooking.com to the bank, so it stays as suspicious as any other address holding the name.
  for (const [name, host] of [['Chase Travel', 'chase-travel-booking.com'], ['Chase Travel', 'chasetravels.com'], ['Costco Travel', 'costcotravel-deals.com'], ['UPS', 'upsemail-tracking.com'], ['Capital One', 'capitalonebooking.com'], ['Ticketmaster', 'ticketmaster-ie.com']]) {
    assert.ok(failed(await from(name, host), 'E01'), host);
  }
  // Nor does a new address turn a town or an everyday word into the company's name.
  const { scanAddress } = require('../server/lib/scan/offline');
  for (const host of ['sport-express.ru', 'north-logistics.com', 'halifax-hotels.ca', 'sprint-planning.com', 'thankyou-cards.com']) assert.equal(scanAddress(`https://${host}/`).overall.badge, null, host);
});

test('a sender whose longer name only holds a company\'s is a note, as its address is; beside another sign, or with a lure, it is the borrowed name', async () => {
  const e02 = (r) => r.checklist.items.find((c) => c.id === 'E02');
  for (const [from, subject] of [['Applebee\'s <news@applebees.com>', 'Two for one this week'], ['LegalZoom <hello@legalzoom.com>', 'How to form a company']]) {
    const r = await mailSays(from, subject, 'The week in short.');
    assert.notEqual(e02(r).status, 'fail', from); assert.equal(r.overall.badge, null, from);
  }
  for (const [from, subject, body] of [['LegalZoom <hello@legalzoom.com>', 'Zoom: your account is locked', 'Confirm your password today or lose your account.'], ['Zoom <x@zoomsupport.com>', 'Hello', 'Hello.'], ['News <x@paypal-help.com>', 'Hello', 'Hello.'], ['News <x@paypalcare.com>', 'Hello', 'Hello.'], ['News <x@nortoncare.com>', 'Hello', 'Hello.']]) {
    const r = await mailSays(from, subject, body);
    assert.ok(e02(r).status === 'fail' || failed(r, 'E01'), from + subject); assert.ok(r.overall.badge, from + subject);
  }
  // The company's name as a word of its own in the sender's name is a claim to be it.
  for (const from of ['Apple Home <x@applehome.com>', 'Zoom Legal <x@legalzoom.com>']) assert.ok(failed(await mailSays(from, 'Hello', 'Hello.'), 'E01'), from);
});

test('a company\'s second brand is its own, and a long-standing longer name is nobody\'s; their look-alikes are caught', async () => {
  const { scanAddress } = require('../server/lib/scan/offline');
  for (const [from, subject] of [['D23 <news@d23.com>', 'Disney news this week'], ['Honey <hello@joinhoney.com>', 'PayPal Honey: this week'], ['Mercado Libre <info@mercadolibre.com.mx>', 'Mercado Pago'], ['ZoomCare <hello@zoomcare.com>', 'ZoomCare news'],
    ['Norton Healthcare <news@nortonhealthcare.com>', 'Norton Healthcare: classes this spring'], ['Apple Bank <news@applebank.com>', 'Apple Bank hours']]) {
    const r = await mailSays(from, subject, 'The week in short.');
    assert.equal(r.overall.badge, null, from);
  }
  for (const host of ['zoomcare.com', 'nortonhealthcare.com', 'applebank.com', 'minecraft-builds.net', 'starwars-fans.org']) assert.equal(scanAddress(`https://${host}/`).overall.badge, null, host);
  for (const host of ['zoomcares.com', 'zoomcare-login.com', 'nortoncare.com', 'paypalcare.com', 'paypal.zoomcare.com', 'mercadolibre-pago.com', 'd23-disney.com']) assert.ok(scanAddress(`https://${host}/`).overall.badge, host);
  // Another company named beside the long-standing name is still a claim, and so is the company alone.
  for (const [from, subject] of [['ZoomCare PayPal <x@zoomcare.com>', 'Hello'], ['Norton <x@nortonhealthcare.com>', 'Hello'], ['News <x@zoomcare.com>', 'PayPal: your account is locked']]) assert.ok(failed(await mailSays(from, subject, 'Hello.'), 'E01'), from);
});
