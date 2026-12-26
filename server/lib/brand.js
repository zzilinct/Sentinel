'use strict';
/**
 * brand.json, and the one answer to "where is Sentinel's website": `site`. The planned domain (origin, domain, the
 * e-mail addresses) is not Sentinel's until launched is true, and anyone could register it, so nothing before that
 * may trust it, ask it anything or send a person to it. Launching is one change: launched: true in brand.json.
 */
const fs = require('fs');
const path = require('path');

const brand = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'brand.json'), 'utf8'));
const launched = brand.launched === true;
const site = (launched ? brand.origin : brand.site).replace(/\/$/, '');

/** The pages in web/ carry the planned domain in their canonical and social addresses; what is sent out names `to`. */
const toSite = (text, to = site) => text.split(brand.origin).join(to).split(brand.domain).join(to.replace(/^https?:\/\//, ''));

module.exports = { ...brand, launched, site, toSite };
