'use strict';
/**
 * Scanning endpoints. Plan rules live here and in plans.js - never in clients.
 *
 *  manual link scan    free: knowledge+checklist+compare, scam only      10/wk
 *                      pro:  + research, + virus & malware               40/wk
 *                      max:  same as pro                                 100/wk
 *  virus/malware scan  free 5/wk (no research) | pro 40 | max 100 (research)
 *  manual email scan   max only, researched: counts as a delicate scan
 *  text message scan   every plan, links checked by address; pro and up also the registry about each site's name
 *                      (never its page): counts as a fast link scan
 *  live scanning       pro 24h/wk (no research) | max 96h/wk (research)
 *  live email marking  pro + max, uses live hours
 */
const { domainToUnicode } = require('url');
const { sendJson, HttpError, readJson, readBody } = require('../lib/http');
const A = require('../lib/auth');
const plans = require('../lib/plans');
const security = require('../lib/security');
const config = require('../config');
const { LIMITS: archiveLimits } = require('../lib/scan/archive');
const { attachmentList } = require('../lib/scan/email');
const { db, now } = require('../lib/db');
const Look = require('../../web/assets/js/look.js');
// When this account's look last changed (look.js rev()), on every live-scanning answer: the companion asks for the
// look itself only when this moved, so a choice made on another device arrives without anything polling.
const lookRow = db.prepare('SELECT look FROM users WHERE id = ?');
const lookRev = (user) => { try { return Look.rev(JSON.parse((lookRow.get(user.id) || {}).look || 'null')); } catch { return 0; } };
const engine = require('../lib/scan/engine');
const exposure = require('../lib/scan/exposure');
const mySites = require('../lib/scan/mysites');
const { payCheck, payPage } = require('../lib/scan/paycheck');
const feeds = require('../lib/scan/feeds');
const { analyze, typedUrl } = require('../lib/scan/url');
const { MAX_FILE_BYTES } = require('../lib/scan/filescan');
const { classify: classifyQr } = require('../lib/scan/qr');
const texts = require('../lib/scan/texts');
const textanswer = require('../lib/scan/textanswer');
const week = require('../lib/week');
const { nobodyThere } = require('../lib/presence');
// Kinds the engine can name from evidence; "blocked" is a rule the user set, not a threat kind.
const figures = require('../lib/figures');

const ALL = ['scam', 'virus', 'malware'];
/** Asked from this same computer (the Windows app and its own server). */
const local = (req) => /^(127\.|::1$)/.test(String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''));
const UNMETERED = new Set(['texts', 'checkup', 'clipboard', 'download', 'screen']);

// Delicate live scanning researches every result, and still has to answer while the person is looking at the
// results page. Whatever research has not come back inside this budget is left out of that verdict (and is
// not cached), so the answer is always on time. A text someone asks about gets the same.
const DELICATE_BUDGET_MS = 4500;

/**
 * The links of a text someone ASKED Sentinel to check (the Check page, "Check something on screen"). On a plan with
 * research, the domain registry is asked how old each site is, and no one else anything: no DNS, and the site is never
 * opened. `names`: what may be asked about, by link (texts.js namesOf). Texts read by themselves (Phone Link, chats) do
 * not come here.
 */
async function askedLinks(user, plan, urls, names, opts) {
  const verdicts = await engine.scanUrls(urls, {
    userId: user.id, planId: plan.id, detail: 'compact', recordFlagged: false, ...opts,
    ...(plan.features.research ? { research: true, names, budgetMs: DELICATE_BUDGET_MS } : { research: false })
  });
  return verdicts.map(sayRecords);
}

/** A yellow or orange link's one reason is what the person reads. When the registry has something on the site, it is in there, in plain words. */
function sayRecords(v) {
  const found = v.ok && ['yellow', 'orange'].includes(v.overall.badge) && v.reasons.find((r) => /^R0[1-4]$/.test(r.id));
  if (!found) return v;
  const [first, ...rest] = v.reasons;
  return { ...v, reasons: [{ ...first, text: [...new Set([first.plain, found.plain])].join(' ') }, ...rest] };
}

/** The names the app says may be asked about (snip.js, which has the words), held to what they are: each the plain name of its own link's site. */
function namesFrom(given, urls) {
  const names = {};
  for (const url of urls) {
    const name = given && Object.prototype.hasOwnProperty.call(given, url) ? String(given[url]) : '';
    const [p, of] = [analyze(name), analyze(url)];
    if (p && of && p.registrable === name && texts.plainName(name) && !texts.ENDS_HOST.test(domainToUnicode(name)) && !p.isIp && !p.hosting && (`.${of.host}.`).includes(`.${name}.`)) names[url] = name;
  }
  return names;
}

