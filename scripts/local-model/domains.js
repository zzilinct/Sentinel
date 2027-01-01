'use strict';
/**
 * Addresses the company list may lack: node domains.js <root of the new checkout>. GitHub's machines only, opens sites.
 * Hints only (never a proof): public owner lists (Apple's password-manager list, MIT; DuckDuckGo's entity map), well-known sites and honest
 * senders whose name holds the company's, and names written down below. A hint counts when brand-proof.js ties it to the company.
 */
const fs = require('fs'), path = require('path'), root = path.resolve(process.argv[2]);
const { BRANDS } = require(path.join(root, 'server/lib/scan/brands')), { prove } = require(path.join(root, 'scripts/brand-proof'));
const { analyze, brandInfo } = require(path.join(root, 'server/lib/scan/url'));
const HINTS = { chase: 'chasetravel.com chasebonus.com ultimaterewards.com', capitalone: 'capitalonebooking.com capitalonetravelemail.com capitalonetravel.com capitalonebank.com capitalone360.com capitalone.co.uk capitalone.ca', wellsfargo: 'wellsfargoadvisors.com wellsfargorewards.com wellsfargoemail.com',
  bankofamerica: 'merrilledge.com bankofamericatravel.com bac.com', citibank: 'citicards.com citigroup.com accountonline.com citi.co.in citibank.co.uk thankyou.com', amex: 'amextravel.com amexglobalbusinesstravel.com', americanexpress: 'americanexpress.co.uk americanexpress.io amextravel.com', usaa: 'usaa360.com',
  paypal: 'paypal-prepaid.com paypalcorp.com xoom.com', cashapp: 'cashapp.com squareup.co.uk block.xyz', stripe: 'stripe.co link.com', revolut: 'revolut.co.uk', truist: 'bbt.com suntrust.com', hsbc: 'hsbc.ca hsbc.com.au hsbc.com.sg hsbc.ae hsbc.co.in firstdirect.com', barclays: 'barclays.in barclayscorp.com barclaycard.com barclaycard.us barclaysbank.com',
  natwest: 'natwestgroup.com natwestinternational.com rbs.co.uk', lloyds: 'lloydsbankbusiness.com lloydsbankcommercial.com halifax.co.uk', santander: 'santander.pt santander.com.br santander.pl santander.de santander.cl santander.com.mx', mastercard: 'mastercard.co.uk priceless.com', interac: 'interac.com', zelle: 'earlywarning.com',
  apple: 'applemusic.com beatsbydre.com apple.de itunes.com', microsoft: 'microsoftemail.com microsoftstore.com microsoftstoreemail.com microsoftsupport.com skype.com github.com visualstudio.com microsoft.de', google: 'googlemail.com google.cn googlestore.com youtube.com googlecommerce.com', amazon: 'amazon.ie amazon.com.co amazonmusic.com amazonbusiness.com amazon.co.za audible.com amazonservices.com amazonfresh.com',
  netflix: 'netflix.io netflixemail.com', spotify: 'spotifymail.com spotify.net spotifyforbrands.com', adobe: 'adobemail.com behance.net', dropbox: 'hellosign.com dropboxsign.com', docusign: 'docusign.co.uk docusign.fr', facebook: 'metamail.com', linkedin: 'linkedin.cn', tiktok: 'tiktokforbusiness.com', discord: 'discordstatus.com',
  ebay: 'ebay.cn ebaymainstreet.com', walmart: 'walmart.com.mx walmartbusiness.com walmartlabs.com walmartphoto.com walmartcontacts.com', shopify: 'shopifyemail.com shopify.ca shop.app shopify.co.uk', aliexpress: 'aliexpress.ru', temu: 'temuemail.com', shein: 'sheinemail.com shein.com.mx shein.in romwe.com', bestbuy: 'bestbuycanada.ca bestbuybusiness.com', ticketmaster: 'ticketmaster.de ticketmaster.ie ticketmaster.fr ticketmaster.es ticketmaster.nl ticketmaster.it ticketmaster.se ticketmaster.dk ticketmaster.no ticketmaster.co.nz ticketmaster.com.mx ticketmaster.be ticketmaster.at ticketmaster.ch ticketmaster.pl ticketmaster.fi ticketweb.com',
  norton: 'lifelock.com nortonsecurityonline.com norton360.com', mcafee: 'mcafee-mail.com mcafeemobilesecurity.com', costco: 'costcotravel.com costcobusinessdelivery.com costcobusinesscentre.ca costco.com.au costco.com.mx costco.co.jp costcophotocentre.ca costcoauto.com', poshmark: 'poshmark.in',
  dhl: 'dhlecommerce.com dhlecs.com dhl-news.com dhlparcel.co.uk dhlparcel.es dhlparcel.be dhl.it dhl.es dhl.pl dhl.at dhl.ch dhl.be dhlecommerce.co.uk dpdhl.com dhlglobalmail.com', fedex: 'fedexoffice.com fedexfreight.com tnt.com fedex.co.uk', usps: 'usps.net uspis.gov', ups: 'upsemail.com ups-mi.net upsaccesspoint.com upsstore.com ups.de', royalmail: 'parcelforce.com parcelforce.co.uk postoffice.co.uk', evri: 'myhermes.co.uk hermesworld.com hermes-europe.co.uk hermesparcelnet.co.uk', dpd: 'dpdlaser.co.za dpd.pl dpd.it dpd.lt dpd.lv dpd.ee dpd.lu dpd.es seur.com chronopost.fr', canadapost: 'postescanada.ca purolator.com', auspost: 'auspost.com startrack.com.au', postnl: 'postnl.be mypostnl.nl', laposte: 'colissimo.fr chronopost.fr lapostemobile.fr', correos: 'correosexpress.com', aramex: 'aramex.co.za aramex.com.au',
  comcast: 'comcastbusiness.com business.comcast.com', xfinity: 'xfinitymobile.com', verizon: 'verizonemail.com visible.com fios.com totalbyverizon.com verizonmedia.com verizonenterprise.com', tmobile: 't-mobilemoney.com metrobyt-mobile.com metropcs.com t-mobile.de t-mobile.nl t-mobile.cz t-mobile.pl telekom.de sprint.com tmobiletuesdays.com',
  disney: 'disneycruise.com disneyvacationclub.com disneyworld.com disneyland.com disneymovieinsiders.com disneyparks.com disneyonice.com disneyemail.com disneydestinations.com disneycruiseline.com disneyplus.net', hulu: 'hulumail.com huluad.com', hbomax: 'hbonow.com wbd.com', paramountplus: 'cbs.com pplusstatic.com', intuit: 'mailchimp.com proconnect.com', quickbooks: 'quickbooks.co.uk', turbotax: 'turbotax.ca', etsy: 'etsystatic.com', xbox: 'xboxlive.com', riotgames: 'riotgames.net', battlenet: 'battle.net blizzardarcade.com', steam: 'steamgames.com valvesoftware.com steampowered.cn', roblox: 'roblox.cn robloxlabs.com', epicgames: 'epicgames.dev fortnite.com rocketleague.com', playstation: 'playstationemail.com sonyentertainmentnetwork.com playstationdirect.com sie.com', nintendo: 'nintendo.de nintendo.fr nintendo.es nintendo.it nintendo.com.au nintendo.eu',
  tesla: 'tesla.cn teslaenergy.com', nike: 'converse.com nike.com.cn nike.in', adidas: 'adidas.fr adidas.es adidas.it adidas.ca adidas.nl adidas.com.au adidas-group.com', rayban: 'ray-ban.co.uk', zoom: 'zoomcorp.com zoom.com.cn', wetransfer: 'wetransfer.net', openai: 'sora.com', coinbase: 'coinbase.cloud', binance: 'binance.me binance.org binance.charity', kraken: 'krakenfutures.com cryptowat.ch', robinhood: 'robinhood.org', bybit: 'bybit.eu', okta: 'auth0.com', yahoo: 'yahoo.de yahoo.fr yahoo.ca yahoo.in aol.com', monzo: 'monzo.me', scotiabank: 'scotiabank.com.mx scotiaonline.com tangerine.ca', tdbank: 'td.ca tdassurance.com tdinsurance.com', desjardins: 'desjardinsbank.com', commbank: 'commbank.com', westpac: 'westpacgroup.com.au', schwab: 'aboutschwab.com schwabcharitable.org schwabplan.com', etrade: 'etradefinancial.com', usps_: '', irs: 'treasury.gov', wise: 'wise.org' };
