/* Sentinel Companion settings. */
(() => {
  'use strict';
  const ext = globalThis.browser && globalThis.browser.runtime ? globalThis.browser : globalThis.chrome;

  const DEFAULTS = {
    apiBase: '',
    enabled: true,
    liveMode: 'fast',
    emailProtection: false,
    warnOnNavigate: true,
    marksLevel: 'all',
    warningsLevel: 'all',
    scanOverlay: true,
    commandGuard: true,
    chatHints: true,
    motion: 'full'
  };
  const saved = document.getElementById('saved');
  // One line says what became of the last change. A save that answers late (both storages are asked) never covers
  // what a newer change said, and a message only clears itself.
  let told = 0;
  const ticket = () => ++told;
  function say(t, color, text, ms) {
    if (t !== told) return;
    saved.style.color = color;
    saved.textContent = text;
    if (ms) setTimeout(() => { if (t === told) saved.textContent = ''; }, ms);
  }

  /*
   * Look: Theme and Colour as two groups of radio buttons, as in the app's own picker (the arrow keys move the choice
   * and a screen reader says the group, the name and which is on). Each coin is struck in its accent's own colours
   * from the one table (look.js). A choice opens out from where it was pressed.
   */
  const L = globalThis.SentinelLook;
  const Here = globalThis.SentinelLookHere;
  if (L && Here) {
    document.getElementById('lookModes').innerHTML = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']]
      .map(([v, name]) => `<label class="look-mode"><input type="radio" name="look-mode" value="${v}"><span>${name}</span></label>`).join('');
    document.getElementById('lookCoins').innerHTML = L.ACCENTS.map((a) => {
      const v = a.id === 'gold' ? L.GOLD.dark.web : null;
      const r = v ? [v[200], v[400], v[600]] : ((x) => [x['--gold-200'], x['--gold-400'], x['--gold-600']])(L.ramp(a.id, 'dark'));
      return `<label class="look-coin" style="--c1:${r[0]};--c2:${r[1]};--c3:${r[2]}"><input type="radio" name="look-accent" value="${a.id}"><i aria-hidden="true"></i><span>${a.name}</span></label>`;
    }).join('');
    const look = document.getElementById('look');
    const tick = (r) => { for (const i of look.querySelectorAll('input')) i.checked = i.value === (i.name === 'look-mode' ? r.mode : r.accent); };
    tick(Here.get());
    Here.on(tick);
    look.addEventListener('change', (ev) => {
      const t = ev.target;
      const box = t.parentNode.getBoundingClientRect();
      Here.set(t.name === 'look-mode' ? { mode: t.value } : { accent: t.value }, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
    });
  }

  /** The sentence at the top is the one the popup says. */
  async function headline() {
    const state = await Promise.resolve(ext.runtime.sendMessage({ type: 'state' })).catch(() => null);
    const said = globalThis.SentinelSay.protection(state);
    document.getElementById('headline').textContent = said.title;
    document.getElementById('headLine').textContent = said.line;
    return state;
  }

  const asked = headline();
  let showServer = () => {};
  Promise.all([SentinelStore.get(DEFAULTS), SentinelStore.mayMail()]).then(([stored, mayMail]) => {
    stored = stored || {};
    if (!mayMail) stored.emailProtection = false;   // Firefox was not allowed to send email: nothing is checked, so it is off here
    for (const key of Object.keys(DEFAULTS)) {
      const el = document.getElementById(key);
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = Boolean(stored[key]);
      else el.value = stored[key];
      el.addEventListener('change', () => {
        let value = el.type === 'checkbox' ? el.checked : el.value.trim();
        const t = ticket();
        if (key === 'apiBase') {
          try {
            // Empty: no server of one's own.
            if (value) {
              const u = new URL(value);
              if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('https required');
              value = u.origin;
            }
          } catch {
            say(t, 'var(--red)', 'Server must be an https:// address');
            el.value = stored.apiBase;
            return;
          }
        }
        const allowed = key === 'emailProtection' && value ? SentinelStore.askMail() : Promise.resolve(true);
        allowed.then((yes) => {
          if (!yes) {
            el.checked = false;
            say(t, 'var(--red)', 'Email protection stays off. It needs your permission in Firefox to send emails to your Sentinel scanner.', 6000);
            return true;
          }
          return SentinelStore.set({ [key]: value });
        }).then((refused) => {
          if (refused) return;
          stored[key] = value;
          say(t, 'var(--green)', 'Saved', 1400);
          Promise.resolve(ext.runtime.sendMessage({ type: 'refresh' })).catch(() => {}).then(headline).then((state) => { if (key === 'apiBase' && state && state.ok) showServer(state.settings.apiBase); });
        }, () => {
          // Not kept (neither of the browser's settings storages took it): the control goes back to what is really saved.
          if (el.type === 'checkbox') el.checked = Boolean(stored[key]); else el.value = stored[key];
          say(t, 'var(--red)', 'That change could not be saved. Try again in a moment.', 4000);
        });
      });
    }
    // The server the worker really uses: an old saved address it no longer trusts is not shown as if it did.
    showServer = (base) => { stored.apiBase = document.getElementById('apiBase').value = base || ''; };
    asked.then((state) => { if (state && state.ok) showServer(state.settings.apiBase); });
    // Delicate says, plainly and while it is chosen, who it asks and what may be opened.
    const mode = document.getElementById('liveMode');
    const delicateNote = () => { document.getElementById('delicateNote').hidden = mode.value !== 'delicate'; };
    delicateNote();
    mode.addEventListener('change', delicateNote);
  });

  // Browsers keep add-ons out of private windows until the person allows them, and say so nowhere on the page.
  if (ext.extension && ext.extension.isAllowedIncognitoAccess) {
    Promise.resolve(ext.extension.isAllowedIncognitoAccess()).then((allowed) => {
      document.getElementById('privateNote').hidden = Boolean(allowed);
    }).catch(() => {});
  }

  /* Password alarm: the worker keeps the hashes; this page only ever sees names and switches. */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pwSend = (msg) => Promise.resolve(ext.runtime.sendMessage(msg)).catch(() => null);
  const day = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  /** What the person sees under an account: protected since when, or what to do to finish. */
  function status(a, home) {
    if (!a || !a.on) return 'Off';
    if (a.learned) return a.learnedAt ? `Protected since ${day(a.learnedAt)}` : 'Protected';
    return `Waiting for you to sign in once on ${home}. Not signed in lately? Sign out of ${a.name}, then sign in again there.`;
  }
  function allowedRow(a) {
    if (!a || !a.allowed.length) return '';
    return `<div class="pw-allowed">${a.allowed.map((h) => `<button class="btn" type="button" data-unallow="${esc(a.id)}" data-host="${esc(h)}" title="Protect this site again">Allowed on ${esc(h)} &times;</button>`).join('')}</div>`;
  }
  function paintPw(data) {
    if (!data || !data.ok) return;
    const byId = new Map(data.accounts.map((a) => [a.id, a]));
    // Not a <label> round the row: the "Allowed on" buttons inside it would also flip the switch.
    document.getElementById('pwPresets').innerHTML = data.presets.map((p) => {
      const a = byId.get(p.id);
      return `<div class="opt"><span><b>${esc(p.name)}</b><small>${esc(status(a, p.home))}</small>${allowedRow(a)}</span><input type="checkbox" data-pw="${esc(p.id)}" aria-label="Protect my ${esc(p.name)} password" ${a && a.on ? 'checked' : ''}></div>`;
    }).join('');
    document.getElementById('pwBanks').innerHTML = data.accounts.filter((a) => a.bank).map((a) => `
      <div class="opt"><span><b>${esc(a.name)}</b><small>${esc(status(a, a.home || a.name))}</small>${allowedRow(a)}</span><span class="pw-actions"><button class="btn" type="button" data-forget="${esc(a.id)}">Remove</button></span></div>`).join('');
  }
  const pwSaved = (res) => {
    if (res && res.ok) { saved.style.color = 'var(--green)'; saved.textContent = 'Saved'; paintPw(res); }
    else { saved.style.color = 'var(--red)'; saved.textContent = (res && res.error) || 'Could not save'; }
    setTimeout(() => { saved.textContent = ''; }, 2400);
  };
  const pw = document.getElementById('pw');
  pw.addEventListener('change', (ev) => {
    const id = ev.target.dataset && ev.target.dataset.pw;
    // Switching an account off forgets its password's hash too: nothing is kept for an account that is not protected.
    if (id) pwSend(ev.target.checked ? { type: 'pw-set', id, on: true } : { type: 'pw-forget', id }).then(pwSaved);
  });
  pw.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.forget) pwSend({ type: 'pw-forget', id: b.dataset.forget }).then(pwSaved);
    if (b.dataset.unallow) { ev.preventDefault(); pwSend({ type: 'pw-unallow', id: b.dataset.unallow, host: b.dataset.host }).then(pwSaved); }
  });
  document.getElementById('pwBankForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = document.getElementById('pwBank');
    pwSend({ type: 'pw-bank', domain: input.value }).then((res) => { if (res && res.ok) input.value = ''; pwSaved(res); });
  });
  pwSend({ type: 'pw-list' }).then(paintPw);

  asked.then((state) => {
    const acc = document.getElementById('account');
    const out = document.getElementById('signout');
    if (!state || !state.ok || !state.account || !state.account.signedIn) {
      acc.textContent = 'Not signed in';
      out.hidden = true;
      return;
    }
    acc.textContent = globalThis.SentinelSay.who(state.account);
    out.onclick = () => Promise.resolve(ext.runtime.sendMessage({ type: 'sign-out' })).finally(() => location.reload());
  });
})();
