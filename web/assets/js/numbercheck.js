/**
 * "Check a number" (/number): open to anyone, with no account and no lookup. A call or a text from a number the person
 * has not saved: what the number's own digits say, worked out in this page from public numbering rules. Nothing is
 * sent, and nothing is stored; the only thing handed over is from the app's Check page, which passes a number in
 * sessionStorage for one page load and takes it back out.
 *
 * What it can know: the country (the calling code, ITU-T E.164), the kind of line where the country's own numbering
 * plan says so (the UK's Ofcom plan, the North American plan kept by NANPA, Australia's ACMA plan), and numbers that
 * cannot be real. What it cannot know: who is behind the number, which carrier has it (people keep a number when they
 * change carrier, and a lookup costs money), or whether others reported it. So it can warn, and it never says safe.
 *
 *   judge(raw, { how, home }) -> { verdict: 'hangup' | 'callback' | 'hold', big, reason, next, facts: [[label, value]], kind }
 *   how: 'call' | 'text' | 'missed' | undefined. home: the person's own calling code ('44'), only to read a number typed with no +.
 *   report: where to report it, for the countries whose bodies are known.
 */
(() => {
  'use strict';

  // Calling codes of one country each (ITU-T E.164). Three digits are tried first, then two, then one.
  const CODES = Object.fromEntries(`7 Russia or Kazakhstan|20 Egypt|27 South Africa|30 Greece|31 the Netherlands|32 Belgium|33 France|34 Spain|36 Hungary|39 Italy|40 Romania|41 Switzerland|43 Austria|44 the United Kingdom|45 Denmark|46 Sweden|47 Norway|48 Poland|49 Germany|51 Peru|52 Mexico|53 Cuba|54 Argentina|55 Brazil|56 Chile|57 Colombia|58 Venezuela|60 Malaysia|61 Australia|62 Indonesia|63 the Philippines|64 New Zealand|65 Singapore|66 Thailand|81 Japan|82 South Korea|84 Vietnam|86 China|90 Turkey|91 India|92 Pakistan|93 Afghanistan|94 Sri Lanka|95 Myanmar|98 Iran|211 South Sudan|212 Morocco|213 Algeria|216 Tunisia|218 Libya|220 the Gambia|221 Senegal|223 Mali|224 Guinea|225 Ivory Coast|226 Burkina Faso|227 Niger|228 Togo|229 Benin|230 Mauritius|231 Liberia|232 Sierra Leone|233 Ghana|234 Nigeria|235 Chad|236 the Central African Republic|237 Cameroon|238 Cape Verde|239 Sao Tome and Principe|240 Equatorial Guinea|241 Gabon|242 the Republic of the Congo|243 the Democratic Republic of the Congo|244 Angola|245 Guinea-Bissau|248 the Seychelles|249 Sudan|250 Rwanda|251 Ethiopia|252 Somalia|253 Djibouti|254 Kenya|255 Tanzania|256 Uganda|257 Burundi|258 Mozambique|260 Zambia|261 Madagascar|263 Zimbabwe|264 Namibia|265 Malawi|266 Lesotho|267 Botswana|268 Eswatini|269 the Comoros|351 Portugal|352 Luxembourg|353 Ireland|354 Iceland|355 Albania|356 Malta|357 Cyprus|358 Finland|359 Bulgaria|370 Lithuania|371 Latvia|372 Estonia|373 Moldova|374 Armenia|375 Belarus|380 Ukraine|381 Serbia|385 Croatia|386 Slovenia|387 Bosnia and Herzegovina|420 Czechia|421 Slovakia|502 Guatemala|503 El Salvador|504 Honduras|505 Nicaragua|506 Costa Rica|507 Panama|509 Haiti|591 Bolivia|593 Ecuador|595 Paraguay|598 Uruguay|850 North Korea|852 Hong Kong|853 Macau|855 Cambodia|856 Laos|880 Bangladesh|886 Taiwan|960 the Maldives|961 Lebanon|962 Jordan|963 Syria|964 Iraq|965 Kuwait|966 Saudi Arabia|967 Yemen|968 Oman|970 Palestine|971 the United Arab Emirates|972 Israel|973 Bahrain|974 Qatar|975 Bhutan|976 Mongolia|977 Nepal|992 Tajikistan|993 Turkmenistan|994 Azerbaijan|995 Georgia|998 Uzbekistan`
    .split('|').map((s) => [s.slice(0, s.indexOf(' ')), s.slice(s.indexOf(' ') + 1)]));

  // The North American plan (+1) is shared by countries that are not the United States. Their numbers look like American
  // ones and cost international rates to call back. Canada's area codes are listed so the rest read as the United States.
  const CARIBBEAN = Object.fromEntries(`242 the Bahamas|246 Barbados|264 Anguilla|268 Antigua and Barbuda|284 the British Virgin Islands|345 the Cayman Islands|441 Bermuda|473 Grenada|649 the Turks and Caicos Islands|658 Jamaica|664 Montserrat|721 Sint Maarten|758 Saint Lucia|767 Dominica|784 Saint Vincent and the Grenadines|809 the Dominican Republic|829 the Dominican Republic|849 the Dominican Republic|868 Trinidad and Tobago|869 Saint Kitts and Nevis|876 Jamaica`
    .split('|').map((s) => s.split(' ')).map(([a, ...r]) => [a, r.join(' ')]));
  const CANADA = new Set('204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 431 437 438 450 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942'.split(' '));
  const TOLL_FREE = new Set(['800', '833', '844', '855', '866', '877', '888']);

  const NAMES = { 1: 'the United States or Canada', 44: 'the United Kingdom', 61: 'Australia' };
  const where = (cc) => NAMES[cc] || CODES[cc] || '';

  /** The digits of what was typed, and whether it started with + or 00 (a country code written out). */
  function digitsOf(raw) {
    const s = String(raw || '').trim();
    const d = s.replace(/\D/g, '');
    const intl = /^\s*\+/.test(s) || (/^\s*00/.test(s) && d.length > 4);
    return { d: intl && /^\s*00/.test(s) ? d.slice(2) : d, intl };
  }

  /** What country code and national number the digits mean. `home` is the person's own code, when known. */
  function split({ d, intl }, home) {
    if (intl) {
      if (d[0] === '1') return { cc: '1', nsn: d.slice(1) };
      for (const n of [3, 2, 1]) {
        const cc = d.slice(0, n);
        // The trunk 0 that national numbers start with is dropped when people type it after the code: +44 (0) 7700 ...
        if (CODES[cc] || cc === '979' || /^88[23]$/.test(cc)) return { cc, nsn: /^(44|61)$/.test(cc) ? d.slice(n).replace(/^0/, '') : d.slice(n) };
      }
      return { cc: '', nsn: d, unknown: true };
    }
    // Written the way it shows on the phone, with no country code: only where the shape says which country.
    if (d.length === 11 && d[0] === '1') return { cc: '1', nsn: d.slice(1) };
    if (d.length === 10 && /^[2-9]/.test(d) && home !== '44' && home !== '61') return { cc: '1', nsn: d };
    if (d[0] === '0' && (home === '44' || home === '61')) return { cc: home, nsn: d.slice(1) };
    return { cc: '', nsn: d };
  }

  // The kind of line, from the country's own numbering plan. [kind, risk]: risk 2 costs money or hides who it is, 1 is worth a word.
  function lineKind(cc, nsn) {
    if (cc === '44') {
      if (/^7[0]/.test(nsn)) return ['a "personal number" (070), not a mobile. These are cheap to get, can be pointed anywhere and often cost more to call', 2];
      if (/^76/.test(nsn)) return ['a pager number', 1];
      if (/^7/.test(nsn)) return ['a mobile number', 0];
      if (/^9/.test(nsn)) return ['a premium-rate number (09). Calling it costs extra, and a text from one can cost to answer', 3];
      if (/^8[47]/.test(nsn)) return ['a business-rate number (084 or 087). Calls cost more than a normal call', 1];
      if (/^80/.test(nsn)) return ['a freephone number', 0];
      if (/^56/.test(nsn)) return ['an internet phone number (056). Anyone can get one from anywhere', 2];
      if (/^55/.test(nsn)) return ['a company-network number (055)', 1];
      if (/^3/.test(nsn)) return ['a non-geographic number (03), charged like a normal call', 0];
      if (/^[12]/.test(nsn)) return ['a landline (01 or 02)', 0];
      return ['', 0];
    }
    if (cc === '61') {
      if (/^4/.test(nsn)) return ['a mobile number', 0];
      if (/^19/.test(nsn)) return ['a premium-rate number (190). Calling it costs extra', 3];
      if (/^1800/.test(nsn)) return ['a freecall number (1800)', 0];
      if (/^1[3]/.test(nsn)) return ['a local-rate business number (13 or 1300)', 0];
      if (/^[2378]/.test(nsn)) return ['a landline', 0];
      return ['', 0];
    }
    if (cc === '1') {
      const a = nsn.slice(0, 3);
      if (a === '900') return ['a premium-rate number (900). Calling it costs extra', 3];
      if (TOLL_FREE.has(a)) return ['a toll-free number. Free to call, and scammers use them too', 0];
      return ['', 0];
    }
    if (cc === '979') return ['an international premium-rate number. Calling it costs a lot', 3];
    if (/^88[23]$/.test(cc)) return ['an international network number. It belongs to no one country and ordinary callers rarely use it', 2];
    return ['', 0];
  }

  /** A number no real line can have, by the plan: a caller ID made up by whoever dialled. */
  function notReal(cc, nsn) {
    if (/^(\d)\1{6,}$/.test(nsn)) return 'every digit is the same';
    if (/123456789/.test(nsn)) return 'the digits just count up';
    if (cc === '1') {
      if (nsn.length === 10 && /^[01]/.test(nsn)) return 'no area code in North America starts with 0 or 1';
      if (nsn.length === 10 && /^[01]/.test(nsn.slice(3))) return 'no exchange in North America starts with 0 or 1';
      if (nsn.length === 10 && /^555/.test(nsn.slice(3)) && /^01/.test(nsn.slice(6))) return 'the numbers 555 0100 to 555 0199 are kept for films and TV';
    }
    if (cc === '44' && nsn.startsWith('7') && /^7700900/.test(nsn)) return 'the numbers 07700 900000 to 900999 are kept for TV drama';
    return '';
  }

  const SENDS = { call: 'It called you', text: 'It texted you', missed: 'It rang once' };
  const REPORT = {
    1: 'Report it at ReportFraud.ftc.gov (United States) or the Canadian Anti-Fraud Centre. Forwarding a text to 7726 reports it to your phone company.',
    44: 'Forward a text to 7726 (free, and it reports it to your phone company). If you lost money, phone your bank on 159.',
    61: 'Report it at scamwatch.gov.au.'
  };

  const next = (how) => {
    const who = how === 'text'
      ? 'Do not tap a link or reply. If it says it is from a company, open that company\'s own app or website, or call the number on your card or bill.'
      : how === 'missed'
        ? 'Do not call it back. Scammers ring once and wait for you to call a number that charges you. If it matters, they will leave a message.'
        : 'You can let it ring out. If it matters, they will leave a message, and you can call the company on a number from your card, bill or its own website.';
    return who;
  };

  function judge(raw, { how, home } = {}) {
    const text = String(raw || '').trim().slice(0, 40);
    const empty = { verdict: 'hold', big: 'Paste the number.', reason: 'Type or paste the number that called or texted you, with its + and country code if it shows one.', next: 'Nothing is looked up. It is read here, on this device.', facts: [], kind: 'empty' };
    if (!text) return empty;
    if (/@/.test(text)) return { ...empty, big: 'That is an email address.', reason: 'Some texts arrive from an email address. Anyone can send one, so it says nothing good or bad.', next: next('text'), kind: 'email' };
    const letters = (text.match(/[a-z]/gi) || []).length;
    if (letters >= 2 && letters >= text.replace(/\s/g, '').length / 2) {
      return { verdict: 'hold', big: 'A name, not a number.', reason: 'Companies send texts under a name. So can anyone else, and a fake can even join a real company\'s earlier messages.', next: next('text'), facts: [['Sender', text]], kind: 'name' };
    }
    const parsed = digitsOf(text);
    const { d } = parsed;
    if (d.length >= 3 && d.length <= 6 && !parsed.intl) {
      return { verdict: 'hold', big: 'A short code.', reason: 'Short codes are how companies text many people at once. They cannot be called back, and a scammer can pay for one too.', next: next('text'), facts: [['Kind', 'a short code (3 to 6 digits)']], kind: 'short' };
    }
    if (d.length < 7) return { ...empty, big: 'That is too short.', reason: 'A phone number has at least 7 digits. Check that all of it was pasted.', kind: 'short' };

    const { cc, nsn } = split(parsed, home);
    if (!cc) {
      return parsed.intl
        ? { verdict: 'hold', big: 'A country code Sentinel does not know.', reason: 'Check the digits after the + were typed right. A made-up code is a sign of a made-up number.', next: next(how), facts: [], kind: 'ambiguous' }
        : { verdict: 'hold', big: 'Add the country code.', reason: 'Written without a + this could be from several countries. Phones show the country code (+44, +1, +61) when you open the call or text.', next: 'Type the number again starting with + and the code.', facts: [], kind: 'ambiguous' };
    }
    const area = cc === '1' ? nsn.slice(0, 3) : '';
    const place = cc === '979' || /^88[23]$/.test(cc) ? 'No country' : area && CARIBBEAN[area] ? CARIBBEAN[area] : area ? (CANADA.has(area) ? 'Canada' : 'the United States') : where(cc);
    const [kind, risk] = lineKind(cc, nsn);
    const sentence = kind.charAt(0).toUpperCase() + kind.slice(1);
    const facts = [['Country', `${place} (+${cc}${area && CARIBBEAN[area] ? ` ${area}` : ''})`]];
    if (kind) facts.push(['Kind of line', sentence]);
    facts.push(['Who has it', 'Cannot be known. People keep a number when they change phone company, and a lookup costs money.']);

    // What was found, worst first: 3 = do not call it back, 2 = take care, 1 = worth a word. The first of the worst is the reason.
    const len = nsn.length;
    const wrongLength = (cc === '1' && len !== 10) || (cc === '44' && (len < 9 || len > 10)) || (cc === '61' && len !== 9 && !/^1/.test(nsn)) || len + cc.length > 15;
    const fake = notReal(cc, nsn);
    const found = [
      [risk >= 3 ? 3 : risk ? 2 : 0, `${sentence}.`],
      [fake ? 3 : 0, `No real line has this number: ${fake}. Whoever dialled made up what your phone shows.`],
      [wrongLength ? 2 : 0, 'This is not the length a number from there has, so it may be made up or mistyped. Check the digits.'],
      [CARIBBEAN[area] ? 2 : 0, `It looks like an American number but it is in ${place}. Calling it back is charged as an international call.`]
    ].filter(([n]) => n);
    // A single ring is how "one ring" scams work: whatever else is odd makes it worse, and nothing odd still leaves care.
    if (how === 'missed') found.push(found.length ? [3, `It rang once, and it is from ${place}. This is how "one ring" scams work: you call back and the call is charged.`] : [2, 'It rang once and stopped. A real caller leaves a message or sends a text, and scammers ring once so that you call back.']);
    const [sev, why] = found.reduce((a, b) => (b[0] > a[0] ? b : a), [0, 'Nothing in the digits is unusual. That does not make the caller safe: anyone can use an ordinary number.']);

    const big = sev >= 3 ? (how === 'text' ? 'Do not trust this text.' : 'Do not call it back.') : sev === 2 ? 'Be careful with this number.' : 'Cannot tell from the number.';
    return { verdict: sev >= 3 ? 'hangup' : sev === 2 ? 'callback' : 'hold', big, reason: why, next: next(how), report: REPORT[cc] || '', facts: how ? [['How it reached you', SENDS[how]], ...facts] : facts, kind: 'number', cc };
  }

  /** The person's own calling code from the browser's language ("en-GB" is +44), for the few countries the page knows. */
  const homeOf = (lang) => ({ GB: '44', US: '1', CA: '1', AU: '61' })[String(lang || '').split('-')[1]];

  const KEY = 'sentinel:number';
  const SEAL = { hangup: 'red', callback: 'orange', hold: 'yellow' };
  const HOW = [['call', 'It called me'], ['text', 'It texted me'], ['missed', 'It rang once']];

  function mount(root) {
    root.innerHTML = `
      <div class="call__answer" data-call-answer data-number-answer aria-live="polite" aria-atomic="true">
        <i class="call__plate"></i>
        <div class="call__body">
          <span class="call__mark"></span>
          <p class="call__verdict"></p>
          <p class="call__reason"></p>
          <p class="call__next"></p>
        </div>
      </div>
      <div class="call__asks">
        <div class="num__field">
          <label for="num-in"><h2>The number</h2></label>
          <input class="input num__in" id="num-in" name="number" type="tel" inputmode="tel" autocomplete="off" autocapitalize="off" spellcheck="false" dir="ltr" maxlength="40" placeholder="Paste the number">
        </div>
        <fieldset class="call__group">
          <legend><h2>How did it reach you?</h2></legend>
          <div class="call__picks call__picks--chips">${HOW.map(([id, label]) => `<label class="call__pick"><input type="radio" name="how" value="${id}"><i class="call__tick call__tick--radio" aria-hidden="true"></i><span>${label}</span></label>`).join('')}</div>
        </fieldset>
        <dl class="num__facts" data-facts hidden></dl>
        <p class="num__note">Sentinel reads only the digits you typed. It cannot see who is behind a number, and a number that looks ordinary can still be a scammer's.</p>
        <p class="num__note" data-report hidden></p>
        <p class="num__note" data-text-link hidden>Got the message too? <a href="/app/check">Check what it says</a>. The words are sent to Sentinel for that check, after you press Check.</p>
        <button type="reset" class="btn btn--ghost btn--sm">Start over</button>
      </div>`;
    const out = root.querySelector('[data-call-answer]');
    const input = root.querySelector('#num-in');
    const facts = root.querySelector('[data-facts]');
    const put = (sel, text) => { const n = out.querySelector(sel); if (n.textContent !== text) n.textContent = text; };
    const home = homeOf(navigator.language);

    const draw = () => {
      const how = new FormData(root).get('how') || undefined;
      const r = judge(input.value, { how, home });
      const was = out.dataset.verdict;
      out.dataset.verdict = r.verdict;
      if (r.verdict !== was) out.querySelector('.call__mark').innerHTML = window.SentinelMasks.mark('scam', SEAL[r.verdict]);
      put('.call__verdict', r.big);
      put('.call__reason', r.reason);
      put('.call__next', r.next);
      facts.hidden = !r.facts.length;
      facts.replaceChildren(...r.facts.map(([k, v]) => { const row = document.createElement('div'); for (const [tag, t] of [['dt', k], ['dd', v]]) row.append(Object.assign(document.createElement(tag), { textContent: t })); return row; }));
      const report = root.querySelector('[data-report]');
      report.hidden = !r.report;
      report.textContent = r.report ? `Report it: ${r.report}` : '';
      root.querySelector('[data-text-link]').hidden = r.kind !== 'number' && r.kind !== 'name' && r.kind !== 'short';
    };

    // A number handed over by the app's Check page: taken once, and removed.
    try { const given = sessionStorage.getItem(KEY); if (given) { input.value = given; sessionStorage.removeItem(KEY); } } catch { /* nothing handed over */ }
    // The one thing carried to the Check page, and only when its link is pressed: who the text was from.
    root.querySelector('[data-text-link] a').addEventListener('click', () => { try { sessionStorage.setItem('sentinel:from', input.value.trim()); } catch { /* Check just opens empty */ } });
    root.addEventListener('input', draw);
    root.addEventListener('reset', () => setTimeout(draw));
    root.addEventListener('submit', (ev) => ev.preventDefault());
    draw();
  }

  if (typeof module === 'object' && module.exports) module.exports = { judge, homeOf, CODES };
  else { window.SentinelNumber = { judge, homeOf }; const root = document.querySelector('[data-number]'); if (root) mount(root); }
})();
