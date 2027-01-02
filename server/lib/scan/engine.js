'use strict';
/**
 * Sentinel scan pipeline.
 *
 *   1. Knowledge   - is this site already known (threat DB, public feeds, reports, Safe Browsing)?
 *                    No record anywhere lowers the final risk.
 *   2. Checklist   - dozens of individual address checks.
 *   3. Compare     - does it resemble known scams (name patterns, page kits, copied pages)?
 *   4. Research    - Pro/Max: registration, DNS, certificate, redirects, page content, downloads.
 *
 * Three independent threats come out, each with its own mask:
 *   scam, virus, malware  ->  none | yellow (suspicious) | orange (likely) | red (confirmed)
 *
 * Red is reserved for evidence: a knowledge-base match, a strong match to a
 * known scam kit on an impersonating page, a known malicious file, or
 * unambiguous hostile behaviour. Heuristics alone top out at orange.
 */
const { db, now } = require('../db');
const config = require('../../config');
const knowledge = require('./knowledge');
const feeds = require('./feeds');
const compare = require('./compare');
const researchMod = require('./research');
const { runChecklist } = require('./checklist');
const { analyze, brandInfo, hostWords } = require('./url');
const kinds = require('./kinds');
const mySites = require('./mysites');
const { scanFile, MAX_FILE_BYTES } = require('./filescan');
const { analyzeEmail, markHost, ATTACHMENT_LIMIT, NAME_LIMIT } = require('./email');
const { THREATS, LABELS, FILE_LABELS, SEVERITY, score, weighCopy, evidenceFrom, trustedChecks, tallyOf, reasonsOf: checkReasons } = require('./verdict');
const { plainFor, cluesOf, withPlain, researchGaps, listGaps, noResearchHere, unreadableFile, noFileList, pageOpened, coverage } = require('./plain');

// Each reason also in the plain words a person reads (plain.js), for the tip beside a mark; `text` stays the detail.
// Here, not in verdict.js, so the website's in-browser check does not carry every sentence.
const reasonsOf = (checks) => checkReasons(checks).map((r) => ({ ...r, plain: plainFor({ id: r.id, detail: r.text }) || r.text }));

