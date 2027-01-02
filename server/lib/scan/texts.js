'use strict';
/**
 * Text messages, as Phone Link shows them on a Windows computer. Many scams arrive by text: unpaid tolls, parcel
 * fees, "Hi Mum, this is my new number", task jobs, "your account is locked, verify here". This judges one message
 * on the computer it is on (desktop/src/chatwatch.js loads this file directly): no message is sent anywhere, stored,
 * or logged. Links in a message are returned so the app can check their addresses the way it checks copied links.
 *
 * A text is read like a short email with no sender address: the email rules for payment demands, callbacks, tolls,
 * parcel fees, task jobs and requests for private details all apply (server/lib/scan/email.js), and a few tricks
 * that only texts use are added here. Wording alone stays careful: one urgent word is never enough.
 */
const { analyzeEmail } = require('./email');
const { analyze, bareSites, brandInfo, isWellKnown, popularSites } = require('./url');
// What a sender's own digits say (web/assets/js/numbercheck.js, the /number page's rules): read here, nothing looked up.
// The desktop app gets the file itself in shared/ (desktop/scripts/sync-shared.js); the server reaches it by a one-line file.
const numbers = require('./numbercheck');

// "Hi Mum, this is my new number": a child or relative on a "new phone" who soon needs money.
const NEW_NUMBER = /\b(new (number|phone|mobile|cell)|temp(?:orary)? number|(?:friend'?s?|mate'?s?) phone|(?:phone|mobile) (?:is |got )?(?:smashed|broken|broke|lost)|lost my phone|(broke|dropped|smashed) my phone|my (old )?phone (broke|is broken|is dead|died|got stolen)|this is my number now|save (this|my) (new )?number)\b/i;
const FAMILY = /\b(hi|hey|hello|hiya)[\s,]+(mum+y?|mom|mam|mommy|mummy|dad|daddy|papa|grandma|grandpa|nan|nana|auntie|aunt|uncle)\b|\b(it'?s|its|this is) (me|your (son|daughter|kid|child|grandson|granddaughter))\b/i;
// A currency sign has no word edge before it, so it sits outside the \b group.
const MONEY_NEED = /\b(send|transfer|pay|lend|borrow|need)\b[^.!?]{0,50}(\b(money|cash|bill|rent|payment|funds)\b|[$£€])|\b(bank details|account number|sort code)\b/i;
// "Is this Linda?" from a stranger: how investment ("pig butchering") scams open a conversation.
const WRONG_NUMBER = /^\s*([Hh]i|[Hh]ello|[Hh]ey|[Gg]ood (morning|afternoon|evening))?[\s,!.]*([Ii]s this|[Aa]re you|[Ii]s that)\s+(mr\.?|mrs\.?|ms\.?|miss\s+)?[A-Z][a-z]{2,15}( [A-Z][a-z]{2,15})?\s*\??\s*$/;
// The trick that turns on a link Apple or Google disabled for an unknown sender. "Reply Y to activate text alerts" is
// how real sign-ups read, so it takes the link itself, or reopening the message, not just "activate".
const REPLY_TO_LINK = /\breply\b[^.!?]{0,20}["'(]?\b(y|yes|1)\b["')]?[^.!?]{0,80}\b(link|reopen|re-open|open (this|the) (message|text|sms) again|exit)\b/i;
// A parcel held for an address that needs "updating" through a link: the redelivery scam without a fee.
const PARCEL_ADDRESS = /\b(package|parcel|shipment|delivery|item)\b[^]{0,100}\b(could ?n[o']?t|unable to|can ?n[o']?t|failed to|was not|has not been)\b[^]{0,40}\bdeliver[^]{0,120}\b(update|confirm|verify|correct)\b[^.!?]{0,20}\b(address|details|information)\b/i;
// An account, card or access said to be in trouble.
const ACCOUNT_TROUBLE = /\b(account|card|access|apple ?id|profile|payment)\b[^.!?]{0,50}\b(locked|suspended|on hold|restricted|disabled|deactivated|blocked|compromised|unusual|suspicious)\b/i;

/*
 * What scam texts do that an honest company's text does not, learned from texts people reported (the data and the count
 * are named in tests/texts.test.js). Each sign takes two or three things at once: what is wrong, what you must do, and a
 * link to a site nobody knows. A real bank or parcel service links to its own well known site, or names no link at all.
 */
// Said as a link that did not come through the copy ("click the link below"), when the message shows no address.
const SAYS_LINK = /\b(click|tap|press|follow|open|visit)\b[^.!?]{0,20}\b(here|link|below|above)\b|\blink (below|above)\b/i;
const A_NUMBER = /(?<![\d*xX])\+?\d(?:[\s().-]{0,2}\d){8,13}(?![\d*])/;
// The account, the card or the access itself, never a plan that ran out or a payment that will be tried again.
const LOST_THING = '(?:bank |your )?(?:a/?c|acc(?:oun)?t)|card|access|apple ?id|profile|wallet|sim|(?:net|online|mobile|internet) ?banking|yono|kyc|documents?|pan ?card|(?:online|banking) services?';
const LOST_STATE = 'lock(?:ed|ing)|suspen(?:d|ded|sion)|on (?:a )?hold|restrict(?:ed|ion)|disabled|deactivat(?:e|ed|ing|ion)|block(?:ed)?|compromised?|(?:has been|will be|be) closed?|limitation|terminat(?:e|ed|ion)|limited|expired?|unverified|unusual|suspicious|odd|not (?:been )?(?:yet )?(?:updated|verified|validated|confirmed)';
const LOST = new RegExp(`\\b(?:${LOST_THING})\\b[^!?]{0,70}\\b(?:${LOST_STATE})\\b|\\b(?:${LOST_STATE})\\b[^!?]{0,50}\\b(?:${LOST_THING})\\b`, 'i');
// What the reader must hand over or undo at the link.
const HAND_OVER = /\b(?:verify|verification|validate|confirm|update|restore|re-?activate|unlock|un-?block|regain|resolve|rectify|avoid|prevent|complete|secure|click|log ?in|visit)\b/i;
// An honest notice also says so much: a code, a number to call, an official app, money to top up, or that you did it yourself.
const HONEST_NOTICE = /\b(?:app|code|otp|call|phone|branch|top ?up|(?:add|sufficient|insufficient) (?:funds|balance)|insufficient|balance|renews?|not done by you|request(?:ed)?|never|will not|won['’]?t|successful(?:ly)?)\b/i;
const ROAD = /\b(tolls?|e-?toll|e-?z ?pass|sunpass|linkt|parking (?:charge|penalty|fine|notice|invoice)|congestion charge|(?:unpaid|outstanding) (?:trip|invoice|fine|penalty)|penalty charge)\b/i;
const OWED = /\b(unpaid|outstanding|overdue|past due|not (?:been )?paid|fined|unsettled|final (?:notice|reminder))\b/i;
const WON = /\byou(?:['’]ve| have)? (?:won(?!['’])|win (?:a|the|an|\d\w*|[$£€])\b)|\b(?:you(?:['’]ve| have| are| were)?|number|no\.?) (?:has |have )?(?:been )?(?:randomly |specially )?(?:selected|chosen|rewarded|awarded|picked) (?:as|for|to|by|with|in|accordingly)|\b(?:number|no\.?|sim|mobile|id)\b[^.!?]{0,20}\b(?:has )?(?:won|awarded)\b|\blucky (?:winner|draw)\b/i;
const PRIZE = /\b(prize|gift|award|iphone|ipad|samsung|rewards?|voucher|lottery|jackpot|lucky draw|giveaway|crores?|lakhs?|cash)\b|[$£€#] ?\d[\d,.]*\d{2}/i;
// The winner has to open a link, send in who they are or pay first.
const WINNER_MUST = /\b(?:send|submit|provide|reply with)\b[^.!?]{0,30}\b(?:name|details|address|bank|account)\b|\b(?:registration|processing|claim|release) (?:charges?|fees?)\b|\bwhats ?app\b/i;
const PARCEL = /\b(packages?|pack|parcels?|shipments?|shipping|deliver(?:y|ed)|redelivery|courier|consignment|your (?:item|order|mail|post))\b/i;
const PARCEL_TROUBLE = /\b(on hold|held|could ?n[o'’]?t|can ?n[o'’]?t|unable|unsuccessful|failed|missed you|incorrect|incomplete|invalid|wrong|insufficient|not match|mismatch|returned|return to sender|sent back|pending|suspended|undeliver\w*|unpaid|outstanding|awaiting|waiting (?:for|to)|stopped|unsuccessfully|not (?:be )?delivered|(?:attempted|tried) (?:to deliver|delivery)|no(?: one| ?body)? (?:was )?(?:reply|available|home|answer)|issue|missing|reverted|before delivery|is required|problems?|detained|customs)\b/i;
const PARCEL_ACT = /\b(re-?schedul\w*|re-?arrang\w*|re-?book|book (?:a|your) (?:new )?(?:re-?)?delivery|schedule|confirm|update|verify|correct|modify|pay|payment|settle|complete|resolve|accept|provide|release|claim|re-?issue|re-?deliver\w*|fill in)\b/i;
const FEE = /\b(fees?|duty|duties|postage|customs charges?|shipping (?:cost|charge)s?|(?:delivery|handling) charges?|pay(?:ment)? (?:of )?(?:an additional |import )?(?:duty|[$£€]|rs|aed|sgd|usd|cad|aud) ?\d)/i;
const STATE_BODY = /\b(tax(?:es)?|hmrc|irs|ato|cra|sars|revenue|dvla|gov(?:\.?uk|ernment)?|mygov|centrelink|medicare|council|benefits?|stimulus|furlough|energy (?:bill|support)|social security|grant|unemployment)\b/i;
const MONEY_BACK = /\b(refunds?|rebate|overpa(?:id|yment)s?|you are owed|owed|entitle[dm]\w*|eligible (?:for|to)|relief|discount(?:ed)?|re-?calculated|unclaimed|tax return of|compensation)\b/i;
const LITTLE_GIFT = /\b(?:little|small|free|special) (?:gift|freebie|something|present|reimbursement|surprise|thank you|bonus)\b[^.!?]{0,30}\b(?:for you|from us)\b|\bhere['’]?s (?:a|your) (?:little |small |free )?(?:gift|freebie|reimbursement|something|bonus|reward)\b/i;
const POINTS_CASH = /\bpoints?\b[^!?]{0,60}\b(?:worth|expir\w+|cash)\b[^!?]{0,120}\b(?:redeem|claim|convert)\b/i;
const JOB = /\b(jobs?|work(?:ing)? (?:from|at) home|part[ -]?time|hiring|recruit(?:er|ing|ment)?|remote(?:ly)?|online work|salary|résumé|resume|your cv|vacanc\w+)\b/i;
const DAY_PAY = /(?:[$£€₹]|\b(?:rs\.?|inr|usd|rm|php|sgd|aed)) ?\d[\d,.]*\s?(?:-|to|–|~|k)?[^.!?]{0,20}\b(?:per|a|each|every|\/) ?(?:day|hour)\b|\b(?:daily|day) (?:salary|pay|income|wages?|earnings?)\b|\b(?:salary|pay|income|earn)\b[^.!?]{0,30}\b(?:daily|per day|a day)\b|\d ?(?:\/|per |a )day\b/i;
const JOB_REPLY = /\b(whats ?app|wa\.me|telegram|t\.me|line id|contact|reply|add me|message me|text me|click|link|apply|call)\b/i;
// A login with a fortune behind it, "sent by mistake": the site asks for a deposit before you can take the money out.
const RICH_LOGIN = /\b(?:user ?name|user|log ?in|a[c*]+\**(?:[oun]*n)?t(?: log ?in)?|login code)\s?[:：]\s?\S+[^]{0,40}?(?:\bp[a*]*[s*]*\w*r?d\s?[:：]\s?\S+[^]{0,60}?|\b(?:value|balance)\b[^]{0,10}?)\d{1,3}(?:,\d{3}){2,}/i;
const BLAME = /\b(bill|kyc|k:?yc|documents?|verification|previous month|not update[d]?|customer (?:care|service|support))\b/i;
const CUT = /\b(disconnect(?:ed|ion)?|power (?:will be )?(?:cut|off)|cut off|(?:be|been) closed?|block(?:ed)?|bloke?|deactivat\w*|suspend(?:ed)?|on hold|stopped|expired?)\b/i;
const SUPPLY = /\b(electricity|power|sim|mobile number|services?|paytm|e-?kyc|kyc|gas|a\/?c|account)\b/i;
// A company's own warning about scams names what scams do.
const WARNS = /\b(?:beware|claiming to be|suspicious (?:text|message|link)s?|(?:do not|don['’]?t) (?:click|tap|open)|scams|scammers?|phishing|fraudsters?|(?:will|would|do(?:es)?) (?:never|not) (?:ever )?(?:ask|send|call|contact|request|initiate)|never (?:ask|send|call|initiate|share))\b/i;

// An honest notice gives the company's own app as the way, says nothing is needed, asks for a plain yes or no, or reports what you did yourself.
const OWN_WAY = /\bin (?:the|our|your|my) (?:[\w&'’]+ ){0,3}app\b|\bdid you (?:make|attempt|authori[sz]e)\b[^]*\breply\b|\byou(?:['’]ve| have)? (?:temporarily |just )?(?:locked|blocked|frozen)\b|\b(?:at your|as) request|\bno (?:\w+ or )?(?:action|payment|reply)\b[^.!?]{0,20}\b(?:needed|required)\b/i;
// A visit or a repair that gives a number to change it is no charge to dispute.
const VISIT = /\b(?:appointments?|bookings?|booked|reservation|slot|table for|visit|repairs?|maintenance)\b/i;
const MONEY_REASON = /\b(?:charged?|refund|renew\w*|unauthori[sz]ed|dispute|infected|virus|trojan|spyware|hacked|suspend\w*|locked|invoice|unpaid|overdue)\b|[$£€]\s?\d/i;
// A code sent to you, to type in where you asked for it.
const CODE_FOR_YOU = /\b(?:enter|use|otp|code)\b[^.!?]{0,20}\d{3,}|\d{3,}[^.!?]{0,20}\b(?:is your|code|otp)\b/i;

// The words a scam text writes with a digit or a sign for a letter ("acc0unt", "del1ver"), so that a phone company's filter
// does not read them. Nobody honest does.
const HIDDEN = new Set('account accounts locked suspended blocked login package parcel courier deliver delivery delivered address verify verified verification payment bank banking security activity activities activate confirm password update updated card access online transaction reward unauthorized suspicious notice shipping customs refund billing restricted unusual service details available support failed invoice customer'.split(' '));
const SIGNS_FOR = { 0: 'o', 3: 'e', 4: 'a', 5: 's', '@': 'a', $: 's' };
/** The text in plain letters (bold, struck or look-alike ones undone), and how many words were written to hide. */
function plainLetters(text) {
  let hidden = 0;
  // An address keeps its accents: without them "payp\u00e1l.com" would be checked as the real one.
  const t = text.replace(/\S+/g, (w) => (/:\/\/|[^.]\.[^\s.]{2}/.test(w) ? w.normalize('NFKC') : w.normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff\u00ad]/g, '').normalize('NFKC')))
    .replace(/(?<![\w@./:-])[A-Za-z][A-Za-z0-9!|@$]{3,15}(?![\w@/])/g, (w) => {
      if (!/[a-zA-Z][0-9!|@$]+[a-zA-Z]|^I[a-z]/.test(w)) return w;
      const base = w.toLowerCase().replace(/[0345@$]/g, (c) => SIGNS_FOR[c]);
      for (const one of ['i', 'l']) {
        const guess = (w[0] === 'I' ? `l${base.slice(1)}` : base).replace(/[1!|]/g, one);
        if (guess !== w.toLowerCase() && HIDDEN.has(guess)) { hidden++; return guess; }
      }
      return w;
    });
  // "bloc,ked", "pa.yment": a word cut in two by a stop.
  const whole = t.replace(/(?<![\w@./:-])[A-Za-z]{2,10}[.,][a-z]{2,10}(?![\w@/.])/g, (w) => {
    const guess = w.replace(/[.,]/, '');
    if (!HIDDEN.has(guess.toLowerCase())) return w;
    hidden++;
    return guess;
  });
  return { t: whole, hidden };
}

// Country endings sold to anyone, anywhere: "usps.cc" is not USPS, and "gov.cc" is no government.
const FOR_ANYONE = /\.(?:cc|tk|ml|ga|cf|gq|pw|ws|to|su|vc|gs|sx|ly|sh|io|me|tv)$/i;
// Addresses only a public office can get.
const PUBLIC_SITE = /(?:^|\.)(?:gov|mil|gov\.[a-z]{2}|govt\.nz|gob\.[a-z]{2}|gouv\.fr|gc\.ca|nhs\.uk|police\.uk|admin\.ch)$/i;
/**
 * Is this link to a site nobody knows? Not one on the lists, a public office's, or the very name the message gives its
 * sender, whole and under an ordinary ending ("Kotak ... kotak.com"): a name with more stitched on is a stranger's.
 */
function strangeLink(url, text) {
  const p = analyze(url);
  if (!p || isWellKnown(p, popularSites()) || (PUBLIC_SITE.test(p.host) && !FOR_ANYONE.test(p.host))) return !p;
  // A company whose real addresses are known is at those, never at its name under another ending.
  const brand = brandInfo(p);
  if (FOR_ANYONE.test(p.host) || brand.inDomain || brand.lookalike) return true;
  const ending = p.registrable.slice(p.sld.length + 1);
  const words = text.replace(/https?:\/\/\S+/g, ' ').slice(0, 80).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const own = p.sld.length >= 3 && /^(?:com|org|net|(?:com?\.|org\.)?[a-z]{2})$/.test(ending) && !/[-\d]/.test(p.sld)
    && words.some((w, i) => [1, 2, 3].some((n) => words.slice(i, i + n).join('') === p.sld));
  return !own;
}

/** The signs in one text. `strange`: its links that no list of well known sites holds. */
function signs(t, hidden, links, strange) {
  const out = [];
  const add = (points, detail, beside) => out.push({ points, fail: true, detail, beside });
  const link = strange > 0 || (!links && SAYS_LINK.test(t));
  const phone = A_NUMBER.test(t);
  if (RICH_LOGIN.test(t)) add(44, 'Hands you the login to an account full of money, as if by mistake: the site will ask you to pay before you can take any out');
  if (hidden && (link || phone)) add(40, 'Writes ordinary words with digits or signs in place of letters, to slip past spam filters');
  if (WARNS.test(t) || OWN_WAY.test(t)) return out;
  if (link && PARCEL.test(t) && PARCEL_TROUBLE.test(t) && PARCEL_ACT.test(t)) {
    if (FEE.test(t)) add(40, 'Wants a fee for a parcel through a link that is not a known parcel service\'s site');
    else add(30, 'Says something is wrong with a parcel and sends you to a link that is not a known parcel service\'s site');
  }
  if (link && ROAD.test(t) && OWED.test(t)) add(40, 'Demands an unpaid toll, trip or fine through a link that is not a known official site');
  if (link && LOST.test(t) && HAND_OVER.test(t) && !HONEST_NOTICE.test(t)) add(30, 'Says your account, card or access is in trouble and sends you to a link that is not a known site of the company', true);
  if (WON.test(t) && PRIZE.test(t) && (link || WINNER_MUST.test(t))) add(34, 'Says you won or were chosen for a prize, and wants a click, your details or a fee first');
  if (link && STATE_BODY.test(t) && MONEY_BACK.test(t)) add(34, 'Offers money back from a public office through a link that is not a known official site', true);
  if (phone && SUPPLY.test(t) && CUT.test(t) && BLAME.test(t) && /\b(call|contact|dial)\b/i.test(t)) add(34, 'Says a service will be cut off over a bill or papers and gives you a number to call', true);
  if (link && (LITTLE_GIFT.test(t) || POINTS_CASH.test(t))) add(30, 'Offers a gift or cash for points through a link that is not a known site of the company');
  if (JOB.test(t) && DAY_PAY.test(t) && (link || JOB_REPLY.test(t))) add(34, 'Offers a job with pay by the day to someone who did not apply: the task scam starts this way');
  return out;
}

/** Who a text is from, as Phone Link shows it: a saved contact's name, a number, a short code, or an email address. */
function senderKind(from) {
  const s = String(from || '').trim();
  if (!s) return 'unknown';
  if (/@/.test(s)) return 'email';
  const digits = s.replace(/[\s().+-]/g, '');
  if (/^\d{4,6}$/.test(digits)) return 'shortcode';
  if (/^\d{7,15}$/.test(digits)) return 'number';
  return 'contact';
}

const ADVICE = {
  // Right for the bank's own message and for the scam that copies it: the level says how serious it is.
  check: 'Do not use the number or link in this message. Use the number on your card or bill, or the company\'s own app or official website. If you already paid or shared details, call your bank now.',
  bank: 'Check with your bank first, on the number on your card. No real bank asks you to move money to keep it safe.',
  danger: 'Do not tap the link, reply, call the number or pay. If it says it is from a company or an agency, open its app or type its address yourself. If you already did, call your bank or card issuer now.',
  warn: 'Do not tap the link or reply until you are sure who sent it. A company or an agency can be reached through its own app or website, not through a text.',
  family: 'Call them on the number you already have for them before you send anything. Family on a "new number" who soon need money is a well known text scam.',
  stranger: 'If you do not know them, do not reply. A friendly chat that starts with a wrong number often turns into an investment pitch.'
};

const CHECK_TITLE = 'Check with the company first';

/**
 * One text message: is it a scam, and which links in it should be checked?
 * @param {{ from?: string, text: string, home?: string }} m  home: the person's own calling code ('44'), to read a sender shown with no +
 * @returns {{ flag: null | { level: 'warn'|'danger', family: 'scam', title: string, detail: string, advice: string }, links: string[] }}
 */
function judgeText(m) {
  // A whole conversation is read by its start and its newest part, where a scam usually is: only its first 2000 letters
  // were read, so a link at the end of a long paste or share was never checked (QA 1.18). The tail starts at a word.
  const whole = String((m && m.text) || '').replace(/\s+/g, ' ').trim();
  const tail = whole.slice(-2000);
  const { t: text, hidden } = plainLetters(whole.length > 4000 ? `${whole.slice(0, 2000)} ${tail.slice(tail.indexOf(' ') + 1)}` : whole);
  const from = String((m && m.from) || '').trim().slice(0, 80);
  if (!text) return { flag: null, links: [] };
  const kind = senderKind(from);
  const known = kind === 'contact';

  // Texts carry bare addresses ("usps-redelivery.top/x"): those are links too.
  const bare = [...new Set([...(text.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\/[^\s]*/gi) || []).filter((u) => !/^https?:/i.test(u)).map((u) => `https://${u}`), ...bareSites(text)])];
  const mail = analyzeEmail({ fromName: known ? from : '', subject: text.slice(0, 160), body: `${text} ${bare.join(' ')}` });
  const links = mail.links.slice(0, 10);
  const strange = links.filter((u) => strangeLink(u, text)).length;
  // A company's name with .com at the end of a sentence is not yet a link to press.
  const pressed = /https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,24}\//i.test(text);

  const found = [];   // { points, detail }
  for (const c of mail.checks) {
    if (c.threat !== 'scam' || (c.status !== 'fail' && c.status !== 'warn')) continue;
    // Never held against someone you saved, or a company's own short code.
    if (c.id === 'E35' && (known || kind === 'shortcode')) continue;
    // A visit to change by phone, a code to type in, a ride code for the driver, a fine already paid: nothing to warn of.
    if (c.id === 'E21' && VISIT.test(text) && !MONEY_REASON.test(text)) continue;
    if (c.id === 'E06' && !strange && !A_NUMBER.test(text) && CODE_FOR_YOU.test(text)) continue;
    if (c.id === 'E32' && !strange && /\b(?:ride|trip|delivery|pick-?up)\b/i.test(text) && /\b(?:driver|rider|courier|cab|car)\b/i.test(text)) continue;
    if (c.id === 'E25' && !strange && /\bpayment\b[^.!?]{0,40}\b(?:received|successful|complete)/i.test(text)) continue;
    let points = c.points;
    // A short code is a business's own sending number: its "call us about this charge" and "confirm your card" texts are
    // how real bank alerts read. Noted, never decisive.
    // Toll agencies text balances from their own short codes too.
    if (kind === 'shortcode' && (c.id === 'E21' || c.id === 'E06' || c.id === 'E09' || c.id === 'E25')) points = Math.min(points, 10);
    // The email rule speaks of a sender's address: a text has a number.
    const detail = c.id === 'E25' ? `Demands an unpaid toll or fine by text from ${kind === 'number' || kind === 'shortcode' ? 'a phone number' : from || 'an unknown sender'}: toll agencies and courts ask you to pay on their own website or app` : c.detail;
    found.push({ points, fail: c.status === 'fail', detail, both: c.both, ask: c.ask });
  }
  if (REPLY_TO_LINK.test(text)) found.push({ points: 44, fail: true, detail: 'Asks you to reply so a blocked link starts working: the phone hides links from unknown senders for a reason' });
  if (PARCEL_ADDRESS.test(text) && links.length) found.push({ points: 40, fail: true, detail: 'Says a parcel could not be delivered and sends you to a link to update your address: the redelivery scam' });
  if (ACCOUNT_TROUBLE.test(text) && links.length && pressed && !known) found.push({ points: 30, fail: true, beside: true, detail: 'Says your account or card is in trouble and sends you to a link' });
  found.push(...signs(text, hidden, links.length, strange));
  // The sender's number, by its country's plan. A premium-rate sender can charge for a reply: that alone is a warning.
  // A made-up number (a film or drama range, all one digit) or an odd one (wrong length, another country under +1) adds
  // weight to what the words say, never decides by itself: test texts and some carriers' gateways show such numbers too.
  if (kind === 'number') {
    const n = numbers.judge(from, { how: 'text', home: m.home });
    const premium = /premium-rate/.test(n.reason);
    if (n.verdict !== 'hold') found.push({ points: premium ? 24 : n.verdict === 'hangup' ? 20 : 10, fail: premium, detail: `The number it came from: ${n.reason}` });
  }

  // `words`: judged on what the message says to do, which no link check can make safer.
  let special = null;
  if (NEW_NUMBER.test(text) && (FAMILY.test(text) || MONEY_NEED.test(text))) {
    const money = MONEY_NEED.test(text);
    special = {
      words: true, level: money ? 'danger' : 'warn', title: 'Someone may be pretending to be family',
      detail: money ? 'Says they are family on a new number and asks for money.' : 'Says they are family on a new number.',
      advice: ADVICE.family
    };
  } else if (!known && kind !== 'shortcode' && WRONG_NUMBER.test(text)) {
    special = { words: true, level: 'warn', title: 'A stranger starting a conversation', detail: 'A message meant for someone else, sent to you. Many investment and romance scams start this way.', advice: ADVICE.stranger };
  }

  const strongest = found.reduce((a, b) => (b.fail && b.points > (a ? a.points : 0) ? b : a), null);
  const total = found.reduce((a, b) => a + b.points, 0);
  const level = strongest && strongest.points >= 40 ? 'danger' : (strongest && strongest.points >= 24) || total >= 30 ? 'warn' : null;
  let flag = null;
  if (level) {
    // Clear proof beside words an honest message uses too: the proof is what the person is told.
    const proof = found.filter((f) => f.fail && !f.both && !f.beside).sort((a, b) => b.points - a.points)[0];
    const top = ((strongest && strongest.both && proof) || strongest || found.slice().sort((a, b) => b.points - a.points)[0]).detail;
    // `check`: an honest message reads the same, so it is told what to do, not that it is a scam.
    const check = Boolean(strongest && strongest.both && !proof);
    const bank = level === 'warn' && strongest && strongest.ask;
    flag = { level, family: 'scam', ...(check ? { check } : {}), title: bank ? 'Check with your bank first' : check ? CHECK_TITLE : level === 'danger' ? 'This text looks like a scam' : 'This text may be a scam', detail: `${top}.`.replace(/\.\.$/, '.'), advice: ADVICE[bank ? 'bank' : check ? 'check' : level] };
  }
  if (special && flag && flag.check) flag = { family: 'scam', ...special, level: flag.level === 'danger' ? 'danger' : special.level };
  else if (special && (!flag || (special.level === 'danger' && flag.level !== 'danger'))) flag = { family: 'scam', ...special };
  return { flag, links };
}

/** Where a host ends, whatever was typed right after it with no space: no site's name has one of these. */
const ENDS_HOST = /[,;|\u2026\u2010-\u2015\uff0c\uff1b]/;
/** A name a registry can hold: after its conversion to punycode, letters, digits, hyphens and dots alone. */
const plainName = (name) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name);

/**
 * Of the links of a text, the name of each site that may be looked up with its registry when a person asks about the
 * text, by link: the registrable name alone. Only for a link that was written as one, with http(s):// or as a bare
 * address (bareSites): "Margaret.Smith/John" is judged here like a link, and is nobody's business. A sentence that ran
 * on ("example.com.Please reply", "example.com, then", with no space) is cut off.
 * None for a bare IP address, or a page on a free host: the host's age says nothing.
 */
function namesOf(text, links) {
  const raw = String(text || '');
  const named = new Map();   // the host as the link has it -> the name
  const note = (written) => {
    const as = analyze(`https://${written}`);
    if (!as) return;
    const host = written.split(ENDS_HOST)[0];
    const on = [...host.matchAll(/\.(?=\p{Lu})/gu)].map((m) => host.slice(0, m.index)).find((w) => /\.[^.\p{Lu}]+$/u.test(w));
    const p = analyze(`https://${on || host}`);
    if (p && !p.isIp && !p.hosting && plainName(p.registrable)) named.set(as.host, p.registrable);
  };
  for (const m of raw.matchAll(/https?:\/\/([^\s/?#<>"'()\\]+)/gi)) note(m[1].split('@').pop().replace(/:\d*$/, '').replace(/[.,;:!]+$/, ''));
  for (const word of new Set(raw.split(/\s+/))) if (word.includes('.') && !word.includes('://')) for (const u of bareSites(word)) note(analyze(u).host);
  const out = {};
  for (const url of links) {
    const p = analyze(url);
    if (p && named.has(p.host)) out[url] = named.get(p.host);
  }
  return out;
}

/**
 * A text's flag after its links were checked: a link the threat lists or the rules call dangerous makes the text
 * dangerous too, with the link's own reason. When every link is one Sentinel knows to be the real site (its trusted
 * list), a warning that came from the wording is lowered one step: a real toll agency or bank texting a link to its own
 * site. `verdicts`: what /api/v1/live/batch returned for the text's links.
 */
function withLinks(result, verdicts) {
  const all = Object.values(verdicts || {});
  let worst = null;
  for (const v of all) {
    const badge = v && v.overall && v.overall.badge;
    if (badge !== 'red' && badge !== 'orange') continue;
    if (!worst || (badge === 'red' && worst.badge !== 'red')) worst = { badge, v };
  }
  if (!worst) {
    const f = result.flag;
    const real = all.length > 0 && all.length >= result.links.length && all.every((v) => v && v.knowledge && v.knowledge.trusted === true);
    if (!f || f.words || !real) return f;
    return f.level !== 'danger' ? null : f.check ? { ...f, level: 'warn' } : { ...f, level: 'warn', title: 'This text may be a scam', advice: ADVICE.warn };
  }
  // A bad link settles what the words left open: then it says so, and never at a lower level.
  const open = Boolean(result.flag && result.flag.check);
  const level = worst.badge === 'red' || (open && result.flag.level === 'danger') ? 'danger' : 'warn';
  if (result.flag && !open && (result.flag.level === 'danger' || level === 'warn')) return result.flag;
  const reason = (worst.v.reasons && worst.v.reasons[0] && worst.v.reasons[0].text) || worst.v.overall.label || 'Flagged by Sentinel';
  return { level, family: 'scam', title: level === 'danger' ? 'This text links to a dangerous site' : 'This text links to a risky site', detail: `${worst.v.host || 'The link'}: ${reason}`, advice: ADVICE[level] };
}

module.exports = { judgeText, namesOf, plainName, ENDS_HOST, withLinks, senderKind, WRONG_NUMBER };
