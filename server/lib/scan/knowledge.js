'use strict';
/**
 * Stage 1 - knowledge. Before any checklist runs, look the site up in everything
 * Sentinel already knows: its own threat database, the imported public feeds,
 * community reports and (when configured) Google Safe Browsing.
 *
 * A match is evidence. No match anywhere is also information: it lowers the odds
 * that the site is a scam, which the engine applies as a discount.
 */
const config = require('../../config');
const { db, now } = require('../db');
const safeBrowsing = require('./safebrowsing');
const feeds = require('./feeds');
const { urlKey, isUserContent, isWellKnown, popularSites } = require('./url');

const REPORTS_FOR_CONFIRMED = 3;
const REPORTER_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Lists are queried by the exact host, the registrable domain and the host
// without "www.", so a list that says "www.evil.com" still catches "evil.com".
const q = {
  block: db.prepare('SELECT host, category, source, threat FROM blocklist WHERE host IN (?, ?, ?, ?)'),
  allow: db.prepare('SELECT 1 FROM allowlist WHERE host IN (?, ?, ?, ?)'),
  feedHost: db.prepare('SELECT host, source, threat, category FROM feed_hosts WHERE host IN (?, ?, ?, ?)'),
  feedUrl: db.prepare('SELECT source, threat, category FROM feed_urls WHERE url_key = ?'),
  feedUrlHost: db.prepare('SELECT source, threat, COUNT(*) AS n FROM feed_urls WHERE host IN (?, ?, ?) GROUP BY source, threat ORDER BY n DESC'),
  reports: db.prepare(`SELECT CASE WHEN r.category = 'malware' THEN 'malware' ELSE 'scam' END AS threat,
    COUNT(DISTINCT r.user_id) AS n FROM reports r JOIN users u ON u.id = r.user_id
    WHERE r.host = ? AND r.category != 'false_alarm' AND u.email_verified_at IS NOT NULL
      AND u.created_at <= ? GROUP BY threat`),
  anyReport: db.prepare('SELECT 1 FROM reports LIMIT 1'),
  sources: db.prepare("SELECT source, entries FROM feed_status WHERE ok = 1 AND substr(source, 1, 1) != '_'")
};

// The reporting route and a subsequent live scan must use the same evidence.
function eligibleReports(host) {
  const counts = { scam: 0, malware: 0 };
  for (const row of q.reports.all(host, now() - REPORTER_MIN_AGE_MS)) counts[row.threat] = row.n;
  return counts;
}

const SOURCE_NAMES = {
  sentinel: 'Sentinel threat database',
  community: 'Sentinel community reports',
  google_safe_browsing: 'Google Safe Browsing',
  ...Object.fromEntries(feeds.FEEDS.map((f) => [f.id, f.name]))
};

// The source list only changes when a feed refreshes, so read it at most once a minute.
let sourcesCache = { at: 0, names: [] };
function checkedSources() {
  if (Date.now() - sourcesCache.at < 60_000) return sourcesCache.names;
  const names = ['Sentinel threat database'];
  for (const row of q.sources.all()) names.push(SOURCE_NAMES[row.source] || row.source);
  if (safeBrowsing.enabled()) names.push('Google Safe Browsing');
  sourcesCache = { at: Date.now(), names: [...new Set(names)] };
  return sourcesCache.names;
}

// Reports are shared only on the hosted service. In the desktop app they stay on the computer, so there is no community
// to have asked; nor is there one while nobody has reported anything.
const hasCommunity = () => !config.deviceAccounts && Boolean(q.anyReport.get());

/**
 * @param {object} p parsed URL from url.analyze
 * @returns {Promise<{known: boolean, trusted: boolean, matches: object[], reports: number, sources: string[]}>}
 */
