/* Hands a companion token to the Sentinel browser extension on this page only. */
(() => {
  'use strict';

  const { api, esc, $, $$ } = window.UI;

  const done = (title, body, ok) => {
    $('[data-title]').innerHTML = title;
    $('[data-body]').textContent = body;
    $('[data-actions]').hidden = !ok;
  };

  async function run() {
    try {
      await api('/auth/me');
    } catch (err) {
      if (err.status === 401) { location.replace('/login?next=/connect'); return; }
      done('Something went wrong', err.message, false);
      return;
    }

    // The companion's content script marks the page when it is installed.
    if (document.documentElement.dataset.sentinelCompanion !== '1') {
      done('Companion not found', 'This page pairs the optional browser add-on. Get it from the download page, load it in your browser, then open this page again.', false);
      $('[data-note]').innerHTML = '<div class="banner"><div><a href="/download">Get the Sentinel app</a></div></div>';
      return;
    }

    let token;
    try {
      ({ token } = await api('/auth/client-token', { method: 'POST', body: { client: 'extension' } }));
    } catch (err) {
      done('Couldn’t connect', err.message, false);
      return;
    }

    const timer = setTimeout(() => done('Couldn’t connect', 'The companion didn’t respond. Reload this page to try again.', false), 5000);
    addEventListener('message', function onReply(ev) {
      if (ev.source !== window || ev.origin !== location.origin || !ev.data || ev.data.type !== 'sentinel:companion-connected') return;
      removeEventListener('message', onReply);
      clearTimeout(timer);
      // Connected is not the same as checking: the companion says which, in its popup's words. An older one does not.
      const said = ev.data.said || { title: 'Your browser is connected', line: 'The Sentinel button in the toolbar shows whether pages are being checked.' };
      if (ev.data.ok) done(esc(said.title), `${ev.data.said ? 'This browser is connected. ' : ''}${said.line}`, true);
      else done('Couldn’t connect', 'The companion rejected the sign-in. Reload this page to try again.', false);
    });
    window.postMessage({ type: 'sentinel:companion-token', token }, location.origin);
  }

  // The content script (document_end) marks the page; a browser busy starting the add-on can take a few seconds, and a
  // fixed 300 ms wait said "Companion not found" with it installed. Waits up to 4 s, going on as soon as it is there.
  let waited = 0;
  (function ready() {
    if (document.documentElement.dataset.sentinelCompanion === '1' || waited >= 4000) { run(); return; }
    waited += 100;
    setTimeout(ready, 100);
  })();
})();
