'use strict';
/*
 * "Check a text message" (/text), on the public website: open to anyone, with no account. The rules are the app's own
 * (server/lib/scan/textanswer.js), built into engine.js and run in this page. What is typed or pasted is not sent and
 * not kept: this script asks for nothing, and engine.js fetches only its two word lists.
 */
(() => {
  const SEAL = { hangup: 'red', callback: 'orange', hold: 'yellow' };
  const IDLE = { verdict: 'idle', big: 'Paste the message, then press Check.', reason: '', next: 'Until you know who sent it, do not tap its link or reply.', facts: [], paid: '' };

  /** The app's answer in the words of this page: how serious (the plate), what it is, why, what to do, each link. */
  function say(r) {
    const f = r.flag;
    const red = r.links.some((l) => l.badge === 'red');
    const facts = r.links.map((l) => [`Link: ${l.host || l.url}`, l.badge ? `${l.label}${l.reason ? `. ${l.reason}` : ''}` : l.label === 'Not checked' ? 'Could not be checked' : 'No warning signs in the address']);
    if (r.conversation) facts.push(['What usually comes next', r.conversation.next]);
    if (r.cut) facts.push(['A very long message', 'Only its beginning and its most recent part were read.']);
    if (r.partial) facts.push(['Not every check ran', 'A word list could not be loaded. Press Check again in a moment.']);
    if (!f) {
      // Not "no signs of a scam": many scam texts match no rule, and this answer must not calm the person who pasted one.
      return { verdict: 'clear', big: 'We cannot tell from this text.', facts, paid: '',
        reason: 'It matches no scam Sentinel knows. That does not mean it is safe: in our test, most real scam texts matched none either.',
        next: 'If it asks you to tap a link, pay, reply or give a code, do not. First ask the company or person through their own app, website or a number you already have, not the one in the text.' };
    }
    return { verdict: red ? 'hangup' : f.level === 'danger' ? 'callback' : 'hold', big: `${f.title}.`, reason: f.detail, next: f.advice, facts,
      // Family on a "new number" and slow scams want money sent; the rest want a card number or a sign-in.
      paid: f.level === 'danger' ? (/family/i.test(f.title) || r.conversation ? 'bank' : 'card,password') : '' };
  }

  if (typeof module === 'object' && module.exports) { module.exports = { say }; return; }
  const root = document.querySelector('[data-text]');
  root.innerHTML = `
    <div class="call__asks">
      <div class="num__field">
        <label for="text-in"><h2>The message</h2></label>
        <textarea class="textarea text__in" id="text-in" name="text" rows="7" autocomplete="off" spellcheck="false" placeholder="Paste the whole message, with its link"></textarea>
      </div>
      <div class="num__field">
        <label for="text-from"><h2>Who it is from</h2></label>
        <input class="input num__in" id="text-from" name="from" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="80" placeholder="The number or name, if you have it">
      </div>
      <div class="text__do"><button type="submit" class="btn btn--gold btn--lg">Check</button> <button type="reset" class="btn btn--ghost btn--sm">Start over</button></div>
    </div>
    <div class="call__answer" data-call-answer aria-live="polite" aria-atomic="true">
      <i class="call__plate"></i>
      <div class="call__body">
        <span class="call__mark"></span>
        <p class="call__verdict"></p>
        <p class="call__reason"></p>
        <p class="call__next"></p>
        <p class="call__more" hidden>Already paid, replied or tapped the link? <a>Open the recovery guide</a>.</p>
      </div>
    </div>
    <div class="text__more">
      <dl class="num__facts" data-facts hidden></dl>
      <p class="num__note">Links are read by their address only and never opened. The Sentinel app for Windows also looks them up on the public threat lists, and can read a screenshot of a text.</p>
    </div>`;
  const $ = (sel) => root.querySelector(sel);
  const out = $('.call__answer');
  const go = $('[type=submit]');

  function draw(a) {
    out.dataset.verdict = a.verdict;
    $('.call__mark').innerHTML = SEAL[a.verdict] ? window.SentinelMasks.mark('scam', SEAL[a.verdict]) : window.SentinelMasks.svg('scam');
    $('.call__verdict').textContent = a.big;
    $('.call__reason').textContent = a.reason;
    $('.call__next').textContent = a.next;
    $('.call__more').hidden = !a.paid;
    if (a.paid) $('.call__more a').href = `/recover#happened=${a.paid}`;
    const facts = $('[data-facts]');
    facts.hidden = !a.facts.length;
    facts.replaceChildren(...a.facts.map((pair) => { const row = document.createElement('div'); pair.forEach((t, i) => row.append(Object.assign(document.createElement(i ? 'dd' : 'dt'), { textContent: t }))); return row; }));
  }

  // An answer belongs to the words it was given for: another letter typed, and it is taken away.
  let asked = 0;
  const idle = () => { asked++; if (out.dataset.verdict !== 'idle') draw(IDLE); };
  root.addEventListener('input', idle);
  root.addEventListener('reset', idle);
  // Leaving the page empties it, so Back on a shared computer shows nobody's message, kept page or not.
  addEventListener('pagehide', () => root.reset());
  root.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = $('#text-in').value;
    if (!text.trim()) { $('#text-in').focus(); return; }
    const mine = ++asked;
    go.disabled = true;
    let a;
    try { a = say(await window.SentinelEngine.text({ text, from: $('#text-from').value.trim() })); } catch {
      a = { ...IDLE, big: 'The check could not run.', reason: 'The checker did not load. Open this page again in a moment.' };
    }
    go.disabled = false;
    if (mine !== asked) return;
    draw(a);
    out.scrollIntoView({ block: 'nearest' });
  });
  // The number check hands over who the text was from, once, when its link is pressed.
  try { const from = sessionStorage.getItem('sentinel:from'); if (from) { $('#text-from').value = from; sessionStorage.removeItem('sentinel:from'); } } catch { /* nothing handed over */ }
  draw(IDLE);
})();
