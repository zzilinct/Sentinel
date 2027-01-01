/**
 * "I think I've been scammed": the person ticks what happened, and gets one ordered list of what to do, most urgent
 * first, with where to report it for their country. Everything stays in this browser: what was ticked and which steps
 * are done are kept in local storage (sentinel:recover) and never sent anywhere, so the page works on the static site
 * with no account. No phone numbers of our own: where a call is right, it is to the number on the person's card or the
 * company's own site, as in "What to do now" (ui.js).
 */
(() => {
  'use strict';

  // What can have happened. The ids are what is stored.
  const SITUATIONS = [
    { id: 'card', label: 'I gave my card details' },
    { id: 'bank', label: 'I sent money: a bank transfer, wire, Zelle, PayPal or Cash App' },
    { id: 'giftcard', label: 'I paid with gift cards' },
    { id: 'cash', label: 'I gave or posted cash or gold to someone' },
    { id: 'machine', label: 'I put cash into a crypto machine (Bitcoin ATM)' },
    { id: 'crypto', label: 'I sent crypto, or typed my wallet\'s recovery phrase' },
    { id: 'password', label: 'I typed a password into a site that was not real' },
    { id: 'code', label: 'I gave someone a sign-in code from a text or email' },
    { id: 'remote', label: 'I let someone connect to my computer or phone' },
    { id: 'file', label: 'I opened a file or installed something they sent' },
    { id: 'virus', label: 'A virus ran on my computer' },
    { id: 'locked', label: 'My files were locked or renamed, or will not open' },
    { id: 'identity', label: 'I gave my ID number (Social Security, National Insurance, SIN, TFN or passport)' }
  ];

  // The steps other places give too come from steps.js, so the shield, the results and this guide never disagree.
  const T = (typeof SentinelSteps !== 'undefined' ? SentinelSteps : require('./steps.js')).text;

  // when: 0 right now, 1 today, 2 this week. A step with no `for` is for everyone. `soon`: what moves it to right now.
  // Who can still stop the money comes first, then the official report; only cutting off someone who is still connected
  // goes before them, because it takes seconds and they can send more.
  const STEPS = [
    { id: 'stop', when: 0, for: ['card', 'bank', 'giftcard', 'cash', 'machine', 'crypto', 'password', 'code', 'remote', 'file', 'identity'], text: 'Stop all contact. Do not reply, call back or pay anything more, whatever they say will happen.' },
    { id: 'offline', when: 0, for: ['remote', 'file', 'virus', 'locked'], text: T.offline },
    { id: 'phone', when: 0, for: ['remote'], text: 'Was it your phone? Turn off its Wi-Fi and mobile data and remove the app they had you install. Use a different phone to call your bank.' },
    { id: 'bank', when: 0, for: ['bank'], text: 'Call your bank or payment app, using the number on your card or in the real app. Say you were scammed and ask them to stop or recall the payment. Call now: a payment is easier to stop before it settles.' },
    { id: 'card', when: 0, for: ['card'], text: 'Call the number on the back of your card. Say the details were stolen, ask them to block the card and send a new one, and ask about any payments you did not make.' },
    { id: 'cash', when: 0, for: ['cash'], text: 'Call the police, on the emergency number if someone is with you or on the way. Hand over nothing more. Posted it? Ask the post office or courier now to stop the parcel.' },
    { id: 'machine', when: 0, for: ['machine'], text: 'Call the company that runs the machine, using the number on it or on your receipt. Say a scammer had you pay, and ask for the payment to be stopped and refunded. Keep the receipt.' },
    { id: 'giftcard', when: 0, for: ['giftcard'], text: 'Contact the company that issued the gift cards, using the number on the card or its own site. Give them the card numbers and ask them to freeze what is left. Keep the cards and receipts.' },
    { id: 'crypto-move', when: 0, for: ['crypto'], text: 'Gave a recovery phrase? Make a new wallet with a new phrase and move what is left there now. The old wallet is not safe any more.' },
    { id: 'crypto-sent', when: 0, for: ['crypto'], text: 'Sent crypto from an exchange? Tell that exchange now, through its own site or app. Say it was a scam, and ask them to stop it and refund you.' },
    { id: 'report', when: 2, soon: ['card', 'bank', 'giftcard', 'cash', 'machine', 'crypto', 'identity'], text: 'Report it officially, even if you are not sure. Money that was sent can sometimes be frozen if the report comes quickly, and your bank may ask for the report.' },
    { id: 'locked-copies', when: 0, for: ['locked'], text: 'Unplug backup drives and USB sticks, and pause cloud syncing, so the damage does not reach your copies.' },
    { id: 'locked-pay', when: 0, for: ['locked'], text: 'Do not pay. Nobody can promise that you get your files back, and they may ask again.' },
    { id: 'locked-keep', when: 0, for: ['locked'], text: 'Do not delete the locked files, or any note that came with them. Some can be unlocked later.' },
    { id: 'virus-stay', when: 0, for: ['virus'], text: 'If Sentinel or Windows put it in quarantine, leave it there. Do not open it again to see what it was.' },
    { id: 'remote-off', when: 0, for: ['remote'], text: T['remote-off'] },
    { id: 'crypto-revoke', when: 1, for: ['crypto'], text: 'Signed an approval on a site? Revoke it from your wallet.' },
    { id: 'password', when: 0, for: ['password', 'code'], text: T.password },
    { id: 'sessions', when: 1, for: ['password', 'code', 'remote'], text: 'In that account\'s security settings, sign out every other device, and remove any recovery email, phone number or mail forwarding you do not recognise.' },
    { id: 'twostep', when: 1, for: ['password', 'code'], text: T.twostep },
    { id: 'scan', when: 1, for: ['remote', 'file', 'virus', 'locked'], text: `${T.scan} Sentinel can check the file they sent too.` },
    { id: 'other-device', when: 1, for: ['remote', 'file', 'virus', 'locked'], text: T['other-device'] },
    { id: 'virus-signins', when: 1, for: ['virus', 'locked'], text: 'In those accounts, sign out every other device too. A virus can copy the sign-ins your browser keeps, and those work without a password.' },
    { id: 'locked-back', when: 1, for: ['locked'], text: 'Once the scan is clean, bring your files back from a backup. OneDrive, Google Drive and Dropbox keep older versions of a file: look for version history on their websites.' },
    { id: 'locked-free', when: 1, for: ['locked'], text: 'No backup? Look on nomoreransom.org. It is free, from the European police and security companies, and has tools that unlock some files.' },
    { id: 'identity', when: 1, for: ['identity'], text: 'Ask for a fraud alert or a credit freeze, so nobody can open accounts or borrow in your name. Where to do that is in the reporting list below.' },
    { id: 'statements', when: 1, for: ['card', 'bank', 'identity', 'virus'], text: 'Read your statements for the last few weeks and the next few months, and report anything you do not recognise.' },
    { id: 'notes', when: 1, text: 'Write down what happened while you remember it: dates, amounts, names, phone numbers, website addresses and how you paid. Keep screenshots, emails and receipts.' },
    { id: 'virus-reset', when: 2, for: ['virus', 'locked'], text: 'Still seeing odd things? Save your own files, then start Windows fresh: Settings, System, Recovery, Reset this PC. It is the surest way to be rid of a virus.' },
    { id: 'recovery-scam', when: 2, text: 'Watch for a second scam: anyone who offers to get your money back for a fee, or claims to be from the police or a bank and asks for more, is a scammer too.' },
    { id: 'talk', when: 2, text: 'Tell someone you trust. This is not your fault: scammers do this all day, and they are good at it.' }
  ];

  const WHEN = ['Right now', 'Today', 'This week'];

  // Official, free places to report, by country. Only addresses the services publish themselves. Report Fraud replaced
  // Action Fraud on 4 December 2025 (gov.uk); that line and the United States' looked up 1 January 2027.
  const REPORT = {
    us: { name: 'United States', places: [
      ['Lost money? FBI Internet Crime Complaint Center (IC3)', 'https://www.ic3.gov/'],
      ['Report fraud to the FTC', 'https://reportfraud.ftc.gov/'],
      ['IdentityTheft.gov, if your identity or ID number was used', 'https://www.identitytheft.gov/'],
      ['Free credit freezes: start at the FTC\'s guide', 'https://consumer.ftc.gov/articles/what-know-about-credit-freezes-fraud-alerts']
    ] },
    uk: { name: 'United Kingdom', places: [
      ['Report Fraud (England, Wales and Northern Ireland)', 'https://www.reportfraud.police.uk/'],
      ['Police Scotland: call 101', 'https://www.scotland.police.uk/'],
      ['Forward scam texts to 7726, free', 'https://www.ncsc.gov.uk/collection/phishing-scams'],
      ['Cifas Protective Registration, if your identity was used', 'https://www.cifas.org.uk/pr']
    ] },
    ca: { name: 'Canada', places: [
      ['Canadian Anti-Fraud Centre', 'https://antifraudcentre-centreantifraude.ca/'],
      ['Your local police, for an incident number your bank may ask for', null]
    ] },
    au: { name: 'Australia', places: [
      ['Scamwatch', 'https://www.scamwatch.gov.au/'],
      ['ReportCyber, at the Australian Cyber Security Centre', 'https://www.cyber.gov.au/'],
      ['IDCARE, free help if your identity was used', 'https://www.idcare.org/']
    ] },
    other: { name: 'Somewhere else', places: [
      ['Your bank or card issuer, using the number on your card', null],
      ['Your local police, for a report your bank may ask for', null]
    ] }
  };

  /** The steps for what was ticked, in order of urgency, each once. */
  function plan(picked) {
    const set = new Set(picked || []);
    if (!set.size) return [];
    return STEPS.filter((s) => !s.for || s.for.some((id) => set.has(id)))
      .map((s) => (s.soon && s.soon.some((id) => set.has(id)) ? { ...s, when: 0 } : s))
      .map((s, i) => ({ s, i })).sort((a, b) => a.s.when - b.s.when || a.i - b.i).map(({ s }) => s);
  }

  /** A first guess at the country, from the browser's language ("en-GB"). */
  function countryFor(lang) {
    const region = (/-([a-z]{2})\b/i.exec(String(lang || '')) || [])[1];
    const r = region ? region.toLowerCase() : '';
    if (r === 'gb') return 'uk';
    if (r) return REPORT[r] && r !== 'other' ? r : 'other';
    return /^en\b/i.test(String(lang || '')) ? 'us' : 'other';
  }

  /**
   * What a link asked to be ticked (recover#happened=password,remote), only the ids this page knows. Behind the #, which
   * a browser never sends to the site. Older links, the Windows app and the companion up to 1.7.1 have it behind a ?.
   */
  function happenedFrom(asked) {
    const raw = new URLSearchParams(String(asked || '').replace('#', '&')).get('happened') || '';
    return [...new Set(raw.split(',').map((s) => s.trim()))].filter((id) => SITUATIONS.some((s) => s.id === id));
  }

  if (typeof module === 'object' && module.exports) module.exports = { SITUATIONS, STEPS, REPORT, plan, countryFor, happenedFrom };
  if (typeof document === 'undefined') return;

  const KEY = 'sentinel:recover';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** The guide inside `root`: on the recover page, and inside the app (app.js, /app/recover). */
  function mount(root, link) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
    const state = {
      picked: Array.isArray(saved.picked) ? saved.picked : [],
      done: Array.isArray(saved.done) ? saved.done : [],
      country: REPORT[saved.country] ? saved.country : countryFor(navigator.language)
    };
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private window: still works, just not remembered */ } };
    // Opened from a warning ("Already paid or let someone in?"): what it was about is ticked already, beside anything
    // ticked on an earlier visit.
    const asked = happenedFrom(link);
    if (asked.some((id) => !state.picked.includes(id))) { state.picked = [...new Set([...state.picked, ...asked])]; save(); }

    const picks = root.querySelector('[data-recover-picks]');
    const out = root.querySelector('[data-recover-plan]');
    const country = root.querySelector('[data-recover-country]');

    picks.innerHTML = SITUATIONS.map((s) => `<label class="recover__pick"><input type="checkbox" value="${s.id}"${state.picked.includes(s.id) ? ' checked' : ''}><span>${esc(s.label)}</span></label>`).join('');
    country.innerHTML = Object.entries(REPORT).map(([id, c]) => `<option value="${id}"${id === state.country ? ' selected' : ''}>${esc(c.name)}</option>`).join('');

    const progress = (steps) => `${steps.filter((s) => state.done.includes(s.id)).length} of ${steps.length} done`;

    function draw() {
      const steps = plan(state.picked);
      root.querySelector('[data-recover-print]').hidden = !steps.length;   // nothing to print yet
      if (!steps.length) {
        out.innerHTML = '<p class="recover__empty">Tick what happened above, and your steps appear here, most urgent first.</p>';
        return;
      }
      const groups = WHEN.map((title, w) => {
        const items = steps.filter((s) => s.when === w);
        if (!items.length) return '';
        return `<h3>${title}</h3><ol class="recover__steps">${items.map((s) => `<li><label><input type="checkbox" data-step="${s.id}"${state.done.includes(s.id) ? ' checked' : ''}><span>${esc(s.text)}</span></label>${s.id === 'report' ? `<ul class="recover__report" data-recover-report>${reportList()}</ul>` : ''}</li>`).join('')}</ol>`;
      }).join('');
      out.innerHTML = `<p class="recover__progress" aria-live="polite" data-recover-progress>${progress(steps)}</p>${groups}`;
    }

    function reportList() {
      const c = REPORT[state.country];
      return c.places.map(([label, url]) => `<li>${url ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label)}</li>`).join('');
    }

    picks.addEventListener('change', () => {
      state.picked = [...picks.querySelectorAll('input:checked')].map((i) => i.value);
      save(); draw();
    });
    // Ticking a step changes only that step and the count, so focus and a screen reader's place stay where they were.
    out.addEventListener('change', (ev) => {
      const id = ev.target.dataset && ev.target.dataset.step;
      if (!id) return;
      state.done = ev.target.checked ? [...new Set([...state.done, id])] : state.done.filter((d) => d !== id);
      save();
      const line = out.querySelector('[data-recover-progress]');
      if (line) line.textContent = progress(plan(state.picked));
    });
    country.addEventListener('change', () => {
      state.country = country.value;
      save();
      const list = out.querySelector('[data-recover-report]');
      if (list) list.innerHTML = reportList();
    });
    root.querySelector('[data-recover-print]').addEventListener('click', () => window.print());
    root.querySelector('[data-recover-reset]').addEventListener('click', () => {
      state.picked = []; state.done = [];
      try { localStorage.removeItem(KEY); } catch { /* nothing kept */ }
      picks.querySelectorAll('input').forEach((i) => { i.checked = false; });
      draw();
    });
    draw();
    // Sent here by the app after an infection: the steps are already known, so the page opens on them. After the
    // app's router has put the new page at its top.
    if (asked.includes('virus') || asked.includes('locked')) setTimeout(() => { out.style.scrollMarginTop = '110px'; out.scrollIntoView(); }, 60);
  }

  window.SentinelRecover = { mount };
  const root = document.querySelector('[data-recover]');
  if (root) mount(root, location.search + location.hash);
})();
