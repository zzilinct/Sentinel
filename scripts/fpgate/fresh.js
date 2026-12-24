'use strict';
/**
 * How often does Sentinel mark ordinary sites, on names no rule was written from? Scores the second frozen sample
 * (fresh.txt.gz, drawn by sample.js --second) twice: with the rules only, and with the public threat lists loaded, both
 * through the app's own fast live scan. Reports a branch beside main. A measurement, not a gate: it fails only when it
 * could not measure.
 *
 *   node scripts/fpgate/fresh.js --score --root <checkout> --lists <dir> --out main.json
 *        score the sample with the rules in <checkout>. The lists are downloaded into <dir> once; a second checkout
 *        given the same <dir> reads the very same files, so only the rules differ between the two.
 *   node scripts/fpgate/fresh.js --main main.json --branch branch.json --changes changes.json
 *        print the totals of both and what changed, and write the changed names to changes.json
 *
 * Only totals and rule names are printed. The site names are in the saved files alone, marked: a rule written after
 * reading them would make this sample worthless, as happened to the first one.
 *
 * No site is opened, resolved or looked up. Runs on GitHub's machines (.github/workflows/fp-sample.yml).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadSecond, SECOND_FILE } = require('./sample');

const WARNING = 'DO NOT TUNE ON THIS. Do not read these names to write rules or brand data. Popular does not mean honest: some are scams.';
const RANK = { yellow: 1, orange: 2, red: 3 };
const LEVEL = { yellow: 'Suspicious', orange: 'Likely', red: 'Confirmed' };
const GROUPS = { random: 'RANDOM BY RANK BAND', brand: 'NAMES CONTAINING A BRAND' };
const ARMS = { rules: 'rules only', lists: 'public lists loaded' };
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };

/** fetch() that keeps each answer, a failure included, in `dir` and gives the same one the next time it is asked. */
function replaying(dir, real, waitMs = 5000) {
  fs.mkdirSync(dir, { recursive: true });
  return async (url, options) => {
    const file = path.join(dir, crypto.createHash('sha1').update(String(url)).digest('hex'));
    if (!fs.existsSync(`${file}.status`)) {
      let status = 599;   // no answer at all
      let body = Buffer.alloc(0);
      for (let i = 0; i < 3; i++) {
        if (i) await new Promise((r) => setTimeout(r, waitMs));
        try {
          const res = await real(url, options && { ...options, signal: AbortSignal.timeout(120000) });
          body = Buffer.from(await res.arrayBuffer());
          status = res.status;
          if (res.ok || status === 404 || status === 410) break;
        } catch { status = 599; }
      }
      fs.writeFileSync(file, body);
      fs.writeFileSync(`${file}.status`, String(status));
    }
    return new Response(fs.readFileSync(file), { status: Number(fs.readFileSync(`${file}.status`, 'utf8')) });
  };
}

/** What a verdict says, for the files: its level, the checks that raised it (most points first) and the lists that know it. */
function flagOf(v) {
  if (!v.overall.badge) return null;
  const rules = v.checklist.items.filter((c) => c.status === 'fail' || c.status === 'warn').sort((a, b) => b.points - a.points);
  return { badge: v.overall.badge, level: LEVEL[v.overall.badge], label: v.overall.label,
    rules: rules.map((c) => `${c.id} ${c.points} ${c.detail || c.title}`),
    lists: [...new Set(v.knowledge.matches.map((m) => `${m.source} (${m.strength})`))] };
}

async function score() {
  const root = path.resolve(arg('--root') || path.join(__dirname, '..', '..'));
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-fresh-')), 'sentinel.db');
  Object.assign(process.env, { DB_PATH: dbFile, FEED_REFRESH_HOURS: '0', RESEARCH_ENABLED: '0', RESEARCH_LITE: '1', NODE_ENV: 'development' });
  globalThis.fetch = replaying(path.resolve(arg('--lists')), globalThis.fetch);
  const from = (...p) => require(path.join(root, 'server', ...p));
  from('seed').run({ quiet: true });
  const { db } = from('lib', 'db');
  const feeds = from('lib', 'scan', 'feeds');
  const engine = from('lib', 'scan', 'engine');
  const sample = loadSecond();

  const run = async () => {
    const flags = {};
    for (const { domain } of sample) {
      let v = null;
      try { v = await engine.scanUrl(`https://${domain}/`, { threats: ['scam', 'virus', 'malware'], mode: 'live', detail: 'compact', research: false }); } catch { /* counted below */ }
      // The name stays out of the message: this log is read by the people who write the rules.
      if (!v || !v.ok) throw new Error('a name in the sample could not be scanned');
      const flag = flagOf(v);
      if (flag) flags[domain] = flag;
    }
    return flags;
  };

  const listed = () => db.prepare('SELECT (SELECT COUNT(*) FROM feed_hosts) + (SELECT COUNT(*) FROM feed_urls) AS n').get().n;
  if (listed()) throw new Error('the rules-only pass needs empty lists');
  const rules = await run();
  await feeds.refreshAll({ force: true });
  const status = feeds.status().map((r) => ({ source: r.source, ok: Boolean(r.ok), entries: r.entries, error: r.error }));
  if (listed() < 100000) throw new Error(`the public lists did not load: ${listed()} entries`);
  const lists = await run();
  fs.writeFileSync(arg('--out'), JSON.stringify({ WARNING, sample: sampleId(), status, entries: listed(), rules, lists }, null, 1));
  console.log(`${sample.length} names scored twice.`);
}

