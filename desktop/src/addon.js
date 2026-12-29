'use strict';
/**
 * Where the browser add-on can be had for each browser, from brand.json `addon` ({ chrome, edge, firefox }, empty
 * until each store has it). An address is used only when it is https and on that browser's own store, or, for Firefox,
 * the signed file in Sentinel's own releases. Anything else counts as empty, so a slip in brand.json never sends
 * anyone elsewhere. Brave installs from Chrome's store.
 */
const PLACES = {
  chrome: ['https://chromewebstore.google.com/'],
  edge: ['https://microsoftedge.microsoft.com/addons/'],
  firefox: ['https://addons.mozilla.org/', 'https://github.com/zzilinct/Sentinel/releases/']
};

/** { chrome, edge, brave, firefox }: each an address, or ''. */
function links(addon) {
  const out = {};
  for (const [id, places] of Object.entries(PLACES)) {
    let href = '';
    // Compared once parsed: "https://addons.mozilla.org@elsewhere/" and "/releases/../.." are what they lead to.
    try { href = new URL(String((addon && addon[id]) || '')).href; } catch { /* empty, or not an address */ }
    out[id] = places.some((p) => href.startsWith(p)) ? href : '';
  }
  return { ...out, brave: out.chrome };
}

module.exports = { links };