/* A second sign, for a proof anyone could stage (a redirect to the company, a registrant name one types in oneself): */
const dns = require('dns').promises, crypto = require('crypto');
const txt = async (h) => (await dns.resolveTxt(h).catch(() => [])).map((x) => x.join('')).join(' ');
// Registrars that take companies only, never a passer-by.
const CORPORATE = /markmonitor|csc corporate|com laude|nom-iq|safenames|registrarsafe|registrarsec|ip mirror|lexsynergy|brandshelter|cloudflare.{0,3}custom/i;
let ends;
async function registrar(d) {
  ends = ends || fetch('https://data.iana.org/rdap/dns.json').then((r) => r.json()).catch(() => ({ services: [] }));
  const hit = (await ends).services.find(([e]) => e.includes(d.split('.').pop())); if (!hit) return '';
  try { const j = await (await fetch(hit[1][0].replace(/\/$/, '') + '/domain/' + d, { signal: AbortSignal.timeout(15000) })).json(); const e = (j.entities || []).find((x) => (x.roles || []).includes('registrar')); return String((((e || {}).vcardArray || [])[1] || []).find((x) => x[0] === 'fn')?.[3] || ''); } catch { return ''; }
}
async function second(h) {
  const out = [], firm = (o) => o.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (h.why === 'owner list') out.push('public owner list');
  const a = await registrar(h.domain), b = await registrar(h.proven[0]);
  if (CORPORATE.test(a) && firm(a).slice(0, 10) === firm(b).slice(0, 10)) out.push('registrar for companies only, the same as ' + h.proven[0] + "'s: " + a);
  const to = /rua=([^;]+)/i.exec(await txt('_dmarc.' + h.domain)), ours = to && h.proven.find((p) => new RegExp('@(?:[a-z0-9-]+\\.)*' + p.replace(/\./g, '\\.') + '(?![a-z0-9.-])', 'i').test(to[1]));
  // Only when that company's own records agree to take them for this very domain.
  if (ours && /v=dmarc1/i.test(await txt(h.domain + '._report._dmarc.' + ours)) && !/v=dmarc1/i.test(await txt('no-such-name-x7.example._report._dmarc.' + ours))) out.push('its mail reports are accepted by ' + ours);
  const pem = /a=(https:[^;\s]+)/i.exec(await txt('default._bimi.' + h.domain));
  if (pem) try { const c = new crypto.X509Certificate(await (await fetch(pem[1], { signal: AbortSignal.timeout(15000) })).text()), o = /^O=(.*)$/m.exec(c.subject); if (o) out.push('sender-logo certificate "' + o[1] + '"'); } catch { /* none */ }
  return out;
}
const site = (d) => (analyze(`https://${d}`) || {}).registrable || d;
const json = async (u) => { try { return await (await fetch(u, { signal: AbortSignal.timeout(60000) })).json(); } catch (e) { console.log('no list', u, e.message); return null; } };
(async () => {
  const groups = [];
  for (const g of await json('https://raw.githubusercontent.com/apple/password-manager-resources/main/quirks/shared-credentials.json') || []) groups.push([...(g.shared || []), ...(g.from || []), ...(g.to || [])]);
  for (const e of Object.values(await json('https://raw.githubusercontent.com/duckduckgo/tracker-radar/main/build-data/generated/entity_map.json') || {})) groups.push(e.properties || []);
  const names = fs.readFileSync(path.join(root, 'server/lib/scan/wellknown.txt'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
  if (fs.existsSync('pool/pool.jsonl')) for (const l of fs.readFileSync('pool/pool.jsonl', 'utf8').trim().split('\n')) names.push(JSON.parse(l).site);
  const hints = new Map(), owned = (d) => { const p = analyze(`https://${d}`); return p && BRANDS.find((b) => b.domains.some((x) => p.registrable === x || p.host === x || p.host.endsWith('.' + x))); };
  const add = (b, d, why) => { d = site(String(d).toLowerCase()); if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) || owned(d)) return; const k = b.token + ' ' + d; if (!hints.has(k)) hints.set(k, { token: b.token, domain: d, proven: b.domains.filter((x) => x.includes('.')), why }); };
  for (const b of BRANDS) { for (const g of groups) if (g.length < 150 && g.some((d) => b.domains.slice(0, 3).includes(d))) for (const d of g) if (site(d).includes(b.token) || g.length < 12) add(b, d, 'owner list'); for (const d of (HINTS[b.token] || '').split(' ').filter(Boolean)) add(b, d, 'named'); }
  for (const d of new Set(names)) { const p = analyze(`https://${d}`), i = p && brandInfo(p, new Set()), b = i && (i.inDomain || i.lookalike); if (b) add(b, d, 'name'); }
  const queue = [...hints.values()], out = []; console.log(queue.length, 'hints');
  await Promise.all(Array.from({ length: 60 }, async () => { while (queue.length) { const h = queue.shift(); const how = await prove(h).catch((e) => null); out.push([h.token, h.domain, h.why, how, await second(h).catch(() => [])]); } }));
  out.sort();
  for (const [t, d, w, how, more] of out) if (how || more.some((x) => x !== 'public owner list')) console.log(`PROVEN ${t} ${d.replace(/\./g, '[.]')} (${w}): ${how || 'NONE'} ++ ${more.join(' + ')}`);
  console.log('WITHOUT PROOF ' + out.filter((x) => !x[3]).map((x) => `${x[0]}:${x[1].replace(/\./g, '[.]')}`).join(' '));
  process.exit();
})();