const q = {
  override: db.prepare('SELECT action FROM overrides WHERE user_id = ? AND (host = ? OR host = ?)'),
  history: db.prepare('INSERT INTO scan_history (user_id, kind, target, mode, scam, virus, malware, created_at, kinds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
};

/* ----------------------------------------------------------- core cache */

// Plan-independent results, shared by every user for a few minutes. Per-user
// overrides and threat visibility are applied on the way out.
const CORE_TTL = 10 * 60 * 1000;
const coreCache = new Map();
const coreInflight = new Map();

function cacheGet(key) {
  const hit = coreCache.get(key);
  if (!hit) return null;
  if (now() - hit.at > CORE_TTL) { coreCache.delete(key); return null; }
  coreCache.delete(key);          // refresh LRU position
  coreCache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value) {
  coreCache.set(key, { value, at: now() });
  if (coreCache.size > 5000) coreCache.delete(coreCache.keys().next().value);
}

function invalidate(host) {
  for (const key of coreCache.keys()) if (key.includes(`//${host}`) || key.includes(`.${host}`)) coreCache.delete(key);
}

/* ------------------------------------------------------------- pipeline */

/** Everything that doesn't depend on who is asking. */
const NO_RESEARCH_PLAN = 'Research is included with Pro, Max and Ultimate scans';
const NO_RESEARCH_LOCAL = 'This copy of Sentinel runs on your computer, and suspicious pages are never opened from here. Research comes with the hosted service.';

// onStage(id, extra): told as each stage really starts, in the order they run, so the app can say what is being checked.
// An answer from the cache or from a scan already running reports nothing: it has no stages left to run.
// askName: only the registry is asked, and only about this name (research.js askRegistry): no DNS, no page, no Safe Browsing.
async function coreScan(p, { research: wanted, askName = null, budgetMs, hint, onStage = () => {} }) {
  // Full research where pages may be opened (the hosted service); registry and DNS only where they may not (the desktop app).
  const lite = Boolean(wanted) && (askName ? config.researchEnabled || config.researchLite : !config.researchEnabled && config.researchLite);
  const research = Boolean(wanted) && (config.researchEnabled || lite);
  // Results computed before a feed import (including in-flight scans) cannot
  // satisfy a lookup after that import has completed.
  // What the search result says about the page (its title, what was searched) changes the answer: part of the key.
  const hintKey = hint ? `|h:${require('crypto').createHash('sha1').update(`${hint.title}|${hint.query}|${hint.text || ''}|${JSON.stringify(hint.facts || null)}`).digest('hex').slice(0, 12)}` : '';
  const key = `${feeds.revision()}|${research ? (askName ? `n:${askName}` : lite ? 'l' : 'r') : 'q'}|${p.url}${hintKey}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  const flightKey = budgetMs ? `${key}|b` : key;
  if (coreInflight.has(flightKey)) return coreInflight.get(flightKey);

  const job = (async () => {
    onStage('knowledge');
    // Google Safe Browsing (hosted, only with a key) is part of a delicate scan, a choice: a fast one asks no one.
    const know = await knowledge.lookup(p, { useSafeBrowsing: research && !askName });
    onStage('compare');
    const brand = brandInfo(p);
    const ctx = {
      p,
      brand,
      words: hostWords(p.host),
      knowledge: know,
      compare: compare.compareDomain(p),
      contentCompare: { kits: [], similarPages: [], fingerprint: null },
      research: null,
      researchSkipReason: research ? null : (wanted ? NO_RESEARCH_LOCAL : NO_RESEARCH_PLAN),
      finalKnowledge: null,
      // What the search engine showed about this result, when it was found on a results page: the page's own title
      // (the site's words about itself) and what the person searched for. Read without opening the page.
      hint: hint || null
    };

    let fileReport = null;
    if (research && !know.trusted) {
      onStage('research', { done: 0, total: lite ? 2 : 3 });
      ctx.research = askName ? await researchMod.askRegistry(askName, budgetMs) : await researchMod.research(p, { lite, budgetMs, onAnswer: (done, total) => onStage('research', { done, total }) });
      const http = ctx.research.http;
      if (http.ok && http.page) {
        ctx.contentCompare = compare.compareContent(http.page.text, http.page.htmlLower, p.host);
      }
      if (http.chain && http.chain.length > 1) {
        const destinations = [...new Set(http.chain.slice(1).map(hop => hop.url))];
        const knownHops = await Promise.all(destinations.map(url => {
          const parsed = analyze(url);
          return parsed ? knowledge.lookup(parsed) : { matches: [] };
        }));
        ctx.finalKnowledge = { matches: knownHops.flatMap(k => k.matches) };
      }
      if (http.ok && !http.truncated && http.download && http.download.length && http.download.length <= MAX_FILE_BYTES) {
        const name = (/filename\*?=(?:utf-8'')?"?([^";]+)/i.exec(http.disposition || '') || [])[1] || p.file || 'download';
        fileReport = scanFile(http.download, name);
      }
    }

    onStage('checklist');
    let checks = know.trusted ? trustedChecks(ctx) : weighCopy(askName && ctx.research ? onlyAdded(ctx) : runChecklist(ctx), know, ctx);
    if (fileReport) checks = checks.concat(fileReport.checks.map((c) => ({ ...c, id: `D-${c.id}`, group: 'Downloaded file', research: true })));
    if (ctx.research && ctx.research.http.truncated) checks.push({ id: 'D-limit', group: 'Downloaded content', threat: 'virus', research: true,
      title: 'Downloaded content was fully inspected', status: 'warn', points: 0,
      detail: 'Only part of the response could be read; a complete file hash and full content scan are unavailable' });

    const evidence = evidenceFrom(checks, know, ctx);
    if (fileReport) for (const t of ['virus', 'malware']) if (fileReport.evidence[t] && !evidence[t]) evidence[t] = fileReport.evidence[t];

    const { threats, discountApplied } = score(checks, know, evidence, ctx);
    // What sort of threat the evidence points at, for the label and the icon.
    const kindOf = kinds.classify({ checks, know, comparison: { kits: ctx.contentCompare.kits }, threats });
    for (const t of THREATS) Object.assign(threats[t], kinds.describe(kindOf[t]));

    // Learn the page of a site that is on a scam list, so copies elsewhere match next time. Never from Sentinel's own
    // reading of a page, and only the page that site served itself: a listed address often sends visitors on to an
    // honest site, or answers with its host's "not found" page.
    const listed = know.matches.some((m) => m.threat === 'scam' && m.strength === 'confirmed');
    const http = ctx.research && ctx.research.http;
    if (listed && ctx.contentCompare.fingerprint && http.status === 200 && (analyze(http.finalUrl) || {}).registrable === p.registrable) {
      compare.learn(ctx.contentCompare.fingerprint, p.registrable, 'scam', threats.scam.evidence);
    }

    const result = {
      url: p.url,
      host: p.host,
      domain: p.registrable,
      researched: Boolean(ctx.research),
      // Researched is not opened: the app asks the registry and DNS about a site and never opens its page.
      pageOpened: pageOpened(ctx.research),
      researchSkipReason: ctx.research ? null : ctx.researchSkipReason,
      threats,
      knowledge: {
        known: know.known,
        trusted: know.trusted,
        matches: know.matches.map(({ sourceName, threat, category, strength }) => ({ source: sourceName, threat, category, strength })),
        sources: know.sources,
        feeds: know.feeds,
        discountApplied
      },
      comparison: {
        similarDomains: [...new Set([...ctx.compare.skeletonMatches.map((m) => m.host), ...ctx.compare.tokenMatches.map((m) => m.host)])].slice(0, 10),
        compared: ctx.compare.compared || 0,
        closest: ctx.compare.closest || [],
        kits: ctx.contentCompare.kits.map(({ label, threat, strength }) => ({ label, threat, strength })),
        similarPages: ctx.contentCompare.similarPages
      },
      research: ctx.research ? summarizeResearch(ctx.research) : null,
      file: fileReport ? { name: fileReport.name, sha256: fileReport.sha256, size: fileReport.size, type: fileReport.type } : null,
      realSite: realSiteOf(checks, ctx.brand),
      checks,
      // One test for "this research finished": what is kept and what the person is told cannot drift apart.
      gaps: [...researchGaps(ctx.research), ...(fileReport?.archive?.complete === false ? [unreadableFile()] : [])]
    };
    if (result.gaps.every((g) => g.byDesign)) cacheSet(key, result);
    return result;
  })();

  coreInflight.set(flightKey, job);
  try {
    return await job;
  } finally {
    coreInflight.delete(flightKey);
  }
}

/**
 * The checks with what the registry said, where that adds to a check, and as they are without it everywhere else: an old
 * site's good age never takes away a warning that the same text gets when nobody is asked.
 */
function onlyAdded(ctx) {
  const without = new Map(runChecklist({ ...ctx, research: null, researchSkipReason: 'Not looked up for a text' }).map((c) => [c.id, c]));
  return runChecklist(ctx).map((c) => (c.points > without.get(c.id).points ? c : without.get(c.id)));
}

// Warnings that lead to the real site: the brand a page imitates, taken from the impersonation checks that failed.
// Only when exactly one brand is named; a page that borrows two, or none, gets no button.
const IMPERSONATION = { U22: 'inDomain', U23: 'inSubdomain', U24: 'lookalike', U59: 'inDomain' };
function realSiteOf(checks, brand) {
  const named = new Set();
  for (const c of checks) {
    const b = c.status === 'fail' && IMPERSONATION[c.id] && brand[IMPERSONATION[c.id]];
    if (b) named.add(b.domains[0]);
  }
  return named.size === 1 ? [...named][0] : null;
}

function summarizeResearch(r) {
  const reg = r.registration || {};
  const http = r.http || {};
  return {
    domainAgeDays: reg.createdAt ? Math.floor((now() - reg.createdAt) / 86400000) : null,
    registeredAt: reg.createdAt || null,
    registrar: reg.registrar || null,
    resolves: r.dns && !r.dns.unavailable ? r.dns.resolves : null,
    hasMail: r.dns && !r.dns.unavailable ? r.dns.mx : null,
    reachable: Boolean(http.ok),
    status: http.status || null,
    finalUrl: http.finalUrl || null,
    redirects: http.ok ? Math.max(0, (http.chain || []).length - 1) : null,
    certificateIssuer: http.tls && http.tls.issuer ? http.tls.issuer : null,
    pageTitle: http.page ? http.page.title : null,
    cached: Boolean(r.cached)
  };
}

/* --------------------------------------------------------------- shaping */

function shape(core, { threats: visible, userId, mode, detail = 'full', planId, asked }) {
  let threats = {};
  for (const t of THREATS) threats[t] = visible.includes(t) ? core.threats[t] : null;

  let override = null;
  if (userId) {
    const p = analyze(core.url);
    const row = p && q.override.get(userId, p.registrable, p.host);
    if (row) override = row.action;
  }
  if (override === 'allow') {
    threats = Object.fromEntries(THREATS.map((t) => [t, threats[t] && { level: 'safe', badge: null, label: 'Trusted by you', score: 0, evidence: null }]));
  } else if (override === 'block' && threats.scam) {
    threats.scam = { level: 'confirmed', badge: 'red', label: 'Blocked by you', score: 100, evidence: 'You blocked this site', ...kinds.describe('blocked') };
  }

  // Your sites (mysites.js): an address made to look like a site this person uses. Never on a site they trust, nor
  // on one Sentinel has verified.
  const checks = core.checks.slice();
  const copy = userId && override !== 'allow' && !core.knowledge.trusted ? mySites.lookalike(userId, core.url) : null;
  if (copy) {
    checks.unshift({ id: 'Y01', group: 'Your sites', threat: 'scam', title: 'Not a look-alike of a site you use', research: false,
      status: 'fail', points: 70, detail: mySites.warning(copy) });
    if (threats.scam && SEVERITY[threats.scam.level] < SEVERITY.likely) {
      threats.scam = { level: 'likely', badge: 'orange', label: 'Look-alike of your site', score: Math.max(threats.scam.score, 70), evidence: null, ...kinds.describe('impersonation') };
    }
  }
  // The real site, for a page flagged as an imitation: the person's own site it copies, or the brand's official
  // address (brands.js). Never built from the page's own address, and never for a site the person trusts.
  const flagged = threats.scam && (threats.scam.badge === 'orange' || threats.scam.badge === 'red');
  const real = override === 'allow' || !flagged ? null : copy ? copy.site : core.realSite || null;
  const shownChecks = withPlain(checks.filter((c) => visible.includes(c.threat)));
  const tally = tallyOf(shownChecks);
  const reasons = reasonsOf(shownChecks);

  const worst = Object.values(threats).filter(Boolean).sort((a, b) => SEVERITY[b.level] - SEVERITY[a.level])[0]
    || { level: 'safe', badge: null, label: 'No issues found' };

  return {
    ok: true,
    kind: 'url',
    url: core.url,
    host: core.host,
    domain: core.domain,
    mode,
    plan: planId,
    override,
    researched: core.researched,
    pageOpened: core.pageOpened,
    researchSkipReason: core.researchSkipReason || null,
    threats,
    overall: { level: worst.level, badge: worst.badge, label: worst.label },
    reasons,
    clues: cluesOf(shownChecks),
    // Asked to research a site and could not, whatever the reason, is a part that did not run. A fast scan was never
    // going to, and a verified site does not need it: neither is a gap.
    coverage: coverage([...core.gaps, ...(asked && !core.researched && !core.knowledge.trusted ? [noResearchHere()] : []), ...listGaps(core.knowledge)]),
    knowledge: core.knowledge,
    comparison: core.comparison,
    research: core.research,
    file: core.file,
    realSite: real ? { host: real, url: `https://${real}/` } : null,
    checklist: {
      ...tally,
      items: detail === 'full' ? shownChecks : shownChecks.filter((c) => c.status === 'fail' || c.status === 'warn')
    },
    checkedAt: now()
  };
}

