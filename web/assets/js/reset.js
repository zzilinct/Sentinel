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
    api('/auth/config').then((c) => {
      if (c.verificationAvailable) return;
      $('[data-lead]').textContent = 'Sentinel cannot send emails yet, so it cannot send you a link to choose a new password.';
      form.hidden = true;
      $('[data-in-app]').hidden = !window.sentinelDesktop;
      $('[data-no-mail]').hidden = false;
    }).catch(() => { /* the form stays */ });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await busy($('button', form), 'Sending', async () => {
        try {
          const res = await api('/auth/forgot', { method: 'POST', body: { email: form.email.value.trim() } });
          note(`<b>Check your inbox.</b> ${esc(res.message)}`, true);
          form.hidden = true;
        } catch (err) { note(esc(err.message)); }
      });
    });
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
        setTimeout(() => location.replace('/login'), 1400);
      } catch (err) {
        note(`${esc(err.message)}${err.code === 'reset_invalid' ? ' <a href="/forgot">Request a new link</a>.' : ''}`);
      }
    });
  });
  formReady(form);
})();
