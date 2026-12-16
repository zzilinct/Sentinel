/**
 * Sentinel Companion - email protection (Pro and up).
 *
 * Marks inbox rows and open messages in Gmail and Outlook on the web with the
 * scam, virus and malware masks. Only what the mail client already shows is
 * sent for checking - sender, subject, a text excerpt, links and attachment
 * names - and nothing is stored.
 */
(() => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;
  if (window.__sentinelMail) return;
  window.__sentinelMail = true;
  // Motion, from the companion's settings (Full, Calm or Off); the system asking for less motion is Off.
  let motion = 'full';
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const motionOf = () => reduced?.matches ? 'off' : motion === 'calm' || motion === 'off' ? motion : 'full';
  function updateMotion(value) {
    motion = value || 'full';
    for (const mark of document.querySelectorAll('.sentinel-masks--mail')) if (ours.has(mark)) mark.dataset.motion = motionOf();
  }
  reduced?.addEventListener('change', () => updateMotion(motion));
  if (ext.storage) {
    const want = { motion: 'full' };
    SentinelStore.get(want).then((s) => updateMotion(s?.motion), () => {});
    ext.storage.onChanged.addListener((changes, area) => { const got = SentinelStore.changed(changes, area, want); if (got) updateMotion(got.motion); });
  }

  const Masks = (globalThis.SentinelMasks || window.SentinelMasks);
  const THREATS = ['scam', 'virus', 'malware'];
  const ATTACHMENT_LIMIT = 256;
  const NAME_LIMIT = 255;
  const RANK = { yellow: 1, orange: 2, red: 3 };
  // A recycled Gmail row can keep its element, sender and subject while its
  // snippet, links or attachments change. Never keep a copy of the message.
  let done = new WeakMap();                 // mount -> { stamp, verdict, mark }
  const ours = new WeakSet();
  let serial = 0;
  const requestKey = () => 'mail-' + (++serial).toString(36);
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const bytesOf = (s) => encoder ? encoder.encode(s).length : s.length * 3;
  async function identify(item) {
    const body = JSON.stringify({ ...item.email, key: undefined });
    // Both mail clients run on secure origins. Only a short, request-local
    // counter crosses the API. A digest stays with this element until it dies.
    if (encoder && globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(body));
      item.stamp = Array.from(new Uint8Array(digest)).join('.');
    } else {
      // A browser without Web Crypto still needs a stable content tag for this
      // element. Never send this fallback checksum or use it to authenticate.
      let tag = 2166136261;
      for (let j = 0; j < body.length; j++) tag = Math.imul(tag ^ body.charCodeAt(j), 16777619);
      item.stamp = body.length + ':' + tag;
    }
    return item;
  }
  const isGmail = location.hostname === 'mail.google.com';

  const text = (el) => (el ? el.textContent.trim() : '');
  function messageLinks(body) {
    const links = [];
    let linksTruncated = false;
    for (const a of body.querySelectorAll('a[href]')) {
      const href = a.href;
      if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) continue;
      if (links.length === 60) { linksTruncated = true; break; }
      if (href.length > 2048) linksTruncated = true;
      links.push({ href: href.slice(0, 2048), text: text(a).slice(0, 200) });
    }
    return { links, linksTruncated };
  }

  /* ------------------------------------------------------------ gmail */

  // Watch style changes only on attachment controls and their containers.
  // Observing class changes across the entire inbox would rescan on hover.
  const chipVisibility = new MutationObserver(() => schedule());
  const visibilityAttrs = { attributes: true, attributeFilter: ['style', 'class'] };
  function chipVisible(chip) {
    if (chip.closest('[hidden], [aria-hidden="true"]')) return false;
    if (chip.checkVisibility) return chip.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const style = getComputedStyle(chip);
    return chip.getClientRects().length && style.visibility === 'visible' && style.opacity !== '0';
  }

  // Only filenames the inbox exposes as attachment controls. Never infer
  // an attachment from a subject line, fetch its contents or open a thread.
  function attachmentChips(row) {
    const names = new Set();
    const watched = new Set();
    for (const chip of row.querySelectorAll('[data-attachment-name], [aria-label^="Attachment:" i], a[download], .aV3, .brf, .aQH span[title]')) {
      if (chip.closest('.a3s')) continue;
      for (let el = chip; el && el !== row && !watched.has(el); el = el.parentElement) {
        watched.add(el);
        chipVisibility.observe(el, visibilityAttrs);
      }
      if (!chipVisible(chip)) continue;
      const label = chip.getAttribute('aria-label') || '';
      const name = [chip.getAttribute('data-attachment-name'), chip.getAttribute('download'),
        /^attachment:/i.test(label) && label.replace(/^attachment:\s*/i, ''), chip.getAttribute('title'), text(chip)]
        .find((s) => s && /\.[a-z0-9]{1,12}$/i.test(s.trim()));
      if (name) names.add(name.trim());
      if (names.size > ATTACHMENT_LIMIT) break; // one extra records the coverage gap
    }
    return [...names];
  }

  function gmailRows() {
    return [...document.querySelectorAll('tr.zA')].map((row) => {
      const sender = row.querySelector('span[email]');
      const subject = text(row.querySelector('.bog'));
      const snippet = text(row.querySelector('.y2')).replace(/^\s*-\s*/, '');
      if (!sender) return null;
      const key = requestKey();
      return {
        key,
        mount: row.querySelector('.yW') || sender.parentElement,
        // A preview has no message links. Only visible attachment names are available.
        email: { key, preview: true, fromName: sender.getAttribute('name') || text(sender), fromAddress: sender.getAttribute('email'), subject, body: snippet, links: [], attachments: attachmentChips(row) }
      };
    }).filter(Boolean);
  }

  function gmailOpen() {
    const subjectEl = document.querySelector('h2.hP');
    if (!subjectEl) return [];
    return [...document.querySelectorAll('.adn.ads')].map((msg) => {
      const sender = msg.querySelector('.gD[email]');
      const body = msg.querySelector('.a3s');
      if (!sender || !body) return null;
      const links = messageLinks(body);
      const attachments = attachmentChips(msg);
      const replyTo = msg.querySelector('.ajv [email]');
      const key = requestKey();
      return {
        key,
        mount: sender.parentElement,
        email: { key, fromName: sender.getAttribute('name') || text(sender), fromAddress: sender.getAttribute('email'), replyTo: replyTo ? replyTo.getAttribute('email') : '', subject: text(subjectEl), body: text(body).slice(0, 6000), ...links, attachments }
      };
    }).filter(Boolean);
  }

  /* ---------------------------------------------------------- outlook */

  function outlookRows() {
    return [...document.querySelectorAll('[role="option"][aria-label], div[data-convid]')].slice(0, 60).map((row) => {
      const label = row.getAttribute('aria-label') || text(row);
      const senderEl = row.querySelector('[title*="@"], span[title]');
      const address = senderEl && /@/.test(senderEl.getAttribute('title') || '') ? senderEl.getAttribute('title') : '';
      const name = senderEl ? text(senderEl) : '';
      if (!label) return null;
      const key = requestKey();
      return { key, mount: senderEl || row.firstElementChild, email: { key, preview: true, fromName: name, fromAddress: address, subject: label.slice(0, 200), body: label.slice(0, 600), links: [], attachments: [] } };
    }).filter(Boolean);
  }

  function outlookOpen() {
    const body = document.querySelector('[aria-label="Message body"], div[role="document"]');
    if (!body) return [];
    const subject = text(document.querySelector('[role="heading"][aria-level="2"], .allowTextSelection span[title]'));
    const senderEl = document.querySelector('[aria-label^="From:"], span[title*="@"]');
    const address = senderEl ? ((senderEl.getAttribute('title') || '').match(/[^\s<>]+@[^\s<>]+/) || [''])[0] : '';
    const links = messageLinks(body);
    const attachments = [...document.querySelectorAll('[role="listitem"][aria-label*="."]')].map((a) => a.getAttribute('aria-label').split(' ')[0]);
    const key = requestKey();
    return [{ key, mount: senderEl ? senderEl.parentElement : body, email: { key, fromName: senderEl ? text(senderEl) : '', fromAddress: address, subject, body: text(body).slice(0, 6000), ...links, attachments } }];
  }

  /* ---------------------------------------------------------- marking */

  let tip, anchor, hoverTimer;
  function hideTip() {
    clearTimeout(hoverTimer);
    if (tip) tip.remove();
    tip = anchor = null;
  }
  function showTip(group, title, reason, other) {
    if (anchor === group || !group.isConnected) return;
    hideTip();
    anchor = group;
    tip = document.createElement('div');
    ours.add(tip);
    tip.className = 'sentinel-mail-tip';
    tip.dataset.level = group.dataset.level;
    tip.setAttribute('aria-hidden', 'true'); // Already included in the accessible name.
    const heading = document.createElement('strong');
    heading.textContent = title;
    const body = document.createElement('span');
    body.textContent = reason;
    tip.append(heading, body);
    if (other) {
      const more = document.createElement('span');
      more.className = 'sentinel-mail-also';
      more.textContent = other;
      tip.appendChild(more);
    }
    document.body.appendChild(tip);
    const rect = group.getBoundingClientRect();
    const x = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, rect.left));
    const y = rect.bottom + 8 + tip.offsetHeight <= innerHeight - 8 ? rect.bottom + 8 : rect.top - tip.offsetHeight - 8;
    tip.style.left = Math.round(x) + 'px';
    tip.style.top = Math.round(Math.max(8, y)) + 'px';
  }
  window.addEventListener('scroll', hideTip, { capture: true, passive: true });
  window.addEventListener('resize', hideTip);
  window.addEventListener('blur', hideTip);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideTip(); }, true);

  function mark(item, state) {
    const { verdict } = state;
    if (state.mark?.parentElement === item.mount) {
      state.mark.dataset.motion = motionOf();
      return;
    }
    const shown = THREATS.filter((t) => RANK[verdict.threats?.[t]?.badge] >= 1)
      .sort((a, b) => RANK[verdict.threats[b].badge] - RANK[verdict.threats[a].badge]);
    const { email } = item;
    const coverage = verdict.coverage || {};
    const partialLinks = !email.preview && (email.linksTruncated || coverage.linksTruncated || coverage.failed);
    const limited = email.attachmentsTruncated || coverage.attachmentsTruncated;
    const shortened = email.attachmentNamesShortened || coverage.attachmentNamesShortened;
    // An older paired service accepted 30 names and did not report a count.
    const unverified = email.attachments.length > (coverage.attachmentsChecked ?? 30);
    const partial = partialLinks || limited || shortened || unverified;
    if (!shown.length && !partial) return;
    const group = document.createElement('span');
    ours.add(group);
    const row = item.email.preview;
    group.className = 'sentinel-masks sentinel-masks--mail ' + (row ? 'sentinel-mail-row' : 'sentinel-mail-open');
    group.dataset.motion = motionOf();
    group.dataset.level = shown.length ? verdict.threats[shown[0]].badge : 'partial';
    group.dataset.severity = Masks.SEVERITY[group.dataset.level] || 'Partly checked';
    if (shown.length && (limited || shortened || unverified)) {
      group.dataset.limited = 'true';
      if (!row) group.dataset.severity += ' · Partial';
    }
    const labels = shown.map((t) => `${Masks.SEVERITY[verdict.threats[t].badge] || 'Caution'} · ${verdict.threats[t].label}`);
    if (!labels.length) labels.push('Partly checked');
    const reasons = new Set(shown.map((t) => Masks.reasonLine(verdict.reasons, t)));
    if (partialLinks) reasons.add('Sentinel could not check every link in this message.');
    if (limited) reasons.add(`Attachment names after the first ${ATTACHMENT_LIMIT} were skipped.`);
    if (shortened) reasons.add(`Names longer than ${NAME_LIMIT} characters were shortened in the middle.`);
    if (unverified) reasons.add(`The scanner did not confirm checking more than ${coverage.attachmentsChecked ?? 30} attachment names.`);
    const why = [...reasons].filter(Boolean).join(' ');
    group.setAttribute('role', 'img');
    group.setAttribute('aria-label', 'Sentinel: ' + labels.join('. ') + '. ' + why);
    group.tabIndex = 0;
    // One position in a narrow sender column, even if several checks fire.
    // The explanation and screen reader still include every threat.
    if (shown.length) {
      const t = shown[0];
      const m = document.createElement('span');
      m.className = `sentinel-mask sentinel-mask--${verdict.threats[t].badge}`;
      m.innerHTML = Masks.mark(t, verdict.threats[t].badge);
      group.appendChild(m);
    }
    const show = () => showTip(group, labels[0], why, labels.slice(1).join('. '));
    group.addEventListener('focus', show);
    group.addEventListener('blur', hideTip);
    group.addEventListener('pointerenter', () => { clearTimeout(hoverTimer); hoverTimer = setTimeout(show, 180); });
    group.addEventListener('pointerleave', () => { if (document.activeElement !== group) hideTip(); });
    if (row) item.mount.prepend(group);
    else item.mount.appendChild(group);
    state.mark = group;
  }

  // Live hours are only spent while this tab is the one being looked at.
  const inUse = () => document.visibilityState === 'visible' && document.hasFocus();

  function send(message) {
    if (!inUse() && message && message.type && message.type.startsWith('live-')) return Promise.resolve({ ok: false, locked: 'inactive' });
    return new Promise((resolve) => {
      try {
        Promise.resolve(ext.runtime.sendMessage(message)).then((res) => resolve(res || { ok: false }), () => resolve({ ok: false }));
      } catch { resolve({ ok: false }); }
    });
  }

  let busy = false, dirty = false, locked = true;
  let timer = null, retries = 0, generation = 0;
  const mailSettings = { enabled: true, emailProtection: false };
  function resetMail() {
    generation++;
    chipVisibility.disconnect();
    locked = true;
    dirty = busy = false;
    retries = 0;
    clearTimeout(timer);
    timer = null;
    hideTip();
    for (const node of document.querySelectorAll('.sentinel-masks--mail')) if (ours.has(node)) node.remove();
    done = new WeakMap();
  }
  async function refreshSettings() {
    resetMail();
    const run = generation;
    const settings = await SentinelStore.get(mailSettings).catch(() => null);
    if (generation !== run || !settings?.enabled || !settings.emailProtection) return;
    locked = false;
    schedule(120);
  }
  function schedule(delay = 180) {
    if (!inUse() || locked) return;
    if (busy) { dirty = true; return; }
    // A steady stream of inbox changes cannot keep postponing the first read.
    if (timer === null) timer = setTimeout(() => { timer = null; sweep(); }, delay);
  }
  function bounded(item) {
    const e = item.email;
    for (const [key, size] of [['fromName', 200], ['fromAddress', 320], ['replyTo', 320], ['subject', 500], ['body', 6000]]) {
      if (e[key]) e[key] = e[key].slice(0, size);
    }
    e.attachmentsTruncated = e.attachments.length > ATTACHMENT_LIMIT;
    e.attachments = e.attachments.slice(0, ATTACHMENT_LIMIT).map((name) => {
      if (name.length <= NAME_LIMIT) return name;
      e.attachmentNamesShortened = true;
      return name.slice(0, 127) + '…' + name.slice(-127);
    });
    // A single unusually large message must fit too, including escaped
    // Unicode and JSON overhead. Make any omitted links explicit.
    while (e.links.length && bytesOf(JSON.stringify(e)) > 470 * 1024) {
      e.links.length = Math.floor(e.links.length * 0.9);
      e.linksTruncated = true;
    }
    return item;
  }
  async function sweep() {
    if (busy || locked || !inUse()) return;
    const run = generation;
    busy = true;
    let next = 0;
    try {
      chipVisibility.disconnect();
      const snapshot = isGmail ? [...gmailOpen(), ...gmailRows()] : [...outlookOpen(), ...outlookRows()];
      // A recycled row can first lose its sender, or cease to be a message
      // entirely. Remove only marks created by this script in that case.
      const active = new Map();
      for (const item of snapshot) {
        if (item.mount?.isConnected && !active.has(item.mount)) active.set(item.mount, item);
      }
      for (const group of document.querySelectorAll('.sentinel-masks--mail')) {
        if (ours.has(group) && !active.has(group.parentElement)) {
          if (anchor === group) hideTip();
          group.remove();
        }
      }
      const items = await Promise.all([...active.values()].map((i) => identify(bounded(i))));
      if (run !== generation || locked || !inUse()) return;
      const pending = new Map();
      let bytes = 0;
      for (const item of items) {
        if (!item.mount.isConnected) continue;
        const state = done.get(item.mount);
        if (state && state.stamp === item.stamp) { mark(item, state); continue; }
        if (state?.mark) {
          if (anchor === state.mark) hideTip();
          state.mark.remove();
        }
        done.delete(item.mount);
        if (pending.size >= 25) continue;
        const size = bytesOf(JSON.stringify(item.email)) + 1;
        if (bytes + size > 480 * 1024) continue;
        pending.set(item.key, item);
        bytes += size;
      }
      if (!pending.size) return;
      const res = await send({ type: 'live-email', emails: [...pending.values()].map((p) => p.email) });
      if (run !== generation) return;
      if (res.locked) {
        if (res.locked !== 'hours' && res.locked !== 'inactive') resetMail();
        return;
      }
      let received = 0;
      for (const r of res.results || []) {
        const item = pending.get(r.key);
        if (!item || !r.verdict?.threats) continue;
        const { threats, reasons, coverage } = r.verdict;
        done.set(item.mount, { stamp: item.stamp, verdict: { threats, reasons, coverage } });
        received++;
      }
      // Re-read before painting. A response belongs to the old snapshot even
      // if Gmail has reused the row in the meantime. Drain a still inbox too.
      if (received) { retries = 0; next = 40; }
      else if ((res.error || res.ok === false) && retries++ < 2) next = 1500 * retries;
    } catch {
      if (run === generation && retries++ < 2) next = 1500 * retries;
    } finally {
      if (run === generation) {
        busy = false;
        if (dirty || next) { dirty = false; schedule(next || 100); }
      }
    }
  }

  new MutationObserver((records) => {
    if (anchor && !anchor.isConnected) hideTip();
    if (records.some((r) => !ours.has(r.target) && (r.type !== 'childList'
      || [...r.addedNodes, ...r.removedNodes].some((n) => !ours.has(n))))) schedule();
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['email', 'name', 'href', 'title', 'aria-label', 'hidden', 'aria-hidden', 'download', 'data-attachment-name', 'data-convid', 'data-thread-id', 'data-message-id'] });
  // Do not even read inbox content before the opt-in. An open Gmail tab
  // must follow settings changes, including sign-in after a locked reply.
  if (ext.storage && globalThis.SentinelStore) {
    ext.storage.onChanged.addListener((changes, area) => {
      const account = changes.account;
      const allowed = (a) => Boolean(a?.signedIn && a.plan?.features?.emailLive);
      if (SentinelStore.changed(changes, area, mailSettings)
        || (area === 'local' && (changes.authToken || (account && allowed(account.oldValue) !== allowed(account.newValue))))) {
        refreshSettings();
      }
    });
    refreshSettings();
  }
  const looked = () => { if (inUse()) { retries = 0; schedule(100); } else hideTip(); };
  document.addEventListener('visibilitychange', looked);
  window.addEventListener('focus', looked);
})();
