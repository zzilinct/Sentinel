/* Sentinel web app: Is this call a scam? (/app/call) and Check a phone number (/app/number). app.js fetches this file the first time either opens. */
(() => {
  'use strict';

  const { $ } = window.UI;
  const { title } = window.SentinelApp;

  // The same checks as the website's /call and /number pages (callcheck.js, numbercheck.js), inside the app, so the
  // sidebar stays. Those pages stay open to anyone with no account; the server sends someone signed out there.
  function callView(el) {
    el.innerHTML = `${title('Is this call a scam?', 'On the phone right now? Tick what they want. Nothing you tick leaves this window. Not on a call, but a number you do not know called or texted? <a href="/app/number">Check the number</a>.')}
      <form class="call" data-call></form>`;
    window.SentinelCall.mount($('[data-call]', el), '/app/recover');
  }

  function numberView(el) {
    el.innerHTML = `${title('Check a phone number', 'A call or a text from a number you have not saved? Paste it. Sentinel reads what the number itself shows, here on this device, and never sends it anywhere.')}
      <form class="call" data-number></form>`;
    window.SentinelNumber.mount($('[data-number]', el), '/app/recover');
  }

  Object.assign(window.SentinelApp.pages, { callView, numberView });
})();
