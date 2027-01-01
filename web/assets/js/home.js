/* Sentinel home page: live demo search, mask explorer, try a link, the falling mask. */
(() => {
  'use strict';

  const Site = window.Site;
  const { $, $$ } = Site;
  // Off, asked at the moment (Site.reduced follows boot.js data-motion), so a change of Motion holds at once.
  const reduced = () => Site.reduced;
  const Masks = window.SentinelMasks;

  const ORDER = ['scam', 'virus', 'malware'];
  const NAMES = { scam: 'Scam', virus: 'Virus', malware: 'Malware' };
  // A status is named on its element (data-status); sentinel.css gives it the colour, and caution its ink and edged mask.
  const statusOf = (badge) => badge || 'green';
  const status = (badge) => `data-status="${esc(statusOf(badge))}"`;
  const RANK = { null: 0, yellow: 1, orange: 2, red: 3 };
  const rank = (badge) => RANK[badge || null];

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wait = (ms) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));

  /** Masks for every threat that earned a colour, worst first. */
  const flagged = (v) => ORDER.filter((t) => v.threats[t] && v.threats[t].badge)
    .sort((a, b) => rank(v.threats[b].badge) - rank(v.threats[a].badge));

  // On a static export the verdicts are baked in at build time; with a server
  // behind the page they come from the live engine.
  const examples = window.SENTINEL_DEMO
    ? Promise.resolve(window.SENTINEL_DEMO)
    : fetch('/api/v1/demo/examples')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .catch(() => null);

  /* ================================================================ demo search */

  const stage = $('[data-stage]');
  if (stage) {
    const serp = $('[data-serp]', stage);
    const scanline = $('[data-scanline]', stage);
    const queryText = $('[data-query-text]', stage);
    const verdictFloat = $('[data-float="verdict"]', stage);
    const mailFloat = $('[data-float="mail"]', stage);
    const chips = $$('[data-query]', stage);
    const replay = $('[data-replay]', stage);
    const v = {
      icon: $('[data-v-icon]', stage),
      title: $('[data-v-title]', stage),
      host: $('[data-v-host]', stage),
      why: $('[data-v-why]', stage),
      checks: $('[data-v-checks]', stage),
      source: $('[data-v-source]', stage)
    };

    let data = null;
    let current = 'paypal';
    let run = 0; // bumps on every new scan so stale timers stop quietly
    let rows = [];

    function showVerdict(result, row) {
      rows.forEach((r) => { r.classList.toggle('is-selected', r === row); r.setAttribute('aria-pressed', String(r === row)); });
      const worst = flagged(result)[0];
      const badge = worst ? result.threats[worst].badge : null;
      v.icon.innerHTML = Masks.svg(worst || 'scam');
      v.icon.dataset.status = statusOf(badge);
      v.title.textContent = badge ? result.overall.label : 'No threats found';
      v.host.textContent = result.host;
      const kind = worst && result.threats[worst].kind;
      const kindEl = stage.querySelector('[data-v-kind]');
      if (kindEl) {
        kindEl.hidden = !kind;
        kindEl.innerHTML = kind ? `${Masks.kindIcon(kind)}<span>${esc(result.threats[worst].kindLabel)}</span>` : '';
        kindEl.dataset.status = statusOf(badge);
      }
      for (const t of ORDER) {
        const bar = $(`[data-v-bar="${t}"]`, stage);
        const threat = result.threats[t];
        bar.dataset.status = statusOf(threat.badge);
        $('.bar__fill', bar).style.setProperty('--w', Math.max(threat.score, 2));
        $('b', bar).textContent = threat.score;
        bar.title = threat.label;
      }
      const reasons = result.reasons.slice(0, 3);
      v.why.innerHTML = reasons.length
        ? reasons.map((r) => `<li>${esc(r.text)}</li>`).join('')
        : `<li>${result.discounted ? 'No record of this site in any threat feed, so scores were lowered' : 'Nothing in the checklist raised a concern'}</li>`;
      v.checks.textContent = `${result.checks.total - (result.checks.skipped || 0)} checks · ${result.checks.failed + result.checks.warned} flagged`;
      v.source.textContent = result.known ? 'Known threat' : 'Checklist';
      verdictFloat.style.minHeight = '';
      verdictFloat.classList.add('is-on');
      verdictFloat.classList.remove('is-updating');
      void verdictFloat.offsetWidth;
      verdictFloat.classList.add('is-updating');
    }

    /** While a search runs the card holds no verdict: the last search's answer beside new results would be about the wrong site. */
    function clearVerdict() {
      verdictFloat.style.minHeight = `${verdictFloat.offsetHeight}px`;   // it keeps its size until the answer is in
      v.icon.dataset.status = 'unsure';
      v.title.textContent = 'Checking the results';
      for (const el of [v.host, v.why, v.checks, v.source]) el.textContent = '';
      stage.querySelector('[data-v-kind]').hidden = true;
      for (const t of ORDER) {
        const bar = $(`[data-v-bar="${t}"]`, stage);
        bar.dataset.status = 'unsure';
        $('.bar__fill', bar).style.setProperty('--w', 0);
        $('b', bar).textContent = '';
        bar.title = '';
      }
    }

    function renderResults(set) {
      serp.innerHTML = '<div class="serp__q">About 48,200,000 results</div>' + set.results.map((r, i) => `
        <div class="res is-entering" role="button" tabindex="0" aria-pressed="false" style="--d:${i * 0.06}s" data-i="${i}">
          <div class="res__title">${esc(r.title)} <span class="masks"></span></div>
          <div class="res__url">${esc(r.url)}</div>
          <p class="res__desc">${esc(r.desc)}</p>
        </div>`).join('');
      serp.appendChild(scanline);
      rows = $$('.res', serp);
      rows.forEach((row) => {
        const pick = () => showVerdict(set.results[Number(row.dataset.i)], row);
        row.addEventListener('click', pick);
        row.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); }
          if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
            ev.preventDefault();
            const next = rows[rows.indexOf(row) + (ev.key === 'ArrowDown' ? 1 : -1)];
            if (next) { next.focus(); next.click(); }
          }
        });
      });
    }

    async function typeQuery(text, id) {
      if (reduced()) { queryText.textContent = text; return; }
      queryText.textContent = '';
      for (let i = 1; i <= text.length; i++) {
        if (id !== run) return;
        queryText.textContent = text.slice(0, i);
        await wait(22 + Math.random() * 30);
      }
    }

    async function play(key) {
      if (!data) return;
      const id = ++run;
      current = key;
      const set = data.serp[key];
      chips.forEach((c) => c.setAttribute('aria-selected', String(c.dataset.query === key)));
      verdictFloat.classList.remove('is-on');
      mailFloat.classList.remove('is-on');
      clearVerdict();
      await typeQuery(set.query, id);
      if (id !== run) return;
      renderResults(set);
      serp.style.setProperty('--scan-end', `${serp.offsetHeight + 20}px`);
      scanline.classList.remove('is-running');
      void scanline.offsetWidth;
      if (!reduced()) scanline.classList.add('is-running');

      await Promise.all(rows.map(async (row, i) => {
        await wait(280 + (row.offsetTop / serp.offsetHeight) * 2300);
        if (id !== run) return;
        const result = set.results[i];
        const slot = $('.masks', row);
        const threats = flagged(result);
        threats.forEach((t, k) => {
          const m = document.createElement('span');
          m.className = `m m--${result.threats[t].badge}`;
          m.title = result.threats[t].label;
          m.setAttribute('role', 'img');
          m.setAttribute('aria-label', `${Masks.NAMES[t]}: ${result.threats[t].label}`);
          m.innerHTML = Masks.svg(t);
          slot.appendChild(m);
          setTimeout(() => m.classList.add('is-on'), reduced() ? 0 : k * 110);
        });
        if (threats.length && result.threats[threats[0]].badge === 'red') row.classList.add('is-danger');
      }));
      if (id !== run) return;

      // Open the most dangerous result so the panel always has something to explain.
      let worst = 0;
      set.results.forEach((r, i) => {
        const score = (x) => Math.max(...ORDER.map((t) => rank(x.threats[t].badge) * 1000 + x.threats[t].score));
        if (score(r) > score(set.results[worst])) worst = i;
      });
      showVerdict(set.results[worst], rows[worst]);
      await wait(600);
      if (id === run) mailFloat.classList.add('is-on');
    }

    chips.forEach((chip, i) => {
      chip.addEventListener('click', () => {
        play(chip.dataset.query);
      });
      chip.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
        const next = chips[(i + (ev.key === 'ArrowRight' ? 1 : chips.length - 1)) % chips.length];
        next.focus();
        next.click();
      });
    });
    replay.addEventListener('click', () => play(current));

    let started = false;
    new IntersectionObserver((entries, obs) => {
      if (!entries[0].isIntersecting) return;
      obs.disconnect();
      stage.classList.add('is-in');
      examples.then((d) => {
        if (!d) {
          // Offline or rate limited: keep the static markup and just reveal it.
          $$('.res', serp).forEach((row) => (row.dataset.masks || '').split(',').filter(Boolean).forEach((pair) => {
            const [threat, color] = pair.split(':');
            $('.masks', row).insertAdjacentHTML('beforeend', `<span class="m m--${color} is-on" role="img" aria-label="${Masks.NAMES[threat]}: ${{ yellow: 'possible', orange: 'likely', red: 'confirmed' }[color]}">${Masks.svg(threat)}</span>`);
          }));
          verdictFloat.classList.add('is-on');
          $('.stage__controls', stage).hidden = true;
          $('.stage__hint', stage).hidden = true;
          return;
        }
        data = d;
        if (!started) { started = true; play(current); }
      });
    }, { threshold: 0.25 }).observe(stage);
  }

  /* ============================================================== mask explorer */

  // One mask at a time, chosen by tabs: the arrows, Home and End move and choose at once. What is not chosen is out of
  // sight and out of reach (home.css), and its mask stops being drawn.
  const trio = $('[data-trio]');
  if (trio) {
    const tabs = $$('[role="tab"]', trio);
    const plateOf = (t) => document.getElementById(t.getAttribute('aria-controls'));
    const open = (i) => {
      tabs.forEach((t, k) => {
        t.setAttribute('aria-selected', String(k === i));
        t.tabIndex = k === i ? 0 : -1;
        plateOf(t).toggleAttribute('data-away', k !== i);
      });
      trio.style.setProperty('--tab', i);
      trio.dataset.switched = '';
    };
    tabs.forEach((t, i) => {
      const plate = plateOf(t);
      plate.setAttribute('role', 'tabpanel');
      plate.setAttribute('aria-labelledby', t.id);
      plate.tabIndex = 0;
      t.addEventListener('click', () => { if (t.getAttribute('aria-selected') !== 'true') open(i); });
      t.addEventListener('keydown', (ev) => {
        const to = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[ev.key];
        if (to === undefined) return;
        ev.preventDefault();
        if (to !== i) open(to);
        tabs[to].focus();
      });
    });
  }

  for (const card of $$('[data-trio] [data-threat]')) {
    const threat = card.dataset.threat;
    const buttons = $$('[data-sev]', card);
    const slot = $('[data-example]', card);

    const exampleHTML = (ex) => {
      const t = ex.threats[threat];
      const reasons = ex.reasons.filter((r) => r.threat === threat).concat(ex.reasons.filter((r) => r.threat !== threat)).slice(0, 3);
      return `
        <div class="example__context">${esc(ex.context)}</div>
        <div class="example__url">${esc(ex.url)}</div>
        <div class="example__meter"><div class="bar__track"><div class="bar__fill"></div></div><b>${t.score}/100</b></div>
        <ul class="example__why">${reasons.map((r) => `<li>${esc(r.text)}</li>`).join('')}</ul>
        <span class="example__tag">${t.kind ? `${Masks.kindIcon(t.kind)} ${esc(t.kindShort)} · ` : ''}${esc(t.label)} · ${ex.known ? 'known threat' : `${ex.checks.failed + ex.checks.warned} of ${ex.checks.total - (ex.checks.skipped || 0)} checks flagged`}</span>`;
    };
    // The example box keeps the height of its tallest severity, so switching never moves the buttons or the page:
    // all three are measured once (and again when the width changes).
    let reservedAt = -1;
    const reserve = (d) => {
      const width = slot.clientWidth;
      if (!d || !d.masks[threat] || width === reservedAt) return;
      reservedAt = width;
      slot.style.minHeight = '';
      // The box fills its card (home.css), and the card is as tall as the tallest of the three: measured like that, a narrow
      // window's height was read back as this one's, and the cards never came down again.
      slot.style.flex = 'none';
      const keep = slot.innerHTML;
      let tallest = 0;
      for (const ex of Object.values(d.masks[threat])) {
        slot.innerHTML = exampleHTML(ex);
        tallest = Math.max(tallest, slot.offsetHeight);
      }
      slot.innerHTML = keep;
      slot.style.flex = '';
      slot.style.minHeight = `${tallest}px`;
    };
    addEventListener('resize', () => { reservedAt = -1; examples.then((d) => { if (!slot.hidden) reserve(d); }); }, { passive: true });

    let shown = (buttons.find((x) => x.getAttribute('aria-pressed') === 'true') || buttons[0]).dataset.sev;
    const choose = async (b, focus) => {
      buttons.forEach((x) => {
        x.setAttribute('aria-pressed', String(x === b));
        x.tabIndex = x === b ? 0 : -1;
      });
      if (focus) b.focus();
      const sev = b.dataset.sev;
      card.dataset.status = sev;
      // The mask itself takes the colour: each card carries a render in every severity colour, and in 3D the model
      // changes: the old mask breaks into its particles, which fall and rise as the new one (mask3d.js).
      $$('[data-tint]', card).forEach((img) => img.classList.toggle('is-on', img.dataset.tint === sev));
      delete trio.dataset.switched;   // from here the example settles in by its own entrance, not the card's
      const before = shown;
      shown = sev;
      if (sev !== before) {
        const m3 = window.SentinelMask3D && window.SentinelMask3D.get($('.plate__art', card));
        if (m3) m3.scatter(sev);
      }

      const d = await examples;
      const ex = d && d.masks[threat] && d.masks[threat][sev];
      if (!ex || b.getAttribute('aria-pressed') !== 'true') return;
      const t = ex.threats[threat];
      slot.hidden = false;
      reserve(d);
      slot.innerHTML = exampleHTML(ex);
      // Restart the entrance animation for each switch.
      slot.style.animation = 'none';
      void slot.offsetWidth;
      slot.style.animation = '';
      requestAnimationFrame(() => { $('.bar__fill', slot).style.setProperty('--w', Math.max(t.score, 2)); });
    };

    // The example for the severity already showing, from the start: the box never appears mid-scroll.
    choose(buttons.find((x) => x.getAttribute('aria-pressed') === 'true') || buttons[0]);

    buttons.forEach((b, i) => {
      b.tabIndex = b.getAttribute('aria-pressed') === 'true' ? 0 : -1;
      b.addEventListener('click', () => choose(b));
      b.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
        ev.preventDefault();
        choose(buttons[(i + (ev.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length], true);
      });
    });
  }

  /* ================================================================ try a link */

  const form = $('[data-try-form]');
  if (form) {
    const out = $('[data-try-out]');
    const input = form.elements.url;
    const button = $('button', form);
    // A copy of the site with no server behind it (scripts/build-static.js) checks the link here, in the browser,
    // with the engine's own checklist (server/lib/scan/offline.js, bundled as assets/js/engine.js). Nothing is sent.
    const here = Boolean(window.SENTINEL_STATIC);
    // Fast, or delicate: the site researched too, with quiet binary behind the wait (binary.js).
    let tryMode = 'fast';
    const note = $('[data-try-note]');
    const NOTES = here
      ? { fast: 'Sentinel’s address checks, run here in your browser. The link is not sent anywhere.',
        delicate: 'The Sentinel app looks up how old the site is. Here, the link gets the fast check, in your browser.' }
      : { fast: 'Threat lists, the checklist and known scam names, in about a second.',
        delicate: 'Also looks up how old the site is. Three a day without an account.' };
    if (here) {
      // Delicate would run the same fast check here, so the choice is not offered.
      const opts = $('.try__opts');
      if (opts) opts.hidden = true;
      const lede = $('[data-try-lede]');
      if (lede) lede.textContent = 'Paste it here. Sentinel’s address checks run right in your browser, so the link is never sent anywhere. The Sentinel app adds the public threat lists and live scanning.';
    }
    $$('[data-try-mode]').forEach((b) => b.addEventListener('click', () => {
      tryMode = b.dataset.tryMode;
      $$('[data-try-mode]').forEach((x) => { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      if (note) note.textContent = NOTES[tryMode] || NOTES.fast;
    }));

    // Loaded on the first check only: the checklist and its word list are too big to make every visitor wait for.
    let engineLoad = null;
    const localEngine = () => engineLoad || (engineLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'assets/js/engine.js';
      s.onload = () => (window.SentinelEngine ? resolve(window.SentinelEngine) : s.onerror());
      s.onerror = () => { engineLoad = null; s.remove(); reject(new Error('Could not load the checker. Try again in a moment.')); };
      document.head.appendChild(s);
    }));

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const url = input.value.trim();
      if (!url) return;
      button.disabled = true;
      button.innerHTML = '<span class="spinner" role="img" aria-label="Checking"></span>';
      out.setAttribute('aria-busy', 'true');
      const dig = !here && tryMode === 'delicate' && window.SentinelBinary ? window.SentinelBinary.dig(out, { around: true }) : null;
      try {
        if (here) {
          const v = await (await localEngine()).scan(url);
          if (!v.ok) throw new Error(v.message);
          renderTry(v);
          return;
        }
        const res = await fetch('/api/v1/demo/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, mode: tryMode })
        });
        const body = await res.json().catch(() => ({}));
        // As in ui.js api(): a server fault never shows its own text, only a plain sentence.
        if (!res.ok) throw new Error((res.status < 500 && body.error && body.error.message) || 'Could not check that link right now.');
        renderTry(body.verdict);
        if (dig) dig.finish();
      } catch (err) {
        if (dig) dig.stop();
        // A failed connection surfaces as a TypeError whose text is the browser's, not ours.
        out.innerHTML = `<div class="try__empty"><p>${esc(err.name === 'Error' ? err.message : 'Could not check that link right now.')}</p>${here ? '' : '<a class="btn btn--gold btn--sm" href="/signup">Create free account</a>'}</div>`;
      } finally {
        button.disabled = false;
        button.textContent = 'Check';
        out.removeAttribute('aria-busy');
      }
    });

    function renderTry(v) {
      const worst = flagged(v)[0];
      const badge = worst ? v.threats[worst].badge : null;
      // Checked here, nothing was looked up in a threat list: a clean result is not "No threats found", and not green.
      const unlisted = v.local && !badge;
      const title = badge ? esc(v.overall.label) : unlisted ? 'No warning signs in the address' : 'No threats found';
      // What was left out is not counted as checked.
      const ran = v.checks.total - (v.checks.skipped || 0);
      out.innerHTML = `
        <div class="try__result" ${status(unlisted ? 'unsure' : badge)}>
          <div class="try__head">
            <div class="try__icon">${Masks.svg(worst || 'scam')}</div>
            <div style="min-width:0"><h3>${title}</h3><p>${esc(v.host)}</p></div>
          </div>
          ${unlisted ? '<p class="try__caveat">Threat lists were not checked here. The Sentinel app checks them.</p>' : ''}
          ${v.partial ? '<p class="try__caveat">Some checks did not run: the word list could not load. Check again in a moment for the full result.</p>' : ''}
          <div class="try__threats">
            ${ORDER.map((t) => `<div class="try__threat" ${status(unlisted ? 'unsure' : v.threats[t].badge)}>${Masks.svg(t)}<b>${esc(v.threats[t].label)}</b><span>${NAMES[t]} &middot; ${v.threats[t].score}/100</span></div>`).join('')}
          </div>
          <ul class="try__why">${v.reasons.length ? v.reasons.map((r) => `<li>${esc(r.text)}</li>`).join('') : `<li>${v.discounted ? 'No record in any threat feed and nothing in the checklist raised a concern' : 'Nothing in the checklist raised a concern'}</li>`}</ul>
          <div class="try__foot">
            <span>${v.known ? 'Known threat' : `${ran} checks &middot; ${v.checks.failed + v.checks.warned} flagged &middot; ${v.local ? 'checked in your browser' : v.pageOpened ? 'page opened and read' : v.researched ? 'age and records checked, page not opened' : 'page not opened'}`}</span>
            ${v.local
    ? '<a href="download.html">Threat lists come with the app &rarr;</a>'
    : `<a href="/signup?next=${encodeURIComponent(`/app/check?url=${encodeURIComponent(v.url)}`)}">Look deeper with Sentinel Pro &rarr;</a>`}
          </div>
        </div>`;
    }

    $$('[data-try-example]').forEach((chip) => chip.addEventListener('click', () => {
      input.value = chip.dataset.tryExample;
      form.requestSubmit();
    }));
  }

  /* ========================================================= clickable demo rows */

  $$('.demo-row[data-why]').forEach((row) => {
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-expanded', 'false');
    const toggle = () => {
      const open = row.getAttribute('aria-expanded') !== 'true';
      row.setAttribute('aria-expanded', String(open));
      const existing = $('.demo-row__why', row);
      if (!open) { existing && existing.remove(); return; }
      row.insertAdjacentHTML('beforeend', `<div class="demo-row__why">${esc(row.dataset.why)}</div>`);
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
  });

  /* ======================================================= the colours: a falling mask */

  // The pinned colours section: a real 3D mask (mask3d.js, data-fall) falls down the screen as the page scrolls and
  // tumbles on several axes, changing colour half way round at each reading. This only tells it how far through the
  // section the page is (mask3d.js glides to it: drawn while catching up, never at rest or off screen) and keeps the
  // words, the section's tone and pictures (data-on, --e), and the stills that stand in without WebGL, on the reading the
  // mask has got to (the page's own place, where there is no 3D mask to follow).
  const flip = $('[data-flip]');
  if (flip) {
    const stage = $('.flip__stage', flip);
    const front = $$('img', stage);
    const items = $$('.flip__item', flip);
    const sets = $$('.flip__set', flip);
    let at = -1;
    const place = (p) => {
      const level = p < 1 / 3 ? 0 : p < 2 / 3 ? 1 : 2;
      if (level !== at) {
        at = level;
        flip.dataset.on = String(level);
        items.forEach((li, i) => li.classList.toggle('is-on', i === level));
        front.forEach((img, i) => img.classList.toggle('is-on', i === level));
      }
      // This reading's pictures come in quickly, slow to nothing at its stop and leave as they came: -1 at one change, 0
      // at the stop, 1 at the next, squared (home.css --e). Told only to them, not to the whole section.
      // Nothing comes before the first or after the last, so yellow's do not arrive and red's do not leave: they rest.
      const d = Math.max(level ? -1 : 0, Math.min(level < 2 ? 1 : 0, (p * 3 - level) * 2 - 1));
      const e = (d * Math.abs(d)).toFixed(4);
      for (const set of sets) if (Number(set.dataset.level) === level) set.style.setProperty('--e', e);
    };
    const pick = () => {
      const r = flip.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - innerHeight)));
      flip.classList.toggle('is-calm', reduced());
      const m = window.SentinelMask3D && window.SentinelMask3D.get(stage);
      if (m) { m.onfall = place; m.fall(p); }
      if (!m || !stage.classList.contains('mask3d--ready')) place(p);
    };
    let queued = false;
    addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; pick(); }); } }, { passive: true });
    addEventListener('resize', pick);
    document.addEventListener('sentinel:motion', pick);
    stage.addEventListener('mask3d:ready', pick);
    pick();
  }

})();
