'use strict';
/**
 * Outgoing email. Uses Resend's HTTP API when RESEND_API_KEY is set; otherwise
 * development prints the message to the console and tests keep an in-memory outbox.
 */
const config = require('../config');

const outbox = [];

// Confirmation mail goes to anyone who signs up, so it may use four fifths of the day's cap: a day full of sign-ups still
// leaves room for password resets.
const CONFIRM_SHARE = 0.8;

async function send({ to, subject, text, html, spend = null }) {
  if (config.isTest) {
    outbox.push({ to, subject, text, html, at: Date.now() });
    return { ok: true, test: true };
  }

  const key = process.env.RESEND_API_KEY;
  if (!key) {
    if (config.isProd) {
      console.error(`[mail] RESEND_API_KEY is not set, so this was not sent: "${subject}"`);
      return { ok: false, reason: 'not_configured' };
    }
    console.log(`\n[mail] To: ${to}\n[mail] Subject: ${subject}\n${text}\n`);
    return { ok: true, logged: true };
  }

  // Before launch the brand's own address is on a domain that is not Sentinel's: nothing is sent in its name.
  const from = process.env.MAIL_FROM || (config.brand.launched ? `Sentinel <${config.brand.supportEmail}>` : '');
  if (!from) {
    console.error(`[mail] MAIL_FROM is not set, so this was not sent: "${subject}"`);
    return { ok: false, reason: 'not_configured' };
  }

  // The daily spending cap on email, across every account, so a flood of sign-ups cannot run up a bill.
  try {
    const { rateLimit } = require('./security');
    if (spend === 'confirm') rateLimit('spend:mail:confirm', Math.floor(config.mailDailyCap * CONFIRM_SHARE), 24 * 60 * 60 * 1000);
    rateLimit('spend:mail', config.mailDailyCap, 24 * 60 * 60 * 1000);
  } catch {
    console.error(`[mail] Daily cap of ${config.mailDailyCap} emails (or its share for confirmations) reached, so this was not sent: "${subject}"`);
    return { ok: false, reason: 'daily_cap' };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      console.error(`[mail] Resend rejected "${subject}": HTTP ${res.status}`);
      return { ok: false, reason: `http_${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    console.error(`[mail] Could not reach Resend: ${err.message}`);
    return { ok: false, reason: 'unreachable' };
  }
}

// The mark's gold (brand.json), the same as the icons and the site's --gold-400.
const GOLD = config.brand.mark.gold;

/** Minimal, client-safe branded layout: the app icon and the name, as in a browser tab. */
function layout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#0a0b0d;padding:40px 16px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#efece5">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
  <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#131519;border:1px solid #26292e;border-radius:18px">
  <tr><td style="padding:34px 32px">
    <div style="font-size:15px;font-weight:600;letter-spacing:.02em;color:${GOLD};margin-bottom:24px"><img src="${config.publicOrigin}/assets/img/icon-192.png" width="28" height="28" alt="" style="vertical-align:middle;border-radius:7px;margin-right:10px">Sentinel</div>
    <h1 style="margin:0 0 14px;font-size:24px;font-weight:500;color:#efece5">${title}</h1>
    ${bodyHtml}
  </td></tr></table>
  <p style="color:#8d8a82;font-size:12px;margin-top:18px">Sent by Sentinel because of something done in your account. <a href="${config.brand.site}/privacy" style="color:#c9c5bb">Privacy Policy</a></p>
  </td></tr></table></body></html>`;
}

module.exports = { send, layout, outbox, GOLD };
