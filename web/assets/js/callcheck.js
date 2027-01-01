/**
 * "Is this call a scam?" (/call): open to anyone, with no account, because a person on the phone with a scammer cannot
 * stop to sign in. They say who called who, who the caller claims to be and what they hear, and the answer changes at
 * once. A checklist can prove danger but never safety: nobody can see who is on the line, so there is no "fine" here.
 * There are three answers, and the page opens on one of them, because "give them nothing yet" is true of every call
 * before anything is known. Worked out here in the page. Ticks stay in this tab (sessionStorage), so going to the
 * recovery guide and back loses nothing, and leave with it; nothing is sent.
 *
 *   judge({ rang, who, asks, did }) -> { verdict: 'hangup' | 'callback' | 'hold', big, reason, next, happened }
 *
 * The advice is what official bodies publish, as it stood on 2027-01-01. The numbers in brackets below point here (3, 6,
 * 11, 12 and 14 were read as search extracts, the others as whole pages):
 *   [1] FTC, Phone Scams: consumer.ftc.gov/articles/phone-scams
 *   [2] FTC, What To Do if You Were Scammed: consumer.ftc.gov/articles/what-do-if-you-were-scammed
 *   [3] FTC, Never move your money to "protect it": consumer.ftc.gov/consumer-alerts/2024/03/never-move-your-money-protect-it-thats-scam
 *   [4] FTC, tech support scams: consumer.ftc.gov/articles/how-spot-avoid-and-report-tech-support-scams
 *   [5] FTC, Scammers Pretend To Be Your Utility Company: consumer.ftc.gov/articles/scammers-pretend-be-your-utility-company
 *   [6] FTC, Scammers Use Fake Emergencies: consumer.ftc.gov/articles/scammers-use-fake-emergencies-steal-your-money
 *   [7] Canadian Anti-Fraud Centre, Bank investigator: antifraudcentre-centreantifraude.ca/scams-fraudes/b-investigator-enqueteur-eng.htm
 *   [8] Canadian Anti-Fraud Centre, Emergency: antifraudcentre-centreantifraude.ca/scams-fraudes/emergency-urgence-eng.htm
 *   [9] UK government, How to spot phone fraud: stopthinkfraud.campaign.gov.uk/how-to-spot-fraud/how-to-spot-phone-fraud
 *  [10] Take Five (UK banks), Courier fraud: takefive-stopfraud.org.uk/protect-yourself/courier-fraud
 *  [11] Scamwatch (Australia), bank impersonation: scamwatch.gov.au, "Scammers impersonating banks in text messages, phone calls and emails"
 *  [12] IRS, How to know it's the IRS: irs.gov/newsroom/how-to-know-if-its-really-the-irs-calling-or-knocking-on-your-door
 *  [13] NPCI (India's payment network), the 2025 warning about merged calls, as reported by business-standard.com
 *  [14] Take Five, Fake parcel delivery texts: takefive-stopfraud.org.uk/news/fake-parcel-delivery-texts-are-the-top-smishing-scam
 */
