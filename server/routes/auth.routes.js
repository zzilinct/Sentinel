'use strict';
const { sendJson, send, HttpError, readJson, parseUrl } = require('../lib/http');
const A = require('../lib/auth');
const security = require('../lib/security');
const plans = require('../lib/plans');
const config = require('../config');
const crypto = require('crypto');
const mailer = require('../lib/mailer');
const { db } = require('../lib/db');
// The look's one table and its reader, the same file the site, the Windows app and the companion load.
const Look = require('../../web/assets/js/look.js');

const resets = {
  insert: db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
  get: db.prepare('SELECT * FROM password_resets WHERE token_hash = ?')
};

const verifications = {
  insert: db.prepare('INSERT INTO email_verifications (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
  get: db.prepare('SELECT * FROM email_verifications WHERE token_hash = ?'),
  use: db.prepare('UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
};

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Until the address is confirmed, whoever reads the mail may not be who typed the name, so it is left out.
const hello = (user) => (user.email_verified_at ? `Hi ${user.first_name},` : 'Hello,');

/**
 * Issue a 24-hour, single-use verification link and email it. Returns what
 * happened so the client never claims a message went out when it didn't.
 */
async function sendVerification(user, req) {
  if (!config.mailConfigured) return 'unavailable';
  const token = crypto.randomBytes(32).toString('base64url');
  verifications.insert.run(A.sha256(token), user.id, Date.now(), Date.now() + 24 * 60 * 60 * 1000);
  const link = `${config.publicOrigin}/verify?token=${token}`;
  const result = await mailer.send({
    to: user.email,
    subject: 'Confirm your Sentinel email address',
    spend: 'confirm',
    text: `${hello(user)}

Confirm this is your email address to finish setting up Sentinel. The link works once and expires in 24 hours:

${link}

If you didn't create a Sentinel account, you can ignore this email.`,
    html: mailer.layout('Confirm your email address', `<p style="color:#b9b6ae;line-height:1.6;margin:0 0 24px">${escapeHtml(hello(user))} confirm this is your email address to finish setting up Sentinel. The link works once and expires in 24 hours.</p>
      <a href="${link}" style="display:inline-block;background:${mailer.GOLD};color:#16130b;text-decoration:none;font-weight:600;padding:13px 22px;border-radius:11px">Confirm email address</a>
      <p style="color:#86847e;font-size:13px;line-height:1.6;margin:24px 0 0">Didn't create a Sentinel account? Ignore this email.</p>`)
  });
  security.audit('verification_sent', { userId: user.id, req, detail: result.ok ? 'ok' : result.reason });
  return result.ok ? 'sent' : 'failed';
}

function register(router) {
  router.get('/api/v1/auth/config', (req, res) => {
    sendJson(res, 200, {
      googleEnabled: config.google.enabled,
      billingMode: config.billingMode,
      origin: config.publicOrigin,
      verificationAvailable: config.mailConfigured,
      researchAvailable: config.researchEnabled,
      termsVersion: A.TERMS_VERSION,
      // For Settings, Help: the version this server runs and who answers when Sentinel is wrong. The mailbox only once
      // its domain is live (brand.json launched); until then Help points to the GitHub page, where a message arrives.
      version: require('../../package.json').version,
      supportEmail: config.brand.supportEmail,
      plans: plans.publicPlans()
    });
  });

  router.post('/api/v1/auth/signup', async (req, res) => {
    const ip = security.visitor(req);
    security.rateLimit(`signup:${ip}`, config.isTest ? 10000 : 8, 60 * 60 * 1000, 'Too many accounts created from this network. Try again later.');
    const clean = A.validateSignup(await readJson(req));
    if (await security.breachedPassword(clean.password)) throw new HttpError(400, 'validation_failed', security.BREACHED, { errors: { password: security.BREACHED } });
    const user = await A.createUser(clean);
    security.audit('signup', { userId: user.id, req });
    // 'sent' | 'failed' | 'unavailable' - the client only says an email went out when one did.
    const verification = await sendVerification(user, req);
    // Creating an account does not sign anyone in. The account is on disk; the
    // next step is the sign-in page, where "stay signed in" is the person's choice.
    sendJson(res, 201, { user: A.publicUser(user), verification, next: '/login' });
  });

  /* ------------------------------------------------------ email verification */

  router.post('/api/v1/auth/verify', async (req, res) => {
    const body = await readJson(req);
    security.rateLimit(`verify:${security.visitor(req)}`, 30, 60 * 60 * 1000);
    const row = verifications.get.get(A.sha256(String(body.token || '')));
    if (!row || row.used_at || row.expires_at < Date.now()) {
      throw new HttpError(400, 'verify_invalid', 'This verification link has expired or was already used. Request a new one from Security settings.');
    }
    const user = A.uq.byId.get(row.user_id);
    if (!user) throw new HttpError(400, 'verify_invalid', 'This verification link is no longer valid.');
    A.uq.markVerified.run(Date.now(), user.id);
    verifications.use.run(Date.now(), user.id);
    security.audit('email_verified', { userId: user.id, req });
    sendJson(res, 200, { ok: true, user: A.publicUser(A.uq.byId.get(user.id)) });
  });

  router.post('/api/v1/auth/verify/resend', async (req, res) => {
    const user = A.requireUser(req);
    security.rateLimit(`verify-resend:${user.id}`, 3, 60 * 60 * 1000, 'You can request three verification emails an hour.');
    if (user.email_verified_at) { sendJson(res, 200, { verification: 'already' }); return; }
    sendJson(res, 200, { verification: await sendVerification(user, req) });
  });

  router.post('/api/v1/auth/login', async (req, res) => {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
    const ip = security.visitor(req);
    security.rateLimit(`login:ip:${ip}`, config.isTest ? 10000 : 30, 15 * 60 * 1000, 'Too many sign-in attempts. Please wait a few minutes.');
    security.rateLimit(`login:email:${email}`, 12, 15 * 60 * 1000, 'Too many sign-in attempts. Please wait a few minutes.');

    const user = await A.checkPassword(email, String(body.password || ''), req);
    // Only an explicit true keeps the session after the browser closes.
    const staySignedIn = body.staySignedIn === true;

    if (user.totp_enabled) {
      const challenge = A.createChallenge(user.id, A.safeNext(body.next), { staySignedIn });
      sendJson(res, 200, { twoFactorRequired: true, challenge });
      return;
    }
    security.audit('login', { userId: user.id, req, detail: staySignedIn ? 'stay signed in' : 'this browser session' });
    const { token, persistent } = A.createSession(user.id, req, { staySignedIn });
    sendJson(res, 200, { user: A.publicUser(A.uq.byId.get(user.id)), staySignedIn: persistent }, { 'Set-Cookie': A.sessionCookie(token, { persistent }) });
  });

  router.post('/api/v1/auth/login/2fa', async (req, res) => {
    const body = await readJson(req);
    security.rateLimit(`2fa:${security.visitor(req)}`, 20, 15 * 60 * 1000);
    const { user, next, staySignedIn } = A.completeChallenge(body.challenge, body.code);
    security.audit('login_2fa', { userId: user.id, req });
    const { token, persistent } = A.createSession(user.id, req, { staySignedIn });
    sendJson(res, 200, { user: A.publicUser(A.uq.byId.get(user.id)), next, staySignedIn: persistent }, { 'Set-Cookie': A.sessionCookie(token, { persistent }) });
  });

  /* ------------------------------------------------------ password reset */

  router.post('/api/v1/auth/forgot', async (req, res) => {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
    security.rateLimit(`forgot:ip:${security.visitor(req)}`, 10, 60 * 60 * 1000, 'Too many reset requests. Please try again later.');
    security.rateLimit(`forgot:email:${email}`, 3, 60 * 60 * 1000, 'Too many reset requests. Please try again later.');

    const user = A.uq.byEmail.get(email);
    if (user) {
      const token = crypto.randomBytes(32).toString('base64url');
      resets.insert.run(A.sha256(token), user.id, Date.now(), Date.now() + 30 * 60 * 1000);
      const link = `${config.publicOrigin}/reset?token=${token}`;
      await mailer.send({
        to: user.email,
        subject: 'Reset your Sentinel password',
        text: `${hello(user)}\n\nUse this link to choose a new Sentinel password. It expires in 30 minutes and works once:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email: your password hasn't changed.`,
        html: mailer.layout('Reset your password', `<p style="color:#b9b6ae;line-height:1.6;margin:0 0 24px">${escapeHtml(hello(user))} use the button below to choose a new password. The link expires in 30 minutes and works once.</p>
          <a href="${link}" style="display:inline-block;background:${mailer.GOLD};color:#16130b;text-decoration:none;font-weight:600;padding:13px 22px;border-radius:11px">Choose a new password</a>
          <p style="color:#86847e;font-size:13px;line-height:1.6;margin:24px 0 0">Didn't ask for this? Ignore this email. Your password hasn't changed.</p>`)
      });
      security.audit('password_reset_requested', { userId: user.id, req });
    } else {
      // Spend similar time either way so the response can't reveal which emails have accounts.
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 120));
    }
    sendJson(res, 200, { ok: true, message: 'If an account exists for that email, a reset link is on its way.' });
  });

  router.post('/api/v1/auth/reset', async (req, res) => {
    const body = await readJson(req);
    security.rateLimit(`reset:${security.visitor(req)}`, 20, 60 * 60 * 1000);
    const row = resets.get.get(A.sha256(String(body.token || '')));
    if (!row || row.used_at || row.expires_at < Date.now()) {
      throw new HttpError(400, 'reset_invalid', 'This reset link has expired or was already used. Request a new one.');
    }
    const user = A.uq.byId.get(row.user_id);
    if (!user) throw new HttpError(400, 'reset_invalid', 'This reset link is no longer valid.');
    const problem = security.passwordProblem(body.password, { email: user.email, firstName: user.first_name });
    if (problem) throw new HttpError(400, 'validation_failed', problem, { errors: { password: problem } });
    if (await security.breachedPassword(body.password)) throw new HttpError(400, 'validation_failed', security.BREACHED, { errors: { password: security.BREACHED } });

    A.setPassword(user.id, await A.hashPassword(String(body.password)));
    // The link came through the mailbox, which confirms the address. Where it was not confirmed before, two-step
    // sign-in was set up by someone who never showed the address is theirs, and the mailbox's owner has no code for it.
    // In the Windows app no link comes by mail (device-reset below): the address stays unconfirmed and the code is still asked.
    if (!user.email_verified_at && !config.deviceAccounts) {
      A.uq.setTotp.run(null, 0, user.id);
      A.uq.markVerified.run(Date.now(), user.id);
    }
    A.uq.touch.run(user.last_login_at || Date.now(), user.id);   // clears any lockout
    security.audit('password_reset', { userId: user.id, req, detail: config.deviceAccounts ? 'in the Windows app' : null });
    sendJson(res, 200, { ok: true });
  });

  /**
   * A reset link for the Windows app itself, once Windows has confirmed who is asking (desktop/src/passwordreset.js).
   * Only the app knows the key of this start, so a web page, an add-on, another program or another Windows account gets
   * the same refusal whatever address it names. Unlike the device account, no key means no link on any server.
   */
  router.post('/api/v1/auth/device-reset', async (req, res) => {
    if (!config.deviceAccounts) throw new HttpError(404, 'not_found', 'Not found');
    if (!['127.0.0.1', '::1'].includes(security.clientIp(req)) || !security.sameSecret(req.headers['x-sentinel-device'], config.deviceKey)) throw new HttpError(403, 'app_only', 'Only the Sentinel app can ask for this');
    const user = A.uq.byEmail.get(String((await readJson(req)).email || '').trim().toLowerCase());
    // The computer's own account has no password and never gets one.
    if (!user || user.email === A.DEVICE_EMAIL) { sendJson(res, 200, { token: null }); return; }
    const token = crypto.randomBytes(32).toString('base64url');
    resets.insert.run(A.sha256(token), user.id, Date.now(), Date.now() + 10 * 60 * 1000);
    security.audit('password_reset_requested', { userId: user.id, req, detail: 'in the Windows app' });
    sendJson(res, 200, { token });
  });

  router.post('/api/v1/auth/logout', (req, res) => {
    const user = A.currentUser(req);
    A.destroySession(req);
    if (user) security.audit('logout', { userId: user.id, req });
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': A.clearCookie() });
  });

  router.get('/api/v1/auth/me', (req, res) => {
    const user = A.currentUser(req);
    if (!user) {
      // ?optional=1: the public pages only ask whether someone is signed in, and a 401 there shows in every visitor's
      // console as a failed load. Everyone else still gets the 401 they act on.
      if (parseUrl(req).searchParams.get('optional') === '1') { sendJson(res, 200, { user: null }); return; }
      sendJson(res, 401, { error: { code: 'unauthenticated', message: 'Not signed in' } });
      return;
    }
    const cookie = A.refreshedCookie(req);
    sendJson(res, 200, { user: A.publicUser(user), ...plans.usageSummary(user) }, cookie ? { 'Set-Cookie': cookie } : undefined);
  });

  /**
   * Long-lived token for the browser extension or desktop app. Only issued to a
   * signed-in browser session making a same-origin request.
   */
  router.post('/api/v1/auth/client-token', async (req, res) => {
    const user = A.requireUser(req);
    if ((req.headers.authorization || '').startsWith('Bearer ')) {
      throw new HttpError(403, 'session_required', 'Client tokens can only be issued from a signed-in browser session');
    }
    // From Sentinel's own pages only (the connect page hands the token to the companion). An extension asking with
    // the person's cookie could be any extension, so it is told to use the connect page instead.
    if (security.isExtensionOrigin(req.headers.origin || '')) {
      throw new HttpError(403, 'use_connect_page', 'Open the Sentinel connect page to pair this add-on');
    }
    const body = await readJson(req);
    const kind = body.client === 'desktop' ? 'desktop' : 'extension';
    security.rateLimit(`client-token:${user.id}`, 20, 60 * 60 * 1000);
    const { token, expiresAt } = A.createSession(user.id, req, { kind });
    security.audit('client_token', { userId: user.id, req, detail: kind });
    sendJson(res, 200, { token, expiresAt, user: A.publicUser(user) });
  });

  /**
   * The account for this computer. Only the desktop app's embedded server
   * offers this, only to the machine it runs on, and it always answers with
   * the same account, so there is nothing to set up and nothing to remember.
   */
  router.post('/api/v1/auth/device', async (req, res) => {
    if (!config.deviceAccounts) throw new HttpError(404, 'not_found', 'Not found');
    const ip = security.clientIp(req);
    if (!['127.0.0.1', '::1', 'localhost'].includes(ip)) throw new HttpError(403, 'local_only', 'Device accounts are for this computer only');
    // Only the app itself. The CORS rules let any installed extension and the public site call this server, and the
    // token in the answer reads this computer's history and sites.
    // The app makes a key at each start and hands it to this server alone (desktop/src/server.js). In production no
    // key means no token; a development server without one still answers.
    if ((config.deviceKey || config.isProd) && !security.sameSecret(req.headers['x-sentinel-device'], config.deviceKey)) throw new HttpError(403, 'app_only', 'Only the Sentinel app can ask for this');
    const origin = req.headers.origin || '';
    if (security.isExtensionOrigin(origin) || origin === config.brand.origin) throw new HttpError(403, 'local_only', 'Device accounts are for this computer only');
    const email = A.DEVICE_EMAIL;
    let user = A.uq.byEmail.get(email);
    if (!user) {
      user = await A.createUser({ email, password: null, firstName: 'This', lastName: 'computer', emailVerified: true, ageConfirmed: false, termsAccepted: false });
      // Pre-launch: live protection is what the app is for, so the computer's
      // account gets it. When billing goes live this becomes the free plan.
      if (config.billingMode === 'demo') plans.setPlan(user.id, 'pro');
      user = A.uq.byId.get(user.id);
      security.audit('device_account', { userId: user.id, req });
    }
    const { token, expiresAt } = A.createSession(user.id, req, { kind: 'desktop' });
    // The app asks once and keeps its token; anything beyond a handful is left over
    // from reinstalls and test runs. Keep the newest few.
    A.db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
      (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 5)`).run(user.id, user.id);
    sendJson(res, 200, { token, expiresAt, user: A.publicUser(user) });
  });

  /**
   * The look the person chose in the Windows app (light, dark or Auto, and the accent), for the companion's popup.
   * Only the app's embedded server offers it, only to this computer. It reads no cookie and no token and says only
   * the look (look.js record: theme, accent, text size, spacing) and when each was chosen, so the 1.19.2 rules stand: an extension origin is answered without credentials (corsHeaders),
   * and nothing here reaches the account.
   */
  router.get('/api/v1/look', (req, res) => {
    const file = process.env.SENTINEL_LOOK_FILE;
    if (!config.deviceAccounts || !file) throw new HttpError(404, 'not_found', 'Not found');
    if (!['127.0.0.1', '::1', 'localhost'].includes(security.clientIp(req))) throw new HttpError(403, 'local_only', 'This is for this computer only');
    let saved = null;
    try { saved = JSON.parse(require('fs').readFileSync(file, 'utf8')); } catch { /* not chosen yet: Auto and Gold */ }
    sendJson(res, 200, Look.record(saved));
  });

  router.get('/api/v1/auth/google/start', (req, res) => {
    security.rateLimit(`google:${security.visitor(req)}`, 30, 15 * 60 * 1000);
    const q = parseUrl(req).searchParams;
    // The sign-in page's "stay signed in" box travels with the OAuth state.
    const { url, cookie } = A.googleAuthUrl(q.get('next'), { staySignedIn: q.get('stay') === '1' });
    send(res, 302, null, { Location: url, 'Set-Cookie': cookie });
  });

  router.get('/api/v1/auth/google/callback', async (req, res) => {
    const params = parseUrl(req).searchParams;
    if (params.get('error')) {
      send(res, 302, null, { Location: `/login?error=${encodeURIComponent(String(params.get('error')).slice(0, 40))}` });
      return;
    }
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) throw new HttpError(400, 'missing_code', 'Google sign-in did not complete');

    const { claims, nextUrl, staySignedIn } = await A.googleExchange(code, state, req);
    const user = await A.upsertGoogleUser(claims, A.currentUser(req));
    const done = A.googleStateCookie('');
    if (user.totp_enabled) {
      const challenge = A.createChallenge(user.id, nextUrl, { staySignedIn });
      send(res, 302, null, { Location: `/login?mfa=${encodeURIComponent(challenge)}`, 'Set-Cookie': done });
      return;
    }
    security.audit('login_google', { userId: user.id, req });
    const { token, persistent } = A.createSession(user.id, req, { staySignedIn });
    send(res, 302, null, { Location: A.safeNext(nextUrl), 'Set-Cookie': [A.sessionCookie(token, { persistent }), done] });
  });
}

module.exports = { register };
