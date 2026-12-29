/**
 * Sentinel Companion - email protection (Pro and up).
 *
 * Marks inbox rows and open messages in Gmail and Outlook on the web with the
 * scam, virus and malware masks. Only what the mail client already shows is
 * sent for checking - sender, subject, a text excerpt, links and attachment
 * names, and the domain of the mailbox itself - and nothing is stored.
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
  // SHA-256, worked out at once: the browser's own answers later, and a reused row has to be known before it is painted.
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
  const root = (n, power) => (Math.pow(n, power) % 1) * 4294967296 | 0;
  const K = primes.map((p) => root(p, 1 / 3));
  function digest(s) {
    const n = s.length;
    const words = new Int32Array((((n * 2 + 8) >> 6) + 1) * 16);
    for (let i = 0; i < n; i++) words[i >> 1] |= s.charCodeAt(i) << (i & 1 ? 0 : 16);
    words[n >> 1] |= 0x8000 << (n & 1 ? 0 : 16);
    words[words.length - 1] = n * 16;
    const h = primes.slice(0, 8).map((p) => root(p, 1 / 2));
    const w = new Int32Array(64);
    const turn = (x, by) => (x >>> by) | (x << (32 - by));
    for (let at = 0; at < words.length; at += 16) {
      let [a, b, c, d, e, f, g, last] = h;
      for (let i = 0; i < 64; i++) {
        if (i < 16) w[i] = words[at + i];
        else {
          const x = w[i - 15], y = w[i - 2];
          w[i] = w[i - 16] + (turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)) + w[i - 7] + (turn(y, 17) ^ turn(y, 19) ^ (y >>> 10));
        }
        const one = (last + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        last = g; g = f; f = e; e = (d + one) | 0; d = c; c = b; b = a; a = (one + two) | 0;
      }
      [a, b, c, d, e, f, g, last].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
    }
    return h.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  }
  // All that is sent about a message (and whether it shows a file without its name), as one digest: it says that a row was reused, and which message a verdict is for.
  // Never sent itself: only a short counter, for this one request, crosses the API.
  function tagOf(item) {
    return digest(JSON.stringify({ ...item.email, key: undefined, unnamed: item.unnamed }));
  }
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const bytesOf = (s) => encoder ? encoder.encode(s).length : s.length * 3;
  // What the scanner said of a message, for when a row is given it again as the list scrolls. Known by its digest, so
  // another sender, subject, text or attachment is another message and is checked anew. Kept only in this page's
  // memory, only for a while, and gone with any change of the settings or the account.
  const SAID_MS = 15 * 60000, SAID_MAX = 500;
  const said = new Map();   // digest -> { verdict, at }
  function remember(tag, verdict) {
    if (verdict.coverage?.failed) return;   // not wholly checked: asked again next time
    said.delete(tag);
    said.set(tag, { verdict, at: Date.now() });
    if (said.size > SAID_MAX) said.delete(said.keys().next().value);
  }
  /** Marks a message the scanner has already spoken of; false when it has not, or too long ago. */
  function recall(item) {
    const known = said.get(item.tag);
    if (!known || Date.now() - known.at > SAID_MS) return false;
    const state = { stamp: item.tag, verdict: known.verdict };
    done.set(item.mount, state);
    mark(item, state);
    return true;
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

  /**
   * The domain of the mailbox this page shows ("gmail.com", "your-school.edu"), never the name before the @: news about
   * your mailbox is honest only from whoever runs it. Read from what Gmail and Outlook themselves show about the account,
   * never from a message or a row. More than one, or none: '' and nothing is judged by it.
   */
  function readerDomain() {
    const last = (s) => ([...String(s || '').matchAll(/[^\s@<>()"]+@((?:[a-z0-9-]+\.)+[a-z]{2,24})(?![\w@.-])/gi)].pop() || [])[1] || '';
    const page = (what) => [...document.querySelectorAll(what)].filter((el) => !el.closest(`.a3s, [aria-label="Message body"], [role="document"], ${ROWS}`));
    const found = isGmail
      ? page('a[href^="https://accounts.google.com/SignOutOptions"][aria-label]').map((el) => last(el.getAttribute('aria-label')))
      : page('#mectrl_currentAccount_secondary, #mectrl_currentAccount_primary, [role="tree"] [aria-level="1"][title*="@"]').map((el) => last(el.getAttribute('title') || text(el)));
    // Gmail ends the page's title with the account: "Inbox (3) - you@gmail.com - Gmail". A subject stands before it.
    if (isGmail && !found.some(Boolean)) found.push(last((/ - (\S+@\S+) - [^@]*$/.exec(document.title || '') || [])[1]));
    const domains = new Set(found.filter(Boolean).map((d) => d.toLowerCase()));
    return domains.size === 1 ? [...domains][0] : '';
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

  /**
   * The file name in a chip's label or title: "Bill for June.pdf.exe", or with what the page says after it ("Bill for
   * June.pdf Open 120 KB"). A name cut short with dots has lost its ending, so it is no name: '' and never a guess.
   */
  function nameIn(label) {
    const s = String(label || '').trim().slice(-1000).replace(/^attachment:\s*/i, '');
    return (/^(.*\.[a-z0-9]{1,12})(?:\s+(?:\S+\s+){0,3}[\d.,]+\s*(?:bytes|[kmg]i?[bo]))?$/i.exec(s) || [])[1] || '';
  }
  /**
   * Does the row show a file whose name it does not say: a chip cut short, or "+2" for more of them? Nothing is known of
   * those, so the row gets no tick. A warning found in what it does say stands.
   */
  const unnamedFiles = (row, chips) => [...row.querySelectorAll(chips)].some((c) => chipVisible(c)
    && ![c.getAttribute('title'), c.getAttribute('aria-label'), text(c)].some((s) => nameIn(s)));

  // Only filenames the inbox exposes as attachment controls. Never infer
  // an attachment from a subject line, fetch its contents or open a thread.
  // Gmail's list: <div class="brd"><div class="brc" title="Bill.pdf"><img class="brf"><span class="brg">Bill.pdf</span>.
  function attachmentChips(row) {
    const names = new Set();
    const watched = new Set();
    for (const chip of row.querySelectorAll('[data-attachment-name], [aria-label^="Attachment:" i], a[download], .aV3, .brc, .aQH span[title]')) {
      if (chip.closest('.a3s')) continue;
      for (let el = chip; el && el !== row && !watched.has(el); el = el.parentElement) {
        watched.add(el);
        chipVisibility.observe(el, visibilityAttrs);
      }
      if (!chipVisible(chip)) continue;
      const label = chip.getAttribute('aria-label') || '';
      const name = [chip.getAttribute('data-attachment-name'), chip.getAttribute('download'),
        /^attachment:/i.test(label) && label, chip.getAttribute('title'), text(chip)].map(nameIn).find(Boolean);
      if (name) names.add(name);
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
      unnamed: unnamedFiles(row, '.brc'),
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
  /**
   * Outlook puts the sender's address in the title of the displayed name. It counts as the address only when the whole
   * title is one address and the words shown are something else: a title that only repeats what is shown may be a name
   * the sender chose, and a name or a subject can hold an at sign too. Two different ones: neither is known to be it.
   */
  function outlookSender(els, other) {
    const titled = els.map((el) => ({ el, title: (el.getAttribute('title') || '').trim() })).filter((t) => t.title.includes('@'));
    const real = titled.filter((t) => ONE_ADDRESS.test(t.title) && t.title.toLowerCase() !== text(t.el).toLowerCase());
    const address = new Set(real.map((t) => t.title.toLowerCase())).size === 1 ? real[0].title : '';
    const el = (real[0] || titled[0])?.el || other;
    // Not the address, but still something shown: it goes with the name, where it can only add a warning.
    const name = [text(el), ...(address ? [] : titled.map((t) => t.title))].filter((s, i, all) => s && all.indexOf(s) === i).join(' ').slice(0, 200);
    return { el, name, address };
  }
  // The files a row of the list shows, when the person has them shown there (an Outlook setting). They are controls of
  // Outlook's own; the subject and the line of text, which the sender writes, are not. Not a control that names the
  // sender: "booking.com" and "news@shop.com" end like a program's name.
  const OUTLOOK_FILES = '[data-attachment-id], [role="listitem"], [role="option"], [role="button"], button';
  function outlookFiles(row, who) {
    const names = new Set();
    for (const el of row.querySelectorAll(OUTLOOK_FILES)) {
      const name = [el.getAttribute('title'), el.getAttribute('aria-label'), text(el)].map(nameIn).find(Boolean);
      if (name && !name.includes('@') && !who.toLowerCase().includes(name.toLowerCase()) && chipVisible(el)) names.add(name);
      if (names.size > ATTACHMENT_LIMIT) break;
    }
    return [...names];
  }
  function outlookRow(row) {
    const label = row.getAttribute('aria-label') || text(row);
    const { el: senderEl, name, address } = outlookSender([...row.querySelectorAll('[title*="@"]')], row.querySelector('span[title]'));
    if (!label) return null;
    const key = requestKey();
    return { key, row, mount: senderEl || row.firstElementChild, unnamed: unnamedFiles(row, '[data-attachment-id]'), email: { key, preview: true, fromName: name, fromAddress: address, subject: label.slice(0, 200), body: label.slice(0, 600), links: [], attachments: outlookFiles(row, name) } };
  }
  /** The 60 messages nearest the middle of the window, so the end of a long list is read once it is scrolled to. */
  function outlookRows() {
    const far = (row) => { const b = row.getBoundingClientRect(); return Math.abs((b.top + b.bottom - innerHeight) / 2); };
    return [...document.querySelectorAll(ROWS)].filter((row) => !row.parentElement.closest(ROWS)).map((row) => [far(row), row])
      .sort((a, b) => a[0] - b[0]).slice(0, 60).map(([, row]) => outlookRow(row)).filter(Boolean);
  }

  function outlookOpen() {
    const BODY = '[aria-label="Message body"], div[role="document"]';
    const body = document.querySelector(BODY);
    if (!body) return [];
    // What Outlook itself shows around the message. Inside a message the sender writes everything, a line that begins
    // with From and a titled address too: nothing in there says who sent it, or takes the real address away.
    const around = (what) => [...document.querySelectorAll(what)].filter((el) => !el.closest(BODY));
    const subject = text(around('[role="heading"][aria-level="2"], .allowTextSelection span[title]')[0]);
    // The sender's own line; without one, every titled address on the page that is not in the list.
    const from = around('[aria-label^="From:"]')[0];
    const { el: senderEl, name, address } = outlookSender(from ? [from, ...from.querySelectorAll('[title*="@"]')]
      : around('span[title*="@"]').filter((el) => !el.closest(ROWS)), from);
    const links = messageLinks(body);
    const attachments = around('[role="listitem"][aria-label*="."]').map((a) => { const label = a.getAttribute('aria-label'); return nameIn(label) || label.split(' ')[0]; });
    const key = requestKey();
    return [{ key, mount: senderEl ? senderEl.parentElement : body, email: { key, fromName: name, fromAddress: address, subject, body: text(body).slice(0, 6000), ...links, attachments } }];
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
  let marked = new WeakMap();     // row -> { tag, state }: what this script marked it for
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
   * observer runs first). The new message gets its own at once when the scanner has already spoken of it, and is
   * checked after when not. A change that is not the message's leaves the mark.
   */
  function unmarkReused(records) {
    const looked = new Set();
    for (const rec of records) {
      let row = rec.target;
      while (row && !marked.has(row) && !(said.size && row.matches?.(ROWS) && !row.parentElement?.closest(ROWS))) row = row.parentNode;
      if (!row || looked.has(row)) continue;
      looked.add(row);
      const { tag, state } = marked.get(row) || {};
      const item = row.isConnected ? (isGmail ? gmailRow(row) : outlookRow(row)) : null;
      if (item) item.tag = tagOf(bounded(item));
      if (item && item.tag === tag) continue;
      if (state) {
        if (anchor && anchor === state.mark) hideTip();
        if (state.mark) state.mark.remove();
        state.mark = null;
        marked.delete(row);
      }
      if (item?.mount && !locked) recall(item);
    }
    if (laying.length) layOut();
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
    const clear = row && !found.length && !partial && !item.unnamed && !verdict.overall?.partial;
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
    marked = new WeakMap();
    said.clear();
  }
  /** Switched off, signed out or out of plan: nothing more is read, and the marks go once the Windows app's are back (handover.js). */
  function endMail() {
    generation++;
    locked = true;
    dirty = busy = false;
    said.clear();
    clearTimeout(timer);
    timer = null;
    SentinelHandover.stop(resetMail);
  }
  async function refreshSettings() {
    endMail();
    const run = generation;
    const settings = await SentinelStore.get({ enabled: true, emailProtection: false, marksLevel: 'all' }).catch(() => null);
    if (generation !== run || !settings?.enabled || !settings.emailProtection) return;
    // Switched on in another browser, or allowed once and taken back in Firefox: the worker knows (a page's script may
    // not ask Firefox), and until it says yes not one message is read.
    const { may } = await send({ type: 'may-mail' });
    if (generation !== run) return;
    // Not allowed (any more): the marks do not wait for the Windows app's, and no row is looked at again.
    if (may !== true) { SentinelHandover.stop(null); resetMail(); return; }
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
      const items = [...active.values()];
      const reader = readerDomain();
      for (const item of items) {
        if (reader) item.email.reader = reader;
        item.tag = tagOf(bounded(item));
      }
      const pending = new Map();
      const again = relay;
      relay = false;
      let bytes = 0;
      for (const item of items) {
        if (!item.mount.isConnected) continue;
        const state = done.get(item.mount);
        if (again && state && item.row) { state.mark?.remove(); state.mark = null; delete state.free; }
        if (state && state.stamp === item.tag) {
          mark(item, state);
          continue;
        }
        if (state?.mark) {
          if (anchor === state.mark) hideTip();
          state.mark.remove();
        }
        done.delete(item.mount);
        if (recall(item)) continue;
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
        const verdict = { threats, overall, reasons, coverage };
        done.set(item.mount, { stamp: item.tag, verdict });
        remember(item.tag, verdict);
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
      // Newer threat lists: what was said by the older ones is not said again.
      if (area === 'local' && (changes.intel || changes.listEtag)) said.clear();
      const allowed = (a) => Boolean(a?.signedIn && a.plan?.features?.emailLive);
      if (SentinelStore.changed(changes, area, mailSettings)
        || (area === 'local' && (changes.permissionsAt || changes.authToken || (account && allowed(account.oldValue) !== allowed(account.newValue))))) {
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