(() => {
  'use strict';

  // Who started the call. Only a number off the person's own card or letter says anything good about the call: one
  // found in a search can be a scammer's ad, and whoever placed the call has their guard down. [5]
  const RANG = [
    { id: 'them', label: 'They called me' },
    { id: 'text', label: 'They called after an odd text' },
    { id: 'link', label: 'I called a number from a message or pop-up' },
    { id: 'online', label: 'I called a number I found online' },
    { id: 'self', label: 'I called the number on my card or letter' }
  ];

  // Who the caller says they are. `doubt` is why a call out of the blue from them is itself the warning. `call` is
  // who to call back, once it is safe to: a scammer can keep a landline connected after you put the phone down. Another
  // phone, or else ten minutes, is the Canadian Anti-Fraud Centre's advice [7]; 159 is the UK banks' own line [9].
  const callBack = (who) => `Say "I will call back" and hang up. Use another phone or wait 10 minutes, then ${who}.`;
  const WHO = [
    { id: 'bank', label: 'Your bank', doubt: 'Anyone can say they are your bank, and fake its name and number.', call: 'call the number on the back of your card (in the UK: 159)' },
    { id: 'police', label: 'The police', doubt: 'Anyone can say they are police. A real officer lets you check.', call: 'call the local police non-emergency number' },
    { id: 'tax', label: 'Tax or government', doubt: 'Anyone can say they are an official. A real one lets you check.', call: 'call the number on its website or a letter' },
    { id: 'microsoft', label: 'Tech support', next: 'Say "No, thank you" and hang up. Do not install anything they ask for, and do not call a number they gave you.' },
    { id: 'family', label: 'Family', doubt: 'A voice and a number can both be copied.', call: 'call the number you already have, or a relative' },
    { id: 'company', label: 'A shop or energy firm', doubt: 'Anyone can name a company you use, and fake its number.', call: 'open its own app or site, or call the number on your bill' },
    { id: 'clinic', label: 'Doctor or clinic', ordinary: 'A clinic may call about a visit or a result. It never needs a code or a payment on the spot.', calm: 'Not sure? Hang up and call the clinic on the number you already have.' },
    { id: 'delivery', label: 'Delivery', ordinary: 'A real driver may call about a door or a time. A driver never needs a code or a payment.', next: 'Say "I will check it myself" and hang up. Then look up your parcel on the company\'s own site or app.', calm: 'Check your parcel on the company\'s own site or app, not through a link they send.' },
    { id: 'other', label: 'Someone else' }
  ];

  // What the caller asks for or says, in the fewest words that are still clear. Each one on its own is reason to hang
  // up; the first ticked, in this order, gives the reason. `happened` is what to tick in the recovery guide if it was
  // already done. `yours` marks what can be ordinary on a call the person started themselves, to a number they found.
  const ASKS = [
    { id: 'remote', label: 'Install or share screen', reason: 'They want to get onto your computer or phone. A real company never calls you to do that.', happened: 'remote' }, // [4] [9]
    { id: 'code', label: 'A code from a text', reason: 'They want the code sent to your phone. It opens your account, and nobody real ever asks for it.', happened: 'code' }, // [7] [9]
    { id: 'pin', label: 'PIN or password', reason: 'They want your PIN or password. Nobody real ever needs it, not even your bank.', happened: 'password' }, // [9] [11]
    { id: 'safeaccount', label: 'Move money to safety', reason: 'They want your money moved to a "safe account". There is no such thing: that account is theirs.', happened: 'bank' }, // [3] [7] [11]
    { id: 'handover', label: 'Cash, gold or your card', reason: 'They want your cash, card or gold handed over. No bank or police force sends anyone to collect it.', next: 'Say "No" and hang up. Keep everything, and do not open the door. In danger? Call the emergency number.', happened: 'bank' }, // [7] [10]
    { id: 'giftcards', label: 'Gift cards', reason: 'They want to be paid in gift cards. No bank, company or office takes gift cards as payment.', happened: 'giftcard' }, // [1] [5]
    { id: 'crypto', label: 'Crypto or Bitcoin', reason: 'They want crypto. Once it is sent it is very hard to get back, which is why scammers ask for it.', happened: 'crypto' }, // [1] [5]
    { id: 'refund', label: 'Pay back a refund', reason: 'A known trick. No extra money was sent: it is your own money, moved around.', happened: 'bank' }, // [4]
    { id: 'divert', label: 'Dial a code, join calls', reason: 'They want your calls sent to them, or to listen in when your bank reads out a code.', next: 'Say "No" and hang up. Already dialled it? Ask your phone company to turn off call forwarding.', happened: 'code', yours: true }, // [13]; call forwarding: banks' own warnings only
    { id: 'fee', label: 'Pay first, get it later', reason: 'They want money before you get a prize, loan, job or refund. If you must pay to get it, it is not real.', happened: 'bank', yours: true }, // [1]
    { id: 'card', label: 'Card or bank details', reason: 'They want your card or bank details. Give those only on a call you started, to the number on your card or bill.', happened: 'card', yours: true }, // [1] [9]
    { id: 'idnumber', label: 'Your ID number', reason: 'They want your ID number, which lets someone borrow in your name. Give it only on a call you started.', happened: 'identity', yours: true }, // [1]
    { id: 'arrest', label: 'Arrest, fine or cut-off', reason: 'They are threatening you. Real police, offices and companies do not call to threaten you into paying.' }, // [1] [5]
    { id: 'pay', label: 'Pay right now', reason: 'They want money before you can check. Anyone real gives you time, and lets you choose how to pay.', happened: 'bank', yours: true }, // [1] [5]
    { id: 'story', label: 'What to tell the bank', reason: 'They told you what to say to your bank. Nobody real asks you to lie to it, or to hide why you need the money.', next: 'Say "No" and hang up. At the bank already? Tell the staff that someone called you and what they asked for.' }, // [10]
    { id: 'secret', label: 'Keep it secret', reason: 'They told you to keep it secret. Only scammers need you not to ask anyone.' }, // [7] [10]
    { id: 'hurry', label: 'Hurry, stay on the line', reason: 'They are rushing you so you cannot check. A real caller lets you call back.', yours: true } // [1] [9]
  ];

  // What was already done. This comes before everything else: the first ticked, in this order, is the one thing to do
  // now, and the recovery guide has the rest. Cutting the connection comes before the call to the bank. [2] [4] [10] [11]
  const ON_CARD = 'Hang up. Use the number on your card';
  const DID = [
    { id: 'remote', label: 'They got into my device', big: 'Go offline now.', reason: 'Hang up. Turn off Wi-Fi and mobile data on that device, or unplug the cable, to cut them off.', next: 'Then, from another phone, call your bank on the number on your card. Do not use that device until it is checked.', happened: 'remote' },
    { id: 'handed', label: 'I handed over cash or card', big: 'Call your bank now.', reason: `${ON_CARD}, say what you handed over, and ask them to block your cards.`, next: 'Then report it to the police. If someone is at your door, call the emergency number first.', happened: 'bank,card' },
    { id: 'paid', label: 'I paid or sent money', big: 'Call your bank now.', reason: `${ON_CARD}, say you were scammed, and ask them to stop the payment.`, next: 'Paid by app, gift card or crypto? Tell that company too. Never pay anyone who says they can get it back.', happened: 'bank' },
    { id: 'card', label: 'I gave card details', big: 'Call your bank now.', reason: `${ON_CARD}, and ask them to block it and send a new one.`, next: 'Then look through your latest payments, and tell them about any you did not make.', happened: 'card' },
    { id: 'secret', label: 'I gave a code or password', big: 'Change that password now.', reason: 'Hang up. Change it in the real app or website, and anywhere else you use the same one.', next: 'Was it for your bank? Call your bank first, on the number on your card.', happened: 'password,code' },
    { id: 'idnumber', label: 'I gave my ID number', big: 'Report it today.', reason: 'Hang up. Ask for a fraud alert or a credit freeze, so nobody can borrow in your name.', next: 'The recovery guide shows where to do that in your country.', happened: 'identity' }
  ];
  // Gift cards and crypto are paid to a company that is not the bank, so that company is the one to call. [2]
  const PAID = {
    giftcard: { big: 'Call the gift card company.', reason: 'Hang up. Use the number on the gift card, say a scammer has its number, and ask for your money back.', next: 'Keep the card and the receipt. Do not buy or read out any more.' },
    crypto: { big: 'Contact the exchange now.', reason: 'Hang up. Tell the exchange, or the company whose machine you used, that it was fraud. Ask them to reverse it.', next: 'Send no more, even to someone who says they can get it back.' }
  };
  const BANK_SECRET = { big: 'Call your bank now.', reason: `${ON_CARD}, and say they have your code or password.`, next: 'Then change that password in the real app, and anywhere else you use the same one.' };
  // A card and a code or password, both given: the bank first, then the password. Also the number check's one tick for
  // "a code, card or password" (numbercheck.js), so the two pages say the same.
  const CARD_SECRET = { big: 'Call your bank now.', reason: `${ON_CARD}, and ask them to block it. Say if they have a code or password too.`, next: BANK_SECRET.next };
  const NEXT = callBack('call the number on your card, a bill or its own site');

  // Said with who they claim to be, some asks have a sharper reason. Bank and police [7] [9] [10] [11], tax [12], a
  // company [5], family [6] [8], tech support [4].
  const SHARPER = {
    'code:bank': 'Your bank never asks for a code it sent you. Whoever asks wants to get into your account.',
    'pin:bank': 'Your bank never asks for your PIN or password. Whoever asks wants to get into your account.',
    'safeaccount:bank': 'Your bank never asks you to move money to keep it safe. The "safe account" is the scammer\'s.',
    'safeaccount:police': 'The police never ask you to move money. The "safe account" is the scammer\'s.',
    'giftcards:tax': 'No tax office takes gift cards. Only scammers ask for them.',
    'handover:bank': 'Your bank never sends anyone for your card, cash or PIN. Whoever comes to the door is part of the scam.',
    'handover:police': 'The police never ask you to take out cash or buy gold, or send anyone to collect it.',
    'handover:family': 'No court or lawyer sends someone to your home for bail money. Scammers do.',
    'refund:bank': 'Your bank never asks for a refund back. No extra money was sent: it is your own, moved around.',
    'arrest:tax': 'A real tax office writes to you first and never threatens arrest on the phone.',
    'arrest:company': 'A real company does not call to cut you off the same day unless you pay. Scammers do.',
    'idnumber:tax': 'No government office calls you out of the blue for your ID number. Scammers do.',
    'pay:family': 'A voice can be copied from a short clip. Check with them yourself before you send anything.',
    'pay:company': 'A real company does not make you pay on this call. Scammers do, before you can check.',
    'remote:microsoft': 'Tech companies do not call about a problem with your computer. This caller wants to get onto it.',
    'remote:bank': 'Your bank never asks to get onto your computer.',
    'secret:family': 'A real family member in trouble would not mind you checking with the family. Scammers do.'
  };

  const HANG_UP = 'Hang up now.';
  const CALL_BACK = 'Hang up and call back.';
  const HOLD = 'Give them nothing yet.';

  function judge({ rang, who, asks = [], did = [] } = {}) {
    const self = rang === 'self';
    const w = WHO.find((x) => x.id === who);
    const a = ASKS.filter((x) => asks.includes(x.id) && !(self && x.yours));
    const next = (a[0] && a[0].next) || (!w ? NEXT : w.next || (w.call ? callBack(w.call) : NEXT));
    const happened = [...new Set(a.map((x) => x.happened).filter(Boolean))];

    const d = DID.filter((x) => did.includes(x.id));
    if (d.length) {
      const how = ['giftcards', 'crypto'].filter((id) => asks.includes(id)).map((id) => ASKS.find((x) => x.id === id).happened);
      const first = d[0].id === 'paid' && how.length ? PAID[how[0]] : d[0].id === 'secret' && who === 'bank' ? BANK_SECRET : d[0].id === 'card' && did.includes('secret') ? CARD_SECRET : d[0];
      const done = d.flatMap((x) => (x.id === 'paid' && how.length ? how : x.happened.split(',')));
      return { verdict: 'hangup', big: first.big, reason: first.reason, next: first.next, happened: [...new Set(done)] };
    }

    if (a.length) return { verdict: 'hangup', big: HANG_UP, reason: (w && SHARPER[`${a[0].id}:${w.id}`]) || a[0].reason, next, happened };
    if (self) {
      return {
        verdict: 'hold',
        big: 'You chose the number.',
        reason: 'That is the safer way round, but Sentinel cannot see who is on the line.',
        next: 'Give card details only for something you chose to pay for. Never read out a code or your PIN.',
        happened
      };
    }
    // A pop-up or message about the computer: no real warning has a phone number in it. [4]
    if (rang === 'link' && who === 'microsoft') return { verdict: 'hangup', big: HANG_UP, reason: 'A real security warning never shows a phone number to call. You reached whoever made it.', next, happened };
    if (rang === 'link') return { verdict: 'callback', big: CALL_BACK, reason: 'That number came from the message, so it may reach whoever sent it.', next, happened };
    if (rang === 'online') return { verdict: 'callback', big: CALL_BACK, reason: 'Scammers pay for ads and put up pages with their own number. You placed the call, but it may have reached them.', next, happened };
    // Microsoft does not call people about their computer, whatever else is said.
    if (who === 'microsoft') return { verdict: 'hangup', big: HANG_UP, reason: 'Microsoft and other tech companies never call you out of the blue about your computer.', next, happened };
    // Many scams start with a text, then a call that seems to fit it. [11] [14]
    if (rang === 'text') return { verdict: 'callback', big: CALL_BACK, reason: 'Scammers often send a text first and then call about it. The call does not prove the text, or the caller.', next, happened };
    if (w && w.doubt) return { verdict: 'callback', big: CALL_BACK, reason: `A call you did not expect proves nothing. ${w.doubt}`, next, happened };
    if (w && w.ordinary) return { verdict: 'hold', big: HOLD, reason: w.ordinary, next: w.calm, happened };
    if (rang || w) return { verdict: 'hold', big: HOLD, reason: 'You cannot see who is really calling. Tick what you hear and this answer changes.', next: 'You are allowed to hang up and call the number on your card or a bill. A real caller will not mind.', happened };
    return { verdict: 'hold', big: HOLD, reason: 'Anyone can fake a name or a number on a call. Tick what you hear and this answer changes.', next: 'You are allowed to hang up. A real caller will not mind.', happened };
  }

  const KEY = 'sentinel:call';
  const SEAL = { hangup: 'red', callback: 'orange', hold: 'yellow' };
  const SPRING = { duration: 460, easing: 'cubic-bezier(.3, 1.18, .5, 1)' };

  /** guide: where the recovery guide is, the website's page or the app's own (app/call.js). */
  function mount(root, guide = '/recover') {
    const group = (heading, name, type, list, kind) => `
      <fieldset class="call__group">
        <legend><h2>${heading}</h2></legend>
        <div class="call__picks call__picks--${kind}">${list.map((x) => `<label class="call__pick"><input type="${type}" name="${name}" value="${x.id}"><i class="call__tick call__tick--${type}" aria-hidden="true"></i><span>${x.label}</span></label>`).join('')}</div>
      </fieldset>`;
    root.innerHTML = `
      <div class="call__answer" data-call-answer aria-live="polite" aria-atomic="true">
        <i class="call__plate"></i>
        <div class="call__body">
          <span class="call__mark"></span>
          <p class="call__verdict"></p>
          <p class="call__reason"></p>
          <p class="call__next"></p>
          <p class="call__more" data-guide hidden><span></span> <a href="${guide}">Open the recovery guide</a>.</p>
          <p class="call__more" data-jump><button type="button">Already paid, or let them in?</button></p>
        </div>
      </div>
      <div class="call__asks">
        ${group('What do they want?', 'ask', 'checkbox', ASKS, 'chips')}
        ${group('Who do they say they are?', 'who', 'radio', WHO, 'chips')}
        ${group('Who called who?', 'rang', 'radio', RANG, 'list')}
        ${group('Did you already do it?', 'did', 'checkbox', DID, 'chips')}
        <button type="reset" class="btn btn--ghost btn--sm">Start over</button>
      </div>`;
    const out = root.querySelector('[data-call-answer]');
    const plate = out.querySelector('.call__plate');
    const body = out.querySelector('.call__body');
    const put = (sel, text) => { const n = out.querySelector(sel); if (n.textContent !== text) n.textContent = text; };

    const draw = () => {
      const ticked = new FormData(root);
      const asks = ticked.getAll('ask');
      const said = { rang: ticked.get('rang'), who: ticked.get('who'), asks, did: ticked.getAll('did') };
      const r = judge(said);
      try { sessionStorage.setItem(KEY, JSON.stringify(said)); } catch { /* a private window: still works, just not remembered */ }
      const was = out.dataset.verdict;
      const from = plate.offsetHeight;      // mid-spring when pressed twice: the next spring starts from where it is
      const before = out.offsetHeight;
      out.dataset.verdict = r.verdict;
      // In the Windows app, only that the answer became "Hang up" goes to the app (an hour's pay pause sign, paypause.js).
      if (r.verdict === 'hangup' && was && was !== 'hangup' && window.sentinelDesktop && window.sentinelDesktop.callHangUp) window.sentinelDesktop.callHangUp().catch(() => {});
      if (r.verdict !== was) out.querySelector('.call__mark').innerHTML = window.SentinelMasks.mark('scam', SEAL[r.verdict]);
      put('.call__verdict', r.big);
      put('.call__reason', r.reason);
      put('.call__next', r.next);
      const more = out.querySelector('[data-guide]');
      more.hidden = !r.happened.length;
      out.querySelector('[data-jump]').hidden = !more.hidden;
      put('[data-guide] span', said.did.length ? 'For the next steps:' : 'Already did it?');
      if (r.happened.length) more.querySelector('a').setAttribute('href', `${guide}#happened=${r.happened.join(',')}`);
      if (!was) return;
      const to = out.offsetHeight;
      // The answer sits above the boxes on a phone: when it changes height, the box under the finger stays where it is.
      if (to !== before && matchMedia('(max-width: 999px)').matches && scrollY > 0 && out.getBoundingClientRect().top < 40) scrollBy({ top: to - before, behavior: 'instant' });
      if (to === from || document.documentElement.dataset.motion === 'off') return;
      // The plate behind the words springs to the new height, both ways. Only it moves, so nothing else is laid out again.
      for (const a of [...plate.getAnimations(), ...body.getAnimations()]) a.cancel();
      plate.animate({ height: [`${from}px`, `${to}px`] }, SPRING);
      if (to > from) body.animate({ clipPath: [`inset(0 0 ${to - from}px 0)`, 'inset(0 0 -24px 0)'] }, SPRING);
    };

    let kept = {};
    try { kept = JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { /* nothing kept */ }
    for (const input of root.querySelectorAll('input')) {
      const was = input.name === 'ask' ? kept.asks : kept[input.name];
      input.checked = input.type === 'checkbox' ? (was || []).includes(input.value) : was === input.value;
    }
    // Straight to "Did you already do it?" from the answer, for someone who has no time to look for it.
    out.querySelector('[data-jump] button').addEventListener('click', () => {
      const first = root.querySelector('input[name="did"]');
      first.focus({ preventScroll: true });
      first.closest('fieldset').scrollIntoView({ block: 'end', behavior: 'instant' });
    });
    root.addEventListener('change', draw);
    root.addEventListener('reset', () => setTimeout(draw));
    root.addEventListener('submit', (ev) => ev.preventDefault());
    draw();
  }

  if (typeof module === 'object' && module.exports) module.exports = { RANG, WHO, ASKS, DID, judge };
  else { window.SentinelCall = { mount, judge }; const root = document.querySelector('[data-call]'); if (root) mount(root); }
})();