/** Of how many of all the links' sites the age is known from it: 'answered' (every one), 'some', 'silent' (none), or null when it was looked for of none. */
function recordsOf(verdicts) {
  const asked = verdicts.filter((v) => v.ok && v.research);
  if (!asked.length) return null;
  const aged = asked.filter((v) => v.research.domainAgeDays != null).length;
  return aged === verdicts.length ? 'answered' : aged ? 'some' : 'silent';
}

/** Your week (week.js): how many links live scanning checked, how many were dangerous, how many copied your sites. */
const lookalike = (v) => Boolean(v && v.ok && v.checklist && v.checklist.items.some((c) => c.id === 'Y01'));
const dangerous = (v) => Boolean(v && v.ok && (v.overall.badge === 'red' || v.overall.badge === 'orange'));
function countLive(userId, verdicts) {
  week.bump(userId, 'live_links', verdicts.filter((v) => v && v.ok).length);
  week.bump(userId, 'live_flagged', verdicts.filter(dangerous).length);
  week.bump(userId, 'lookalikes', verdicts.filter(lookalike).length);
}

const REPORT_CATEGORIES = new Set([
  'phishing', 'fake_store', 'crypto_scam', 'tech_support_scam', 'investment_scam',
  'romance_scam', 'malware', 'impersonation', 'other',
  // "Sentinel warned me about a safe site". Kept with the report, never counted toward condemning the site.
  'false_alarm'
]);

const { eligibleReports, REPORTS_FOR_CONFIRMED } = require('../lib/scan/knowledge');

