'use strict';
const { sendJson, HttpError, readJson } = require('../lib/http');
const A = require('../lib/auth');
const security = require('../lib/security');
const plans = require('../lib/plans');
const models = require('../lib/models');
const week = require('../lib/week');
const { db } = require('../lib/db');
const config = require('../config');
// The look's one table and its rules (record, merge): the same file the site, the Windows app and the companion load.
const Look = require('../../web/assets/js/look.js');

const q = {
  history: db.prepare('SELECT id, kind, target, mode, scam, virus, malware, kinds, created_at FROM scan_history WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?'),
  stats: db.prepare(`SELECT
      SUM(CASE WHEN scam IN ('suspicious','likely','confirmed') OR virus IN ('suspicious','likely','confirmed') OR malware IN ('suspicious','likely','confirmed') THEN 1 ELSE 0 END) AS flagged,
      SUM(CASE WHEN scam IN ('suspicious','likely','confirmed') THEN 1 ELSE 0 END) AS scams,
      SUM(CASE WHEN virus IN ('suspicious','likely','confirmed') THEN 1 ELSE 0 END) AS viruses,
      SUM(CASE WHEN malware IN ('suspicious','likely','confirmed') THEN 1 ELSE 0 END) AS malware,
      COUNT(*) AS total
    FROM scan_history WHERE user_id = ? AND created_at > ?`),
  forgetOne: db.prepare('DELETE FROM scan_history WHERE user_id = ? AND id = ?'),
  forgetAll: db.prepare('DELETE FROM scan_history WHERE user_id = ?'),
  look: db.prepare('SELECT look FROM users WHERE id = ?'),
  setLook: db.prepare('UPDATE users SET look = ? WHERE id = ?')
};

/**
 * Proof that the person, not just a borrowed session, is asking. An account with no password (Google only) must
 * have signed in within the last few minutes instead: a stolen session alone never sets a password, turns on 2FA
 * or deletes the account.
 */
const RECENT_SIGN_IN_MS = 10 * 60 * 1000;
async function requireRecentPassword(user, password, req) {
  if (!user.password_hash) {
    // Only a real sign-in counts. A token for the app or the companion is new the moment a session asks for one, so a
    // stolen session could otherwise mint its way past this.
    const at = req && req._session && req._session.kind === 'web' ? req._session.createdAt : 0;
    if (!at || Date.now() - at > RECENT_SIGN_IN_MS) throw new HttpError(401, 'reauth_required', 'For your safety, sign out and sign in again with Google, then try once more.');
    return;
  }
  // Every place that asks for the password again (change it, two-step setup, delete the account) shares one limit,
  // so none of them can be used to guess it.
  security.rateLimit(`password-check:${user.id}`, 10, 15 * 60 * 1000, 'Too many password attempts. Wait 15 minutes, then try again.');
  if (!(await A.verifyPassword(String(password || ''), user.password_hash))) {
    throw new HttpError(401, 'bad_credentials', 'Your current password is incorrect');
  }
}

