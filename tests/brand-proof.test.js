'use strict';
/**
 * The brand-domain proof (scripts/brand-proof.js), without the network: which domains a change adds, and what counts
 * as a link or an organisation. The lookups themselves run on GitHub's machines only (brand-proof.yml).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { addedDomains, linksTo, sameOrg, covers, sharedName, ownDns, movedFrom, rdapOrg, registrarLink } = require('../scripts/brand-proof');

test('only domains a brand gains are checked, each against the ones it already had', () => {
  const before = [{ token: 'stripe', domains: ['stripe.com'] }];
  const after = [{ token: 'stripe', domains: ['stripe.com', 'stripe.dev'] }, { token: 'acme', domains: ['acme.com', 'acme.dev', 'acme'] }];
  assert.deepEqual(addedDomains(before, after), [
    { token: 'stripe', domain: 'stripe.dev', proven: ['stripe.com'] },
    { token: 'acme', domain: 'acme.dev', proven: ['acme.com'] }
  ]);
  assert.deepEqual(addedDomains(after, after), []);
});

test('a link is the domain or a site under it, never a longer name that ends the same way', () => {
  assert.ok(linksTo('<a href="https://stripe.dev/">', 'stripe.dev'));
  assert.ok(linksTo('<a href="https://docs.stripe.dev/x">', 'stripe.dev'));
  assert.ok(!linksTo('<a href="https://notstripe.dev/">', 'stripe.dev'));
  assert.ok(!linksTo('<a href="https://stripe.dev.example.com/">', 'stripe.dev'));
});

test('an organisation matches the main site\'s or names the brand; a privacy service never does', () => {
  assert.ok(sameOrg('Meta Platforms, Inc.', 'Meta Platforms, Inc', 'facebook'));
  assert.ok(sameOrg('Stripe, Inc.', '', 'stripe'));
  assert.ok(!sameOrg('', '', 'stripe'));
  assert.ok(!sameOrg('REDACTED FOR PRIVACY', 'REDACTED FOR PRIVACY', 'stripe'));
  assert.ok(!sameOrg('Domains By Proxy, LLC', 'Domains By Proxy, LLC', 'stripe'));
});

test('a certificate covers a name exactly or by a one-level wildcard, never a deeper or longer name', () => {
  assert.ok(covers(['google.org'], 'google.org'));
  assert.ok(covers(['*.google.com'], 'www.google.com'));
  assert.ok(!covers(['*.google.com'], 'google.com'));
  assert.ok(!covers(['*.google.com'], 'a.b.google.com'));
  assert.ok(!covers(['*.google.com'], 'notgoogle.com'));
});

test('a shared certificate counts only for a name on or under one of the brand\'s own domains', () => {
  assert.equal(sharedName(['google.org', 'misc.google.com', '*.google.org'], ['google.com', 'google.co.uk']), 'google.com');
  assert.equal(sharedName(['*.binance.org', 'bnbchain.org'], ['binance.com']), undefined);
  assert.equal(sharedName(['notgoogle.com'], ['google.com']), undefined);
});

test('own name servers: the brand hosts its zone itself and the domain uses that very set; a DNS host\'s customers never pass', () => {
  const g = ['ns1.google.com', 'ns2.google.com'];
  assert.ok(ownDns(['ns1.google.com'], g, 'google.com'));
  assert.ok(!ownDns([], g, 'google.com'));
  assert.ok(!ownDns(['ns-cloud-a1.googledomains.com'], g, 'google.com'));
  // Cloudflare serves its own zone from ns3.cloudflare.com and its customers from <name>.ns.cloudflare.com.
  assert.ok(!ownDns(['ada.ns.cloudflare.com'], ['ns3.cloudflare.com', 'ns4.cloudflare.com'], 'cloudflare.com'));
  // A brand whose own zone sits with a DNS host proves nothing by sharing it.
  assert.ok(!ownDns(['ns1-01.azure-dns.com'], ['ns1-01.azure-dns.com'], 'microsoft.com'));
});

test('the brand\'s own old address for a site on a generic ending: <ending>.<main> and <main>/<ending>', () => {
  assert.deepEqual(movedFrom('stripe.press', 'stripe.com'), ['https://press.stripe.com/', 'https://stripe.com/press']);
});

test('a privacy service in RDAP, MarkMonitor\'s DNStination among them, never ties two domains together', () => {
  assert.ok(!sameOrg('DNStination Inc.', 'DNStination Inc.', 'binance'));
});

test('RDAP: the registrant\'s organisation, and the registrar record a thin registry points to', () => {
  const vcard = (org) => ['vcard', [['version', {}, 'text', '4.0'], ['org', {}, 'text', org]]];
  const thin = { entities: [{ roles: ['registrar'], vcardArray: vcard('MarkMonitor Inc.') }],
    links: [{ rel: 'self', href: 'https://rdap.verisign.com/net/v1/domain/VERIZON.NET' },
      { rel: 'related', type: 'application/rdap+json', href: 'https://rdap.markmonitor.com/rdap/domain/VERIZON.NET' }] };
  assert.equal(rdapOrg(thin), '', 'a registrar is not the registrant');
  assert.equal(rdapOrg(null), '', 'no answer is no registrant');
  assert.equal(registrarLink(null), undefined);
  assert.equal(registrarLink(thin).href, 'https://rdap.markmonitor.com/rdap/domain/VERIZON.NET');
  assert.equal(rdapOrg({ entities: [{ roles: ['registrant'], vcardArray: vcard('Verizon Trademark Services LLC') }] }), 'Verizon Trademark Services LLC');
  assert.equal(rdapOrg({ entities: [{ roles: ['registrant'], vcardArray: vcard('REDACTED FOR PRIVACY') }] }), '');
});

test('every change to the brand list runs the proof on GitHub', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'brand-proof.yml'), 'utf8');
  assert.match(wf, /paths: \['server\/lib\/scan\/brands\.js'/);
  assert.match(wf, /node scripts\/brand-proof\.js --base/);
});

test('a brand\'s own proven domains are not read as borrowing its name; a copy of the same shape still is', () => {
  const { scanAddress } = require('../server/lib/scan/offline');
  const badge = (host) => scanAddress(`https://${host}/`).overall.badge;
  for (const own of ['amazon-adsystem.com', 'googleadservices.com', 'yahooinc.com', 'ebayinc.com', 'paypal-corp.com', 'santanderx.com', 'correoargentino.com.ar', 'autoscout24.eu']) assert.equal(badge(own), null, own);
  for (const copy of ['amazon-adsystems-pay.com', 'paypal-corp-login.com', 'correoargentino-pagos.com', 'santander-x-clientes.com']) assert.ok(badge(copy), copy);
});

test('domains that let others put pages up, or that no proof ties to the brand, are not listed as the brand\'s', () => {
  const listed = new Set(require('../server/lib/scan/brands').BRANDS.flatMap((b) => b.domains));
  // Customers' portals and career sites, sellers' shops, merchants' previews.
  for (const d of ['microsoftcrmportals.com', 'myworkdaysite.com', 'ebaystores.co.uk', 'mercari-shops.com', 'shopifypreview.com']) assert.ok(!listed.has(d), d);
  // Once the brand's, or thought to be: by 2026-12-24 nothing tied them to it.
  for (const d of ['microsoft-careers.com', 'google-plus.com', 'binance.info']) assert.ok(!listed.has(d), d);
});

test('a sender-logo certificate counts only for the domain it was issued for', () => {
  const { logoOrg } = require('../scripts/brand-proof');
  const c = { subject: 'C=US\nO=Chase Example Bank\nCN=Chase', subjectAltName: 'DNS:chase.com, DNS:chasetravel.com' };
  assert.equal(logoOrg(c, 'chasetravel.com'), 'Chase Example Bank');
  assert.equal(logoOrg(c, 'chasetravel-login.com'), '', 'a stranger\'s record pointing at the bank\'s certificate');
  assert.equal(logoOrg(null, 'chase.com'), '');
  assert.equal(logoOrg({ subject: 'O=Chase' }, 'chase.com'), '');
});

test('partners\', customers\' and test addresses are not listed as the company\'s own', () => {
  const listed = new Set(require('../server/lib/scan/brands').BRANDS.flatMap((b) => b.domains));
  for (const d of ['disneyonice.com', 'mailchimp.com', 'googlepages.com', 'shopifyemail.com', 'paypal-knowledge-test.com', 'letelegramme.fr', 'capitalonebooking.com']) assert.ok(!listed.has(d), d);
});

test('a redirect or a typed-in registrant alone proves nothing; each second sign is one a stranger cannot give himself', () => {
  const { verdict, ownerGroups, listedWith, sameRegistrar, registrarName, reportsTo } = require('../scripts/brand-proof');
  assert.equal(verdict('redirect to www.paypal.com', null), null);
  assert.equal(verdict('RDAP registrant "PayPal, Inc."', ''), null);
  assert.equal(verdict(null, 'a public owner list puts it with paypal.com'), null, 'a second sign without a first is none either');
  assert.match(verdict('redirect to www.chase.com', 'the same companies-only registrar as chase.com (MarkMonitor Inc.)'), /^redirect .*, and the same/);

  const groups = ownerGroups([{ shared: ['netflix.com', 'netflix.net'] }, { from: ['oldname.com'], to: ['newname.com'] }], { Other: { properties: ['stranger.com', 'stranger.net'] }, Empty: {} });
  assert.equal(listedWith(groups, 'netflix.net', ['netflix.com']), 'netflix.com');
  assert.equal(listedWith(groups, 'oldname.com', ['newname.com']), 'newname.com');
  assert.equal(listedWith(groups, 'stranger.net', ['netflix.com']), undefined, 'listed, but with another owner');
  assert.deepEqual(ownerGroups(null, null), [], 'a list that does not answer is no sign');

  assert.ok(sameRegistrar('MarkMonitor Inc.', 'MARKMONITOR International Limited'));
  assert.ok(!sameRegistrar('GoDaddy.com, LLC', 'GoDaddy.com, LLC'), 'a registrar open to all');
  assert.ok(!sameRegistrar('MarkMonitor Inc.', 'CSC Corporate Domains, Inc.'));
  assert.ok(!sameRegistrar('', ''));
  assert.equal(registrarName({ entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', 'MarkMonitor Inc.']]] }] }), '', 'the registrant types his own name');
  assert.equal(registrarName({ entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'MarkMonitor Inc.']]] }] }), 'MarkMonitor Inc.');

  assert.equal(reportsTo('v=DMARC1; p=reject; rua=mailto:d@rua.agari.com,mailto:dmarc@reports.citi.com; fo=1', ['citi.com']), 'citi.com');
  assert.equal(reportsTo('v=DMARC1; p=none; rua=mailto:x@citi.com.evil.example', ['citi.com']), undefined);
  assert.equal(reportsTo('v=DMARC1; p=none; rua=mailto:x@notciti.com', ['citi.com']), undefined);
});

test('the proof itself asks for the second sign', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'brand-proof.js'), 'utf8');
  const prove = src.slice(src.indexOf('async function prove('), src.indexOf('async function main('));
  assert.doesNotMatch(prove, /return `(redirect|RDAP)/);
  assert.match(prove, /verdict\(staged, staged && await secondSign\(domain, proven\)\)/);
  assert.match(prove, /verdict\(await onList\(domain, proven\), await quietSign\(domain, proven\)\)/, 'the public list needs one more too');
});
