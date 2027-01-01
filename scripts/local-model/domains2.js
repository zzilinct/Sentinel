'use strict';
/**
 * Second brands and services of the companies on the list: node domains2.js <checkout>. GitHub's machines only, opens sites.
 * Looks at what each company links to from its own pages, at the public owner lists, and at names written down below (hints, no proof).
 * Prints every sign found for each; one is worth nothing here, and the choice is made by hand.
 */
const fs = require('fs'), path = require('path'), root = path.resolve(process.argv[2]), f = path.join(root, 'scripts/brand-proof.js');
fs.appendFileSync(f, '\nObject.assign(module.exports, { finalHost, cert, nameServers, answersFor, logo, registrant, registrar, publicLists, reports });\n');
const P = require(f), { BRANDS } = require(path.join(root, 'server/lib/scan/brands')), { analyze } = require(path.join(root, 'server/lib/scan/url'));
const HINTS = { disney: 'd23.com exploringtwdc.com thewaltdisneycompany.com starwars.com marvel.com pixar.com nationalgeographic.com shopdisney.com disneystore.com go.com abc.com twdc.com disneyaulani.com natgeo.com', disneyplus: 'espn.com', paypal: 'joinhoney.com honey.com braintreepayments.com braintreegateway.com hyperwallet.com zettle.com izettle.com paidy.com paypalcorp.com',
  amazon: 'audible.com imdb.com twitch.tv goodreads.com ring.com zappos.com wholefoodsmarket.com abebooks.com blinkforhome.com eero.com woot.com pillpack.com shopbop.com comixology.com primevideo.com aboutamazon.com', google: 'waze.com fitbit.com nest.com withgoogle.com blogger.com looker.com mandiant.com', microsoft: 'github.com skype.com bing.com msn.com minecraft.net mojang.com activision.com nuance.com bethesda.net',
  apple: 'beatsbydre.com shazam.com claris.com', facebook: 'oculus.com meta.com threads.net workplace.com', walmart: 'samsclub.com vizio.com bonobos.com', xfinity: 'peacocktv.com nbcuniversal.com comcast.com xfinitymobile.com', comcast: 'peacocktv.com nbcuniversal.com sky.com comcastspectacor.com', verizon: 'visible.com tracfone.com straighttalk.com totalwireless.com simplemobile.com', tmobile: 'mintmobile.com ultramobile.com',
  capitalone: 'discover.com capitaloneshopping.com wikibuy.com', chase: 'theinfatuation.com jpmorganassetmanagement.com jpmorganwealthmanagement.com nutmeg.com frank.com', citibank: 'citiprivatepass.com costcocards.com', bankofamerica: 'merrill.com bofaml.com bofasecurities.com privatebank.bankofamerica.com', americanexpress: 'resy.com kabbage.com', amex: 'resy.com', wellsfargo: 'wellsfargoadvisors.com wellsfargorewards.com', schwab: 'tdameritrade.com thinkorswim.com', etrade: 'morganstanley.com', cashapp: 'squareup.com square.com afterpay.com tidal.com block.xyz', stripe: 'link.com', usaa: '', hsbc: 'hsbcnet.com', barclays: 'barclaycard.co.uk', lloyds: 'mbna.co.uk scottishwidows.co.uk lexautolease.co.uk', natwest: 'coutts.com rbs.com', santander: 'openbank.es cahoot.com',
  intuit: 'creditkarma.com mint.com', ebay: 'tcgplayer.com', etsy: 'depop.com', bestbuy: 'magnolia.com currenthealth.com', spotify: 'anchor.fm megaphone.fm findaway.com', adobe: 'frame.io magento.com marketo.com workfront.com fotolia.com', dropbox: 'docsend.com hellofax.com', zoom: 'workvivo.com', norton: 'avast.com avg.com ccleaner.com avira.com reputationdefender.com gendigital.com', fedex: 'shoprunner.com', ups: 'roadie.com happyreturns.com coyote.com mailboxesetc.com', dhl: 'dhlecommerce.com', laposte: 'colissimo.fr chronopost.fr', hbomax: 'max.com hbo.com warnerbros.com wbd.com discoveryplus.com cnn.com', paramountplus: 'cbs.com paramount.com pluto.tv nick.com mtv.com', playstation: 'sony.com bungie.net', epicgames: 'fortnite.com unrealengine.com rocketleague.com psyonix.com bandcamp.com', coinbase: 'base.org', binance: 'coinmarketcap.com trustwallet.com', openai: 'sora.com', anthropic: 'claude.ai claude.com', okta: 'auth0.com', nike: 'converse.com jordan.com', costco: 'costcotravel.com', ticketmaster: 'livenation.com ticketweb.com universe.com', canadapost: 'purolator.com', discord: '', shopify: 'shop.app', linkedin: 'lynda.com slideshare.net', wetransfer: 'pasteapp.io', rakuten: 'viki.com kobo.com ebates.com', yahoo: 'aol.com techcrunch.com engadget.com', battlenet: 'blizzard.com activision.com', xbox: 'xboxlive.com', cloudflare: 'one.one', bybit: '', kraken: 'ninjatrader.com', robinhood: 'bitstamp.net', royalmail: 'parcelforce.com', correos: 'correosexpress.com', postnl: '', usps: 'informeddelivery.usps.com', docusign: 'springcm.com', mercadopago: 'mercadolibre.com mercadolibre.com.ar mercadolibre.com.mx mercadolivre.com.br', shein: 'romwe.com', alibaba: '', tesla: 'solarcity.com' };
