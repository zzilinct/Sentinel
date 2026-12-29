'use strict';
/**
 * brand.json, and the one answer to "where is Sentinel's website": `site`. The planned domain (origin, domain)
 * is not Sentinel's until launched is true, and anyone could register it, so nothing before that
 * may trust it, ask it anything or send a person to it. Launching is one change: launched: true in brand.json.
 * `retired`: the addresses nothing may trust today. A name planned before and dropped (former) stays there for good:
 * add-ons up to 1.6.1 know it, and it was never Sentinel's.
 */
const fs = require('fs');
const path = require('path');

const brand = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'brand.json'), 'utf8'));
const launched = brand.launched === true;
const site = (launched ? brand.origin : brand.site).replace(/\/$/, '');

/** The pages in web/ carry the planned domain in their canonical and social addresses; what is sent out names `to`. */
const toSite = (text, to = site) => text.split(brand.origin).join(to).split(brand.domain).join(to.replace(/^https?:\/\//, ''));

const retired = [...(launched ? [] : [brand.apexDomain]), ...brand.former];

module.exports = { ...brand, launched, site, retired, toSite };
