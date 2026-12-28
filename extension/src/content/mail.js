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
  // A row's content in one short number, worked out at once (a digest is not): enough to see that a row was reused.
  // Never sent, never used to authenticate.
  function tagOf(item) {
    const body = JSON.stringify({ ...item.email, key: undefined });
    let tag = 2166136261;
    for (let j = 0; j < body.length; j++) tag = Math.imul(tag ^ body.charCodeAt(j), 16777619);
    return body.length + ':' + tag;
  }
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const bytesOf = (s) => encoder ? encoder.encode(s).length : s.length * 3;
  async function identify(item) {
    const body = JSON.stringify({ ...item.email, key: undefined });
    item.tag = tagOf(item);
    // Both mail clients run on secure origins. Only a short, request-local
    // counter crosses the API. A digest stays with this element until it dies.
    if (encoder && globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(body));
      item.stamp = Array.from(new Uint8Array(digest)).join('.');
    } else {
      item.stamp = item.tag;   // a browser without Web Crypto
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
  const chipVisibility = new MutationObserver((records) => { unmarkReused(records); schedule(); });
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

  const ROWS = isGmail ? 'tr.zA' : '[role="option"][aria-label], div[data-convid]';   // a list's messages
  function gmailRow(row) {
    const sender = row.querySelector('span[email]');
    const subject = text(row.querySelector('.bog'));
    const snippet = text(row.querySelector('.y2')).replace(/^\s*-\s*/, '');
    if (!sender) return null;
    const key = requestKey();
    return {
      key,
      row,
      mount: row.querySelector('.yW') || sender.parentElement,
      // A preview has no message links. Only visible attachment names are available.
      email: { key, preview: true, fromName: sender.getAttribute('name') || text(sender), fromAddress: sender.getAttribute('email'), subject, body: snippet, links: [], attachments: attachmentChips(row) }
    };
  }
  const gmailRows = () => [...document.querySelectorAll(ROWS)].map(gmailRow).filter(Boolean);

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

  const ONE_ADDRESS = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;
  function outlookRow(row) {
    const label = row.getAttribute('aria-label') || text(row);
    // Outlook puts the sender's address in the title of the displayed name. It counts as the address only when the whole
    // title is one address and the words shown are something else: a title that only repeats what is shown may be a name
    // the sender chose, and a name or a subject can hold an at sign too. Two different ones: neither is known to be it.
    const titled = [...row.querySelectorAll('[title*="@"]')].map((el) => ({ el, title: el.getAttribute('title').trim() }));
    const real = titled.filter((t) => ONE_ADDRESS.test(t.title) && t.title.toLowerCase() !== text(t.el).trim().toLowerCase());
    const address = new Set(real.map((t) => t.title.toLowerCase())).size === 1 ? real[0].title : '';
    const senderEl = (real[0] || titled[0])?.el || row.querySelector('span[title]');
    // Not the address, but still something shown: it goes with the name, where it can only add a warning.
    const name = [senderEl ? text(senderEl) : '', ...(address ? [] : titled.map((t) => t.title))].filter((s, i, all) => s && all.indexOf(s) === i).join(' ').slice(0, 200);
    if (!label) return null;
    const key = requestKey();
    return { key, row, mount: senderEl || row.firstElementChild, email: { key, preview: true, fromName: name, fromAddress: address, subject: label.slice(0, 200), body: label.slice(0, 600), links: [], attachments: [] } };
  }
  /** The 60 messages nearest the middle of the window, so the end of a long list is read once it is scrolled to. */
  function outlookRows() {
    const far = (row) => { const b = row.getBoundingClientRect(); return Math.abs((b.top + b.bottom - innerHeight) / 2); };
    return [...document.querySelectorAll(ROWS)].filter((row) => !row.parentElement.closest(ROWS)).map((row) => [far(row), row])
      .sort((a, b) => a[0] - b[0]).slice(0, 60).map(([, row]) => outlookRow(row)).filter(Boolean);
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
  // Another width, or a pane opened: every row is placed again, since one may have room now and another none.
  window.addEventListener('resize', () => { hideTip(); relay = true; schedule(); });
  window.addEventListener('blur', hideTip);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideTip(); }, true);

  // Where the Windows app puts a message's mark, which is where the person knows it: its middle 67 px from the row's
  // right end, beside the date (desktop/src/pages/overlay-page.js spot).
  const FROM_END = 67;
  const marked = new WeakMap();   // row -> { tag, state }: what this script marked it for
  let laying = [];                // [row, group, size, state, mount]: made in this sweep, not placed yet

  /** Would a mark in this box lie over the row's words? Only words that show: a long subject is cut off by its cell. */
  function overWords(row, box) {
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const meets = (r) => r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
    for (let node; (node = walk.nextNode());) {
      if (!node.data.trim()) continue;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (!meets(r)) continue;
        const el = node.parentElement;
        if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) break;
        const cut = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        for (let p = el; p && p !== row.parentElement; p = p.parentElement) {
          if (getComputedStyle(p).overflowX === 'visible') continue;
          const c = p.getBoundingClientRect();
          cut.left = Math.max(cut.left, c.left); cut.right = Math.min(cut.right, c.right);
          cut.top = Math.max(cut.top, c.top); cut.bottom = Math.min(cut.bottom, c.bottom);
        }
        if (cut.right > cut.left && cut.bottom > cut.top && meets(cut)) return true;
      }
    }
    return false;
  }
  /**
   * Puts this sweep's marks in their rows: all in, all measured, all moved, so a long list costs one layout and not one
   * a row. A row whose words run through that place gets nothing over them: a warning stands before the sender's
   * name instead, and a tick is left out.
   */
  function layOut() {
    const list = laying.filter(([row]) => row.isConnected);
    laying = [];
    for (const at of list) {
      const [row, group] = at;
      // The last cell that shows: Gmail keeps its hover buttons in a hidden one after the date.
      at.cell = row.tagName === 'TR' ? [...row.cells].reverse().find((c) => c.offsetWidth) || row.cells[0] : row;
      at.still = getComputedStyle(row).position === 'static';
    }
    for (const at of list) {
      if (at.still) at[0].style.position = 'relative';
      at.cell.appendChild(at[1]);
    }
    for (const at of list) {
      const [row, group, size] = at;
      const r = row.getBoundingClientRect(), g = group.getBoundingClientRect();
      const x = Math.min(innerWidth, r.right) - FROM_END - size / 2, y = r.top + r.height / 2 - size / 2;
      at.move = [g.left - x, y - g.top];
      // A few pixels' touch is how the app has it with a long date; more is over the words.
      at.free = x > r.left && !overWords(row, { left: x + 6, right: x + size - 6, top: y + 3, bottom: y + size - 3 });
    }
    for (const at of list) {
      const [, group, , state, mount] = at;
      state.free = at.free;
      if (at.free) {
        group.style.setProperty('--mail-right', at.move[0] + 'px');
        group.style.setProperty('--mail-top', at.move[1] + 'px');
      } else if (group.dataset.level === 'clear') { group.remove(); state.mark = null; }
      else { group.classList.add('sentinel-mail-front'); mount.prepend(group); }
    }
  }

  /**
   * Mail pages reuse a row for another message. Its old mark goes in the same frame, before anything is painted (an
   * observer runs first), and the new message is checked after. A change that is not the message's leaves the mark.
   */
  function unmarkReused(records) {
    const looked = new Set();
    for (const rec of records) {
      let row = rec.target;
      while (row && !marked.has(row)) row = row.parentNode;
      if (!row || looked.has(row)) continue;
      looked.add(row);
      const { tag, state } = marked.get(row);
      const item = row.isConnected ? (isGmail ? gmailRow(row) : outlookRow(row)) : null;
      if (item && tagOf(bounded(item)) === tag) continue;
      if (anchor && anchor === state.mark) hideTip();
      if (state.mark) state.mark.remove();
      state.mark = null;
      marked.delete(row);
    }
  }

  /** What is drawn in this list, or null when a message in view has no mark of its own beside its date (handover.js). */
  function drawn() {
    if (locked) return null;
    const marks = { red: 0, orange: 0, yellow: 0 };
    let any = false;
    for (const row of document.querySelectorAll(ROWS)) {
      if (row.parentElement.closest(ROWS)) continue;   // Outlook: one message can match twice, one inside the other
      const at = marked.get(row);
      const there = Boolean(at) && at.state.free && SentinelHandover.seen(at.state.mark);
      // Those out of view count too: scrolled in, the app would otherwise flag more than was said, and draw its own.
      if (there && at.state.mark.dataset.level in marks) marks[at.state.mark.dataset.level]++;
      const box = row.getBoundingClientRect();
      if (!box.width || box.bottom <= 0 || box.top >= innerHeight) continue;
      if (!at) return null;
      const { state } = at;
      if (state.quiet) continue;   // left out by Marks beside links
      if (!there) return null;
      any = true;
    }
    return any ? { marks, level: Masks.level('marks', mailSettings.marksLevel) } : null;
  }

  function mark(item, state) {
    const { verdict } = state;
    if (item.row) {
      // The page redrew the row's cells around the same message: one mark a row, never the old one and a new one.
      const was = marked.get(item.row)?.state;
      if (was && was !== state && was.mark) was.mark.remove();
      marked.set(item.row, { tag: item.tag, state });
    }
    if (state.free === false && !state.mark) return;   // no room for its tick
    if (state.mark && (item.row ? item.row.contains(state.mark) : state.mark.parentElement === item.mount)) {
      state.mark.dataset.motion = motionOf();
      return;
    }
    const found = THREATS.filter((t) => RANK[verdict.threats?.[t]?.badge] >= 1);
    const shown = found.filter((t) => Masks.shows(mailSettings.marksLevel, verdict.threats[t].badge))
      .sort((a, b) => RANK[verdict.threats[b].badge] - RANK[verdict.threats[a].badge]);
    const { email } = item;
    const coverage = verdict.coverage || {};
    const partialLinks = !email.preview && (email.linksTruncated || coverage.linksTruncated || coverage.failed);
    const limited = email.attachmentsTruncated || coverage.attachmentsTruncated;
    const shortened = email.attachmentNamesShortened || coverage.attachmentNamesShortened;
    // An older paired service accepted 30 names and did not report a count.
    const unverified = email.attachments.length > (coverage.attachmentsChecked ?? 30);
    const partial = partialLinks || limited || shortened || unverified;
    const row = item.email.preview;
    // Nothing found: a quiet tick, in a list only, and only when ticks are wanted. Never beside a message whose sender's
    // address was not read or not checked (engine.js partial).
    const clear = row && !found.length && !partial && !verdict.overall?.partial;
    state.quiet = !shown.length && !partial && !(clear && Masks.shows(mailSettings.marksLevel, null));
    if (state.quiet || (!shown.length && !partial && !clear)) return;
    const group = document.createElement('span');
    ours.add(group);
    group.className = 'sentinel-masks sentinel-masks--mail ' + (row ? 'sentinel-mail-row' : 'sentinel-mail-open');
    group.dataset.motion = motionOf();
    group.dataset.level = shown.length ? verdict.threats[shown[0]].badge : clear ? 'clear' : 'partial';
    const size = row ? Math.max(6, Math.min(item.row.offsetHeight - 4, clear ? 16 : 22)) : 0;
    if (row) group.style.setProperty('--mail-size', size + 'px');
    state.mark = group;
    if (clear) {
      // Seen, not read out: a screen reader would hear it on every message, and the app reads the rows' own words.
      group.setAttribute('aria-hidden', 'true');
      group.innerHTML = `<span class="sentinel-mask sentinel-mask--clear">${Masks.tick()}</span>`;
      laying.push([item.row, group, size, state, item.mount]);
      return;
    }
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
    // A row's own name is made of the names inside it, and the Windows app reads that name as the message. In a list the
    // finding is therefore the mark's description, which a row's name leaves out.
    group.setAttribute('role', row ? 'note' : 'img');
    group.setAttribute(row ? 'aria-description' : 'aria-label', 'Sentinel: ' + labels.join('. ') + '. ' + why);
    group.tabIndex = 0;
    // One position in a narrow sender column, even if several checks fire.
    // The explanation and screen reader still include every threat.
    if (shown.length) {
      const t = shown[0];
      const m = document.createElement('span');
      m.className = `sentinel-mask sentinel-mask--${verdict.threats[t].badge}`;
      m.innerHTML = Masks.tile(t, verdict.threats[t].badge);
      group.appendChild(m);
    }
    const show = () => showTip(group, labels[0], why, labels.slice(1).join('. '));
    group.addEventListener('focus', show);
    group.addEventListener('blur', hideTip);
    group.addEventListener('pointerenter', () => { clearTimeout(hoverTimer); hoverTimer = setTimeout(show, 180); });
    group.addEventListener('pointerleave', () => { if (document.activeElement !== group) hideTip(); });
    if (row) laying.push([item.row, group, size, state, item.mount]);
    else item.mount.appendChild(group);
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

  let busy = false, dirty = false, locked = true, relay = false;
  let timer = null, retries = 0, generation = 0;
  const mailSettings = { enabled: true, emailProtection: false, marksLevel: 'all' };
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
  /** Switched off, signed out or out of plan: nothing more is read, and the marks go once the Windows app's are back (handover.js). */
  function endMail() {
    generation++;
    locked = true;
    dirty = busy = false;
    clearTimeout(timer);
    timer = null;
    SentinelHandover.stop(resetMail);
  }
  async function refreshSettings() {
    endMail();
    const run = generation;
    const settings = await SentinelStore.get({ enabled: true, emailProtection: false, marksLevel: 'all' }).catch(() => null);
    if (generation !== run || !settings?.enabled || !settings.emailProtection) return;
    SentinelHandover.stop(null);
    resetMail();
    mailSettings.marksLevel = settings.marksLevel;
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
        const of = group.closest(ROWS);
        if (ours.has(group) && !active.has(group.parentElement) && !(of && marked.has(of))) {
          if (anchor === group) hideTip();
          group.remove();
        }
      }
      const items = await Promise.all([...active.values()].map((i) => identify(bounded(i))));
      if (run !== generation || locked || !inUse()) return;
      const pending = new Map();
      const again = relay;
      relay = false;
      let bytes = 0;
      for (const item of items) {
        if (!item.mount.isConnected) continue;
        const state = done.get(item.mount);
        if (again && state && item.row) { state.mark?.remove(); state.mark = null; delete state.free; }
        if (state && state.stamp === item.stamp) {
          // Reused while its digest was being worked out: read again in the next sweep.
          if (item.row && !state.mark && tagOf(bounded((isGmail ? gmailRow : outlookRow)(item.row) || { email: { attachments: [], links: [] } })) !== item.tag) { dirty = true; continue; }
          mark(item, state);
          continue;
        }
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
      layOut();
      SentinelHandover.drawn(drawn, resetMail);
      if (!pending.size) return;
      const res = await send({ type: 'live-email', emails: [...pending.values()].map((p) => p.email) });
      if (run !== generation) return;
      if (res.locked) {
        if (res.locked !== 'hours' && res.locked !== 'inactive') endMail();
        return;
      }
      let received = 0;
      for (const r of res.results || []) {
        const item = pending.get(r.key);
        if (!item || !r.verdict?.threats) continue;
        const { threats, overall, reasons, coverage } = r.verdict;
        done.set(item.mount, { stamp: item.stamp, verdict: { threats, overall, reasons, coverage } });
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
    unmarkReused(records);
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
  // Scrolling alone changes which messages are nearest, and need not change the page.
  if (!isGmail) document.addEventListener('scroll', () => schedule(), { capture: true, passive: true });
})();
