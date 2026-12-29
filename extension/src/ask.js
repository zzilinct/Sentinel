/*
 * "What Sentinel reads", on the settings page: asked once before anything is read (lib/store.js agreed), and kept there
 * afterwards with the way to take the yes back. Firefox asks by itself when the add-on is installed, so there it only tells.
 */
(async () => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  const el = (id) => document.getElementById(id);
  const yes = await SentinelStore.agreed();
  document.body.dataset.agreed = yes ? 'yes' : 'no';
  el('askFirefox').hidden = !SentinelStore.asksForData();
  if (!yes) el('askSaid').textContent = 'Pages that are already open are checked once you reload them.';
  el('askYes').hidden = el('askNo').hidden = yes;
  el('askBack').hidden = !yes || SentinelStore.asksForData();
  // Said under the bar, which may be far down the page: focused, so it is in sight and read out.
  const tell = (text) => { el('askSaid').textContent = text; el('askSaid').tabIndex = -1; el('askSaid').focus(); };
  const answer = (say) => async () => {
    const res = await Promise.resolve(ext.runtime.sendMessage({ type: 'agree', yes: say })).catch(() => null);
    if (!res || !res.ok) { tell('That could not be saved. Try again in a moment.'); return; }
    if (say || yes) { location.reload(); return; }
    el('askBar').hidden = true;
    tell('Sentinel stays off. To turn it on later, press its button in the toolbar.');
  };
  el('askYes').onclick = answer(true);
  el('askNo').onclick = answer(false);
  el('askBack').onclick = answer(false);
})();