const site = (d) => (analyze(`https://${d}`) || {}).registrable || '';
const owned = (d) => BRANDS.some((b) => b.domains.some((x) => site(x) === d));
const PAGES = ['', 'about', 'about-us', 'company', 'our-brands', 'brands', 'our-company', 'privacy', 'legal', 'terms', 'sitemap', 'careers'];
const pool = async (l, n, job) => { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < l.length) { const k = i++; out[k] = await job(l[k]).catch((e) => ({ error: e.message })); } })); return out; };
(async () => {
  const groups = await P.publicLists(), found = new Map(), key = (b, d) => b.token + ' ' + d;
  const add = (b, d, why) => { d = site(d); if (!d || owned(d) || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return; const k = key(b, d); if (!found.has(k)) found.set(k, { b, d, link: '', hint: false }); if (why === 'hint') found.get(k).hint = true; else if (why) found.get(k).link = why; };
  for (const b of BRANDS) { for (const d of (HINTS[b.token] || '').split(' ').filter(Boolean)) add(b, d, 'hint'); for (const g of groups) if (g.length < 400 && g.some((d) => b.domains.slice(0, 3).includes(d))) for (const d of g) add(b, d, ''); }
  await pool(BRANDS, 12, async (b) => {
    const seen = new Map();
    for (const main of b.domains.filter((d) => /\./.test(d)).slice(0, 2)) for (const p of PAGES) {
      const at = `https://${main}/${p}`, r = await P.finalHost(at); if (!r.host || !b.domains.some((x) => r.host === x || r.host.endsWith('.' + x))) continue;
      for (const m of r.html.matchAll(/<a\b[^>]*?href\s*=\s*["']?https?:\/\/([a-z0-9.-]+)/gi)) { const d = site(m[1].toLowerCase()); if (d && !seen.has(d)) seen.set(d, at); }
    }
    for (const [d, at] of seen) add(b, d, at);
  });
  const all = [...found.values()], many = {}; for (const c of all) if (c.link) many[c.d] = (many[c.d] || 0) + 1;
  // Linked from four companies or more: a shop for apps, a social network, a mail service.
  const ask = all.filter((c) => c.hint || (many[c.d] || 0) < 4);
  console.log(`${all.length} candidates, ${ask.length} asked`);
  await pool(ask, 24, async (c) => {
    const { b, d } = c, proven = b.domains.filter((x) => /\./.test(x)), main = proven[0], s = [];
    if (c.link) s.push(`linked from ${c.link}`);
    const on = P.listedWith(groups, d, proven); if (on) s.push(`owner list with ${on}`);
    const to = await P.finalHost(`https://${d}/`); if (to.host && proven.some((x) => to.host === x || to.host.endsWith('.' + x))) s.push(`redirect to ${to.host}`);
    const [m, t] = [await P.cert(d), await P.cert(main)];
    if (P.orgKey(m.org) && P.sameOrg(m.org, t.org, b.token)) s.push(`certificate organisation "${m.org}"`);
    if (P.covers(t.names, d)) s.push(`named in ${main}'s certificate`); const sh = P.sharedName(m.names, proven); if (sh) s.push(`certificate also names ${sh}`);
    const [n, nm] = [await P.nameServers(d), await P.nameServers(main)]; if (P.ownDns(n, nm, main) && await P.answersFor(n[0], d)) s.push('own name servers');
    const [l, lm] = [await P.logo(d), await P.logo(main)]; if (P.sameOrg(l, lm, b.token)) s.push(`logo certificate "${l}"`);
    const rep = await P.reports(d, proven); if (rep) s.push(`${rep} takes its mail reports`);
    if (s.length || c.hint) { const [r, rm] = [await P.registrant(d), await P.registrant(main)]; if (P.sameOrg(r.org, rm.org, b.token)) s.push(`registrant "${r.org}"`); const [x, y] = [await P.registrar(d), await P.registrar(main)]; if (P.sameRegistrar(x, y)) s.push(`companies-only registrar (${x})`); }
    if (s.length > 1 || c.hint) console.log(`${s.length > 1 ? 'TWO' : 'FEW'} ${b.token} ${d.replace(/\./g, '[.]')}${c.hint ? ' (hint)' : ''}: ${s.join(' ++ ') || 'nothing'}`);
  });
})().catch((e) => { console.error(e.stack); process.exit(1); });
