'use strict';
/**
 * The numbers the website quotes, counted from the code that does the work, so none is typed on a page. Pages ask for
 * one with `<!-- @include figure-checks -->` (server/lib/http.js and scripts/build-static.js).
 */

// The app asks a site's registry and its DNS (R01 to R07) and never opens the page, so the checks that read a page,
// its certificate or its redirects cannot answer there. They are not counted.
const READS_PAGE = (check) => Boolean(check.research) && !/^R0[1-7]$/.test(check.id);

const answering = () => require('./scan/checklist').ALL_CHECKS.filter((c) => !READS_PAGE(c));

/** Kinds of threat a link or a file can really be named as: some check that can answer, or some list, leads there. */
function kinds() {
  const { KINDS, RULES, FILE_KINDS } = require('./scan/kinds');
  const checks = new Set(answering().map((c) => c.id));
  const listed = new Set(require('./scan/feeds').FEEDS.map((f) => f.category));
  const named = new Set(Object.values(FILE_KINDS).flat().map(([, kind]) => kind));
  for (const rule of Object.values(RULES).flat()) {
    if ((rule.checks || []).some((id) => checks.has(id)) || (rule.categories || []).some((c) => listed.has(c))) named.add(rule.kind);
  }
  return Object.keys(KINDS).filter((k) => named.has(k));
}

const counts = () => ({ checks: answering().length, kinds: kinds().length, lists: require('./scan/feeds').FEEDS.filter((f) => f.kind !== 'files').length });   // the list of files is not one a link is looked up in

/** Different sites and addresses on the public lists this computer has loaded, or null when they are not loaded. */
function measured() {
  const { db } = require('./db');
  const { n } = db.prepare('SELECT (SELECT COUNT(DISTINCT host) FROM feed_hosts) + (SELECT COUNT(DISTINCT url_key) FROM feed_urls) AS n').get();
  return n > 100000 ? { threats: n, on: new Date() } : null;
}

const number = (n) => `<span data-count="${n}">${n.toLocaleString('en-US')}</span>`;

/** The first tile on the home page: how much was counted and when, or, with nothing counted, how many lists there are. */
function threatTile(found) {
  const [n, words] = found
    ? [found.threats, `dangerous sites and addresses on the public lists Sentinel checks, counted ${found.on.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`]
    : [counts().lists, 'public lists of dangerous sites, looked up for every link'];
  return `<div class="stat"><div class="stat__n tabular">${number(n)}</div><div class="stat__l">${words}</div></div>`;
}

/** `found` is what measured() counted: only the static build passes it, so a running server never counts for a page. */
function include(name, found) {
  if (name === 'figure-threats') return threatTile(found);
  const which = /^figure-(checks|kinds|lists)$/.exec(name);
  return which ? number(counts()[which[1]]) : undefined;
}

module.exports = { counts, kinds, measured, include, READS_PAGE };
