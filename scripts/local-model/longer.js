'use strict';
/**
 * Established names that begin (or end) with a company's name: node longer.js <checkout>. GitHub's machines only.
 * Majestic Million (CC BY 3.0), names in one piece only, as far down as rank 300,000; each is asked for its registration date.
 * Prints candidates to be read by hand: many such names are copies, and old ones too.
 */
const fs = require('fs'), path = require('path'), root = path.resolve(process.argv[2]), f = path.join(root, 'scripts/brand-proof.js');
fs.appendFileSync(f, '\nObject.assign(module.exports, { rdap, registryUrl });\n');
const { rdap, registryUrl } = require(f), { analyze, brandInfo } = require(path.join(root, 'server/lib/scan/url'));
(async () => {
  const csv = await (await fetch('https://downloads.majestic.com/majestic_million.csv')).text(), hit = [];
  for (const line of csv.split('\n').slice(1)) {
    const c = line.split(','), rank = +c[0], p = analyze('https://' + c[2]); if (c[2] === 'zoomcare.com') console.log('ZOOMCARE rank', rank);
    if (!rank || rank > 300000 || !p || p.host !== p.registrable || !/^[a-z]+$/.test(p.sld)) continue;
    const i = brandInfo(p); if (i.owner || !i.inDomain || p.sld === i.inDomain.token) continue; hit.push({ rank, d: p.registrable, t: i.inDomain.token });
  }
  console.log(hit.length, 'names of one piece that hold a company');
  let n = 0; await Promise.all(Array.from({ length: 10 }, async () => { while (n < hit.length) { const h = hit[n++], j = await rdap(await registryUrl(h.d)); const e = ((j && j.events) || []).find((x) => x.eventAction === 'registration'); h.since = e ? String(e.eventDate).slice(0, 4) : '?'; } }));
  for (const h of hit) console.log(`LONGER ${h.rank} ${h.d.replace(/\./g, '[.]')} ${h.t} ${h.since}`);
})().catch((e) => { console.error(e.stack); process.exit(1); });
