'use strict';
/**
 * A forgotten password, in the Windows app. Accounts of the app live in its own server on this computer and no email can
 * be sent, so the way back in is asked for in the app's window (web/forgot.html) and confirmed by Windows itself: the
 * PIN, fingerprint or face of this Windows account. Sentinel only hears yes or no. Without a yes there is no reset, and
 * nothing is said about which addresses have an account.
 *
 * On a yes the app's server makes a link for the page every reset uses (/reset): it works once, for ten minutes, and
 * opens in the app's own window. The server gives one to no one else (POST /api/v1/auth/device-reset).
 */

// PowerShell 5.1 reaches WinRT as in ocr.js. It writes one word: Verified, or why not.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $verifier = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $can = [Windows.Security.Credentials.UI.UserConsentVerifierAvailability, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $said = [Windows.Security.Credentials.UI.UserConsentVerificationResult, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  function Wait-Op($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $task.Wait(-1); $task.Result }
  $ready = Wait-Op ($verifier::CheckAvailabilityAsync()) $can
  if ("$ready" -ne 'Available') { "$ready"; exit }
  $answer = Wait-Op ($verifier::RequestVerificationAsync('Sentinel: choose a new password for your Sentinel account')) $said
  "$answer"
} catch { 'Failed' }
`;

/**
 * `confirm()` resolves to Windows' one word, `guard()` throws while a parent's PIN is needed, `issue(email)` resolves to
 * the link's token or null when that address has no account here, `open(path)` shows a page in the app's window.
 */
function create({ confirm, guard, issue, open }) {
  let asking = false;
  return async function ask(address) {
    // First: a PIN entered for this is used up by it, whatever comes next.
    try { guard(); } catch { return { ok: false, code: 'locked' }; }
    const email = String(address || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 254) return { ok: false, code: 'address' };
    if (asking) return { ok: false, code: 'asking' };
    asking = true;
    try {
      const said = await confirm();
      if (said !== 'Verified') return { ok: false, code: ['DeviceNotPresent', 'NotConfiguredForUser'].includes(said) ? 'no-pin' : said === 'Canceled' || said === 'RetriesExhausted' ? 'refused' : 'failed' };
      const token = await issue(email);
      if (!token) return { ok: false, code: 'no-account' };
      await open(`/reset?token=${encodeURIComponent(token)}`);
      return { ok: true };
    } catch { return { ok: false, code: 'failed' }; } finally { asking = false; }
  };
}

module.exports = { create, SCRIPT };