const q = {
  insertReport: db.prepare('INSERT INTO reports (id, host, url, user_id, category, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  myReportFor: db.prepare('SELECT 1 FROM reports WHERE host = ? AND user_id = ?'),
  countReports: db.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM reports WHERE host = ? AND category != 'false_alarm'"),
  allowlisted: db.prepare('SELECT 1 FROM allowlist WHERE host = ?'),
  promote: db.prepare(`INSERT INTO blocklist (host, category, source, note, threat, added_at) VALUES (?, ?, 'community', ?, ?, ?)
                       ON CONFLICT(host) DO NOTHING`),
  setOverride: db.prepare(`INSERT INTO overrides (user_id, host, action, created_at) VALUES (?, ?, ?, ?)
                           ON CONFLICT(user_id, host) DO UPDATE SET action = excluded.action, created_at = excluded.created_at`),
  clearOverride: db.prepare('DELETE FROM overrides WHERE user_id = ? AND host = ?'),
  listOverrides: db.prepare('SELECT host, action, created_at FROM overrides WHERE user_id = ? ORDER BY created_at DESC LIMIT 200'),
  intelBlock: db.prepare("SELECT host, threat FROM blocklist WHERE source IN ('sentinel', 'community') ORDER BY host"),
  intelAllow: db.prepare('SELECT host FROM allowlist ORDER BY host'),
  intelStamp: db.prepare('SELECT MAX(added_at) AS t, COUNT(*) AS n FROM blocklist'),
  fileHash: db.prepare('SELECT threat, name FROM file_hashes WHERE sha256 = ?'),
  threatCount: db.prepare('SELECT (SELECT COUNT(*) FROM feed_hosts) + (SELECT COUNT(*) FROM feed_urls) + (SELECT COUNT(*) FROM blocklist) AS n')
};

/** Run a metered scan, refunding the use if it fails on our side. */
async function metered(user, key, fn, charged = () => true) {
  const refund = plans.consume(user, key);
  try {
    const result = await fn();
    if (!charged(result)) refund();
    return result;
  } catch (err) {
    // No result, no charge: a file too large or empty is refused without using up one of the week's scans.
    refund();
    throw err;
  }
}

function withUsage(user, payload) {
  return { ...payload, usage: plans.usageSummary(A.uq.byId.get(user.id)).usage };
}

/**
 * A scan that can say what it is doing. A client that asks (Accept: application/x-ndjson) gets one line for each real
 * stage as it starts, then { result } or { error }; any other client gets plain JSON, as before. Nothing is written
 * before the first stage, so a refusal (no scans left, a bad request) keeps its status, and a scan answered from the
 * cache, with no stages to report, is plain JSON too.
 */
async function staged(req, res, work) {
  const wanted = /application\/x-ndjson/.test(String(req.headers.accept || ''));
  const onStage = (stage, extra) => {
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' });
    res.write(`${JSON.stringify({ stage, ...extra })}\n`);
  };
  try {
    const payload = await work(wanted ? onStage : undefined);
    if (res.headersSent) res.end(`${JSON.stringify({ result: payload })}\n`);
    else sendJson(res, 200, payload);
  } catch (err) {
    if (!res.headersSent) throw err;
    // The status line has gone: the failure travels as the last line, in the shape of any other error.
    const status = err.status || 500;
    if (status >= 500) console.error(`[error] ${req.method} ${String(req.url).replace(/[?#].*$/, '')}`, err);
    res.end(`${JSON.stringify({ error: { status, code: status >= 500 ? 'internal_error' : err.code, message: status >= 500 ? undefined : err.message } })}\n`);
  }
}

function cleanMail(body) {
  const m = (body && typeof body.email === 'object' && body.email) || body || {};
  return {
    from: String(m.from || '').slice(0, 320),
    fromName: String(m.fromName || '').slice(0, 200),
    fromAddress: String(m.fromAddress || '').slice(0, 320),
    replyTo: String(m.replyTo || '').slice(0, 320),
    subject: String(m.subject || '').slice(0, 500),
    body: String(m.body || '').slice(0, 20000),
    links: (Array.isArray(m.links) ? m.links : []).slice(0, 60).map((l) => ({ href: String((l && l.href) || '').slice(0, 2048), text: String((l && l.text) || '').slice(0, 300) })),
    ...attachmentList(m),
    // What QR codes in a screenshot of the email hold, read on the person's device. Never the picture.
    qr: (Array.isArray(m.qr) ? m.qr : []).slice(0, 5).map((t) => String(t || '').slice(0, 4096)).filter(Boolean),
    // Only the headers that say who sent it (the app picks them out): Authentication-Results, Received-SPF,
    // DKIM-Signature and Return-Path. Read in memory, never stored.
    headers: String(m.headers || '').slice(0, 16000),
    linksTruncated: m.linksTruncated === true || (Array.isArray(m.links) && m.links.length > 60)
  };
}

function register(router) {
  /* ---------------------------------------------------- manual link scan */

  router.post('/api/v1/scan/link', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`scan-minute:${user.id}`, 30, 60 * 1000, 'Too many scans in a minute. Wait a moment, then try again.');
    const body = await readJson(req);
    if (!body.url || typeof body.url !== 'string') throw new HttpError(400, 'missing_url', 'Paste a link to check');
    const url = typedUrl(body.url);
    if (!analyze(url)) throw new HttpError(400, 'bad_url', 'That is not a web address Sentinel can check');

    const plan = plans.planFor(user);
    // Fast: threat lists, the checklist and comparison. Delicate: all that, and the site researched too. Asked for by
    // the person; a client that does not ask gets the best its plan has, as before there were two.
    const scanMode = body.mode === 'fast' || body.mode === 'delicate' ? body.mode : (plan.features.research ? 'delicate' : 'fast');
    await staged(req, res, async (onStage) => {
      const verdict = await metered(user, scanMode === 'delicate' ? 'deepScans' : 'linkScans', () => engine.scanUrl(url, {
        userId: user.id,
        planId: plan.id,
        research: scanMode === 'delicate' && plan.features.research,
        threats: plan.features.virusMalwareOnLinks ? ALL : ['scam'],
        mode: 'manual',
        record: body.private !== true,   // asked for in a private window (the companion says so): not in the history
        onStage
      }), (v) => {
        // A delicate scan that researched nothing (a well-known, verified site skips research) is a fast scan: it is
        // counted as one while fast scans are left, and the delicate scan goes back.
        if (scanMode !== 'delicate' || v.researched) return true;
        try { plans.consume(user, 'linkScans'); return false; } catch { return true; }
      });
      if (lookalike(verdict)) week.bump(user.id, 'lookalikes');
      return withUsage(user, { verdict, scanMode });
    });
  });

  /* ------------------------------------------------------------ QR codes */

  // What a QR code holds, read from a picture on the person's own device: only the text arrives, never the picture.
  // Saying what a code does is not a scan and uses none of the week's scans; a link in it then goes through
  // /scan/link like any pasted link.
  router.post('/api/v1/scan/qr', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`scan-minute:${user.id}`, 30, 60 * 1000, 'Too many scans in a minute. Wait a moment, then try again.');
    const body = await readJson(req, 16 * 1024);
    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'missing_text', 'No QR code was read');
    sendJson(res, 200, { qr: classifyQr(body.text.slice(0, 4096)) });
  });

  /* ------------------------------------------ virus & malware scanner (URL) */

  router.post('/api/v1/scan/threat', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`scan-minute:${user.id}`, 30, 60 * 1000, 'Too many scans in a minute. Wait a moment, then try again.');
    const body = await readJson(req);
    const url = body.url && typedUrl(body.url);
    if (!url || !analyze(url)) throw new HttpError(400, 'bad_url', 'Paste a download link or web address to scan');

    const plan = plans.planFor(user);
    await staged(req, res, async (onStage) => {
      const verdict = await metered(user, 'fileScans', () => engine.scanUrl(url, {
        userId: user.id,
        planId: plan.id,
        research: plan.features.research,
        threats: ['virus', 'malware'],
        mode: 'manual',
        record: true,
        onStage
      }));
      return withUsage(user, { verdict });
    });
  });

  /* ----------------------------------------- virus & malware scanner (file) */

  router.post('/api/v1/scan/file', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`scan-minute:${user.id}`, 30, 60 * 1000, 'Too many scans in a minute. Wait a moment, then try again.');
    // A custom header makes this a non-simple request, so browsers preflight it.
    const rawName = req.headers['x-file-name'];
    if (!rawName) throw new HttpError(400, 'missing_name', 'Missing X-File-Name header');
    let name;
    try { name = decodeURIComponent(String(rawName)).replace(/[\\/\0]/g, '_').slice(0, 255); } catch { throw new HttpError(400, 'bad_name', 'Invalid file name'); }
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_FILE_BYTES) throw new HttpError(413, 'file_too_large', 'Files up to 25 MB can be scanned');

    const plan = plans.planFor(user);
    await staged(req, res, async (onStage) => {
      const verdict = await metered(user, 'fileScans', async () => {
        const buf = await readBody(req, MAX_FILE_BYTES);
        if (!buf.length) throw new HttpError(400, 'empty_file', 'That file is empty');
        if (onStage) onStage('inspect');
        return engine.scanUpload(buf, name, { userId: user.id, planId: plan.id, record: true });
      });
      return withUsage(user, { verdict });
    });
  });

  /* ------------------------------------------------- manual email scan (Max) */

  router.post('/api/v1/scan/email', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`scan-minute:${user.id}`, 30, 60 * 1000, 'Too many scans in a minute. Wait a moment, then try again.');
    const plan = plans.planFor(user);
    if (!plan.features.emailManual) {
      throw new HttpError(403, 'plan_required', 'Pasting emails in for a scan is part of Sentinel Max.', { needs: 'max', plan: plan.id });
    }
    // Allow the same bounded request size as live mail, including UTF-8 names.
    const mail = cleanMail(await readJson(req, 512 * 1024));
    if (!mail.from && !mail.fromAddress && !mail.body && !mail.subject && !mail.qr.length) throw new HttpError(400, 'empty_email', 'Paste the email you want checked');
    // A pasted email is researched (its links and sender): a delicate scan.
    await staged(req, res, async (onStage) => {
      const verdict = await metered(user, 'deepScans', () => engine.scanEmail(mail, { userId: user.id, planId: plan.id, research: true, mode: 'manual', record: true, onStage }));
      return withUsage(user, { verdict });
    });
  });

  /* ---------------------------------------------------- text message scan */

  // A text (SMS, WhatsApp, a DM), pasted in or read from a phone screenshot on the person's device. Judged by the same
  // rules as texts in Phone Link (scan/texts.js); its links are checked by their address and never opened, and on Pro and
  // up their sites' names are looked up (askedLinks). It is one fast link scan, on every plan. The message is
  // read in memory: not stored, not in the history, not logged.
  // A whole conversation can be pasted too: it is also read for the steps of a slow scam (scan/slowscam.js).
  router.post('/api/v1/scan/text', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`scan-minute:${user.id}`, 30, 60 * 1000, 'Too many scans in a minute. Wait a moment, then try again.');
    // A whole conversation, up to 40000 letters (the app sends its start and its newest part when it is longer).
    const body = await readJson(req, 256 * 1024);
    const text = String(body.text || '').slice(0, 40000);
    const from = String(body.from || '').slice(0, 80);
    if (!text.trim()) throw new HttpError(400, 'empty_text', 'Paste the text message you want checked');
    const plan = plans.planFor(user);
    await staged(req, res, async (onStage = () => {}) => {
      const result = await metered(user, 'linkScans', async () => {
        onStage('message');
        const r = texts.judgeText({ from, text });
        let done = 0;
        const total = r.links.length;
        if (total) onStage('links', { done, total });
        const verdicts = total ? await askedLinks(user, plan, r.links, texts.namesOf(text, r.links), {
          threats: plan.features.virusMalwareOnLinks ? ALL : ['scam'], mode: 'manual',
          onLink: () => onStage('links', { done: ++done, total })
        }) : [];
        const byUrl = {};
        for (const v of verdicts) byUrl[v.requested] = v;
        onStage('conversation');
        return { ...textanswer.answer({ from, text }, r, byUrl), records: recordsOf(verdicts) };
      });
      return withUsage(user, { text: result });
    });
  });

  /* --------------------------------------------------------- live scanning */

  router.post('/api/v1/live/batch', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    const urls = Array.isArray(body.urls) ? body.urls.map(String).filter((u) => u.length < 4096).slice(0, 60) : [];
    if (!urls.length) throw new HttpError(400, 'missing_urls', 'Provide urls: string[]');
    // Links found by the Windows app outside the browser (a text in Phone Link, a box drawn on the screen, the browser checkup, a copied link, the site a download came from)
    // are not browsing: they get the fast, private check against the lists and never spend live-scanning minutes.
    // Only the Windows app's own scanner, on the same computer, may ask this way: anywhere else it would be a way
    // around the live-scanning meter.
    if (UNMETERED.has(body.purpose) && local(req)) {
      security.rateLimit(`links:${user.id}`, 30, 60 * 1000, 'Too many links to check in a minute. Wait a moment, then try again.');
      const plan = plans.planFor(user);
      // "Check something on screen" is asked for by the person, so it may look up the sites' names (askedLinks). The others
      // run by themselves and ask nobody. Only the Windows app's own server takes that word, and never from a companion.
      const asked = body.purpose === 'screen' && config.deviceAccounts && req._session.kind !== 'extension';
      const verdicts = asked ? await askedLinks(user, plan, urls, namesFrom(body.names, urls), { threats: ALL, mode: 'live' })
        : await engine.scanUrls(urls, { userId: user.id, planId: plan.id, research: false, threats: ALL, mode: 'live', detail: 'compact', recordFlagged: false });
      const byUrl = {};
      for (const v of verdicts) byUrl[v.requested] = v;
      sendJson(res, 200, { byUrl, mode: 'fast', fellBack: null, researched: recordsOf(verdicts) !== null, live: liveUsage(user, plan), lookRev: lookRev(user) });
      return;
    }
    security.rateLimit(`live:${user.id}`, 240, 60 * 1000);
    // Only a request that will be answered counts as a minute of live scanning.
    const { plan, mode, fellBack } = plans.trackLive(user, body.mode, await nobodyThere());

    // A private window is protected like any other, and nothing about it is kept: flagged results normally go
    // into the person's history, these do not. Nor are its addresses sent to a registry: it gets the fast checks.
    const isPrivate = body.private === true;
    // `quick`: the first pass of a delicate scan. It is answered from the lists and the checklist alone (a few ms),
    // so marks appear at once; the researched pass follows and refines them. Both count as the same delicate minute.
    const research = mode === 'delicate' && plan.features.liveResearch && !isPrivate && body.quick !== true && body.ahead !== true;
    // `ahead`: results the page holds just out of view. Quick checks only, and kept out of the person's history and
    // totals: nobody has seen them. In view, each is asked for again as any other.
    const unseen = body.ahead === true;
    const started = Date.now();
    // What the results page showed for each address (its title, the search), and a hovered link's words: read, never
    // kept, never for a private window.
    const hints = {};
    if (!isPrivate && body.hints && typeof body.hints === 'object') {
      for (const u of urls) {
        const h = Object.prototype.hasOwnProperty.call(body.hints, u) ? body.hints[u] : null;
        if (h && typeof h === 'object') hints[u] = { title: String(h.title || '').slice(0, 200), query: String(h.query || '').slice(0, 200), text: String(h.text || '').slice(0, 120), facts: h.facts };
      }
    }
    const verdicts = await engine.scanUrls(urls, {
      userId: user.id, planId: plan.id, research, budgetMs: DELICATE_BUDGET_MS, threats: ALL, mode: 'live', detail: 'compact', recordFlagged: !isPrivate && !unseen, hints
    });
    // Counted once per link: a delicate scan's quick first pass is followed by the researched one. Never a private window.
    if (!isPrivate && !unseen && body.quick !== true) countLive(user.id, verdicts);
    const byUrl = {};
    for (const v of verdicts) byUrl[v.requested] = v;
    sendJson(res, 200, { byUrl, mode, fellBack, researched: research, tookMs: Date.now() - started, live: liveUsage(user, plan), lookRev: lookRev(user) });
  });

  /**
   * The companion has drawn its marks in the page its person is looking at: the Windows app's own stand back
   * (desktop/src/handover.js). Only on the app's embedded server, only from this computer, and only with a token given
   * to a companion: a web page has none, and a sign-in cookie is not enough. The page comes as a hash. Passed on, never kept.
   */
  router.post('/api/v1/live/drawn', async (req, res) => {
    if (!config.deviceAccounts || !process.parentPort || !local(req)) throw new HttpError(404, 'not_found', 'Not found');
    const user = A.requireAgreedUser(req);
    if (!req._session || req._session.kind !== 'extension') throw new HttpError(403, 'companion_only', 'Only the browser companion can say this');
    security.rateLimit(`drawn:${user.id}`, 240, 60 * 1000);
    const body = await readJson(req);
    const { page, browser, level } = body;
    const marks = {};
    for (const b of ['red', 'orange', 'yellow']) marks[b] = body.marks && body.marks[b];
    if (typeof page !== 'string' || !/^[0-9a-f]{64}$/.test(page) || !['chrome', 'msedge', 'brave', 'opera', 'firefox'].includes(browser)
      || !['all', 'risky', 'danger'].includes(level) || Object.values(marks).some((n) => !Number.isInteger(n) || n < 0)) throw new HttpError(400, 'bad_request', 'Not a page the companion marked');
    process.parentPort.postMessage({ type: 'drawn', page, browser, private: body.private === true, marks, level });
    sendJson(res, 200, { ok: true });
  });

  router.post('/api/v1/live/visit', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    const { url } = body;
    if (!url || !analyze(String(url))) throw new HttpError(400, 'bad_url', 'Not a web address');
    security.rateLimit(`visit:${user.id}`, 120, 60 * 1000);
    const away = await nobodyThere();
    let paid;
    try { paid = plans.trackLive(user, body.mode, away); } catch (err) {
      // The week's time is used up. A site on the lists is still named with the refusal, so its warning still comes.
      if (err.code === 'live_hours_exhausted') {
        const known = await engine.knownDanger(String(url), { userId: user.id, planId: plans.planFor(user).id, threats: ALL, mode: 'live', detail: 'compact' });
        if (known) {
          if (body.private !== true) countLive(user.id, [known]);
          err.extra = { ...err.extra, known };
        }
      }
      throw err;
    }
    const { plan, mode, fellBack } = paid;
    const research = mode === 'delicate' && plan.features.liveResearch && body.private !== true;
    const verdict = await engine.scanUrl(String(url), {
      userId: user.id, planId: plan.id, research, budgetMs: DELICATE_BUDGET_MS, threats: ALL, mode: 'live', detail: 'compact'
    });
    // Exposure alerts, when the person switched them on: a page that was not a likely or confirmed threat is
    // remembered as a keyed hash for 14 days, in case a list names it later. Never a page in a private window.
    const badge = verdict && verdict.overall && verdict.overall.badge;
    if (body.private !== true) countLive(user.id, [verdict]);
    if (body.remember === true && body.private !== true && badge !== 'red' && badge !== 'orange') {
      try { exposure.remember(user.id, String(url), now(), Number(body.tz)); } catch { /* best effort, like history */ }
    }
    // Your sites, while that is on: a clean page counts towards learning its site (mysites.js). Never a private window.
    if (body.learn === true && body.private !== true && !badge && local(req)) {
      try { mySites.seen(user.id, String(url), now(), Number(body.tz)); } catch { /* best effort */ }
    }
    // Before you pay: at a shop's checkout, a calm word when the shop's address is young or its age unknown. Uses only
    // what is already known (a delicate scan's lookup above, or an earlier one); nothing is looked up for it.
    const pay = payCheck(String(url), {
      verdict, checkout: body.checkout === true,
      mine: () => local(req) && mySites.list(user.id).some((s) => s.host === mySites.siteOf(String(url)))
    });
    // Pay pause: a page that sells gift cards or sends crypto, by its address or by what the client saw in its title
    // (body.paykind, only the kind). The client decides whether to pause (a recent sign).
    const paypage = payPage(String(url), verdict, body.paykind);
    sendJson(res, 200, { verdict, mode, fellBack, live: liveUsage(user, plan), lookRev: lookRev(user), ...(pay ? { pay } : {}), ...(paypage ? { paypage } : {}) });
  });

  /* ------------------------------------------------- exposure alerts */

  // Sites this account visited that a threat list named afterwards (scan/exposure.js), with what to do about each.
  router.get('/api/v1/live/exposures', (req, res) => {
    const user = A.requireAgreedUser(req);
    sendJson(res, 200, { items: exposure.list(user.id) });
  });

  router.post('/api/v1/live/exposures/notified', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    const hosts = (Array.isArray(body.hosts) ? body.hosts : []).slice(0, 50).map((h) => String(h).slice(0, 253));
    sendJson(res, 200, { ok: true, marked: exposure.markNotified(user.id, hosts) });
  });

  router.post('/api/v1/live/exposures/dismiss', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    sendJson(res, 200, { ok: exposure.dismiss(user.id, String(body.host || '').slice(0, 253)) });
  });

  // Switched off: every remembered visit goes at once.
  router.post('/api/v1/live/exposures/forget', async (req, res) => {
    const user = A.requireAgreedUser(req);
    await readJson(req);
    sendJson(res, 200, { ok: true, forgotten: exposure.forget(user.id) });
  });

  /* ------------------------------------------------------- your sites */

  // The sites this person uses, for look-alike checks (scan/mysites.js). Kept only by the app's own server on the
  // person's computer: asked from anywhere else, there is nothing to show and nothing is kept.
  router.get('/api/v1/my-sites', (req, res) => {
    const user = A.requireAgreedUser(req);
    sendJson(res, 200, { items: local(req) ? mySites.list(user.id) : [], learnDays: mySites.LEARN_DAYS });
  });

  router.post('/api/v1/my-sites/add', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    if (!local(req)) throw new HttpError(403, 'local_only', 'Your sites are kept by Sentinel on your own computer.');
    const site = mySites.add(user.id, String(body.host || '').slice(0, 300));
    if (!site) throw new HttpError(400, 'bad_site', 'That does not look like a web address. Try one like mycu.org.');
    sendJson(res, 200, { ok: true, host: site, items: mySites.list(user.id) });
  });

  router.post('/api/v1/my-sites/remove', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    mySites.remove(user.id, String(body.host || '').slice(0, 300));
    sendJson(res, 200, { ok: true, items: mySites.list(user.id) });
  });

  router.post('/api/v1/my-sites/forget', async (req, res) => {
    const user = A.requireAgreedUser(req);
    await readJson(req);
    sendJson(res, 200, { ok: true, forgotten: mySites.forget(user.id) });
  });

  router.post('/api/v1/live/email', async (req, res) => {
    const user = A.requireAgreedUser(req);
    if (!plans.planFor(user).features.emailLive) throw new HttpError(403, 'plan_required', 'Email protection is part of Sentinel Pro, Max and Ultimate.', { needs: 'pro' });
    security.rateLimit(`live-email:${user.id}`, 120, 60 * 1000);
    const body = await readJson(req, 512 * 1024);
    // Inbox rows get the quick checks (no research), so they count against fast time, never delicate hours.
    const { plan } = plans.trackLive(user, 'fast', await nobodyThere());
    const list = Array.isArray(body.emails) ? body.emails.slice(0, 50) : [body];
    const results = [];
    for (const item of list) {
      const mail = cleanMail(item);
      // An inbox row is a preview (sender name, subject, a line of text): no address, no links. Desktop clients say
      // so; anything that sends a whole message is checked as one.
      const verdict = await engine.scanEmail(mail, { userId: user.id, planId: plan.id, research: false, mode: 'live', detail: 'compact', preview: body.preview === true || (item && item.preview === true) });
      results.push({ key: String((item && item.key) || '').slice(0, 200), verdict });
    }
    sendJson(res, 200, { results, live: liveUsage(user, plan), lookRev: lookRev(user) });
  });

  /**
   * A new file on this computer: is its hash a known threat? On every plan, not metered. Only the comparison: watching
   * Downloads with its list and source check (desktop/src/downloads.js restart) stays with liveScanning.
   * list: false says there is no list to compare with (not downloaded yet), so the answer is no answer.
   */
  router.post('/api/v1/live/file-hash', async (req, res) => {
    const user = A.requireAgreedUser(req);
    // Not on a person's own computer: a folder of 300 files unpacked there would leave every program after it unchecked.
    if (!config.deviceAccounts) security.rateLimit(`file-hash:${user.id}`, 300, 60 * 60 * 1000);
    const { sha256 } = await readJson(req);
    if (!/^[a-f0-9]{64}$/i.test(String(sha256 || ''))) throw new HttpError(400, 'bad_hash', 'Provide a SHA-256 hex digest');
    const row = q.fileHash.get(String(sha256).toLowerCase());
    sendJson(res, 200, { known: Boolean(row), threat: row ? row.threat : null, name: row ? row.name : null, list: feeds.hasFiles() });
  });

  /**
   * The run guard: is a program that is running right now a known threat? On every plan, and with no account of one's
   * own (the app asks as this computer): stopping a virus that already runs does not wait for new terms to be accepted,
   * as file-hash does. Only the app's own server on this computer answers, with yes or no and the name.
   */
  router.post('/api/v1/live/running-hash', async (req, res) => {
    if (!config.deviceAccounts || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) throw new HttpError(404, 'not_found', 'Not found');
    A.requireUser(req);
    const { sha256 } = await readJson(req);
    if (!/^[a-f0-9]{64}$/i.test(String(sha256 || ''))) throw new HttpError(400, 'bad_hash', 'Provide a SHA-256 hex digest');
    const row = q.fileHash.get(String(sha256).toLowerCase());
    sendJson(res, 200, { known: Boolean(row), threat: row ? row.threat : null, name: row ? row.name : null, list: feeds.hasFiles() });
  });

  // Only the device's own server can look up member hashes. This accepts
  // no file names or contents and returns no digest or per-member history.
  router.post('/api/v1/live/archive-hashes', async (req, res) => {
    if (!config.deviceAccounts || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
      throw new HttpError(404, 'not_found', 'Not found');
    }
    A.requireAgreedUser(req);
    const { members } = await readJson(req, 12 * 1024);
    if (!Array.isArray(members) || !members.length || members.length > archiveLimits.members
      || members.some((hash) => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) {
      throw new HttpError(400, 'bad_hash', 'Provide a bounded list of SHA-256 digests');
    }
    for (const hash of new Set(members)) {
      const row = q.fileHash.get(hash);
      if (row) return sendJson(res, 200, { known: true, threat: row.threat, name: row.name });
    }
    sendJson(res, 200, { known: false, list: feeds.hasFiles() });
  });

  /* ------------------------------------------------ reports and overrides */

  router.post('/api/v1/report', async (req, res) => {
    const user = A.requireAgreedUser(req);
    security.rateLimit(`report:${user.id}`, 30, 60 * 60 * 1000);
    const body = await readJson(req);
    const parsed = analyze(String(body.url || ''));
    if (!parsed) throw new HttpError(400, 'bad_url', 'That does not look like a web address');

    const category = REPORT_CATEGORIES.has(body.category) ? body.category : 'other';
    const host = parsed.registrable;
    if (q.myReportFor.get(host, user.id)) throw new HttpError(409, 'already_reported', 'You have already reported this site. Thank you!');

    q.insertReport.run(A.id('rpt'), host, parsed.url.slice(0, 2048), user.id, category, String(body.note || '').slice(0, 500) || null, now());
    // Reports from distinct accounts only - one person cannot condemn a site alone.
    const total = q.countReports.get(host).n;
    const threat = category === 'malware' ? 'malware' : 'scam';
    const agreeing = eligibleReports(host)[threat];
    // A well-known site is never condemned by reports alone.
    const promoted = category !== 'false_alarm' && agreeing >= REPORTS_FOR_CONFIRMED && !q.allowlisted.get(host);
    if (promoted) q.promote.run(host, category, `Promoted after ${agreeing} ${threat} reports`, threat, now());
    engine.invalidate(host);
    security.audit('report', { userId: user.id, req, detail: host });
    sendJson(res, 201, { ok: true, host, reports: total, promoted });
  });

  router.post('/api/v1/sites/override', async (req, res) => {
    const user = A.requireAgreedUser(req);
    const body = await readJson(req);
    const parsed = analyze(String(body.url || body.host || ''));
    if (!parsed) throw new HttpError(400, 'bad_url', 'That does not look like a web address');
    if (body.action === 'clear') q.clearOverride.run(user.id, parsed.registrable);
    else if (body.action === 'allow' || body.action === 'block') q.setOverride.run(user.id, parsed.registrable, body.action, now());
    else throw new HttpError(400, 'bad_action', 'action must be allow, block or clear');
    // The Windows app keeps its answers about texts: it asks again (desktop/src/chatwatch.js). Which site is not said.
    if (config.deviceAccounts && process.parentPort) process.parentPort.postMessage({ type: 'site-marked' });
    sendJson(res, 200, { ok: true, host: parsed.registrable, action: body.action });
  });

  router.get('/api/v1/sites/overrides', (req, res) => {
    const user = A.requireAgreedUser(req);
    sendJson(res, 200, { overrides: q.listOverrides.all(user.id) });
  });

  /* ----------------------------------------------------------- public data */

  /** Confirmed hosts the extension can flag instantly, before any request. */
  router.get('/api/v1/intel', (req, res) => {
    const stamp = q.intelStamp.get();
    sendJson(res, 200, {
      version: `${stamp.n}-${stamp.t || 0}`,
      blocklist: q.intelBlock.all(),
      allowlist: q.intelAllow.all().map((r) => r.host)
    }, { 'Cache-Control': 'public, max-age=300' });
  });

  router.get('/api/v1/threat-stats', (req, res) => {
    sendJson(res, 200, {
      trackedThreats: q.threatCount.get().n,
      checks: figures.counts().checks,
      kinds: figures.counts().kinds,
      feeds: feeds.status().map((f) => ({ source: f.source, entries: f.entries, ok: Boolean(f.ok), fetchedAt: f.fetched_at }))
    }, { 'Cache-Control': 'public, max-age=600' });
  });
}

function liveUsage(user, plan) {
  return {
    usedMinutes: plans.liveMinutesUsed(user.id), limitMinutes: plan.limits.liveMinutes,
    fast: { usedMinutes: plans.fastMinutesUsed(user.id), limitMinutes: plan.limits.fastMinutes },
    resetsAt: plans.weekResetsAt()
  };
}

module.exports = { register };