/* ------------------------------------------------------------ public API */

/**
 * @param {string} raw
 * @param {{userId?: string, planId?: string, research?: boolean, askName?: string, names?: object, threats?: string[], mode?: string, detail?: string, record?: boolean}} opts
 */
/** A result's title and the search it came from, trimmed; null when there is neither. */
function cleanHint(h) {
  if (!h || typeof h !== 'object') return null;
  const title = String(h.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const query = String(h.query || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  // The words of a hovered link (checklist X02): compared, never kept or logged.
  const text = String(h.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  // The page's own shape (pagefacts.js): yes-or-no facts and the name of a protected brand, nothing else is accepted.
  const f = h.facts && typeof h.facts === 'object' ? h.facts : null;
  const facts = f ? { password: f.password === true, crossForm: f.crossForm === true, frame: f.frame === true, brand: BRAND_TOKENS.has(f.brand) ? f.brand : null } : null;
  return title || query || text || facts ? { title, query, text, facts } : null;
}
const BRAND_TOKENS = new Set(require('./lists').PROTECTED_BRANDS.map((b) => b.token));

async function scanUrl(raw, opts = {}) {
  const p = analyze(String(raw || ''));
  const visible = opts.threats || THREATS;
  if (!p) {
    return { ok: false, kind: 'url', url: raw, error: 'not_a_web_link', message: 'That is not a web address Sentinel can check' };
  }
  const core = await coreScan(p, { research: Boolean(opts.research), askName: opts.askName, budgetMs: opts.budgetMs, hint: cleanHint(opts.hint), onStage: opts.onStage });
  const verdict = shape(core, { threats: visible, userId: opts.userId, mode: opts.mode || 'manual', detail: opts.detail, planId: opts.planId, asked: Boolean(opts.research) });
  if (opts.record && opts.userId) record(opts.userId, 'url', p.url, verdict.mode, verdict.threats);
  return verdict;
}

/**
 * The verdict on an address this computer's own lists name, or that the person blocked; null for every other one. For
 * live scanning whose weekly time is used up: known dangers only, nothing judged and nobody asked.
 */
async function knownDanger(raw, opts = {}) {
  const p = analyze(String(raw || ''));
  if (!p) return null;
  const own = opts.userId && q.override.get(opts.userId, p.registrable, p.host);
  if (!(own && own.action === 'block') && !(await knowledge.lookup(p, { useSafeBrowsing: false })).known) return null;
  const verdict = await scanUrl(raw, { ...opts, research: false });
  return verdict.ok && verdict.overall.badge === 'red' ? verdict : null;
}

async function scanUrls(urls, opts = {}) {
  const unique = [...new Set(urls.map(String))].slice(0, 60);
  const out = new Array(unique.length);
  let next = 0;
  // `budgetMs` is a promise about the whole batch, not each address: 40 results researched six at a time, each
  // allowed the full budget, could take half a minute. Every address gets what is left of the batch's time, and one
  // started too late for research gets the quick answer instead. "Lite" research (registry and DNS, never the
  // page) is light enough to run twelve at a time.
  const deadline = opts.budgetMs ? Date.now() + opts.budgetMs : 0;
  const lite = opts.research && (opts.names || (!config.researchEnabled && config.researchLite));
  const width = opts.research ? (lite ? 12 : 6) : 16;
  const workers = Array.from({ length: Math.min(width, unique.length) }, async () => {
    while (next < unique.length) {
      const i = next++;
      try {
        const left = deadline ? deadline - Date.now() : 0;
        const each = deadline ? { research: opts.research && left > 400, budgetMs: Math.max(1, left) } : {};
        // `names`: the one name that may be asked about for each address (texts.js namesOf). Without one, nobody is asked.
        if (opts.names) { each.askName = opts.names[unique[i]]; if (!each.askName) each.research = false; }
        const hint = opts.hints && Object.prototype.hasOwnProperty.call(opts.hints, unique[i]) ? opts.hints[unique[i]] : null;
        out[i] = await scanUrl(unique[i], { ...opts, ...each, hint, record: false, onStage: undefined });
      } catch {
        out[i] = { ok: false, kind: 'url', url: unique[i], error: 'scan_failed' };
      }
      out[i].requested = unique[i];
      if (opts.onLink) opts.onLink();
    }
  });
  await Promise.all(workers);
  if (opts.userId && opts.recordFlagged) {
    for (const v of out) if (v.ok && v.overall.badge) record(opts.userId, 'url', v.url, v.mode, v.threats);
  }
  return out;
}

async function scanEmail(mail, opts = {}) {
  const visible = opts.threats || THREATS;
  const onStage = opts.onStage || (() => {});
  onStage('message');
  const analysis = analyzeEmail(mail, { preview: opts.preview === true });

  // Every link and the sender's own domain go through the URL pipeline.
  const total = analysis.links.length + (analysis.senderUrl && !analysis.links.includes(analysis.senderUrl) ? 1 : 0);
  let done = 0;
  if (total) onStage('links', { done, total });
  const options = { ...opts, detail: 'compact', mode: opts.mode || 'manual', threats: THREATS, onLink: () => onStage('links', { done: ++done, total }) };
  const linkVerdicts = await scanUrls(analysis.links, options);
  if (analysis.senderUrl && !analysis.links.includes(analysis.senderUrl)) {
    linkVerdicts.push(...await scanUrls([analysis.senderUrl], options));
  }
  const failedLinks = linkVerdicts.filter(v => !v.ok).length;
  const incomplete = failedLinks > 0 || analysis.linksTruncated;
  const missingNames = analysis.attachmentsTruncated || analysis.attachmentNamesShortened;

  const checks = [...analysis.checks];
  const evidence = { scam: null, virus: null, malware: null };
  const worstLink = {};
  for (const v of linkVerdicts) {
    if (!v.ok) continue;
    for (const t of THREATS) {
      const th = v.threats[t];
      if (!th) continue;
      if (!worstLink[t] || SEVERITY[th.level] > SEVERITY[worstLink[t].threat.level]) worstLink[t] = { v, threat: th };
    }
  }
  const linkCheck = (t, title) => {
    const w = worstLink[t];
    // The sender's own site is no link: with no links in the message, nothing is known about where they lead.
    const looked = t === 'scam' ? linkVerdicts.length : analysis.links.length;
    if (!w || SEVERITY[w.threat.level] < SEVERITY.suspicious) return { id: `EL-${t}`, group: 'Email links', threat: t, title,
      status: incomplete || !looked ? 'skip' : 'pass', points: 0,
      detail: !looked ? 'No links' : incomplete ? `${linkVerdicts.length - failedLinks} address(es) checked; ${failedLinks} failed${analysis.linksTruncated ? '; additional links exceed the 60-link limit' : ''}` : `${linkVerdicts.length} address(es) checked` };
    if (w.threat.level === 'confirmed') evidence[t] = `${w.v.host}: ${w.threat.evidence || w.threat.label}`;
    return { id: `EL-${t}`, group: 'Email links', threat: t, title, status: 'fail', points: Math.round(w.threat.score * 0.8), detail: `${w.v.host}${analysis.named.includes(w.v.requested) ? ', named in it' : analysis.links.includes(w.v.requested) ? '' : ', its sender'}: ${w.threat.label}`, marks: markHost(mail, w.v.host) };
  };
  checks.push(linkCheck('scam', 'Links and sender domain are not scams'));
  checks.push(linkCheck('malware', 'Links do not lead to malware'));
  checks.push(linkCheck('virus', 'Links do not download viruses'));

  // A stranger's only link leads to a page anyone can make: enough for yellow, and never what makes a mail orange.
  const built = checks.find((c) => c.id === 'E38' && c.status === 'fail');
  if (built) built.points = Math.max(0, built.points - checks.reduce((n, c) => n + (c !== built && c.threat === 'scam' && c.status !== 'skip' ? c.points : 0), 0));
  const known = linkVerdicts.some((v) => v.ok && v.knowledge.known);
  const { threats } = score(checks, { known, matches: known ? [{}] : [], userContent: incomplete }, evidence);
  // Wording is never enough on its own. "Security alert", "verify", "will be deleted", a cancelled event: real
  // mail from Google, Canva, a church or a school says all of this, and a warning on it teaches people to ignore
  // Sentinel. A mask needs evidence: a sender that is not who it claims, a look-alike domain, a payment demand, a
  // dangerous attachment or a bad link.
  for (const t of THREATS) {
    const evidenced = checks.some((c) => c.threat === t && c.status === 'fail' && c !== built);
    // Words and a stranger's link to a page anyone can make: yellow, however many the words.
    if (!evidenced && built && t === 'scam' && SEVERITY[threats[t].level] > SEVERITY.suspicious) {
      threats[t] = { ...threats[t], level: 'suspicious', badge: 'yellow', label: LABELS[t].suspicious, score: Math.min(threats[t].score, 54) };
    } else if (!evidenced && !(built && t === 'scam') && SEVERITY[threats[t].level] >= SEVERITY.suspicious) {
      threats[t] = { ...threats[t], level: 'caution', badge: null, label: LABELS[t].caution, score: Math.min(threats[t].score, 29) };
    }
  }
  const shown = Object.fromEntries(THREATS.map((t) => [t, visible.includes(t) ? threats[t] : null]));
  const worst = Object.values(shown).filter(Boolean).sort((a, b) => SEVERITY[b.level] - SEVERITY[a.level])[0];
  const items = withPlain(checks.filter((c) => visible.includes(c.threat)));
  // A link that was only partly looked at leaves the email partly looked at, with the link's own gap.
  const gaps = [...(incomplete ? [{ what: 'links', retry: true,
    text: analysis.linksTruncated ? 'every link, because the email has more than Sentinel checks at once' : `${failedLinks} of its links, because the check did not finish` }] : []),
    ...(analysis.attachmentsTruncated ? [{ what: 'attachments', retry: false, text: `attachment names after the first ${ATTACHMENT_LIMIT}` }] : []),
    ...(analysis.attachmentNamesShortened ? [{ what: 'filenames', retry: false, text: `the middle of attachment names longer than ${NAME_LIMIT} characters` }] : []),
    ...linkVerdicts.flatMap((v) => (v.ok ? v.coverage.missing : [])).flatMap((g) => (!g.byDesign ? [g]
      : analysis.links.length ? [{ ...g, text: 'the pages its links lead to, because Sentinel does not open sites from this computer' }] : []))];

  // A row in a message list with nothing against it is not a clean message when its sender's address could not be read
  // or checked: most scams show only there. The app and the companion both go by this, and draw no tick (1.23.8 put one
  // beside listed scam mail, whose row gave the app a name and no address).
  const partial = opts.preview === true && !worst.badge && (incomplete || !analysis.sender.domain);

  if (opts.record && opts.userId) record(opts.userId, 'email',`${analysis.sender.address || 'unknown sender'}: ${String(mail.subject || '').slice(0, 80)}`, opts.mode || 'manual', shown);

  return {
    ok: true,
    kind: 'email',
    mode: opts.mode || 'manual',
    sender: analysis.sender,
    threats: shown,
    overall: { level: worst.level, badge: worst.badge, label: (incomplete || missingNames) && !worst.badge ? 'Scan incomplete' : worst.label, ...(partial ? { partial } : {}) },
    coverage: coverage(gaps, { checked: linkVerdicts.length - failedLinks, failed: failedLinks, linksTruncated: analysis.linksTruncated,
      attachmentsChecked: analysis.attachmentsChecked, attachmentsTruncated: analysis.attachmentsTruncated,
      attachmentNamesShortened: analysis.attachmentNamesShortened, attachmentLimit: ATTACHMENT_LIMIT, attachmentNameLimit: NAME_LIMIT }),
    reasons: reasonsOf(items),
    clues: cluesOf(items),
    links: linkVerdicts.filter((v) => v.ok).map((v) => ({ url: v.url, host: v.host, overall: v.overall })),
    checklist: {
      total: items.length,
      failed: items.filter((c) => c.status === 'fail').length,
      warned: items.filter((c) => c.status === 'warn').length,
      passed: items.filter((c) => c.status === 'pass').length,
      skipped: items.filter((c) => c.status === 'skip').length,
      items: opts.detail === 'compact' ? items.filter((c) => c.status === 'fail' || c.status === 'warn') : items
    },
    checkedAt: now()
  };
}

function scanUpload(buffer, name, opts = {}) {
  const report = scanFile(buffer, name);
  const gaps = report.archive?.complete === false ? [unreadableFile()] : [];
  if (!feeds.hasFiles()) gaps.push(noFileList());
  const checks = withPlain(report.checks);
  const known = Boolean(report.evidence.virus || report.evidence.malware);
  const { threats } = score(checks, { known, matches: known ? [{}] : [] }, { scam: null, ...report.evidence });
  delete threats.scam;
  for (const t of ['virus', 'malware']) threats[t].label = FILE_LABELS[t][threats[t].level];
  const kindOf = kinds.classifyFile(report, threats);
  for (const t of ['virus', 'malware']) Object.assign(threats[t], kinds.describe(kindOf[t]));
  const worst = [threats.virus, threats.malware].sort((a, b) => SEVERITY[b.level] - SEVERITY[a.level])[0];
  if (opts.record && opts.userId) record(opts.userId, 'file', name, 'manual', { scam: null, ...threats });
  return {
    ok: true,
    kind: 'file',
    file: { name: report.name, sha256: report.sha256, size: report.size, type: report.type,
      ...(report.archive && { archive: report.archive }) },
    threats: { scam: null, virus: threats.virus, malware: threats.malware },
    overall: { level: worst.level, badge: worst.badge, label: !worst.badge && gaps.length ? 'Partly checked' : worst.label },
    reasons: reasonsOf(checks),
    clues: cluesOf(checks),
    coverage: coverage(gaps),
    checklist: {
      total: checks.length,
      failed: checks.filter((c) => c.status === 'fail').length,
      warned: checks.filter((c) => c.status === 'warn').length,
      passed: checks.filter((c) => c.status === 'pass').length,
      skipped: checks.filter((c) => c.status === 'skip').length,
      items: checks
    },
    checkedAt: now()
  };
}

function record(userId, kind, target, mode, threats) {
  const lvl = (t) => (threats[t] ? threats[t].level : null);
  const kindsJson = JSON.stringify(Object.fromEntries(['scam', 'virus', 'malware'].filter((t) => threats[t] && threats[t].kind).map((t) => [t, threats[t].kind])));
  try { q.history.run(userId, kind, String(target).slice(0, 500), mode, lvl('scam'), lvl('virus'), lvl('malware'), now(), kindsJson === '{}' ? null : kindsJson); } catch { /* history is best-effort */ }
}

module.exports = { knownDanger, scanUrl, scanUrls, scanEmail, scanUpload, invalidate };