function register(router) {
  router.get('/api/v1/plans', (req, res) => {
    sendJson(res, 200, { plans: plans.publicPlans(), billingMode: config.billingMode }, { 'Cache-Control': 'public, max-age=300' });
  });

  // The model picker: every released version by category, marked for this account's plan (models.js).
  router.get('/api/v1/models', async (req, res) => {
    const user = A.requireUser(req);
    // GitHub is waited for only while no list is known (a fresh install). A known list is answered at once and brought
    // up to date behind it: waiting on every six-hourly refresh held the first page after it for up to 3 s.
    if (!models.known()) await Promise.race([models.refresh(), new Promise((r) => setTimeout(r, 3000))]);
    sendJson(res, 200, models.catalogue(plans.planFor(user).id));
  });

  /*
   * The look, so a person's devices agree: light, dark or Auto, the accent, text size and spacing, each with when it was chosen. Each
   * setting comes from whichever device chose it last; a time from the future (a clock set wrong) counts as now.
   * Appearance only, a few dozen bytes; anything else sent is dropped. The Windows app's own account says so
   * (`computer`): it never claims to reach other devices.
   */
  const lookOf = (user) => { try { return Look.record(JSON.parse(q.look.get(user.id).look || 'null')); } catch { return Look.record(); } };
  const lookReply = (user, r) => ({ ...r, computer: Boolean(config.deviceAccounts && user.email === 'this-computer@sentinel.local') });
  router.get('/api/v1/account/look', (req, res) => {
    const user = A.requireUser(req);
    sendJson(res, 200, lookReply(user, lookOf(user)));
  });
  router.post('/api/v1/account/look', async (req, res) => {
    const user = A.requireUser(req);
    security.rateLimit(`look:${user.id}`, 60, 60 * 1000);
    const sent = Look.record(await readJson(req, 512));
    const now = Date.now();
    for (const k of Look.KEYS) sent.at[k] = Math.min(sent.at[k], now);
    const merged = Look.merge(lookOf(user), sent);
    q.setLook.run(JSON.stringify(merged), user.id);
    sendJson(res, 200, lookReply(user, merged));
  });

  router.get('/api/v1/account/usage', (req, res) => {
    const user = A.requireUser(req);
    sendJson(res, 200, plans.usageSummary(user));
  });

  router.get('/api/v1/account/history', (req, res) => {
    const user = A.requireUser(req);
    const since = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const s = q.stats.get(user.id, since);
    sendJson(res, 200, {
      stats: { total: s.total || 0, flagged: s.flagged || 0, scams: s.scams || 0, viruses: s.viruses || 0, malware: s.malware || 0 },
      // ?limit= asks for fewer (the overview shows 6); never more than 200.
      items: q.history.all(user.id, since, Math.min(200, Math.max(1, Number(new URL(req.url, 'http://x').searchParams.get('limit')) || 200)))
    });
  });

  // Deleting history: one entry ({ id }) or all of it ({ all: true }), older entries the page no longer shows included.
  router.post('/api/v1/account/history/delete', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    if (body.all !== true && !Number.isInteger(body.id)) throw new HttpError(400, 'bad_request', 'Say which entry to delete');
    const removed = body.all === true ? q.forgetAll.run(user.id).changes : q.forgetOne.run(user.id, body.id).changes;
    sendJson(res, 200, { ok: true, removed });
  });

  // A copy of everything the account holds, one entry per row of "What an account stores" in the Privacy Policy
  // (tests/export.test.js holds the two in step), and the two Windows-app memories the policy describes. Secrets go
  // out as whether they exist: never a password hash, a link, a 2FA secret or an AI key. POST, because it asks for the
  // password again: a borrowed session must not be able to take the history, the sign-in IPs and the security log.
  router.post('/api/v1/account/export', async (req, res) => {
    const user = A.requireUser(req);
    security.rateLimit(`export:${user.id}`, 5, 60 * 60 * 1000, 'You can download your data 5 times an hour. Try again later.');
    const body = await readJson(req);
    await requireRecentPassword(user, body.password, req);
    const all = (sql, ...args) => db.prepare(sql).all(user.id, ...args);
    const weekly = new Set([...week.SERVER, ...week.DESKTOP]);
    const counters = all('SELECT week, metric, used FROM usage_counters WHERE user_id = ? ORDER BY week, metric');
    const at = (t) => (t ? new Date(t).toISOString() : null);
    const rows = [
      ['Email address, first name, optional last name', { email: user.email, firstName: user.first_name, lastName: user.last_name || null, createdAt: at(user.created_at) }],
      ['Password, stored as a scrypt hash (never the password itself)', { set: Boolean(user.password_hash) }],
      ['Your theme (Auto, light or dark) and colour, and when you chose each', lookOf(user)],
      ['The date you confirmed you are 18+ and accepted the Terms, and which version', { ageConfirmedAt: at(user.age_confirmed_at), termsAcceptedAt: at(user.terms_accepted_at), termsVersion: user.terms_version || null }],
      ['Whether your email is confirmed, and one-time confirmation and reset links (stored hashed)', {
        emailConfirmedAt: at(user.email_verified_at),
        unusedLinks: all('SELECT COUNT(*) AS n FROM email_verifications WHERE user_id = ? AND used_at IS NULL')[0].n + all('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND used_at IS NULL')[0].n
      }],
      ['Plan and weekly usage counters', {
        plan: plans.planFor(user).id,
        counters: counters.filter((c) => !weekly.has(c.metric))
      }],
      ['Which minutes live scanning was on: times only, never an address', {
        delicate: all('SELECT minute FROM live_minutes WHERE user_id = ? ORDER BY minute').map((r) => at(r.minute * 60000)),
        fast: all('SELECT minute FROM fast_minutes WHERE user_id = ? ORDER BY minute').map((r) => at(r.minute * 60000))
      }],
      ["Weekly counts for Your week: numbers only, such as links checked or files quarantined", counters.filter((c) => weekly.has(c.metric))],
      ['Scan history: what was checked, when, and the result', all('SELECT kind, target, mode, scam, virus, malware, kinds, created_at FROM scan_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 20000')
        .map((r) => ({ ...r, created_at: at(r.created_at) }))],
      ['Sites you have trusted or blocked', all('SELECT host, action, created_at FROM overrides WHERE user_id = ? ORDER BY created_at').map((r) => ({ ...r, created_at: at(r.created_at) }))],
      ['Reports you file: the site, the link you reported, your category and any note', all('SELECT host, url, category, note, created_at FROM reports WHERE user_id = ? ORDER BY created_at').map((r) => ({ ...r, created_at: at(r.created_at) }))],
      ['Signed-in devices: browser name, IP address, last activity', all('SELECT kind, user_agent, ip, created_at, last_seen_at FROM sessions WHERE user_id = ? AND expires_at > ?', Date.now())
        .map((r) => ({ kind: r.kind, browser: r.user_agent, ip: r.ip, signedInAt: at(r.created_at), lastActive: at(r.last_seen_at) }))],
      ['Security log: sign-ins, password and 2FA changes, reports, plan changes, downloads of your data, with IP address', all('SELECT event, ip, detail, created_at FROM audit_log WHERE user_id = ? ORDER BY created_at DESC LIMIT 20000')
        .map((r) => ({ ...r, created_at: at(r.created_at) }))],
      ['Two-factor secret, encrypted', { on: Boolean(user.totp_enabled) }],
      ['API keys for optional AI assistants, encrypted with AES-256-GCM', all('SELECT provider, label, created_at FROM ai_connections WHERE user_id = ?').map((r) => ({ ...r, created_at: at(r.created_at) }))],
      ['Exposure alerts in the Windows app', {
        sitesRemembered: all('SELECT COUNT(*) AS n FROM visit_marks WHERE user_id = ?')[0].n,
        note: 'Each remembered site is a scrambled code that cannot be turned back into its address, so only the number is here.',
        found: all('SELECT host, threat, category, listed_at FROM exposures WHERE user_id = ?').map((r) => ({ ...r, listed_at: at(r.listed_at) }))
      }],
      ['Your sites in the Windows app', { sites: all('SELECT host, source, added_at FROM my_sites WHERE user_id = ?').map((r) => ({ ...r, added_at: at(r.added_at) })), stillLearning: all('SELECT COUNT(*) AS n FROM site_days WHERE user_id = ?')[0].n }]
    ];
    security.audit('data_exported', { userId: user.id, req });
    const day = new Date().toISOString().slice(0, 10);
    sendJson(res, 200, { exportedAt: new Date().toISOString(), from: config.brand.name, policy: `${config.brand.site}/privacy`, held: rows.map(([what, data]) => ({ what, data })) },
      { 'Content-Disposition': `attachment; filename="sentinel-data-${day}.json"` });
  });

  // Your week with Sentinel (week.js): the last four weeks, in numbers only.
  router.get('/api/v1/week', (req, res) => {
    const user = A.requireUser(req);
    sendJson(res, 200, week.summary(user.id));
  });

  // What the Windows app saw on this computer (files checked, a command stopped, ...), as numbers for this week.
  // Only the app's own server takes them, from the same computer: { counts: { files_checked: 3, ... } }.
  router.post('/api/v1/week/count', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req, 4 * 1024);
    if (!/^(127\.|::1$)/.test(String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''))) throw new HttpError(403, 'local_only', 'Only the Sentinel app on this computer can add to your week.');
    security.rateLimit(`week-count:${user.id}`, 60, 60 * 60 * 1000);
    const counts = body && typeof body.counts === 'object' && body.counts ? body.counts : {};
    let added = 0;
    for (const metric of week.DESKTOP) {
      const n = Number(counts[metric]);
      if (Number.isInteger(n) && n > 0 && n <= 100000) { week.bump(user.id, metric, n); added++; }
    }
    sendJson(res, 200, { ok: true, added });
  });

  router.post('/api/v1/account/name', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    const first = String(body.firstName || '').trim();
    const last = String(body.lastName || '').trim();
    if (!first || !A.validName(first)) throw new HttpError(400, 'validation_failed', 'Enter a valid first name', { errors: { firstName: 'Enter a valid first name' } });
    if (!A.validName(last)) throw new HttpError(400, 'validation_failed', 'Enter a valid last name', { errors: { lastName: 'Enter a valid last name' } });
    A.uq.updateName.run(first, last || null, user.id);
    sendJson(res, 200, { user: A.publicUser(A.uq.byId.get(user.id)) });
  });

  router.post('/api/v1/account/password', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    security.rateLimit(`pwchange:${user.id}`, 10, 60 * 60 * 1000);
    await requireRecentPassword(user, body.currentPassword, req);
    const problem = security.passwordProblem(body.newPassword, { email: user.email, firstName: user.first_name });
    if (problem) throw new HttpError(400, 'validation_failed', problem, { errors: { newPassword: problem } });
    if (await security.breachedPassword(body.newPassword)) throw new HttpError(400, 'validation_failed', security.BREACHED, { errors: { newPassword: security.BREACHED } });

    A.setPassword(user.id, await A.hashPassword(String(body.newPassword)));   // signs out everywhere else
    security.audit('password_changed', { userId: user.id, req });
    // The replacement session keeps the choice made at sign-in.
    const stay = req._session ? req._session.persistent : false;
    const { token, persistent } = A.createSession(user.id, req, { staySignedIn: stay });
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': A.sessionCookie(token, { persistent }) });
  });

  /* ---------------------------------------------------------------- 2FA */

  router.post('/api/v1/account/2fa/setup', async (req, res) => {
    const user = A.requireUser(req);
    if (user.totp_enabled) throw new HttpError(409, 'already_enabled', 'Two-factor authentication is already on');
    const secret = security.newTotpSecret();
    A.uq.setTotp.run(A.encryptSecret(secret), 0, user.id);
    sendJson(res, 200, { secret, uri: security.totpUri(secret, user.email) });
  });

  router.post('/api/v1/account/2fa/enable', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    security.rateLimit(`2fa-enable:${user.id}`, 10, 15 * 60 * 1000);
    if (!user.totp_secret || user.totp_enabled) throw new HttpError(400, 'no_setup', 'Start two-factor setup first');
    // Turning 2FA on signs every other device out: a stolen session must not be able to lock the owner out with it.
    await requireRecentPassword(user, body.password, req);
    const counter = security.verifyTotp(A.decryptSecret(user.totp_secret), body.code, 0);
    if (counter === null) throw new HttpError(400, 'bad_code', 'That code is not correct. Check that the clock on the device with your authenticator app is right.');
    A.uq.setTotp.run(user.totp_secret, 1, user.id);
    A.uq.totpUsed.run(counter, user.id);
    A.sq.delOthers.run(user.id, req._sessionHash || '');
    security.audit('2fa_enabled', { userId: user.id, req });
    sendJson(res, 200, { ok: true, user: A.publicUser(A.uq.byId.get(user.id)) });
  });

  router.post('/api/v1/account/2fa/disable', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    security.rateLimit(`2fa-disable:${user.id}`, 10, 15 * 60 * 1000);
    if (!user.totp_enabled) throw new HttpError(400, 'not_enabled', 'Two-factor authentication is not on');
    // A code alone is not enough: someone holding a signed-in device and the phone must also know the password.
    await requireRecentPassword(user, body.password, req);
    const counter = security.verifyTotp(A.decryptSecret(user.totp_secret), body.code, user.totp_last_counter);
    if (counter === null) throw new HttpError(400, 'bad_code', 'That code is not correct');
    A.uq.setTotp.run(null, 0, user.id);
    security.audit('2fa_disabled', { userId: user.id, req });
    sendJson(res, 200, { ok: true, user: A.publicUser(A.uq.byId.get(user.id)) });
  });

  /* ----------------------------------------------------------- sessions */

  router.get('/api/v1/account/sessions', (req, res) => {
    const user = A.requireUser(req);
    const sessions = A.sq.list.all(user.id, Date.now()).map((s) => ({
      // A handle for "sign this one out". It is a hash of the token, never the token.
      id: s.token_hash,
      current: s.token_hash === req._sessionHash,
      staySignedIn: s.persistent !== 0,
      expiresAt: s.expires_at,
      kind: s.kind,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      device: describeAgent(s.user_agent),
      ip: s.ip ? s.ip.replace(/(\d+\.\d+)\.\d+\.\d+$/, '$1.x.x') : null
    }));
    // The last password changes, newest first, so one the person did not make is seen.
    const passwords = db.prepare("SELECT created_at AS at, detail FROM audit_log WHERE user_id = ? AND event IN ('password_changed', 'password_reset') ORDER BY created_at DESC LIMIT 3").all(user.id)
      .map((p) => ({ at: p.at, inApp: p.detail === 'in the Windows app' }));
    sendJson(res, 200, { sessions, passwords });
  });

  /** Sign out exactly one session. Every other session of the account is untouched. */
  router.post('/api/v1/account/sessions/revoke', async (req, res) => {
    const user = A.requireUser(req);
    const { id } = await readJson(req);
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new HttpError(400, 'bad_session', 'Unknown session');
    const removed = A.sq.delOne.run(user.id, id).changes;
    if (!removed) throw new HttpError(404, 'bad_session', 'That session has already ended');
    security.audit('session_revoked', { userId: user.id, req });
    const self = id === req._sessionHash;
    sendJson(res, 200, { ok: true, signedOut: self }, self ? { 'Set-Cookie': A.clearCookie() } : undefined);
  });

  router.post('/api/v1/account/sessions/revoke-others', (req, res) => {
    const user = A.requireUser(req);
    A.sq.delOthers.run(user.id, req._sessionHash || '');
    security.audit('sessions_revoked', { userId: user.id, req });
    sendJson(res, 200, { ok: true });
  });

  router.post('/api/v1/account/delete', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    await requireRecentPassword(user, body.password, req);
    if (String(body.confirm || '') !== 'DELETE') throw new HttpError(400, 'confirm_required', 'Type DELETE to confirm');
    // A deleted account leaves no address behind: only a fingerprint that matches it if the same person writes in.
    const fingerprint = require('crypto').createHash('sha256').update(String(user.email).toLowerCase()).digest('hex').slice(0, 16);
    // The security log keeps what happened, but no longer whose account it was or where they signed in from.
    db.prepare('UPDATE audit_log SET user_id = NULL, ip = NULL WHERE user_id = ?').run(user.id);
    security.audit('account_deleted', { detail: `email sha256 ${fingerprint}` });
    A.uq.remove.run(user.id);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': A.clearCookie() });
  });

  /* ------------------------------------------------------- age + terms */

  /**
   * Accounts created through Google, or before the current Terms, confirm
   * age and accept the Terms here before using the app. Both must be an
   * explicit true; the timestamps and terms version are what get stored.
   */
  router.post('/api/v1/account/accept-terms', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    const errors = {};
    if (body.ageConfirmed !== true) errors.ageConfirmed = 'You must confirm that you are at least 18 years old';
    if (body.termsAccepted !== true) errors.termsAccepted = 'You must accept the Terms and the Privacy Policy';
    if (Object.keys(errors).length) throw new HttpError(400, 'validation_failed', 'Both confirmations are required', { errors });
    const t = Date.now();
    A.uq.acceptTerms.run(user.age_confirmed_at || t, t, A.TERMS_VERSION, user.id);
    security.audit('terms_accepted', { userId: user.id, req, detail: A.TERMS_VERSION });
    sendJson(res, 200, { user: A.publicUser(A.uq.byId.get(user.id)) });
  });

  /* ------------------------------------------------------------ billing */

  router.post('/api/v1/billing/plan', async (req, res) => {
    const user = A.requireUser(req);
    const body = await readJson(req);
    if (config.billingMode !== 'demo') {
      throw new HttpError(501, 'billing_unavailable', 'Paid plans are not on sale yet, and nobody is charged.');
    }
    plans.setPlan(user.id, String(body.plan || ''));
    security.audit('plan_changed', { userId: user.id, req, detail: body.plan });
    sendJson(res, 200, { user: A.publicUser(A.uq.byId.get(user.id)), ...plans.usageSummary(A.uq.byId.get(user.id)) });
  });
}

function describeAgent(ua = '') {
  const s = String(ua);
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : /Electron|Sentinel/.test(s) ? 'Sentinel app' : 'Browser';
  const os = /Windows/.test(s) ? 'Windows' : /Mac OS X/.test(s) ? 'macOS' : /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

module.exports = { register };
