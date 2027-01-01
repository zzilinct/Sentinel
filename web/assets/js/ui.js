/* Shared helpers for the Sentinel web app and auth pages. */
window.UI = (() => {
  'use strict';

  const Masks = window.SentinelMasks;
  const THREATS = ['scam', 'virus', 'malware'];
  const SEV = { safe: 0, caution: 1, suspicious: 2, likely: 3, confirmed: 4 };

  /* ------------------------------------------------------------- api */

  class ApiError extends Error {
    constructor(message, status, body) {
      super(message);
      this.status = status;
      this.code = body && body.code;
      this.extra = body || {};
      this.errors = (body && body.errors) || {};
    }
  }

  // A scan's answer, line by line (server/routes/scan.routes.js staged): each real stage as it starts, then the result.
  async function readStages(res, onStage) {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let held = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        held += value;
        for (let at = held.indexOf('\n'); at >= 0; at = held.indexOf('\n')) {
          const line = JSON.parse(held.slice(0, at));
          held = held.slice(at + 1);
          if (line.result) return line.result;
          if (line.error) throw new ApiError(line.error.message || 'Sentinel had a problem on its side. Try again in a moment.', line.error.status, line.error);
          onStage(line);
        }
      }
    } catch (err) {
      if (err instanceof ApiError || err.name === 'AbortError') throw err;
      if (err.name === 'TimeoutError') throw new ApiError('Sentinel is taking too long to answer. Try again in a moment.', 0);
    }
    throw new ApiError('Could not reach Sentinel. Check your connection and try again.', 0);
  }

  // Whether the last call reached Sentinel. The app shows one slim line while it did not (app.js netBar).
  let unreachable = false;
  function reachable(ok) {
    if (unreachable === !ok) return;
    unreachable = !ok;
    document.dispatchEvent(new CustomEvent('sentinel:reach', { detail: { ok } }));
  }

  async function api(path, { method = 'GET', body, raw, headers = {}, signal, onStage } = {}) {
    // Nothing waits forever: a call nobody cancels gives up after 75 s (past the 60 s an AI reply may take) with a plain
    // message instead of a spinner that never stops.
    const init = { method, credentials: 'same-origin', headers: { ...headers }, signal: signal || AbortSignal.timeout(75000) };
    if (onStage) init.headers.Accept = 'application/x-ndjson';
    if (raw !== undefined) init.body = raw;
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    let res;
    try {
      res = await fetch(`/api/v1${path}`, init);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      if (err.name === 'TimeoutError') throw new ApiError('Sentinel is taking too long to answer. Try again in a moment.', 0);
      // fetch only throws this way when nothing answered at all: that, not navigator.onLine, is what "offline" means here.
      reachable(false);
      const down = new ApiError('Could not reach Sentinel. Check your connection and try again.', 0);
      down.offline = true;
      throw down;
    }
    reachable(true);
    if (onStage && res.ok && /ndjson/.test(res.headers.get('Content-Type') || '')) return readStages(res, onStage);
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) {
      const e = (data && data.error) || {};
      // A server fault never shows its own text: people get a plain sentence, the code stays in the response.
      const message = res.status === 429 ? (e.message || 'Too many tries in a short time. Wait a minute, then try again.')
        : res.status >= 500 || !e.message ? 'Sentinel had a problem on its side. Try again in a moment.'
        : e.message;
      throw new ApiError(message, res.status, e);
    }
    return data;
  }

  /* ----------------------------------------------------------- utils */

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  function h(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  function ago(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const hr = Math.round(m / 60);
    if (hr < 24) return `${hr}h ago`;
    const d = Math.round(hr / 24);
    return d < 7 ? `${d}d ago` : new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function until(ts) {
    const hrs = Math.max(0, Math.round((ts - Date.now()) / 3600e3));
    if (hrs < 24) return `in ${hrs} hour${hrs === 1 ? '' : 's'}`;
    const d = Math.round(hrs / 24);
    return `in ${d} day${d === 1 ? '' : 's'}`;
  }

  function bytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  /* ---------------------------------------------------------- toasts */

  let toastHost = null;
  function toast(message, kind = 'info', ms = 3800) {
    if (!toastHost) {
      toastHost = h('<div class="toasts" role="status" aria-live="polite"></div>');
      document.body.appendChild(toastHost);
    }
    const el = h(`<div class="toast toast--${kind}"><span>${esc(message)}</span></div>`);
    toastHost.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-on'));
    setTimeout(() => { el.classList.remove('is-on'); setTimeout(() => el.remove(), 300); }, ms);
  }

  /* ---------------------------------------------------------- states */

  /*
   * Every place with nothing to show says which kind of nothing, the same way everywhere: the onyx mask, still, with a
   * seal on its cheek shaped so it reads without colour, then a title, one sentence and at most one button.
   *   waiting      nothing has happened yet               three dots
   *   clear        something was read and nothing was there: good news that was earned   a tick
   *   nomatch      only a search or a filter left nothing  a glass
   *   unavailable  Sentinel could not look here            a bar
   *   error        this could not be loaded                an exclamation mark
   *   offline      nothing answered at all                 a broken line
   * Small, for a list inside a panel: the seal alone beside the words. It never moves, and never uses a verdict's
   * red, orange or yellow. `text`, `title` and `action` are markup: the caller escapes whatever came from outside.
   */
  const STATE_SEALS = {
    waiting: '<circle cx="7.5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="16.5" cy="12" r="1.4"/>',
    clear: '<path d="M7 12.5l3.5 3.5L17 9"/>',
    nomatch: '<circle cx="11" cy="11" r="4.5"/><path d="M14.5 14.5 18 18"/>',
    unavailable: '<path d="M7.5 12h9"/>',
    error: '<path d="M12 7v6M12 16.6v.4"/>',
    offline: '<path d="M6 12h3.5M14.5 12H18"/>'
  };
  function stateBlock(kind, text, { title = '', action = '', small = false } = {}) {
    const role = kind === 'error' ? ' role="alert"' : kind === 'offline' ? ' role="status"' : '';
    const mask = small ? '' : '<img src="/assets/img/masks/onyx-480.webp" width="480" height="546" alt="" decoding="async">';
    return `<div class="empty empty--${kind}${small ? ' empty--small' : ''}" data-state="${kind}"${role}><span class="empty__mark" aria-hidden="true">${mask}<i class="empty__seal"><svg viewBox="0 0 24 24" focusable="false">${STATE_SEALS[kind]}</svg></i></span>
      <div class="empty__body">${title ? `<p class="empty__title">${title}</p>` : ''}<p>${text}</p>${action}</div></div>`;
  }

  /* ----------------------------------------------------------- busy */

  // A second press while the first is still working does nothing, so a double tap never submits twice.
  async function busy(button, label, fn) {
    if (button.dataset.busy) return undefined;
    button.dataset.busy = '1';
    const wasDisabled = button.disabled;
    button.disabled = true;
    const original = button.innerHTML;
    button.classList.add('is-busy');
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = `<span class="spinner"></span>${esc(label)}`;
    try {
      return await fn();
    } finally {
      button.classList.remove('is-busy');
      button.removeAttribute('aria-busy');
      button.innerHTML = original;
      button.disabled = wasDisabled;
      delete button.dataset.busy;
    }
  }

  /* -------------------------------------------------------- verdicts */

  // A status named on its element, never painted inline: sentinel.css [data-status] gives it the theme's own colour,
  // and caution its ink, wash and edged mask, so a mark is as readable on light paper as on dark.
  const status = (badge) => `data-status="${esc(badge || 'green')}"`;

  function worst(threats) {
    return THREATS.filter((t) => threats[t]).sort((a, b) => SEV[threats[b].level] - SEV[threats[a].level])[0];
  }

  // Green is earned: only a scan that says it ran in full gets it. One that says nothing about itself did not.
  const partly = (v) => !(v.coverage && v.coverage.complete);

  /** What "No threats found" rests on, no more than was looked at. */
  function clearSub(v) {
    if (v.clues && v.clues.length) return 'Only small things stood out, and none of them points to a threat.';
    if (v.kind === 'email') return 'Nothing in this email raised a concern.';
    if (v.kind === 'file') return 'Nothing in this file raised a concern. A scan can still miss something brand new.';
    if (v.knowledge && v.knowledge.trusted) return 'This is a well-known site on Sentinel’s verified list.';
    // Researched is not opened: the app asks the public registry and DNS, and leaves the page closed. Said only when they answered.
    const records = v.research && (v.research.domainAgeDays != null || v.research.resolves != null);
    return v.pageOpened ? 'Sentinel checked the address, the threat lists and the site itself, and nothing stood out.'
      : records ? 'Sentinel checked the address, the threat lists and the site’s public records, and nothing stood out. It did not open the site.'
        : 'Sentinel checked the address and the threat lists, and nothing stood out. It did not open the site.';
  }

  /** Verdict first: the words, the tone, and the one reason that matters most. Never a green that was not earned. */
  function headline(v) {
    const t = worst(v.threats);
    const th = t && v.threats[t];
    const threat = t || 'scam';
    if (v.override === 'allow') return { title: 'You trust this site', sub: 'Sentinel is not warning you about it, because you marked it as trusted.', tone: 'clear', threat };
    if (!th || !th.badge) {
      if (partly(v)) return { title: 'No warning signs so far', sub: v.knowledge && v.knowledge.trusted ? 'This is a well-known site on Sentinel’s verified list.' : 'Some checks could not run yet.', tone: 'partial', threat };
      if (th && th.level === 'caution') return { title: 'Nothing conclusive', sub: 'A few things stood out, but none of them proves a problem.', tone: 'partial', threat };
      return { title: 'No threats found', sub: clearSub(v), tone: 'clear', threat };
    }
    const titles = {
      scam: { yellow: 'This looks suspicious', orange: 'This is likely a scam', red: 'This is a confirmed scam' },
      virus: { yellow: 'This may carry a virus', orange: 'This likely carries a virus', red: 'Virus detected' },
      malware: { yellow: 'This may contain malware', orange: 'This likely contains malware', red: 'Malware detected' }
    };
    const lead = v.override !== 'block' && v.clues && v.clues[0];
    const sub = lead ? lead.text : th.evidence ? th.evidence : th.badge === 'orange' ? 'Many strong warning signs at once. Don’t enter any details.' : 'Some warning signs. Take a careful second look before continuing.';
    return { title: titles[t][th.badge], sub, lead: Boolean(lead), tone: th.badge, threat: t, kind: th.kind || null, kindLabel: th.kindLabel || null };
  }

  /** What could not be looked at, once, in calm words. A gap is never a finding: without a warning it says so. */
  function partlyLine(v, head) {
    const missing = (v.coverage && v.coverage.missing) || [];
    if (v.override === 'allow') return '';
    if (!partly(v)) {
      // Left closed on purpose: named, unless the line under the verdict has said it already.
      return missing.length && !/did not open/.test(head.sub) ? `Not checked: ${missing.map((g) => g.text).join('; ')}.` : '';
    }
    // Lists still on their way are said as that; how many is under "See everything Sentinel checked" (Threat sources).
    const lists = head.tone === 'partial' && missing.some((g) => g.what === 'lists');
    const rest = lists ? missing.filter((g) => g.what !== 'lists') : missing;
    const what = [lists && 'Sentinel does not have all its scam lists yet.', rest.length && `Not checked: ${rest.map((g) => g.text).join('; ')}.`].filter(Boolean).join(' ') || 'Sentinel could not finish every check.';
    return `${head.tone === 'partial' ? '' : 'Partly checked. '}${what}${head.tone === 'partial' ? ' This is not a sign of danger.' : ''}${missing.some((g) => g.retry) || !missing.length ? ' Scan again in a few minutes for a fuller answer.' : ''}`;
  }

  /** Everything that did not run, as one line. Without a concern of its own, a check that never ran is not a row. */
  function notRunLine(v) {
    const n = v.checklist.skipped;
    if (!n) return '';
    const noun = v.kind === 'email' ? 'email' : v.kind === 'file' ? 'type of file' : 'site';
    const them = n === 1 ? ['It', 'it'] : ['They', 'them'];
    const line = (count, why) => `${count} check${count === 1 ? '' : 's'} did not run. ${why}`;
    const trusted = v.knowledge && v.knowledge.trusted;
    // The checks that need the page or the site's records, apart from those this address gave nothing to look at.
    if (v.kind === 'url' && !trusted && !v.pageOpened && !(v.researched && partly(v))) {
      const deep = (v.checklist.items || []).filter((c) => c.status === 'skip' && c.research).length;
      const why = !v.researched ? (v.researchSkipReason || 'Research was not part of this scan').replace(/\.?$/, '.')
        : `Sentinel did not open the page, which ${deep === 1 ? 'it needs' : 'most of them need'}.`;
      const rest = n - deep;
      if (!deep) return line(n, `${them[0]} had nothing to look at in this address.`);
      return line(deep, why) + (rest ? ` ${rest} more had nothing to look at in this address.` : '');
    }
    // The true reason first: checks left out by the plan were not left out by a list that had not loaded.
    const why = trusted ? `A verified site does not need ${them[1]}.`
      : partly(v) ? `${n === 1 ? 'It may depend' : 'Some may depend'} on what could not be checked.`
        : `${them[0]} did not apply to this ${noun}.`;
    return line(n, why);
  }

  function threatTiles(v, { lockedLabel = 'Pro & up' } = {}) {
    return `<div class="threat-list">${THREATS.map((t) => {
      const th = v.threats[t];
      if (!th) {
        return `<div class="threat is-locked"><div class="threat__glyph">${Masks.svg(t)}</div><div><div class="threat__name">${Masks.NAMES[t]}</div><div class="threat__level"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>${esc(lockedLabel)}</div></div></div>`;
      }
      // No badge, but also no all-clear: nothing conclusive, or a scan that did not finish, stays out of the green.
      const unsure = !th.badge && (th.level === 'caution' || partly(v));
      const level = th.badge || th.level === 'caution' ? th.label : unsure ? 'Nothing found so far' : 'Clear';
      return `<div class="threat" ${status(unsure ? 'unsure' : th.badge)}>
        <div class="threat__glyph">${Masks.svg(t)}</div>
        <div>
          <div class="threat__name">${Masks.NAMES[t]}</div>
          <div class="threat__level">${esc(level)}</div>
          ${th.kind ? `<div class="threat__kind">${Masks.kindIcon(th.kind)}<span>${esc(th.kindLabel)}</span></div>` : ''}
        </div>
        <div class="threat__meter"><i style="width:${Math.max(3, th.score)}%"></i></div>
        <div class="threat__score mono">${th.score}<span>/100</span></div>
      </div>`;
    }).join('')}</div>`;
  }

  const STATUS_ICON = {
    fail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 7v6M12 17h.01"/></svg>',
    pass: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 12 4 4 8-9"/></svg>'
  };

  // Only what ran: a check that did not run is counted in one line under the result (notRunLine), never a grey row.
  function checklist(items) {
    const groups = new Map();
    for (const c of items.filter((x) => x.status !== 'skip')) {
      if (!groups.has(c.group)) groups.set(c.group, []);
      groups.get(c.group).push(c);
    }
    return [...groups].map(([group, list]) => {
      const bad = list.filter((c) => c.status === 'fail' || c.status === 'warn').length;
      const open = bad > 0 ? ' open' : '';
      const label = bad ? `${bad} concern${bad === 1 ? '' : 's'}` : `${list.length} passed`;
      // A group with concerns opens on its concerns alone; the checks it passed are one click away.
      const rest = bad ? list.length - bad : 0;
      // Check names say what a safe address is ("Not a known scam"). On a concern, what was found leads, in plain
      // words, so a red cross never sits beside "Not a known scam" on a page that is one.
      const body = (c) => ((c.status === 'fail' || c.status === 'warn') && c.detail
        ? `<b>${esc(c.plain || c.detail)}</b>${c.plain && c.plain !== c.detail ? `<span>${esc(c.detail)}</span>` : ''}`
        : `<b>${esc(c.title)}</b>${c.detail ? `<span>${esc(c.detail)}</span>` : ''}`);
      return `<details class="group${rest ? ' group--focus' : ''}"${open}>
        <summary><span>${esc(group)}</span><span class="group__count ${bad ? 'is-bad' : ''}">${label}</span><i></i></summary>
        <ul class="checks">${list.map((c) => `
          <li class="check check--${esc(c.status)}" data-status="${esc(c.status)}" data-threat="${esc(c.threat)}">
            <span class="check__icon">${STATUS_ICON[c.status]}</span>
            <span class="check__body">${body(c)}</span>
            <span class="check__tag">${esc(Masks.NAMES[c.threat])}</span>
          </li>`).join('')}
        </ul>
        ${rest ? `<button type="button" class="group__rest" data-show-rest>Show the other ${rest} check${rest === 1 ? '' : 's'}</button>` : ''}
      </details>`;
    }).join('');
  }

  /** Filter chips, search and expand/collapse for a rendered checklist. */
  function wireChecklist(root) {
    const bar = $('[data-check-tools]', root);
    if (!bar) return;
    const checks = $$('.check', root);
    const groups = $$('details.group', root);
    const search = $('[data-check-search]', bar);
    const count = $('[data-check-count]', bar);
    let status = 'all';
    const threats = new Set(THREATS);

    // Filtering, searching or expanding means the person wants the whole list: groups stop hiding their passes.
    const showAll = () => groups.forEach((g) => g.classList.remove('group--focus'));
    $$('[data-show-rest]', root).forEach((b) => b.addEventListener('click', () => b.closest('details').classList.remove('group--focus')));
    const apply = () => {
      showAll();
      const q = search.value.trim().toLowerCase();
      let shown = 0;
      for (const li of checks) {
        const s = li.dataset.status;
        const okStatus = status === 'all' || (status === 'concerns' ? s === 'fail' || s === 'warn' : s === status);
        const ok = okStatus && threats.has(li.dataset.threat) && (!q || li.textContent.toLowerCase().includes(q));
        li.hidden = !ok;
        if (ok) shown++;
      }
      for (const g of groups) {
        const visible = $$('.check', g).filter((li) => !li.hidden).length;
        g.hidden = visible === 0;
        if (q && visible) g.open = true;
        const c = $('.group__count', g);
        if (status !== 'all' || q || threats.size < THREATS.length) c.textContent = `${visible} shown`;
        else c.textContent = c.dataset.label;
      }
      count.textContent = `${shown} of ${checks.length}`;
    };
    $$('.group__count', root).forEach((c) => { c.dataset.label = c.textContent; });

    $$('[data-status-filter]', bar).forEach((b) => b.addEventListener('click', () => {
      status = b.dataset.statusFilter;
      $$('[data-status-filter]', bar).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      apply();
    }));
    $$('[data-threat-filter]', bar).forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.threatFilter;
      if (threats.has(t) && threats.size > 1) threats.delete(t); else threats.add(t);
      b.setAttribute('aria-pressed', String(threats.has(t)));
      apply();
    }));
    search.addEventListener('input', apply);
    const expand = $('[data-expand]', bar);
    expand.addEventListener('click', () => {
      const anyClosed = groups.some((g) => !g.hidden && !g.open);
      groups.forEach((g) => { g.open = anyClosed; });
      if (anyClosed) showAll();
      expand.textContent = anyClosed ? 'Collapse all' : 'Expand all';
    });
  }

  /** Plain-text summary of a verdict, for pasting into a message or a report. */
  function reportText(v) {
    const subject = v.kind === 'file' ? v.file.name : v.kind === 'email' ? (v.sender.address || 'Email') : v.url;
    const head = headline(v);
    const lines = [`Sentinel scan: ${head.title}`, subject, head.sub];
    const gaps = partlyLine(v, head);
    if (gaps) lines.push(gaps);
    lines.push('');
    for (const t of THREATS) if (v.threats[t]) lines.push(`${Masks.NAMES[t]}: ${v.threats[t].label} (${v.threats[t].score}/100)`);
    const concerns = v.checklist.items.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => c.plain || c.detail || c.title);
    if (concerns.length) { lines.push('', 'What Sentinel found:'); [...new Set(concerns)].forEach((c) => lines.push(`- ${c}`)); }
    const skipped = notRunLine(v);
    if (skipped) lines.push('', skipped);
    lines.push('', `Scanned ${new Date().toLocaleString()} with Sentinel`);
    return lines.join('\n');
  }

  function wireCopy(root, v) {
    const copy = $('[data-copy-report]', root);
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(reportText(v)); toast('Report copied. Paste it anywhere.', 'success'); }
      catch { toast('Couldn’t access the clipboard.', 'error'); }
    });
  }

  function wireVerdict(root, v) {
    wireChecklist(root);
    wireCopy(root, v);
    // Simple view (boot.js) keeps the answer and what to do; this brings the clues, the checklist and the actions back
    // for this one result.
    const details = $('[data-details]', root);
    if (details) details.addEventListener('click', () => {
      const open = details.closest('[data-result]').classList.toggle('is-full');
      details.setAttribute('aria-expanded', String(open));
      details.firstChild.textContent = open ? 'Hide details' : 'Show details';
    });
  }

  /** The full result view used by link, threat, file and email scans. */

  /**
   * What to do now, in plain words, for the kind of threat that was found. A red result used to end at "confirmed
   * scam"; the first thing a frightened person asks is "I already typed my password, what now?". No phone numbers
   * of our own: where a call is right, it is to the number on the person's card or the company's own site.
   */
  // The steps several places share (tech support, passwords) come from steps.js, so they never disagree. Pages that
  // never show a result do not load it.
  const S = (window.SentinelSteps && window.SentinelSteps.text) || {};
  const LOGIN = [
    'Do not type anything on this page.',
    S.password && `Already entered a password? ${S.password}`,
    S.twostep,
    'Entered card details? Call the number on the back of your card and ask for a new one.'
  ];
  const FILE = [
    // Defense is the Windows app's: a browser or a phone has nothing to quarantine with.
    window.sentinelDesktop ? 'Do not open the file. Delete it, or let Sentinel Defense quarantine it.' : 'Do not open the file. Delete it.',
    'Already opened it? Turn off Wi-Fi or unplug the cable, and run a full scan in Windows Security.',
    'Then change important passwords (email, bank) from another device.'
  ];
  const NEXT_STEPS = {
    phishing: LOGIN, impersonation: LOGIN, address: LOGIN, blocked: LOGIN,
    crypto: [
      'Never type a recovery phrase into a website: no real wallet or exchange will ever ask for it.',
      'Already did? Create a new wallet with a new phrase and move your funds there right away. The old one is not safe any more.',
      'Signed a transaction or approval on this site? Revoke it in your wallet as soon as you can.'
    ],
    delivery: [
      'Carriers do not collect fees through links in texts or emails.',
      'Check your parcel on the carrier\'s own site by typing its address yourself.',
      'Already paid? Call your bank or card issuer, using the number on your card, and report the charge.'
    ],
    support: ['Close the page.', S['no-call'], S['no-connect'], S['let-in']],
    prize: ['You did not win anything you never entered. Close the page.', 'Never pay a "fee" or give card details to claim a prize.'],
    store: ['Do not buy here: prices this low with no real contact details are how fake stores work.', 'Already paid? Ask your card issuer for a chargeback, using the number on your card.'],
    government: ['Government services never ask for payment through a link like this.', 'Go to the official site by typing its address yourself, or call the number printed on your letters.'],
    investment: ['Guaranteed or very high returns are the sign of an investment scam. Do not send money.', 'Already sent some? Report it to your bank and to your local fraud reporting service.'],
    romance: ['Someone you have not met asking for money or gift cards is almost always a scam.', 'Do not send money, and talk it over with someone you trust.'],
    disguised: FILE, macro: [...FILE.slice(0, 1), 'Never click "Enable editing" or "Enable content" on a document you did not expect.', ...FILE.slice(1)],
    archive: FILE, program: FILE, sample: FILE, stealer: FILE, drop: FILE, known: FILE,
    fake_update: ['Your browser updates itself from its own settings, never from a web page. Close this page.', ...FILE.slice(1)],
    paste_command: ['Do not paste anything into Run, PowerShell or Terminal: that is how this page would install malware.', S['ran-it']],
    miner: ['Close the page: it uses your computer to mine cryptocurrency.'],
    notification: ['Do not click "Allow". If you already did, remove the site from your browser\'s notification settings.'],
    hidden: ['Close the page. It hides what it does, which is how drive-by attacks start.']
  };
  // What to tick in the recovery guide (recover.js SITUATIONS) for each kind of threat, so it opens on the right steps.
  const HAPPENED = {
    phishing: 'password', impersonation: 'password', address: 'password', blocked: 'password', crypto: 'crypto',
    delivery: 'card', prize: 'card', store: 'card', government: 'card', investment: 'bank', romance: 'bank', support: 'remote'
  };
  /** The recovery guide, inside the app when this is the app, ticked for what the warning was about. */
  function recoverHref(head) {
    const happened = HAPPENED[head.kind] || (head.threat === 'scam' ? 'password' : 'file');
    return `${location.pathname.startsWith('/app') ? '/app/recover' : '/recover'}#happened=${happened}`;
  }
  /**
   * An email's steps, by what its checks found (server/lib/scan/email.js ids): "Do not type anything on this page" is
   * about web pages. Each step only when its part of the email raised a concern; reply and how to check always.
   */
  const EMAIL_FOUND = {
    replyTo: /^E(03|22)$/, link: /^(E1[012]|E29|E38|EL-)/, attachment: /^E(1[3-7]|27)$/, phone: /^E21$/, money: /^E(07|19|2[03-5]|36)$/
  };
  function emailSteps(v) {
    const ids = ((v.checklist && v.checklist.items) || []).filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => c.id);
    const found = (k) => ids.some((id) => EMAIL_FOUND[k].test(id));
    // Neither a link nor an attachment was found out, only the sender or the words: the usual next move is still to click.
    const neither = !found('link') && !found('attachment');
    return [
      found('replyTo') ? 'Do not reply. Your answer would go to the people who sent it, not to the company.' : neither ? 'Do not reply, and do not open its links or attachments.' : 'Do not reply to it.',
      found('replyTo') && neither && 'Do not open its links or attachments.',
      ...(found('link') ? ['Do not open its links. To check your account, type the company\'s address yourself.', S.password && `Already entered a password? ${S.password}`] : []),
      ...(found('attachment') ? ['Do not open the attachment. Delete the email.', FILE[1]] : []),
      found('phone') && 'Do not call the number in the email. Use the one on your card or bill, or the company\'s own app or official website.',
      found('money') && 'Do not send money, gift cards or codes, whatever the email says will happen.',
      'Contact the company the way you normally do: its own app, its site typed in yourself, or the number on your card or statement.'
    ].filter(Boolean);
  }

  function nextSteps(head, v) {
    if (!head || (head.tone !== 'red' && head.tone !== 'orange' && head.tone !== 'yellow')) return '';
    const steps = v && v.kind === 'email' ? emailSteps(v) : NEXT_STEPS[head.kind] || (head.threat === 'scam' ? LOGIN : FILE);
    const title = head.tone === 'yellow' ? 'If you are not sure' : 'What to do now';
    // Past the first steps (money sent, an ID number given, someone let in), the recovery guide puts everything in order.
    const more = head.tone === 'yellow' ? '' : `<p class="next-steps__more">Already clicked, paid or let someone in? <a href="${recoverHref(head)}">Open the recovery guide</a> for every step, in order.</p>`;
    return `<div class="next-steps next-steps--${head.tone}"><h3>${title}</h3><ol>${steps.filter(Boolean).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>${more}</div>`;
  }

  // A page flagged as an imitation of a brand or of one of the person's own sites: one way to the real one, the
  // address the scanner named (brands.js, mysites.js), never one made from the scanned link.
  function realSite(v) {
    const r = v.realSite;
    if (!r || typeof r.url !== 'string' || !/^https:[/][/][a-z0-9.-]+[/]$/.test(r.url)) return '';
    return `<p class="real-site"><a class="btn btn--gold btn--sm" data-real-site href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Go to the real ${esc(r.host)}</a></p>`;
  }

  /**
   * A result's mask: the real one, a still picture until the app lays the 3D model over it (app.js riseMask), when
   * there is a threat to show. A clean result keeps its small flat mark: it needs no ceremony.
   */
  function resultGlyph(threat, tone) {
    if (tone === 'clear' || tone === 'partial') return `<div class="result__glyph" ${status(tone === 'partial' ? 'unsure' : null)}>${Masks.svg(threat)}</div>`;
    return `<div class="result__glyph result__glyph--mask" aria-hidden="true"><span class="m3" data-verdict-mask="${esc(threat)}" data-tint="${esc(tone)}"><img src="/assets/img/masks/${esc(threat)}-${esc(tone)}.webp" width="700" height="1000" alt=""></span></div>`;
  }

  function verdict(v, { lockedLabel } = {}) {
    const head = headline(v);
    const subject = v.kind === 'file' ? v.file.name : v.kind === 'email' ? (v.sender.address || 'Email') : v.host;
    const facts = [];
    if (v.knowledge) {
      const all = v.knowledge.sources.length;
      const left = v.knowledge.feeds ? v.knowledge.feeds.total - v.knowledge.feeds.ready : 0;
      facts.push(['Threat sources', left ? `${all} of ${all + left} checked` : `${all} checked`]);
      facts.push(['Known record', v.knowledge.known ? 'Yes' : v.knowledge.trusted ? 'Verified site' : 'None found']);
    }
    if (v.comparison && v.comparison.compared) facts.push(['Compared with', `${v.comparison.compared} known scam domains`]);
    if (v.research) {
      const r = v.research;
      if (r.domainAgeDays != null) facts.push(['Domain age', r.domainAgeDays < 60 ? `${r.domainAgeDays} days` : r.domainAgeDays < 730 ? `${Math.round(r.domainAgeDays / 30)} months` : `${Math.round(r.domainAgeDays / 365)} years`]);
      if (r.registrar) facts.push(['Registrar', r.registrar]);
      if (r.certificateIssuer) facts.push(['Certificate', r.certificateIssuer]);
      if (v.pageOpened) facts.push(['Redirects', String(r.redirects)]);
      if (r.pageTitle) facts.push(['Page title', r.pageTitle]);
    }
    if (v.file) {
      facts.push(['Type', v.file.type.toUpperCase()]);
      facts.push(['Size', bytes(v.file.size)]);
      facts.push(['SHA-256', `${v.file.sha256.slice(0, 16)}…`]);
    }

    const notes = [];
    // Not on a verified site: "no threat source has a record" beside "Known record: Verified site" read as a contradiction.
    if (v.knowledge && v.knowledge.discountApplied && !v.knowledge.trusted && !(v.knowledge.feeds && !v.knowledge.feeds.ready)) notes.push('No threat list has a record of this site, so its risk was lowered by 20%.');
    if (v.comparison && v.comparison.kits.length) notes.push(`Page matches known scam pattern: ${v.comparison.kits.map((k) => k.label).join(', ')}.`);
    if (v.comparison && v.comparison.similarDomains.length) notes.push(`Built like known scam domains: ${v.comparison.similarDomains.slice(0, 5).join(', ')}.`);

    const gaps = partlyLine(v, head);
    // The clue under the verdict is not said again; a verdict with no lead of its own (a clear one) lists them all.
    const clues = (v.clues || []).slice(head.lead ? 1 : 0);
    const cluesTitle = head.lead ? 'Other clues' : head.tone === 'clear' || head.tone === 'partial' ? 'Small things Sentinel noticed' : 'Why';
    const skipped = notRunLine(v);
    // Under a warning the gaps come last, and say they change nothing: read straight after "This is a confirmed scam" they took it back.
    const warned = head.tone === 'red' || head.tone === 'orange';
    const ran = v.checklist.total - v.checklist.skipped;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    return `<article class="result result--${head.tone}" data-result>
      <header class="result__head">
        ${resultGlyph(head.threat, head.tone)}
        <div class="result__title">
          <h2>${esc(head.title)}</h2>
          <p><span class="mono">${esc(subject)}</span></p>
          ${head.kind ? `<p class="result__kind">${Masks.kindIcon(head.kind)}<span>${esc(head.kindLabel)}</span></p>` : ''}
          <p class="result__sub result__lead">${esc(head.sub)}</p>
          ${gaps && !warned ? `<p class="result__sub result__partly" data-partly>${esc(gaps)}</p>` : ''}
        </div>
      </header>
      ${realSite(v)}
      ${nextSteps(head, v)}
      <button type="button" class="result__details" data-details aria-expanded="false"><span>Show details</span><i aria-hidden="true"></i></button>
      ${clues.length ? `<div class="reasons"><h3>${cluesTitle}</h3><ul>${clues.map((c) => `<li data-clue="${esc(c.clue)}"><span class="dot" ${status(v.threats[c.threat] && v.threats[c.threat].badge || 'unsure')}></span>${esc(c.text)}</li>`).join('')}</ul></div>` : ''}
      <details class="result__more" data-more>
        <summary><span>See everything Sentinel checked</span><i></i></summary>
        ${threatTiles(v, { lockedLabel })}
        ${facts.length ? `<dl class="facts">${facts.map(([k, val]) => `<div><dt>${esc(k)}</dt><dd>${esc(val)}</dd></div>`).join('')}</dl>` : ''}
        ${notes.length ? `<div class="notes">${notes.map((n) => `<p>${esc(n)}</p>`).join('')}</div>` : ''}
        <div class="result__checklist">
          <div class="result__checklist-head"><h3>Checklist</h3><span class="mono muted result__tally" data-tally><span>${plural(ran, 'check')} ran</span><i> &middot; </i><span>${v.checklist.failed} failed &middot; ${plural(v.checklist.warned, 'warning')}</span></span></div>
          <div class="tools" data-check-tools>
            <div class="tools__group" role="group" aria-label="Show">
              <button type="button" class="fchip" data-status-filter="all" aria-pressed="true">All</button>
              <button type="button" class="fchip" data-status-filter="concerns" aria-pressed="false">Concerns</button>
              <button type="button" class="fchip" data-status-filter="pass" aria-pressed="false">Passed</button>
            </div>
            <div class="tools__group" role="group" aria-label="Threat">
              ${THREATS.map((t) => `<button type="button" class="fchip fchip--${t}" data-threat-filter="${t}" aria-pressed="true">${Masks.svg(t)}${Masks.NAMES[t]}</button>`).join('')}
            </div>
            <label class="tools__search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" placeholder="Find a check" aria-label="Find a check" data-check-search></label>
            <span class="mono muted" data-check-count>${ran} of ${ran}</span>
            <button type="button" class="btn btn--sm" data-expand>Expand all</button>
          </div>
          ${checklist(v.checklist.items)}
        </div>
      </details>
      ${gaps && warned ? `<p class="result__notrun" data-partly>${esc(gaps)} The warning stands either way.</p>` : ''}
      ${skipped ? `<p class="result__notrun" data-not-run>${esc(skipped)}</p>` : ''}
    </article>`;
  }

  // A sign-in form's script has bound it: boot.js stops holding presses, and one that was held goes through now.
  function formReady(form) {
    form.dataset.live = '1';
    const held = form.dataset.held !== undefined;
    window.SentinelReleaseForm(form);
    if (held) form.requestSubmit();
  }

  return { api, ApiError, esc, $, $$, h, ago, until, bytes, toast, stateBlock, busy, formReady, verdict, resultGlyph, wireVerdict, wireCopy, reportText, headline, threatTiles, status, emailSteps, THREATS, SEV };
})();
