'use strict';
/** Accounts, sessions, password hashing, lockout, 2FA, Google OAuth, secret storage. */
const crypto = require('crypto');
const { promisify } = require('util');
const { db, now } = require('./db');
const config = require('../config');
const { HttpError, serializeCookie, parseCookies } = require('./http');
const security = require('./security');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 128 * 1024 * 1024 };
// __Host- cookies must be Secure, host-only and Path=/ - browsers enforce it.
const COOKIE = config.secureCookies ? '__Host-sentinel_session' : 'sentinel_session';
const LOCK_AFTER = 8;

/* ------------------------------------------------------------- primitives */

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

async function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(plain, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(plain, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, N, r, p, saltB64, keyB64] = stored.split('$');
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(String(plain), Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(expected, actual);
}

// Burn the same CPU for unknown emails so response timing can't reveal accounts.
const DUMMY_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/* ------------------------------------------------ encrypted secret storage */

const secretKey = crypto.createHash('sha256').update(config.secret + ':aes').digest();

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}

function decryptSecret(blob) {
  const [ivB64, tagB64, dataB64] = String(blob).split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

/* ------------------------------------------------------------- validation */

const EMAIL_RX = /^[^\s@<>()[\]\\,;:"]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;

/** Bump when the Terms change materially; accounts record the version they accepted. */
const TERMS_VERSION = '2026-09-17';

/** A first or last name as people write them. Names are shown in emails, so nothing a mail program turns into a link. */
function validName(name) {
  return name.length <= 60 && !/[<>/:\\@\p{Cc}]/u.test(name) && !/[\p{L}\d]\.[\p{L}\d]{2}/u.test(name);
}

function validateSignup({ email, password, firstName, lastName, ageConfirmed, termsAccepted }) {
  const errors = {};
  email = String(email || '').trim().toLowerCase();
  firstName = String(firstName || '').trim();
  lastName = String(lastName || '').trim();

  if (!EMAIL_RX.test(email) || email.length > 254) errors.email = 'Enter a valid email address';
  if (!firstName) errors.firstName = 'First name is required';
  else if (!validName(firstName)) errors.firstName = 'Enter a valid first name';
  if (!validName(lastName)) errors.lastName = 'Enter a valid last name';

  const problem = security.passwordProblem(password, { email, firstName });
  if (problem) errors.password = problem;

  // Both must be an explicit true from the form, never a default.
  if (ageConfirmed !== true) errors.ageConfirmed = 'You must confirm that you are at least 18 years old';
  if (termsAccepted !== true) errors.termsAccepted = 'You must accept the Terms and the Privacy Policy';

  if (Object.keys(errors).length) throw new HttpError(400, 'validation_failed', 'Please fix the highlighted fields', { errors });
  return { email, password: String(password), firstName, lastName: lastName || null, ageConfirmed: true, termsAccepted: true };
}

/* ------------------------------------------------------------------ users */

const uq = {
  byEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  byId: db.prepare('SELECT * FROM users WHERE id = ?'),
  byGoogle: db.prepare('SELECT * FROM users WHERE google_sub = ?'),
  markVerified: db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL'),
  acceptTerms: db.prepare('UPDATE users SET age_confirmed_at = ?, terms_accepted_at = ?, terms_version = ? WHERE id = ?'),
  insert: db.prepare(`INSERT INTO users (id, email, password_hash, first_name, last_name, google_sub, avatar_url, created_at, last_login_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  touch: db.prepare('UPDATE users SET last_login_at = ?, failed_logins = 0, locked_until = 0 WHERE id = ?'),
  // The count starts again when a lock is applied: once the lock runs out, one more typo must not lock the account again.
  failed: db.prepare('UPDATE users SET failed_logins = CASE WHEN failed_logins + 1 >= ? THEN 0 ELSE failed_logins + 1 END, locked_until = CASE WHEN failed_logins + 1 >= ? THEN ? ELSE locked_until END WHERE id = ?'),
  linkGoogle: db.prepare('UPDATE users SET google_sub = ?, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?'),
  setPassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
  updateName: db.prepare('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?'),
  setTotp: db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = ?, totp_last_counter = 0 WHERE id = ?'),
  totpUsed: db.prepare('UPDATE users SET totp_last_counter = ? WHERE id = ?'),
  remove: db.prepare('DELETE FROM users WHERE id = ?')
};

const sq = {
  insert: db.prepare('INSERT INTO sessions (token_hash, user_id, kind, created_at, expires_at, user_agent, ip, last_seen_at, idle_ms, persistent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  get: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
  seen: db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?'),
  delOne: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash = ?'),
  del: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  delAllForUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  delOthers: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'),
  list: db.prepare('SELECT token_hash, kind, created_at, last_seen_at, expires_at, persistent, user_agent, ip FROM sessions WHERE user_id = ? AND expires_at >= ? ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 100')
};

const endResetLinks = db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL');

/** Set a password (or none, with null). What the old one opened ends with it: every session and every reset link. */
function setPassword(userId, hash) {
  uq.setPassword.run(hash, userId);
  endResetLinks.run(now(), userId);
  sq.delAllForUser.run(userId);
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    firstName: u.first_name,
    lastName: u.last_name,
    name: [u.first_name, u.last_name].filter(Boolean).join(' '),
    avatarUrl: u.avatar_url,
    plan: u.plan || 'free',
    hasPassword: Boolean(u.password_hash),
    googleLinked: Boolean(u.google_sub),
    twoFactorEnabled: Boolean(u.totp_enabled),
    emailVerified: Boolean(u.email_verified_at),
    ageConfirmedAt: u.age_confirmed_at || null,
    termsAcceptedAt: u.terms_accepted_at || null,
    termsVersion: u.terms_version || null,
    // True when the account still owes the 18+ confirmation and terms acceptance
    // for the current terms (Google sign-ups and older accounts).
    needsTerms: !u.age_confirmed_at || !u.terms_accepted_at || u.terms_version !== TERMS_VERSION,
    createdAt: u.created_at
  };
}

async function createUser({ email, password, firstName, lastName, googleSub = null, avatarUrl = null, emailVerified = false, ageConfirmed = false, termsAccepted = false }) {
  if (uq.byEmail.get(email)) throw new HttpError(409, 'email_taken', 'An account with this email already exists');
  const userId = id('usr');
  const hash = password ? await hashPassword(password) : null;
  const t = now();
  // Two sign-ups for one address at once both pass the check above while hashing; the database's UNIQUE rule
  // stops the second, which gets the same answer as if it had come later.
  try { uq.insert.run(userId, email, hash, firstName, lastName, googleSub, avatarUrl, t, t); }
  catch (err) {
    if (/UNIQUE constraint/i.test(String(err.message))) throw new HttpError(409, 'email_taken', 'An account with this email already exists');
    throw err;
  }
  if (emailVerified) uq.markVerified.run(t, userId);
  if (ageConfirmed && termsAccepted) uq.acceptTerms.run(t, t, TERMS_VERSION, userId);
  return uq.byId.get(userId);
}

/* ----------------------------------------------------------- password login */

/**
 * Check email + password with lockout. Always does the same hashing work,
 * whether or not the account exists.
 */
async function checkPassword(email, password, req) {
  const user = uq.byEmail.get(email);
  if (user && user.locked_until > now()) {
    await verifyPassword(password, DUMMY_HASH);
    const minutes = Math.ceil((user.locked_until - now()) / 60000);
    throw new HttpError(423, 'account_locked', `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }
  const ok = await verifyPassword(password, user && user.password_hash ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) {
    if (user && user.password_hash) {
      uq.failed.run(LOCK_AFTER, LOCK_AFTER, now() + 15 * 60 * 1000, user.id);
      security.audit('login_failed', { userId: user.id, req });
    }
    if (user && !user.password_hash) {
      throw new HttpError(401, 'use_google', 'This account signs in with Google. Use "Continue with Google".');
    }
    throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect');
  }
  return user;
}

/* ----------------------------------------------------- 2FA login challenges */

const challenges = new Map(); // hash -> { userId, expires, next, attempts }

function createChallenge(userId, next = '/app', { staySignedIn = false } = {}) {
  const token = crypto.randomBytes(24).toString('base64url');
  challenges.set(sha256(token), { userId, expires: now() + 5 * 60 * 1000, next, attempts: 0, staySignedIn: Boolean(staySignedIn) });
  return token;
}

function completeChallenge(token, code) {
  const key = sha256(String(token || ''));
  const ch = challenges.get(key);
  if (!ch || ch.expires < now()) {
    challenges.delete(key);
    throw new HttpError(401, 'challenge_expired', 'Your sign-in expired. Please sign in again.');
  }
  const user = uq.byId.get(ch.userId);
  if (!user || !user.totp_enabled) throw new HttpError(401, 'challenge_expired', 'Please sign in again.');
  // Wrong codes count toward the same lock as wrong passwords: a fresh challenge per sign-in must not reset the count
  // (with the password known, five tries a challenge was otherwise thousands of guesses a day from many addresses).
  if (user.locked_until > now()) {
    challenges.delete(key);
    const minutes = Math.ceil((user.locked_until - now()) / 60000);
    throw new HttpError(423, 'account_locked', `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }
  const counter = security.verifyTotp(decryptSecret(user.totp_secret), code, user.totp_last_counter);
  if (counter === null) {
    uq.failed.run(LOCK_AFTER, LOCK_AFTER, now() + 15 * 60 * 1000, user.id);
    security.audit('login_2fa_failed', { userId: user.id });
    if (++ch.attempts >= 5) challenges.delete(key);
    throw new HttpError(401, 'bad_code', 'That code is not correct');
  }
  challenges.delete(key);
  uq.totpUsed.run(counter, user.id);
  return { user, next: ch.next, staySignedIn: ch.staySignedIn };
}

setInterval(() => {
  const t = now();
  for (const [k, c] of challenges) if (c.expires < t) challenges.delete(k);
}, 60_000).unref();

/* --------------------------------------------------------------- sessions */

/**
 * How long a session may sit unused before it ends. Expiry is ROLLING: every
 * authenticated request pushes it forward, so "30 days" means 30 days of not
 * using Sentinel, never 30 days since signing in.
 *
 *   stay signed in    30 days idle, persistent cookie (survives closing the browser)
 *   not ticked        12 hours idle, session cookie (gone when the browser closes)
 *   app / companion   90 days idle (a paired device, revocable from Security)
 */
const IDLE = {
  persistent: config.sessionTtlMs,                 // 30 days
  brief: 12 * 60 * 60 * 1000,
  client: 90 * 24 * 60 * 60 * 1000
};
// last_seen is written at most this often, so a busy page is not a write per request.
const TOUCH_EVERY_MS = 60 * 1000;

function createSession(userId, req, { kind = 'web', staySignedIn = true } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const persistent = kind !== 'web' || Boolean(staySignedIn);
  const idle = kind !== 'web' ? IDLE.client : persistent ? IDLE.persistent : IDLE.brief;
  const expires = now() + idle;
  sq.insert.run(sha256(token), userId, kind, now(), expires, String((req && req.headers['user-agent']) || '').slice(0, 300), req ? security.clientIp(req) : null, now(), idle, persistent ? 1 : 0);
  uq.touch.run(now(), userId);
  return { token, expiresAt: expires, persistent };
}

/** `persistent` false = a session cookie: no Max-Age, so the browser drops it when it closes. */
function sessionCookie(token, { persistent = true } = {}) {
  return serializeCookie(COOKIE, token, { maxAge: persistent ? IDLE.persistent / 1000 : null, secure: config.secureCookies, sameSite: 'Lax' });
}

/** Re-issue a persistent cookie so the browser's own 30-day clock slides with the server's. */
function refreshedCookie(req) {
  if (!req._session || !req._session.persistent || req._session.kind !== 'web') return null;
  if ((req.headers.authorization || '').startsWith('Bearer ')) return null;
  const token = parseCookies(req)[COOKIE];
  return token ? sessionCookie(token, { persistent: true }) : null;
}

function clearCookie() {
  return serializeCookie(COOKIE, '', { maxAge: 0, secure: config.secureCookies });
}

function tokenFrom(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return parseCookies(req)[COOKIE] || null;
}

/** Resolve the caller from a bearer token or session cookie. */
function currentUser(req) {
  if (req._user !== undefined) return req._user;
  const token = tokenFrom(req);
  req._user = null;
  if (!token || token.length > 200) return null;

  const hash = sha256(token);
  const row = sq.get.get(hash);
  if (!row) return null;
  const t = now();
  // Idle too long: the session is over, however recently the cookie was issued.
  if (row.expires_at < t) { sq.del.run(hash); return null; }
  const user = uq.byId.get(row.user_id);
  if (!user) { sq.del.run(hash); return null; }
  // In use: slide the window forward.
  if (!row.last_seen_at || t - row.last_seen_at >= TOUCH_EVERY_MS) {
    const idle = row.idle_ms || (row.kind === 'web' ? IDLE.persistent : IDLE.client);
    sq.seen.run(t, t + idle, hash);
  }
  req._sessionHash = hash;
  req._session = { kind: row.kind, persistent: row.persistent !== 0, createdAt: row.created_at };
  req._user = user;
  return req._user;
}

function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, 'unauthenticated', 'Sign in to continue');
  return u;
}

/**
 * A signed-in person who has not yet confirmed their age and accepted the current terms (a Google sign-up, or an
 * account from before a terms update) may see their account and accept, but not scan. Checked here, not only in the
 * page. The desktop app's own account for the computer is set up without a sign-up form and is exempt.
 */
const DEVICE_EMAIL = 'this-computer@sentinel.local';
function requireAgreedUser(req) {
  const u = requireUser(req);
  if (u.email !== DEVICE_EMAIL && (!u.age_confirmed_at || !u.terms_accepted_at || u.terms_version !== TERMS_VERSION)) {
    throw new HttpError(403, 'terms_required', 'Confirm your age and accept the Terms to continue');
  }
  return u;
}

function destroySession(req) {
  const token = tokenFrom(req);
  if (token) sq.del.run(sha256(token));
}

/* ----------------------------------------------------------- google oauth */

const oq = {
  insert: db.prepare('INSERT INTO oauth_states (state, created_at, next_url) VALUES (?, ?, ?)'),
  take: db.prepare('SELECT * FROM oauth_states WHERE state = ?'),
  del: db.prepare('DELETE FROM oauth_states WHERE state = ?')
};

function googleRedirectUri() {
  return `${config.publicOrigin}/api/v1/auth/google/callback`;
}

/**
 * A path on this site, and nothing else. Browsers drop tabs and newlines inside a URL and read a backslash as a
 * slash, so "/<tab>/evil.com" and "/\evil.com" lead to other sites: anything containing those is refused, and what
 * is left must still resolve to this origin. The tidied path is judged too: it is what the browser is given.
 */
function safeNext(next) {
  const n = String(next || '').slice(0, 200);
  if (!n.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(n)) return '/app';
  try {
    const u = new URL(n, 'https://sentinel.invalid');
    return u.origin === 'https://sentinel.invalid' && !u.pathname.startsWith('//') ? u.pathname + u.search + u.hash : '/app';
  } catch { return '/app'; }
}

// The OAuth state row carries the return path and, after this separator, the
// "stay signed in" choice made on the sign-in page.
const STAY_MARK = 'stay';

// The state also goes into a short-lived cookie: a sign-in only finishes in the browser that started it. Without it,
// a link to someone else's half-finished Google sign-in would sign this browser into their account, and whatever it
// then scanned or paired would be theirs to read.
const OAUTH_COOKIE = config.secureCookies ? '__Host-sentinel_oauth' : 'sentinel_oauth';

function googleStateCookie(state) {
  return serializeCookie(OAUTH_COOKIE, state, { maxAge: state ? 600 : 0, secure: config.secureCookies, sameSite: 'Lax' });
}

/** The address to send the browser to, and the cookie that must come back with it. */
function googleAuthUrl(nextUrl, { staySignedIn = false } = {}) {
  if (!config.google.enabled) throw new HttpError(503, 'google_not_configured', 'Google sign-in is not configured on this server yet');
  const state = crypto.randomBytes(24).toString('base64url');
  oq.insert.run(state, now(), safeNext(nextUrl) + (staySignedIn ? STAY_MARK : ''));
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: googleRedirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account'
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}`, cookie: googleStateCookie(state) };
}

async function googleExchange(code, state, req) {
  const mine = String(parseCookies(req)[OAUTH_COOKIE] || '');
  const theirs = String(state || '');
  if (!mine || !crypto.timingSafeEqual(crypto.createHash('sha256').update(mine).digest(), crypto.createHash('sha256').update(theirs).digest())) {
    throw new HttpError(400, 'bad_state', 'Sign-in link expired. Please try again.');
  }
  const row = oq.take.get(theirs);
  if (!row || now() - row.created_at > 10 * 60 * 1000) throw new HttpError(400, 'bad_state', 'Sign-in link expired. Please try again.');
  oq.del.run(row.state);

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: googleRedirectUri(),
      grant_type: 'authorization_code'
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw new HttpError(502, 'google_exchange_failed', 'Google rejected the sign-in attempt');
  const tokens = await res.json();

  const claims = decodeIdToken(tokens.id_token);
  if (!claims || !claims.email) throw new HttpError(502, 'google_no_email', 'Google did not return an email address');
  // The token came straight from Google over TLS, but still check it was minted for us.
  if (claims.aud !== config.google.clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) {
    throw new HttpError(401, 'google_bad_token', 'Google sign-in could not be verified');
  }
  // Only an address Google has verified may sign in: an unverified one could otherwise claim someone else's account.
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw new HttpError(401, 'google_unverified', 'Verify your Google email address first');
  if (claims.exp && claims.exp * 1000 < now()) throw new HttpError(401, 'google_expired', 'Google sign-in expired');

  const stored = String(row.next_url || '/app');
  const staySignedIn = stored.endsWith(STAY_MARK);
  return { claims, nextUrl: staySignedIn ? stored.slice(0, -STAY_MARK.length) : stored, staySignedIn };
}

function decodeIdToken(jwt) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

/** `signedIn`: the person already signed in, in the browser Google sent back, if any. */
async function upsertGoogleUser(claims, signedIn = null) {
  const email = String(claims.email).toLowerCase();
  const existing = uq.byGoogle.get(claims.sub) || uq.byEmail.get(email);
  if (existing) {
    // An account already tied to one Google account is not taken over by another with the same address.
    if (existing.google_sub && existing.google_sub !== claims.sub) throw new HttpError(409, 'google_other_account', 'This email is linked to a different Google account');
    if (!existing.google_sub) {
      // Anyone could have signed up with this address and a password, and waited for its owner to arrive through
      // Google: that password and every session end here. A confirmed address says its owner clicked a link, not that
      // they chose the password, so only someone signed in to this very account keeps both. Two-step sign-in goes
      // only where nobody had proved they own the address.
      if (!existing.email_verified_at || !signedIn || signedIn.id !== existing.id) setPassword(existing.id, null);
      if (!existing.email_verified_at) uq.setTotp.run(null, 0, existing.id);
      uq.linkGoogle.run(claims.sub, claims.picture || null, existing.id);
      uq.markVerified.run(now(), existing.id);
    }
    return uq.byId.get(existing.id);
  }
  const first = String(claims.given_name || (claims.name || email).split(' ')[0] || 'Friend').slice(0, 60);
  const last = claims.family_name ? String(claims.family_name).slice(0, 60) : null;
  return createUser({ email, password: null, firstName: first, lastName: last, googleSub: claims.sub, avatarUrl: claims.picture || null, emailVerified: claims.email_verified === true });
}

module.exports = {
  db,
  uq, sq,
  id, hashPassword, setPassword, verifyPassword, sha256,
  encryptSecret, decryptSecret,
  validateSignup, validName, createUser, publicUser, checkPassword, TERMS_VERSION, DEVICE_EMAIL, requireAgreedUser,
  createChallenge, completeChallenge,
  createSession, sessionCookie, refreshedCookie, IDLE, clearCookie, currentUser, requireUser, destroySession,
  googleAuthUrl, googleExchange, googleStateCookie, upsertGoogleUser, safeNext
};
