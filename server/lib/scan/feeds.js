'use strict';
/**
 * Public threat-feed ingestion. Every feed is free and keyless. A site found in
 * any of them is a confirmed threat: that is what "known" means in a verdict.
 *
 *   Phishing and scams   OpenPhish, PhishTank, Phishing.Database, the
 *                        malware-filter phishing list, CERT Polska's warning
 *                        list, DurableNapkin's scam blocklist, Spam404
 *   Crypto scams         MetaMask's phishing detector, ScamSniffer,
 *                        the Polkadot.js phishing list
 *   Malware              URLhaus (URLs and hosts, through malware-filter's
 *                        keyless copies), Feodo Tracker, Blackbook
 *   Harmful files        fingerprints from ESET, Cisco Talos and signature-base,
 *                        made into one file by scripts/build-known-files.js
 *
 * Each feed refreshes on its own interval. Imports run in small transactions
 * with yields in between, so a million-row feed never stalls requests. The
 * name-token index used by "compare to known scams" is maintained
 * incrementally - only domains that appear or disappear are re-tokenised -
 * with a full rebuild at most once a week.
 */
const { db, now } = require('../db');
const config = require('../../config');
const L = require('./lists');
const { analyze, urlKey, deskin, nameTokens } = require('./url');
const exposure = require('./exposure');

/**
 * kind      'urls' (exact malicious addresses), 'hosts' (whole domains / IPs)
 *           or 'files' (SHA-256 fingerprints, see importFiles)
 * format    how the download is read: plain lines (default), 'hostsfile'
 *           ("0.0.0.0 domain"), 'json' (an array, or the array under `pick`),
 *           'csv' (the column at `column`, header skipped), 'abp' (ad-blocker
 *           rules, "||host/path^")
 * parts     true: `url` names the list's files, one to a line, each next to it
 * hours     refresh interval
 */
