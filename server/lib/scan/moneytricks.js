'use strict';
/**
 * Three tricks that need no link, file or company's name: a payment sent somewhere new, a job that costs you, and a
 * refund nobody asked for. What counts is what each must contain to work, not how it is worded:
 *   payment   an account to pay into that is new, or an order to pay that may not be talked about or checked by phone
 *   job       a fee, a cheque to buy with or parcels to send on; or two of: no interview, a chat app, a lot of pay for
 *             little work, papers or a bank login asked for, a place to be reserved
 *   refund    your computer, your card or a fee before you get it; or two of: it could not be paid as usual, a sender
 *             that does not say whose money it is
 * A sign alone is only noted. An honest message about a new account is marked too, on purpose: the advice (call the
 * person on a number you already have) is right for both.
 */
const S = (words) => new RegExp(words, 'i');

// --- a payment sent somewhere new
const COORDINATES = '(?:bank(?:ing)? (?:account|details|information|coordinates)|account (?:details|number|information)|iban|direct deposit|(?:payment|remittance|payroll) (?:details|instructions|account)|salary account)';
const NEW = '(?:new|changed|updated|different|other|revised)';
const CHANGED = [
  S(`\\b(?:our|my) ${NEW} ${COORDINATES}\\b`),
  S(`\\b(?:we|i)(?:['\u2019]?ve| have| had| now have| recently| just)*\\b(?:(?!\\byour\\b)[^.!?]){0,30}\\b(?:a|an|the)? ?${NEW} ${COORDINATES}\\b`),
  S(`\\b(?:our|my) ${COORDINATES}\\b[^.!?]{0,30}\\b(?:(?:has|have) (?:been )?(?:changed|moved|updated)|(?:is|are) (?:changing|new|different|no longer)|changes?|changed)\\b`),
  S(`\\b(?:chang(?:e|ed|ing)|updat(?:e|ed|ing)|switch(?:ed|ing)?|replac(?:e|ed|ing)|amend(?:ed)?)\\b[^.!?]{0,20}\\b(?:our|my) (?:${COORDINATES}|banks?)\\b`),
  S('\\b(?:we|i)(?:[\'\u2019]?ve| have| are| am|[\'\u2019]re|[\'\u2019]m)?(?: just| recently)? (?:chang(?:ed|ing)|switch(?:ed|ing)|mov(?:ed|ing)) (?:our |my )?banks?\\b'),
  S('\\b(?:pay|payments?|send|transfer|remit|deposit|settle)\\b[^.!?]{0,60}\\b(?:to|into) (?:the|this|our|my) (?:new|updated|other|different) (?:bank )?(?:account|iban)\\b(?! manager)'),
  S(`\\b(?:our|my) (?:old|previous|former|usual) (?:bank )?account\\b[^.!?]{0,60}\\b(?:audit\\w*|closed|frozen|blocked|no longer|can ?not|cannot|can['\u2019]?t)\\b`)
];
const PAYING = /\b(?:pay|paid|paying|payments?|invoices?|transfer|salary|wages?|payroll|payday|deposit|remit\w*|rent|billing|settle)\b/i;
const NOT_CHANGED = /\b(?:not|never|n['\u2019]t|nor)\b[^.!?]{0,24}\b(?:chang\w*|updat\w*|new)\b/i;

const PAY_TASK = /\b(?:need|want|can|could|would|please|must|have)\b[^.!?]{0,70}\b(?:gift ?cards?|vouchers?|payment|bank transfer|wire|transfer|deposit of)\b/i;
const HUSH = /\bbetween (?:us|you and me)\b|\b(?:this is|it is|it['\u2019]s|keep (?:this|it)|strictly|treat (?:this|it) as)(?: strictly)? confidential\b|\bconfidential (?:acquisition|deal|transaction|project|matter|payment|transfer|purchase)\b|\b(?:do not|don['\u2019]?t) (?:tell|discuss|mention|talk|inform)\b|\bkeep (?:this|it) (?:quiet|private|secret|to yourself)\b|\bnobody (?:else )?(?:knows|should know)\b|\b(?:should|must|has to|will) be a surprise\b/i;
// "Do not tell anyone this code": a bank's own warning, no secret.
const OF_A_CODE = /\b(?:codes?|pin|password|passcode)\b/i;
const FOOTER = /\b(?:this|the) (?:e-?mail|message|communication|document)\b[^.!?]{0,80}\bconfidential\b[^.!?]*/gi;
const NO_PHONE = /\b(?:can['\u2019]?t|can ?not|unable to|not able to) (?:talk|speak|take (?:any )?calls?|pick up)\b|\b(?:not|n['\u2019]t) (?:be )?reachable\b|\b(?:write|reply|reach|contact|answer|respond)\b[^.!?]{0,20}\b(?:(?:only|just) (?:by|via|through) (?:e-?mail|text|message)|(?:here|e-?mail|text) only)\b|\bno (?:phone )?calls\b/i;
const PROBE = /\bare you (?:at your desk|in the office|available|free|around|busy)\b|\b(?:quick|small|urgent) (?:favou?r|task|request|one)\b/i;

// --- a job that costs you
const JOB = /\b(?:jobs?|positions?|vacanc(?:y|ies)|roles?|hiring|recruit\w*|r[e\u00e9]sum[e\u00e9]|employment|work from home|working from home|part-?time|full-?time|offer letter|job offer|interview|candidates?|applicants?|remote work)\b/i;
const CHEQUE = /(?:\bcheque|\b(?:a|the|this|our|cashier['\u2019]?s|certified) check)\b[^!?]{0,120}\b(?:buy|purchase|for (?:your |the )?(?:equipment|supplies))\b/i;
const RESHIP = /\b(?:receive|accept|collect|get)\b[^.!?]{0,30}\b(?:parcels?|packages?|items?)\b[^.!?]{0,30}\bat (?:your )?home\b|\b(?:parcels?|packages?)\b[^.!?]{0,80}\b(?:relabel|new labels?|change the labels?|send (?:them|it) on|forward (?:them|it)|re-?ship)\b|\b(?:receive|accept) (?:payments?|money|transfers)\b[^.!?]{0,60}\b(?:your (?:own )?(?:bank )?account)\b[^.!?]{0,60}\b(?:send|forward|pass|commission|keep)\b/i;
const JOB_FEE = /\b(?:visa|file|registration|enrol?l?ment|training|application|background(?: check)?|starter|onboarding|processing|admin(?:istration)?|equipment|uniform|badge)(?: \w+)? (?:fee|cost|charge|deposit)\b|\b(?:refunded|returned|repaid|reimbursed)\b[^.!?]{0,30}\bfirst (?:salary|pay|wages?|pay ?check|month)\b/i;
const NO_FEE = /\b(?:no|without|free of|never (?:ask|charge)\w*|not (?:have to )?(?:pay|charge)\w*|we pay|we cover|paid by us)\b/i;
const NO_INTERVIEW = /\bno (?:job )?interview\b|\bwithout (?:an? )?interview\b|\binterview\b[^.!?]{0,40}\b(?:by|on|via|over|through|in) (?:an? |the )?(?:text|chat|online chat|whatsapp|telegram|signal|[\w ]{0,18}chat|messenger)\b|\b(?:you(?:['\u2019]ve| have| are| were)(?: been)?|your (?:application|profile|resume|cv) (?:was|has been|is)) (?:selected|hired|chosen|approved|accepted)\b(?![^.!?]{0,30}\b(?:interview|shortlist|next (?:stage|round|step)|call)\b)/i;
const CHAT_APP = /\b(?:whats ?app|telegram|signal app|wechat|line app|viber)\b|\b(?:on|to|via) (?:signal|teams chat|microsoft teams chat|google chat)\b/i;
const LITTLE_WORK = /\b\d+(?:\s*(?:-|\u2013|to)\s*\d+)? ?(?:minutes?|mins?|hours?|hrs?) (?:a|per|each) (?:day|week)\b|\b(?:only|just) need (?:a|your) (?:phone|mobile|smartphone|laptop)\b|\bfrom your (?:phone|mobile|sofa|couch)\b|\bin your (?:free|spare) time\b/i;
const DAY_PAY = /(?:[$\u00a3\u20ac]\s?|\b)(\d[\d.,]*)(?:\s*(?:-|\u2013|to)\s*[$\u00a3\u20ac]?\s?(\d[\d.,]*))?\s?(?:[$\u00a3\u20ac]|euros?|dollars?|pounds?|usd|gbp|eur|cad|aud)?\b/gi;
const PAPERS = /\b(?:send|return|reply|submit|upload|provide|attach|give|fill)\b[^.!?]{0,90}\b(?:(?:photo|copy|picture|scan|front and back)\b[^.!?]{0,30}\b(?:licen[cs]e|passport|id|identity card)|social security number|ssn|bank (?:login|user ?name|password|account|details))\b/i;
const NOT_SENT = /\b(?:do not|don['\u2019]?t|never|not)\b[^.!?]{0,24}\b(?:send|e-?mail|share|give)\b/i;
const RESERVE = /\b(?:reserve|secure|hold|keep|guarantee) (?:your|the|a|this) (?:place|position|spot|slot|seat|job|role)\b/i;

// --- a refund nobody asked for
const OWED = /\brefund\w*\b|\breimburse\w*\b|\boverpa(?:id|yment)\b|\bpaid (?:twice|two times|double|too much)\b|\b(?:double|duplicate) (?:payment|charge)\b|\b(?:unclaimed|settlement|compensation|claimed your) (?:\w+ )?(?:payment|payout|funds?|money|amount)\b|\b(?:payment|payout|compensation)\b[^.!?]{0,40}\bsettlement\b|\b(?:return|give|send|pay)\b[^.!?]{0,20}[$\u00a3\u20ac]\s?\d[\d.,]*[^.!?]{0,20}\b(?:back )?to you\b/i;
const COMPUTER = /\b(?:connects?|access|log ?in|sit|be|stay)\b(?: remotely)?(?: to| into| at| in front of| on)? your (?:computer|pc|laptop|screen|desktop|device)\b|\bremote(?:ly)? (?:access|session|support|connect\w*|help)\b|\bany ?desk\b|\bteam ?viewer\b|\b(?:keep|have|leave) your (?:online |internet )?bank(?:ing)?(?: app| account| page)? (?:open|ready)\b|\bopen your (?:online |internet )?bank(?:ing)?\b[^.!?]{0,40}\b(?:and|then) (?:call|phone|ring)\b|\bto (?:receive|get|claim|complete|release)\b[^.!?]{0,40}\b(?:install|download)\b|\b(?:install|download|run) (?:a|the|our|this) (?:small|support|remote|help|refund|secure)\b[\w ]{0,20}\b(?:program|software|tool|app)\b/i;
const CARD = /\b(?:enter|confirm|provide|submit|give|verify|type|fill in)(?: us| in)?(?: your| the| a)?(?: (?!gift\b)\w+){0,2} (?:card|cvv|security code)\b/i;
const REFUND_FEE = /\b(?:processing|handling|release|admin(?:istration)?|transfer|service|clearing|small|one-?time)(?: \w+)? (?:costs?|fees?|charges?)\b/i;
// A fee you must pay to get it, not one a shop keeps, gives back or takes off.
const FEE_FIRST = /\b(?:needed|required|due|must|to release|to receive|you need|you have to|pay|cover|card)\b/i;
const FEE_KEPT = /\b(?:no|not|non-?refundable|without|minus|less|includ\w*|exclud\w*|except|deduct\w*|refunded|returned|free|waived|kept)\b/i;
const NOT_AUTOMATIC = /\b(?:could ?n[o\u2019']?t|could not|can ?not|can['\u2019]?t|unable to|failed to|was not able to|did not)\b[^.!?]{0,50}\b(?:refund|return|send|credit|pay|process|deliver|automatically|complete)\b/i;
const WHOSE = new Set(('refund refunds refunded reimbursement claim claims settlement settlements administrator administrators payout payouts compensation overpayment customer customers client '
  + 'department dept office center centre team desk service services support billing payment payments finance accounts account care returns the of and online agent agents approved unit division').split(' '));

/** The first match of any of these in the text, or null. */
const find = (text, ...res) => { for (const re of res) { const m = new RegExp(re.source, 'i').exec(text); if (m) return m; } return null; };
/** The sentence around a match. */
function sentence(text, m) {
  const start = Math.max(...['.', '!', '?', '\n'].map((c) => text.lastIndexOf(c, m.index - 1))) + 1;
  const rest = /[.!?\n]/.exec(text.slice(m.index + m[0].length));
  return text.slice(start, rest ? m.index + m[0].length + rest.index : text.length);
}
/** A match whose own sentence does not take it back. */
const stands = (text, m, not) => (m && !not.test(sentence(text, m)) ? m : null);

/** An amount for a day's work out of all proportion: 80 and more for minutes, or on a phone. */
function richPay(text) {
  if (!LITTLE_WORK.test(text)) return false;
  for (const m of text.matchAll(DAY_PAY)) {
    const money = /[$\u00a3\u20ac]|euro|dollar|pound|usd|gbp|eur|cad|aud/i.test(m[0]);
    if (money && Math.max(...[m[1], m[2]].filter(Boolean).map((n) => Number(n.replace(/,/g, '')) || 0)) >= 80) return true;
  }
  return false;
}

/**
 * @param {{ name: string, subject: string, body: string, freeMailbox: boolean, dressed: boolean }} mail
 *   freeMailbox: sent from a mailbox anybody can open; dressed: with an office's words in its address
 * @returns {{ payment, job, refund }} each null or { strong, signs, text, kind } (text: the words to point at)
 */
function moneyTricks({ name, subject, body, freeMailbox, dressed }) {
  const text = `${subject}. ${body}`;
  const opening = `${subject}. ${body.slice(0, 600)}`.replace(FOOTER, ' ');
  const out = { payment: null, job: null, refund: null };

  const changed = PAYING.test(text) ? find(text, ...CHANGED) : null;
  const task = find(opening, PAY_TASK);
  const quiet = stands(opening, find(opening, HUSH), OF_A_CODE) || find(opening, NO_PHONE);
  if (stands(text, changed, NOT_CHANGED)) out.payment = { kind: 'account', strong: true, text: changed[0] };
  else if (task && quiet) out.payment = { kind: 'order', strong: true, text: task[0] };
  else if (freeMailbox && dressed && find(opening, NO_PHONE, PROBE)) out.payment = { kind: 'order', strong: false, text: find(opening, NO_PHONE, PROBE)[0] };

  if (JOB.test(`${name} ${text}`)) {
    const cost = find(text, CHEQUE) || find(text, RESHIP) || stands(text, find(text, JOB_FEE), NO_FEE);
    const signs = [find(text, NO_INTERVIEW), find(text, CHAT_APP), richPay(text) && find(text, LITTLE_WORK), stands(text, find(text, PAPERS), NOT_SENT), find(text, RESERVE),
      freeMailbox && (dressed || /\b(?:hr|recruit\w*|talent|hiring|careers?)\b/i.test(name)) ? { 0: '' } : null].filter(Boolean);
    if (cost || signs.length) out.job = { kind: cost ? 'cost' : 'signs', strong: Boolean(cost) || signs.length > 1, text: (cost || signs.find((s) => s[0]) || [''])[0] };
  }

  const owed = find(text, OWED);
  if (owed) {
    const words = name.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    const fee = stands(text, find(text, REFUND_FEE), FEE_KEPT);
    const needs = find(text, COMPUTER) || stands(text, find(text, CARD), /\b(?:no|not|never|n['\u2019]t)\b/i) || (fee && FEE_FIRST.test(sentence(text, fee)) ? fee : null);
    const signs = [find(text, NOT_AUTOMATIC), words.length > 0 && words.every((w) => WHOSE.has(w)) ? { 0: '' } : null].filter(Boolean);
    if (needs || signs.length) out.refund = { kind: needs ? 'needs' : 'signs', strong: Boolean(needs) || signs.length > 1, text: (needs || signs.find((s) => s[0]) || owed)[0] };
  }
  return out;
}

module.exports = { moneyTricks };