const sampleId = () => crypto.createHash('sha256').update(fs.readFileSync(SECOND_FILE)).digest('hex').slice(0, 12);

/** 95% Wilson interval, in percent. */
function interval(k, n) {
  const z = 1.96;
  const mid = (k + z * z / 2) / (n + z * z);
  const half = (z * Math.sqrt(k * (n - k) / n + z * z / 4)) / (n + z * z);
  return [mid - half, mid + half].map((x) => Math.max(0, x * 100).toFixed(2));
}
const share = (k, n) => `${k} of ${n} = ${(100 * k / n).toFixed(2)}% (95% range ${interval(k, n).join(' to ')}%)`;
const count = (items) => { const c = {}; for (const i of items) c[i] = (c[i] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
const say = (pairs) => pairs.map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
const id = (rule) => rule.split(' ')[0];

/** Totals for one group of names under one set of verdicts. No names. */
function totals(names, flags) {
  const hit = names.filter((s) => flags[s.domain]).map((s) => ({ ...s, ...flags[s.domain] }));
  const lines = [`flagged ${share(hit.length, names.length)}`, `  level: ${say(count(hit.map((f) => f.level)))}`];
  const bands = [...new Set(names.map((s) => s.band))];
  if (bands.length > 1) for (const b of bands) lines.push(`  ranks ${b}: ${share(hit.filter((f) => f.band === b).length, names.filter((s) => s.band === b).length)}`);
  lines.push(`  rule, on: ${say(count(hit.flatMap((f) => [...new Set(f.rules.map(id))])))}`);
  lines.push(`  rule, strongest: ${say(count(hit.map((f) => (f.rules.length ? id(f.rules[0]) : 'no rule'))))}`);
  lines.push(`  list: ${say(count(hit.flatMap((f) => f.lists)))}`);
  return lines;
}

/** Names whose level differs between two sets of verdicts, by what happened to them. */
function changes(names, before, after) {
  const out = { 'newly flagged': [], cleared: [], raised: [], lowered: [] };
  for (const { domain } of names) {
    const a = before[domain];
    const b = after[domain];
    const from = a ? RANK[a.badge] : 0;
    const to = b ? RANK[b.badge] : 0;
    if (from === to) continue;
    out[!from ? 'newly flagged' : !to ? 'cleared' : to > from ? 'raised' : 'lowered'].push({ domain, before: a || null, after: b || null });
  }
  return out;
}
const sayChanges = (c) => Object.entries(c).map(([what, list]) => `${what} ${list.length}${list.length ? ` (strongest rule: ${say(count(list.map((x) => { const f = what === 'cleared' ? x.before : x.after || x.before; return f.rules.length ? id(f.rules[0]) : 'no rule'; })))})` : ''}`);

function report(sample, main, branch) {
  const lines = ['Popular does not mean honest. These names come from a popularity ranking that holds real scam and spam sites, so a flag',
    'is not always a false alarm. Site names are not printed: they are in the artifact, marked not to be tuned on.', '',
    `Sample ${main.sample}: ${sample.length} names. Not in it: the 1,000 most popular sites (the first sample took them all).`,
    `Lists: ${main.entries} entries loaded; ${main.status.map((s) => `${s.source} ${s.ok ? s.entries : `FAILED (${s.error})`}`).join(', ')}`, ''];
  const detail = {};
  for (const [group, title] of Object.entries(GROUPS)) {
    const names = sample.filter((s) => s.group === group);
    lines.push(`== ${title}`);
    detail[group] = {};
    for (const [arm, armTitle] of Object.entries(ARMS)) {
      lines.push(`-- ${armTitle}`);
      for (const [who, r] of [['main', main], ['branch', branch]]) lines.push(...totals(names, r[arm]).map((l, i) => (i ? `   ${l}` : `   ${who}: ${l}`)));
      const c = changes(names, main[arm], branch[arm]);
      detail[group][arm] = c;
      lines.push('   main to branch:', ...sayChanges(c).map((l) => `     ${l}`));
    }
    lines.push('-- what loading the lists does (branch)', ...sayChanges(changes(names, branch.rules, branch.lists)).map((l) => `   ${l}`), '');
  }
  return { text: lines.join('\n'), detail };
}

function compareMain() {
  const [main, branch] = ['--main', '--branch'].map((n) => JSON.parse(fs.readFileSync(arg(n), 'utf8')));
  if (main.sample !== branch.sample || main.sample !== sampleId()) throw new Error('the two were not scored on this sample');
  const { text, detail } = report(loadSecond(), main, branch);
  if (arg('--changes')) fs.writeFileSync(arg('--changes'), JSON.stringify({ WARNING, ...detail }, null, 1));
  console.log(text);
}

if (require.main === module) {
  if (process.argv.includes('--score')) score().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
  else compareMain();
}

module.exports = { replaying, changes, report };