const FEEDS = [
  // phishing and scams
  { id: 'openphish', name: 'OpenPhish', kind: 'urls', threat: 'scam', category: 'phishing', hours: 6,
    url: 'https://openphish.com/feed.txt' },
  { id: 'phishtank', name: 'PhishTank', kind: 'urls', threat: 'scam', category: 'phishing', hours: 6, format: 'csv', column: 1,
    url: 'https://data.phishtank.com/data/online-valid.csv' },
  { id: 'phishing_database', name: 'Phishing.Database', kind: 'hosts', threat: 'scam', category: 'phishing', hours: 24, parts: true,
    url: 'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE/phishing-domains-ACTIVE.manifest.txt' },
  { id: 'phishing_filter', name: 'Phishing Filter (malware-filter)', kind: 'hosts', threat: 'scam', category: 'phishing', hours: 12,
    url: 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt' },
  { id: 'certpl', name: 'CERT Polska warning list', kind: 'hosts', threat: 'scam', category: 'phishing', hours: 12,
    url: 'https://hole.cert.pl/domains/v2/domains.txt' },
  { id: 'scamblocklist', name: 'DurableNapkin scam blocklist', kind: 'hosts', threat: 'scam', category: 'scam', hours: 24, format: 'hostsfile',
    url: 'https://raw.githubusercontent.com/durablenapkin/scamblocklist/master/hosts.txt' },
  { id: 'spam404', name: 'Spam404', kind: 'hosts', threat: 'scam', category: 'scam', hours: 24,
    url: 'https://raw.githubusercontent.com/Spam404/lists/master/main-blacklist.txt' },
  // crypto scams
  { id: 'metamask', name: 'MetaMask phishing detector', kind: 'hosts', threat: 'scam', category: 'crypto_scam', hours: 24, format: 'json', pick: 'blacklist',
    url: 'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json' },
  { id: 'scamsniffer', name: 'ScamSniffer', kind: 'hosts', threat: 'scam', category: 'crypto_scam', hours: 24, format: 'json',
    url: 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/domains.json' },
  { id: 'polkadot_phishing', name: 'Polkadot.js phishing list', kind: 'hosts', threat: 'scam', category: 'crypto_scam', hours: 24, format: 'json', pick: 'deny',
    url: 'https://raw.githubusercontent.com/polkadot-js/phishing/master/all.json' },
  // malware
  // abuse.ch's own downloads now need a key (HTTP 410 at the old addresses, 2026-10); malware-filter republishes
  // the URLhaus list twice a day without one, written as ad-blocker rules ("||host/path^$all").
  { id: 'urlhaus', name: 'URLhaus (abuse.ch, via malware-filter)', kind: 'urls', threat: 'malware', category: 'malware_distribution', hours: 12, format: 'abp',
    url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-online.txt' },
  { id: 'urlhaus_hosts', name: 'URLhaus host list (malware-filter)', kind: 'hosts', threat: 'malware', category: 'malware_distribution', hours: 12,
    url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains-online.txt' },
  { id: 'feodotracker', name: 'Feodo Tracker (abuse.ch)', kind: 'hosts', threat: 'malware', category: 'botnet_c2', hours: 12,
    url: 'https://feodotracker.abuse.ch/downloads/ipblocklist.txt' },
  { id: 'blackbook', name: 'Blackbook malicious domains', kind: 'hosts', threat: 'malware', category: 'malware', hours: 24,
    url: 'https://raw.githubusercontent.com/stamparm/blackbook/master/blackbook.txt' },
  { id: 'known_files', name: 'Known harmful files (ESET, Cisco Talos, signature-base)', kind: 'files', threat: 'malware', category: 'malware', hours: 24,
    url: 'https://raw.githubusercontent.com/zzilinct/Sentinel/threat-list/known-files.txt' }
];

/** One CSV record's fields (RFC 4180 quoting), enough for the feeds above. */
function csvFields(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

/** The entries (addresses or hosts) a downloaded feed contains, whatever its format. */
function extract(feed, text) {
  if (feed.format === 'json') {
    let data = JSON.parse(text);
    if (feed.pick) data = data[feed.pick];
    return Array.isArray(data) ? data.filter((v) => typeof v === 'string') : [];
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l[0] !== '#' && l[0] !== '!' && l[0] !== '/');
  if (feed.format === 'csv') return lines.slice(1).map((l) => csvFields(l)[feed.column]).filter(Boolean);
  // Ad-blocker rules: "||host/path^$all" is the address host/path; a bare line is a whole host.
  if (feed.format === 'abp') return lines.map((l) => l.replace(/^\|\|/, '').replace(/\^.*$/, '')).filter(Boolean).map((l) => `http://${l}`);
  if (feed.format === 'hostsfile') {
    return lines.map((l) => l.split(/\s+/)).filter((parts) => parts.length >= 2 && /^(0\.0\.0\.0|127\.0\.0\.1|::1?)$/.test(parts[0])).map((parts) => parts[1]);
  }
  return lines.map((l) => l.split(/\s+/)[0]);
}

// Rows per transaction. Each commit writes every page it touched to the log again, and a list's name index is touched
// at random: at 4,000 rows a fresh install wrote about 11 times the size of its database (3 GB for 274 MB). On the
// refresh thread, with its own connection and its own page cache, nothing else waits on its transactions, so they are
// large; on the server's own thread (tests, an in-memory cache) they stay small, with a yield after each.
const CHUNK = require('worker_threads').isMainThread ? 4000 : 200000;
const FULL_REBUILD_MS = 7 * 24 * 60 * 60 * 1000;

// Every domain a feed must never mark: verified sites plus all official brand domains.
const NEVER_LIST = new Set([...L.DEFAULT_ALLOWLIST, ...L.PROTECTED_BRANDS.flatMap((b) => b.domains)]);

const q = {
  hostNew: db.prepare('INSERT OR IGNORE INTO feed_hosts (host, source, threat, category, skeleton, added_at) VALUES (?, ?, ?, ?, ?, ?)'),
  hostTouch: db.prepare('UPDATE feed_hosts SET added_at = ?, threat = ? WHERE host = ? AND source = ?'),
  url: db.prepare(`INSERT INTO feed_urls (url_key, host, source, threat, category, added_at) VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(url_key, source) DO UPDATE SET added_at = excluded.added_at`),
  staleHosts: db.prepare("SELECT host FROM feed_hosts WHERE source = ? AND added_at < ? AND threat = 'scam'"),
  pruneHosts: db.prepare('DELETE FROM feed_hosts WHERE source = ? AND added_at < ?'),
  pruneUrls: db.prepare('DELETE FROM feed_urls WHERE source = ? AND added_at < ?'),
  urlKnown: db.prepare('SELECT 1 FROM feed_urls WHERE url_key = ? AND source = ?'),
  stillKnown: db.prepare("SELECT 1 FROM feed_hosts WHERE host = ? AND threat = 'scam' UNION SELECT 1 FROM blocklist WHERE host = ? AND threat = 'scam' LIMIT 1"),
  tokenIns: db.prepare('INSERT OR IGNORE INTO scam_tokens (token, host) VALUES (?, ?)'),
  tokenDel: db.prepare('DELETE FROM scam_tokens WHERE host = ?'),
  status: db.prepare(`INSERT INTO feed_status (source, fetched_at, entries, ok, error) VALUES (?, ?, ?, ?, ?)
                      ON CONFLICT(source) DO UPDATE SET fetched_at = excluded.fetched_at, entries = excluded.entries, ok = excluded.ok, error = excluded.error`),
  allStatus: db.prepare('SELECT * FROM feed_status ORDER BY source'),
  oneStatus: db.prepare('SELECT * FROM feed_status WHERE source = ?'),
  sourceHosts: db.prepare('SELECT host FROM feed_hosts WHERE source = ?'),
  deleteHost: db.prepare('DELETE FROM feed_hosts WHERE host = ? AND source = ?'),
  meta: db.prepare("SELECT fetched_at FROM feed_status WHERE source = '_token_rebuild'")
};

const tick = () => new Promise((r) => setImmediate(r));
const isNever = (p) => NEVER_LIST.has(p.registrable) || NEVER_LIST.has(p.host);
let revision = 0;

/**
 * A list of hosts, imported as a difference: the hosts it already had are recognised by name alone (no parsing, no
 * database write), new ones are added and vanished ones removed. Rewriting every row each day (392,000 for the
 * largest list, to change a few thousand) was most of Sentinel's background work.
 */
async function importHosts(feed, rows) {
  const stamp = now();
  const existing = new Set();
  for (const r of q.sourceHosts.iterate(feed.id)) existing.add(r.host);
  const seen = new Set();
  const added = new Set();
  // Hosts this list names for the first time, for exposure alerts; collected only when someone has visits to check.
  const listed = exposure.watching() ? [] : null;
  // Never listed, even if an older version stored it: any of the name's parent domains on the never-list.
  const never = (host) => { const parts = host.split('.'); for (let i = 0; i < parts.length - 1; i++) if (NEVER_LIST.has(parts.slice(i).join('.'))) return true; return false; };
  for (let i = 0; i < rows.length; i += CHUNK) {
    db.exec('BEGIN');
    try {
      for (const line of rows.slice(i, i + CHUNK)) {
        const quick = line.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
        if (existing.has(quick) && !never(quick)) { seen.add(quick); continue; }
        const p = analyze(`http://${line}`);
        if (!p || isNever(p)) continue;
        const host = p.host.replace(/^www\./, '');
        seen.add(host);
        if (existing.has(host)) continue;
        if (!q.hostNew.run(host, feed.id, feed.threat, feed.category, deskin(p.sld), stamp).changes) continue;
        if (feed.threat === 'scam') added.add(p.registrable);
        if (listed) listed.push({ host, registrable: p.registrable, threat: feed.threat, category: feed.category });
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    await tick();
  }
  const gone = [...existing].filter((h) => !seen.has(h));
  const removed = new Set();
  for (let i = 0; i < gone.length; i += CHUNK) {
    db.exec('BEGIN');
    try {
      for (const host of gone.slice(i, i + CHUNK)) {
        q.deleteHost.run(host, feed.id);
        if (feed.threat === 'scam') removed.add((analyze(`http://${host}`) || { registrable: host }).registrable);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    await tick();
  }
  q.status.run(feed.id, stamp, seen.size, 1, null);
  revision++;
  const exposed = noteExposures(listed);
  return { count: seen.size, added, removed, exposed };
}

/** Import already-downloaded feed lines. Returns counts and the scam hosts that changed. */
async function importLines(feed, lines) {
  const stamp = now();
  let count = 0;
  const added = new Set();
  const listed = exposure.watching() ? [] : null;
  // The hosts of addresses this list names for the first time, other than a site's front page (exposure.js match).
  const pages = new Map();
  // In the order of the tables' keys: each write lands beside the last, not on a random page of a large index.
  // Unsorted, 300,000 made-up names took 29 s of processor time to import; sorted, 4.4 s.
  const rows = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).sort();
  if (feed.kind === 'hosts') return importHosts(feed, rows);

  const putHost = (p, threat) => {
    const host = p.host.replace(/^www\./, '');
    if (q.hostNew.run(host, feed.id, threat, feed.category, deskin(p.sld), stamp).changes) {
      if (threat === 'scam') added.add(p.registrable);
      if (listed) listed.push({ host, registrable: p.registrable, threat, category: feed.category });
    } else {
      q.hostTouch.run(stamp, threat, host, feed.id);
    }
  };

  for (let i = 0; i < rows.length; i += CHUNK) {
    db.exec('BEGIN');
    try {
      for (const line of rows.slice(i, i + CHUNK)) {
        const p = analyze(feed.kind === 'hosts' ? `http://${line}` : line);
        if (!p) continue;

        if (feed.kind === 'hosts') {
          if (isNever(p)) continue;
          putHost(p, feed.threat);
          count++;
          continue;
        }

        const threat = feed.threat === 'malware' && L.EXECUTABLE_EXT.has(p.ext) ? 'virus' : feed.threat;
        const key = urlKey(p.url);
        const fresh = listed && !isNever(p) && !q.urlKnown.get(key, feed.id);
        q.url.run(key, p.host, feed.id, threat, feed.category, stamp);
        count++;
        // A phishing URL at the root of a non-verified host means the whole host is the scam.
        if ((p.path === '/' || p.path === '') && !p.query && !isNever(p)) putHost(p, threat);
        else if (fresh) {
          const host = p.host.replace(/^www\./, '');
          if (!pages.has(host)) pages.set(host, { host, registrable: p.registrable, threat, category: feed.category, page: true });
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    await tick();
  }

  const removed = new Set(q.staleHosts.all(feed.id, stamp).map((r) => (analyze(`http://${r.host}`) || { registrable: r.host }).registrable));
  q.pruneHosts.run(feed.id, stamp);
  q.pruneUrls.run(feed.id, stamp);
  q.status.run(feed.id, stamp, count, 1, null);
  revision++;
  const exposed = noteExposures(listed && [...listed, ...pages.values()]);
  return { count, added, removed, exposed };
}

const files = {
  put: db.prepare("INSERT OR IGNORE INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, 'malware', ?, 'known_files', ?)"),
  clear: db.prepare("DELETE FROM file_hashes WHERE source = 'known_files'"),
  count: db.prepare("SELECT COUNT(*) AS n FROM file_hashes WHERE source = 'known_files'"),
  any: db.prepare("SELECT 1 FROM file_hashes WHERE source = 'known_files' LIMIT 1")
};
const FILES_MIN = 500;
const FILES_MAX = 100000;

/**
 * The list of known harmful files. A listed file can be moved away or stopped, so the download replaces the list only
 * when it is whole (as many entries as it says it has) and of a likely size: not nearly empty, and not half or twice
 * what this computer has. Otherwise it is refused and the list from before stays. Rows an operator added stay.
 */
function importFiles(text) {
  const said = Number((/^# entries (\d+)$/m.exec(text) || [])[1]);
  const rows = text.split(/\r?\n/).filter((l) => l && l[0] !== '#');
  if (!said || rows.length !== said || !text.endsWith('\n')) throw new Error(`incomplete: ${rows.length} of ${said || 'an unknown number of'} entries`);
  const parsed = rows.map((l) => /^([a-f0-9]{64}) (\S*) (\S.*)$/.exec(l));
  if (!parsed.every(Boolean)) throw new Error('an entry cannot be read');
  if (said < FILES_MIN || said > FILES_MAX) throw new Error(`unlikely size: ${said} entries`);
  const had = files.count.get().n;
  if (had >= FILES_MIN && (said > had * 2 || said < had / 2)) throw new Error(`changed too much at once: ${had} to ${said} entries`);
  const stamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    files.clear.run();
    for (const [, sha256, , name] of parsed) files.put.run(sha256, name.slice(0, 200), stamp);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return { count: said, added: new Set(), removed: new Set() };
}

/** Is there a list to compare a file with? Without one, "not listed" says nothing. */
const hasFiles = () => Boolean(files.any.get());

/** Newly listed hosts against the sites people visited (exposure.js). A failure here never fails the import. */
function noteExposures(listed) {
  if (!listed || !listed.length) return 0;
  try { return exposure.match(listed); } catch (err) { console.error(`[feeds] exposure check failed: ${err.message}`); return 0; }
}

/** Apply added/removed scam domains to the token index. */
async function updateTokens(added, removed) {
  if (!added.size && !removed.size) return false;
  const addList = [...added];
  for (let i = 0; i < addList.length; i += CHUNK) {
    db.exec('BEGIN');
    try {
      for (const host of addList.slice(i, i + CHUNK)) for (const token of nameTokens(host)) q.tokenIns.run(token, host);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    await tick();
  }
  const removeList = [...removed].filter((h) => !added.has(h));
  db.exec('BEGIN');
  try {
    for (const host of removeList) if (!q.stillKnown.get(host, host)) q.tokenDel.run(host);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  recomputeDf();
  return true;
}

function recomputeDf() {
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM token_df');
    db.exec('INSERT INTO token_df (token, df) SELECT token, COUNT(*) FROM scam_tokens GROUP BY token');
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
}

const download = (url) => fetch(url, { signal: AbortSignal.timeout(120000), headers: { 'User-Agent': 'SentinelScan/1.0 (+threat-feed-sync)' } });

/** A list published in parts (`parts`). One part missing fails the whole: what it holds would be taken for delisted and removed. */
async function readParts(feed, manifest) {
  const names = [...new Set(manifest.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))];
  if (!names.length || names.length > 50 || !names.every((n) => /^[\w-][\w.-]*\.txt$/.test(n))) throw new Error('the list of its parts cannot be read');
  const texts = [];
  for (const name of names) {
    const res = await download(new URL(name, feed.url));
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${name}`);
    texts.push(await res.text());
  }
  return texts.join('\n');
}

async function refreshFeed(feed) {
  try {
    const res = await download(feed.url);
    // 404 or 410: the list is gone, not down. Said once, and not asked for again until its own interval has passed
    // (see isStale), instead of every hour.
    if (res.status === 404 || res.status === 410) {
      const error = `gone (HTTP ${res.status}): ${feed.url}`;
      console.warn(`[feeds] ${feed.id}: the list is no longer published at ${feed.url} (HTTP ${res.status}); its entries are kept until it is replaced or removed`);
      const before = q.oneStatus.get(feed.id);
      q.status.run(feed.id, now(), before ? before.entries : 0, 0, error);
      return { source: feed.id, ok: false, error };
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let text = await res.text();
    if (feed.parts) text = await readParts(feed, text);
    // A list that has not changed since the last import is not imported again: importing rewrites every one of its
    // rows (hundreds of thousands, for the largest), which is minutes of work in the background for nothing.
    const digest = require('crypto').createHash('sha1').update(text).digest('hex');
    const before = q.oneStatus.get(feed.id);
    const last = q.oneStatus.get(`_digest:${feed.id}`);
    if (before && before.ok && last && last.error === digest && (feed.kind !== 'files' || hasFiles())) {
      q.status.run(feed.id, now(), before.entries, 1, null);
      return { source: feed.id, ok: true, entries: before.entries, unchanged: true, added: new Set(), removed: new Set() };
    }
    const result = feed.kind === 'files' ? importFiles(text) : await importLines(feed, extract(feed, text));
    q.status.run(`_digest:${feed.id}`, now(), result.count, 1, digest);
    return { source: feed.id, ok: true, entries: result.count, added: result.added, removed: result.removed };
  } catch (err) {
    const kept = q.oneStatus.get(feed.id);   // what it had stays in use, and is still counted (readiness)
    q.status.run(feed.id, now(), kept ? kept.entries : 0, 0, String(err.message).slice(0, 200));
    return { source: feed.id, ok: false, error: err.message };
  }
}

/** Full rebuild of the distinctive-token index from every known scam domain. */
async function rebuildTokens() {
  // One row at a time, and each name kept once however many tokens point to it: a million joined strings to sort were
  // the most memory a refresh ever took.
  const names = new Set();
  for (const sql of ["SELECT host FROM blocklist WHERE threat = 'scam'", "SELECT host FROM feed_hosts WHERE threat = 'scam'"]) {
    for (const r of db.prepare(sql).iterate()) { const p = analyze(`http://${r.host}`); if (p && p.registrable) names.add(p.registrable); }
  }
  // In the order of the index's key (token, then host), like the lists themselves (importLines): written by name, each
  // insert landed on a random page of an index of about a million rows.
  const byToken = new Map();
  for (const host of [...names].sort()) for (const token of nameTokens(host)) { const at = byToken.get(token); if (at) at.push(host); else byToken.set(token, [host]); }
  const count = names.size;
  names.clear();
  const tokens = [...byToken.keys()].sort();
  // The index by host is made again afterwards in one sorted pass, instead of a random write per row.
  db.exec('DROP INDEX IF EXISTS feeds.idx_scam_tokens_host');
  db.exec('DELETE FROM scam_tokens');
  for (let i = 0; i < tokens.length;) {
    db.exec('BEGIN');
    try {
      for (let rows = 0; i < tokens.length && rows < CHUNK; i++) { const hosts = byToken.get(tokens[i]); for (const host of hosts) q.tokenIns.run(tokens[i], host); rows += hosts.length; }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    await tick();
  }
  db.exec('CREATE INDEX IF NOT EXISTS feeds.idx_scam_tokens_host ON scam_tokens(host)');
  recomputeDf();
  q.status.run('_token_rebuild', now(), count, 1, null);
  return count;
}

/** A feed is due when it has never loaded, last failed, or its own interval has passed. */
function isStale(feed) {
  const row = db.prepare('SELECT fetched_at, ok, error FROM feed_status WHERE source = ?').get(feed.id);
  const hours = feed.hours || config.feedRefreshHours || 6;
  const gone = row && /^gone /.test(row.error || '');
  return !row || (!row.ok && !gone) || now() - row.fetched_at > hours * 3600 * 1000;
}

let running = null;
/** Refresh every feed that is due (or all of them with `force`). */
// While a refresh is writing, this file exists. Found at start, it means the last refresh was cut off part way
// (the computer was switched off, the app was killed), and only then is the whole cache worth re-checking.
const REFRESH_MARKER = config.dbPath === ':memory:' ? null : `${config.dbPath.replace(/\.db$/i, '')}-feeds.refreshing`;
const mark = (on) => { if (!REFRESH_MARKER) return; try { if (on) require('fs').writeFileSync(REFRESH_MARKER, String(process.pid), { flush: true }); else require('fs').unlinkSync(REFRESH_MARKER); } catch { /* best effort */ } };

/** The refresh thread writes without waiting for the disk (feed-worker.js): one save at the end. True when it is all on the disk. */
function settle() {
  if (require('worker_threads').isMainThread) return true;
  try {
    db.exec('PRAGMA feeds.synchronous = NORMAL');
    return db.prepare('PRAGMA feeds.wal_checkpoint(TRUNCATE)').get().busy === 0;
  } catch { return false; }
}

// Lists no longer read (ThreatFox: abuse.ch now requires a key). What they stored is dropped, so nothing they once
// named stays marked forever, and their status rows leave the threat-list page.
const RETIRED = ['threatfox'];
function dropRetired() {
  for (const id of RETIRED) {
    db.prepare('DELETE FROM feed_hosts WHERE source = ?').run(id);
    db.prepare('DELETE FROM feed_urls WHERE source = ?').run(id);
    db.prepare('DELETE FROM feed_status WHERE source = ? OR source = ?').run(id, `_digest:${id}`);
  }
}

async function refreshAll({ log = false, force = false } = {}) {
  if (running) return running;
  dropRetired();
  running = (async () => {
    if (force || FEEDS.some(isStale)) mark(true);
    const results = [];
    const added = new Set();
    const removed = new Set();
    const began = now();
    let done = 0;
    // The largest list last: the smaller ones (malware among them) are ready minutes sooner on a fresh install.
    const order = [...FEEDS].sort((x, y) => (x.id === 'phishing_database') - (y.id === 'phishing_database'));
    for (const feed of order) {
      if (!force && !isStale(feed)) continue;
      const r = await refreshFeed(feed);
      results.push({ source: r.source, ok: r.ok, entries: r.entries, error: r.error, unchanged: Boolean(r.unchanged) });
      if (r.ok) { r.added.forEach((h) => added.add(h)); r.removed.forEach((h) => removed.add(h)); }
      done++;
      // How long a fresh install waits for its lists is part of what protection it gives: said as it happens.
      if (log) console.log(`  feed      ${feed.id}: ${r.ok ? `${r.entries.toLocaleString()} entries${r.unchanged ? ' (unchanged, not imported again)' : ''}` : `failed (${r.error})`} (${done}/${FEEDS.length}, ${Math.round((now() - began) / 1000)} s)`);
    }
    const last = q.meta.get();
    if (!last || now() - last.fetched_at > FULL_REBUILD_MS) await rebuildTokens();
    else await updateTokens(added, removed);
    // The end of the refresh, with the name index after the lists: until this line the server's processor time is
    // this import (its own thread, below normal priority), which a profile of the server's main thread cannot see.
    if (log) console.log(`  feeds     refreshed, name index ready (${Math.round((now() - began) / 1000)} s)`);
    return results;
  })();
  try {
    return await running;
  } finally {
    running = null;
    // Not saved in full (a reader was in the way): the marker stays, and the next start checks the lists.
    if (settle()) mark(false);
  }
}

let worker = null;
/**
 * Refresh on a thread of its own (see feed-worker.js), so the server keeps answering while a million rows are
 * rewritten. An in-memory database cannot be shared with another thread, so tests refresh in place.
 */
function refreshInBackground(options = {}) {
  if (config.dbPath === ':memory:') return refreshAll(options);
  if (worker) return worker;
  const { Worker } = require('worker_threads');
  // The worker lowers its own priority (feed-worker.js); outside Linux that is the whole process's, put back after.
  const os = require('os');
  let was = null;
  try { was = os.getPriority(); } catch { /* not readable: left as the worker sets it */ }
  worker = new Promise((resolve) => {
    let w;
    // The limit is on short-lived data only: cleared away sooner, about 100 MB less at its peak and no slower.
    try { w = new Worker(require('path').join(__dirname, 'feed-worker.js'), { workerData: options, resourceLimits: { maxYoungGenerationSizeMb: 16 } }); } catch (err) { resolve({ ok: false, error: String(err.message || err) }); return; }
    w.unref();
    w.once('message', (msg) => { resolve(msg); w.terminate().catch(() => {}); });
    w.once('error', (err) => resolve({ ok: false, error: String(err && err.message || err) }));
    w.once('exit', () => resolve({ ok: false, error: 'stopped' }));
  }).then((msg) => {
    // A refresh that loaded nothing new (every feed failed, or none was due) leaves cached results valid.
    const unchanged = msg && msg.ok && (msg.results || []).every((r) => !r.ok || r.unchanged);
    if (!unchanged) revision++;
    return msg;
  }).finally(() => {
    worker = null;
    if (was !== null && process.platform !== 'linux') { try { os.setPriority(was); } catch { /* best effort */ } }
  });
  return worker;
}

function start() {
  if (!config.feedRefreshHours) return;
  // Not in the first seconds: the app is starting, and the person is waiting for it.
  // A fresh install has no lists at all: every minute without them is a minute of weaker answers, so it starts soon.
  if (FEEDS.some(isStale)) setTimeout(() => refreshInBackground({ log: true }).catch(() => {}), readiness().ready ? 20000 : 3000).unref();
  // Check hourly; each feed decides for itself whether it is due, and no thread starts when none is.
  setInterval(() => { if (FEEDS.some(isStale)) refreshInBackground().catch(() => {}); }, 3600 * 1000).unref();
}

/**
 * How many feeds Sentinel can lean on, for saying a scan was only partly checked. A failed refresh keeps the entries
 * it had, so that list still counts; a list that is gone for good and left nothing is not waited for.
 */
function readiness() {
  const rows = q.allStatus.all().filter((r) => !r.source.startsWith('_'));
  const ok = new Set(rows.filter((r) => r.ok || r.entries > 0).map((r) => r.source));
  const gone = new Set(rows.filter((r) => /^gone /.test(r.error || '')).map((r) => r.source));
  // The list of files says nothing about a site.
  const wanted = FEEDS.filter((f) => f.kind !== 'files' && (ok.has(f.id) || !gone.has(f.id)));
  return { ready: wanted.filter((f) => ok.has(f.id)).length, total: wanted.length };
}

/**
 * Which kinds of threat the loaded lists can speak to. "No scam record" means something only when a scam list was
 * there to look in. Malware addresses that end in a program are filed as viruses (importLines).
 */
function covers() {
  const loaded = new Set(q.allStatus.all().filter((r) => r.entries > 0).map((r) => r.source));
  const any = (test) => FEEDS.some((f) => loaded.has(f.id) && test(f));
  return { scam: any((f) => f.threat === 'scam'), malware: any((f) => f.threat === 'malware'), virus: any((f) => f.threat === 'malware' && f.kind === 'urls') };
}

module.exports = {
  revision: () => revision,
  FEEDS, extract, importLines, refreshAll, rebuildTokens, start, readiness, covers, importFiles, hasFiles, _test: { refreshFeed, isStale, dropRetired, refreshInBackground },
  status: () => q.allStatus.all().filter((r) => !r.source.startsWith('_'))
};
