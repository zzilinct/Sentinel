/* Guest scan page: the full result view, no account, clearly limited. */
(() => {
  'use strict';
  const { api, esc, $, $$, busy, verdict, wireVerdict } = window.UI;
  const Masks = window.SentinelMasks;

  $$('[data-glyph]').forEach((el) => { el.innerHTML = Masks.svg(el.dataset.glyph); });

  const form = $('[data-form]');
  const out = $('[data-out]');
  const left = $('[data-left]');
  let used = 0;
  // A double press is two presses: when the first one's answer comes back before the second press (a listed scam
  // answers in a few milliseconds), the busy guard below has already let go, and the second press scanned again and
  // spent another of the ten guest scans. The same address pressed again this soon after is the same press.
  const AGAIN_MS = 600;
  let last = { url: '', at: 0 };

  $$('[data-example]').forEach((b) => b.addEventListener('click', () => { form.url.value = b.dataset.example; form.requestSubmit(); }));

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const url = form.url.value.trim();
    // A second press while a scan runs (an example clicked twice) leaves the running scan alone.
    if (!url || $('button[type=submit]', form).dataset.busy) return;
    if (url === last.url && Date.now() - last.at < AGAIN_MS) return;
    last = { url, at: Date.now() };
    out.innerHTML = '<div class="panel scanning"><div class="scanning__rings">' + Masks.svg('scam') + '</div><h3>Scanning</h3><p class="muted" style="margin-top:6px">Known threats, the checklist and the comparison with known scams.</p></div>';
    try {
      const data = await busy($('button[type=submit]', form), 'Scanning', () => api('/guest/scan', { method: 'POST', body: { url } }));
      used += 1;
      left.textContent = `${Math.max(0, data.guest.limitPerDay - used)} of ${data.guest.limitPerDay} guest scans left today`;
      out.innerHTML = verdict(data.verdict, { lockedLabel: 'Account' })
        + '<div class="panel actions"><span class="muted">Want history and live scanning? A free account adds them. How old a site is comes with Pro.</span><span class="actions__btns"><a class="btn btn--gold btn--sm" href="/signup">Create a free account</a></span></div>';
      wireVerdict(out, data.verdict);
    } catch (err) {
      out.innerHTML = `<div class="banner banner--error"><div><b>${err.status === 429 ? 'Guest limit reached.' : 'Scan failed.'}</b> ${esc(err.message)} ${err.status === 429 ? '<a href="/signup" style="color:var(--gold-300)">Create a free account</a>' : ''}</div></div>`;
      if (err.status === 429) left.textContent = 'No guest scans left today';
    }
  });
  // Opened with an address (the Sentinel app's "Open in Sentinel" on a warning, signed out): scanned straight away.
  const asked = new URLSearchParams(location.search).get('url');
  if (asked && /^https?:\/\//i.test(asked) && asked.length < 2000) { form.url.value = asked; form.requestSubmit(); }
})();
