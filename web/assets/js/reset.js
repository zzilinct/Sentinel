/* Forgot-password and reset-password pages. */
(() => {
  'use strict';

  const { api, esc, $, busy, formReady } = window.UI;
  const page = document.body.dataset.page;
  const form = $('[data-form]');


  const note = (html, ok) => {
    $('[data-note]').innerHTML = `<div class="banner${ok ? '' : ' banner--error'}" role="${ok ? 'status' : 'alert'}"><div>${html}</div></div>`;
  };

  if (page === 'forgot') {
    // A server that cannot send email says so here, before anyone types, instead of promising a link that never comes.
    // Not answered: the form stays.
    let windows = null;   // the Windows app: what it says about itself, where a reset is confirmed by Windows instead of by email
    api('/auth/config').then(async (c) => {
      if (c.verificationAvailable) return;
      const app = window.sentinelDesktop;
      const info = app && app.resetPassword ? await app.info().catch(() => null) : null;
      if (info && info.embeddedServer && info.platform === 'win32') {
        windows = app;
        $('[data-lead]').textContent = 'You can choose a new one here. First Windows checks that it is you, with the PIN, fingerprint or face you use to sign in to this computer.';
        $('button', form).textContent = 'Confirm with Windows';
        $('[data-windows]').hidden = false;
        $('[data-pin]').hidden = !(info.parentLock && info.parentLock.locked);
        return;
      }
      $('[data-lead]').textContent = 'Sentinel cannot send emails yet, so it cannot send you a link to choose a new password.';
      form.hidden = true;
      $('[data-in-app]').hidden = !window.sentinelDesktop;
      $('[data-no-mail]').hidden = false;
    }).catch(() => { /* the form stays */ });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (windows) return confirmWithWindows();
      await busy($('button', form), 'Sending', async () => {
        try {
          const res = await api('/auth/forgot', { method: 'POST', body: { email: form.email.value.trim() } });
          note(`<b>Check your inbox.</b> ${esc(res.message)}`, true);
          form.hidden = true;
        } catch (err) { note(esc(err.message)); }
      });
    });
    const SAYS = {
      address: 'Enter the email address of your account.',
      asking: 'Windows is already asking. Look for its box on the taskbar.',
      locked: 'Locked by a parent. Enter the Parent lock PIN to go on.',
      'no-pin': '<b>This computer has no PIN yet, so Windows cannot check that it is you.</b> Open Windows Settings, choose Accounts, then Sign-in options, and set up a PIN. Then come back here.',
      refused: 'Windows did not confirm that it is you, so nothing was changed. You can try again.',
      'no-account': 'There is no account with that address on this computer. Check the spelling, or try another address of yours.',
      failed: 'That did not work, so nothing was changed. Restart the computer and try again.'
    };
    function confirmWithWindows() {
      return busy($('button', form), 'Waiting for Windows', async () => {
        $('[data-note]').innerHTML = '';
        const pin = $('[data-pin]');
        let code = 'failed';
        try {
          if (!pin.hidden) await windows.lockUnlock(form.pin.value);
          // On a yes the app opens /reset in this window.
          const said = await windows.resetPassword(form.email.value);
          if (said.ok) return;
          code = said.code;
        } catch (err) {
          if (!pin.hidden) { note(esc(String(err.message).replace(/^.*?Error: /, ''))); return; }
        }
        form.pin.value = '';
        if (code === 'locked') pin.hidden = false;
        note(SAYS[code] || SAYS.failed);
        // No PIN to confirm with: what is left to do without one.
        if (code === 'no-pin' || code === 'failed') { $('[data-in-app]').hidden = false; $('[data-no-mail]').hidden = false; }
      });
    }
    formReady(form);
    return;
  }

  if (page === 'verify') {
    const token = new URLSearchParams(location.search).get('token') || '';
    history.replaceState({}, '', '/verify');
    const status = $('[data-status]');
    const title = $('h1');
    if (!token) {
      title.textContent = 'Confirm your email';
      status.textContent = 'This page needs the link from your verification email.';
      note('You can request a new link from <a href="/app/settings#account">Account settings</a> once signed in.');
      return;
    }
    api('/auth/verify', { method: 'POST', body: { token } })
      .then(() => {
        title.textContent = 'Email confirmed';
        status.textContent = 'Your email address is confirmed. Thanks.';
        $('[data-after]').hidden = false;
      })
      .catch((err) => {
        title.textContent = 'Confirm your email';
        status.textContent = 'That link didn’t work.';
        note(esc(err.message));
        $('[data-after]').hidden = false;
      });
    return;
  }

  // Keep the one-time token out of history, logs and referrers once it's read.
  const token = new URLSearchParams(location.search).get('token') || '';
  history.replaceState({}, '', '/reset');
  if (!token) {
    note('This page needs the link from your reset email. <a href="/forgot">Request a new link</a>.');
    form.hidden = true;
    return;
  }

  const meter = $('[data-strength]');
  form.password.addEventListener('input', () => {
    const v = form.password.value;
    // Length is what makes a password hard to guess (the server asks for 15 characters, nothing else).
    meter.dataset.score = !v ? 0 : v.length < 15 ? 1 : v.length < 20 ? 2 : v.length < 25 ? 3 : 4;
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    await busy($('button', form), 'Saving', async () => {
      try {
        await api('/auth/reset', { method: 'POST', body: { token, password: form.password.value } });
        note('<b>Password updated.</b> Taking you to sign in…', true);
        form.hidden = true;
        setTimeout(() => location.replace('/login?signin=1'), 1400);   // the form, also where the app would offer to start without one
      } catch (err) {
        note(`${esc(err.message)}${err.code === 'reset_invalid' ? ' <a href="/forgot">Request a new link</a>.' : ''}`);
      }
    });
  });
  formReady(form);
})();