async function lookup(p, { useSafeBrowsing = true } = {}) {
  const matches = [];
  const add = (source, threat, category, strength = 'confirmed') => {
    matches.push({ source, sourceName: SOURCE_NAMES[source] || source, threat, category: category || threat, strength });
  };

  const bare = p.host.replace(/^www\./, '');
  const www = `www.${bare}`;
  const allowed = Boolean(q.allow.get(p.host, p.registrable, bare, www));
  for (const row of q.block.all(p.host, p.registrable, bare, www)) {
    if (allowed && row.source === 'community') continue;
    add(row.source === 'community' ? 'community' : 'sentinel', row.threat, row.category);
  }
  for (const row of q.feedHost.all(p.host, p.registrable, bare, www)) add(row.source, row.threat, row.category);

  const key = urlKey(p.url);
  if (key) for (const row of q.feedUrl.all(key)) add(row.source, row.threat, row.category);

  // A host that serves a listed malicious address is itself dangerous: the
  // site is either the attacker's or compromised, and either way a visitor
  // is at risk anywhere on it. The one exception is a verified platform where
  // users upload content (GitHub, Google Drive, storage buckets...): there,
  // only the exact malicious URLs count.
  const userContent = isUserContent(p.host);
  const verified = allowed && !userContent;
  //
  // That is an inference about this address, not a listing of it, and one bad
  // page on a large service nobody told us about (a single form on a CRM, a
  // single link on a shortener) must not turn the whole service red. So:
  //   the site's front page is listed  -> the site itself is listed: confirmed
  //   only other pages are listed      -> 'inferred'; the engine makes it
  //                                       evidence only when the address also
  //                                       looks wrong on its own checks
  //
  // On a well-known site (url.isWellKnown) other listed pages say nothing about this one: URLhaus lists files people
  // uploaded to cdn.discordapp.com, github.com and drive.google.com, and a GIF beside them is not "likely malware".
  // There only this exact address, or the site's front page, being listed counts.
  const wellKnown = isWellKnown(p, popularSites());
  if (!allowed && !userContent) {
    const frontKeys = [...new Set([p.host, bare, www])].map((h) => urlKey(`http://${h}/`)).filter(Boolean);
    const frontListings = new Set(frontKeys.flatMap(k => q.feedUrl.all(k).map(row => `${row.source}:${row.threat}`)));
    for (const row of q.feedUrlHost.all(p.host, bare, www)) {
      const front = frontListings.has(`${row.source}:${row.threat}`);
      if (wellKnown && !front) continue;
      const category = row.n >= 3 ? 'compromised_host' : row.threat === 'scam' ? 'hosts_phishing_page' : 'hosts_malware';
      add(row.source, row.threat, category, front ? 'confirmed' : 'inferred');
      matches[matches.length - 1].listed = row.n;
    }
  }

  const reportCounts = allowed ? { scam: 0, malware: 0 } : eligibleReports(p.registrable);
  const reports = reportCounts.scam + reportCounts.malware;
  for (const [threat, count] of Object.entries(reportCounts)) {
    if (count >= REPORTS_FOR_CONFIRMED) add('community', threat, 'community_confirmed');
    else if (count > 0) add('community', threat, 'community_reported', 'reported');
  }

  let unreached = null;
  const covers = feeds.covers();
  if (useSafeBrowsing) {
    const gsb = await safeBrowsing.lookup(p.url);
    if (gsb.error) unreached = 'Google Safe Browsing';
    else if (!gsb.skipped) covers.scam = covers.malware = true;
    if (gsb.hit) {
      const threat = /MALWARE|UNWANTED|HARMFUL/.test(gsb.threatType) ? 'malware' : 'scam';
      add('google_safe_browsing', threat, gsb.threatType.toLowerCase());
    }
  }

  const trusted = !matches.length && verified;
  const community = hasCommunity();
  // Exposed so scoring can skip the unknown-site discount for uploaded pages.
  return {
    known: matches.some((m) => m.strength === 'confirmed'),
    trusted,
    userContent,
    wellKnown,
    matches: dedupe(matches),
    reports,
    reportCounts,
    // What there was to look in: whether any reports are shared, and which threats the loaded lists cover.
    community,
    covers,
    sources: community ? [...checkedSources(), SOURCE_NAMES.community] : checkedSources(),
    feeds: feeds.readiness(),
    unreached
  };
}

function dedupe(matches) {
  const seen = new Set();
  return matches.filter((m) => {
    const k = `${m.source}:${m.threat}:${m.category}:${m.strength}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

module.exports = { lookup, eligibleReports, REPORTS_FOR_CONFIRMED };
