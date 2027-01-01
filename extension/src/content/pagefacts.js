/**
 * What a page's own shape says, read in the person's browser, for an address the companion already finds suspect
 * (on a free host, or scored 8 or more) or whose address cannot receive email. Four yes-or-no facts and one brand name leave the browser, nothing else: no
 * page text, no field values, no title. The title is matched here, against the brand names Sentinel protects, and only
 * the matched name goes.
 *
 *   password   the page has a password box
 *   crossForm  a form holding a password box sends it to another site
 *   frame      the page is one frame the size of the window
 *   brand      the protected brand whose name the page title says, or null
 *   bareShop   the page sells things and shows no phone number, email address, chat or social page
 *
 * One file for both: the server keeps the original (checklist X03 and X04 judge the facts), the companion gets a copy in
 * extension/src/content (scripts/build-extension.js); tests/pagefacts.test.js checks the copy is the same.
 */
(function (root) {
  'use strict';

  // The words of a title, and neighbouring words joined ("One Drive" -> onedrive).
  function brandIn(title, tokens) {
    const w = String(title || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const set = new Set(w);
    for (let i = 0; i + 1 < w.length; i++) set.add(w[i] + w[i + 1]);
    return tokens.find((t) => set.has(t)) || null;
  }

  const PASSWORD = 'input[type="password"]';
  // Sign-in services a real app hands its password form to. Another site, but the person's own choice of identity provider.
  const IDENTITY = ['google.com', 'microsoftonline.com', 'live.com', 'microsoft.com', 'apple.com', 'okta.com', 'auth0.com', 'amazoncognito.com', 'github.com', 'facebook.com', 'supabase.co'];
  // The site a name belongs to: its last two labels, three under a country's own "co.uk" style ending. A free host's
  // neighbour ("a.pages.dev" and "b.pages.dev") reads as one site here: a known gap, a kit posting to a sibling is rare.
  const siteOf = (h) => {
    const l = h.split('.');
    return l.slice(-(l.length >= 3 && /^(co|com|org|net|gov|ac|edu)$/.test(l[l.length - 2]) && l[l.length - 1].length === 2 ? 3 : 2)).join('.');
  };

  // A shop's page: a cart or checkout in its markup, in the languages of the shops this was measured on, and two prices.
  const CART = /add[-_ ]?to[-_ ]?(?:cart|bag|basket)|shopping[-_ ]?(?:cart|bag|basket)|\bcheckout\b|woocommerce|cdn\.shopify\.com|prestashop|shopware|\/cart\b|\/basket\b|warenkorb|\bpanier\b|winkelwagen|winkelmand|koszyk|kos[áa]r\b|ko[šs][íi]k|carrito|cesta\b|carrello|handlekurv|varukorg|kundvagn|indk[øo]bskurv|\bkurv\b|ostoskori/i;
  const MONEY = '(?:[€£$¥]|eur\\b|usd\\b|gbp\\b|zł|pln\\b|kč|czk\\b|ft\\b|huf\\b|kr\\b|sek\\b|nok\\b|dkk\\b|chf\\b)';
  const PRICE = new RegExp(`${MONEY}\\s?\\d|\\d(?:,-)?\\s?${MONEY}`, 'gi');
  // Any way to reach the people behind a page. Every repeat is bounded, so a page built to be slow to read is not.
  const REACH_MARKUP = /href\s{0,5}=\s{0,5}["']?(?:tel|callto|mailto|sms|whatsapp):|email-protection|wa\.me\/|api\.whatsapp|\/\/(?:t|m)\.me\/|"postaladdress"|"telephone"/i;
  const REACH_TEXT = /[a-z0-9._+-]{1,64}@[a-z0-9-]{1,63}\.[a-z]{2}|\+\d{1,3}[\s().\/-]?\d[\d\s().\/-]{6}|(?:tel|phone|telefon|telefoon|telefono|t[ée]l[ée]phone|tlf|t[ée]l|fon|call us|hotline)(?![a-z])[^a-z\d(]{0,12}[\d(][\d\s().\/-]{6}/i;
  const SOCIAL = /https?:\/\/(?:www\.|m\.|[a-z]{2}-[a-z]{2}\.)?(?:facebook|instagram|twitter|x|tiktok|pinterest|youtube|linkedin|threads|bsky|etsy)\.(?:com|net|app)\/([^"'\s>]{1,80})/gi;
  // A "share this" button, an embedded script or the shop builder's own page is not the shop's social page.
  const NOT_THEIRS = /^(?:sharer|share|intent|pin\/create|dialog|tr\b|plugins|embed|en_us|shopify)/i;
  /** @param text the page's words  @param html its markup. True or false: nothing of either is kept. */
  function bareShop(text, html) {
    const t = String(text || '').slice(0, 60000);
    const h = String(html || '').slice(0, 900000);
    if (!CART.test(h) || (t.match(PRICE) || []).length < 2 || REACH_TEXT.test(t) || REACH_MARKUP.test(h)) return false;
    for (const m of h.matchAll(SOCIAL)) if (!NOT_THEIRS.test(m[1])) return false;
    return true;
  }

  /** @param doc the page's document  @param view {w, h} the window's size  @param tokens the protected brand names */
  function read(doc, view, tokens) {
    const host = String(doc.location.hostname).toLowerCase();
    const away = (form) => {
      try {
        const h = new URL(form.action, doc.location.href).hostname.toLowerCase();
        return Boolean(h) && siteOf(h) !== siteOf(host) && !IDENTITY.includes(siteOf(h));
      } catch { return false; }
    };
    const frames = [...doc.querySelectorAll('iframe')];
    const box = frames.length === 1 ? frames[0].getBoundingClientRect() : null;
    return {
      password: Boolean(doc.querySelector(PASSWORD)),
      crossForm: [...doc.querySelectorAll('form')].some((f) => f.querySelector(PASSWORD) && away(f)),
      frame: Boolean(box && box.width >= view.w * 0.9 && box.height >= view.h * 0.8),
      brand: brandIn(doc.title, tokens),
      bareShop: Boolean(doc.body) && bareShop(doc.body.innerText, doc.documentElement.outerHTML)
    };
  }

  const api = { read, brandIn, bareShop };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SentinelPageFacts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
// The value the companion gets back from running this file in a page (nothing in tests, which have no page).
typeof SentinelPageFacts === 'object' && typeof document === 'object' ? SentinelPageFacts.read(document, { w: innerWidth, h: innerHeight }, globalThis.SentinelBrandTokens || []) : null;
