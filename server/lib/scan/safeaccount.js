'use strict';
/**
 * The "safe account" trick: someone posing as a bank, the police or a fraud team has the reader move their own money to
 * an account that is said to be safe. Honest warnings about it use the same words, so what counts is who is told to do
 * what. Each place where money is moved is read by itself:
 *   a demand   tells the reader to do it: "Move your savings to...", "you must transfer...", "the police ask you to send..."
 *   anything else denies it ("we will never ask you to"), reports it ("a caller told her to", "if someone asks you to")
 *   or explains it ("moving money to a safe account is always a trick").
 * One demand is enough, whatever stands beside it: a scam may well add "your bank will never ask for your PIN".
 */
const THIRD = "(?:scammers?|fraudsters?|criminals?|crooks?|thie(?:f|ves)|con ?(?:men|man|artists?)|impostors?|imposters?|callers?|someone|somebody|anyone|anybody|strangers?|people|persons?|m[ae]n|wom[ae]n|voices?|they|he|she|calls?|texts?|messages?|emails?|letters?)";
const SAYS = '(?:say|says|said|saying|tell|tells|told|telling|ask|asks|asked|asking|claim|claims|claimed|claiming|insist|insists|insisted|pretend|pretends|pretended|pretending|persuade[sd]?|persuading|convince[sd]?|convincing|trick(?:s|ed|ing)?|pressure[sd]?|warn|warns|warned|warning)';
const VERB = /\b(move|transfer|send|put|shift|pay|wire|deposit|place|make a (?:payment|transfer|deposit)|moving|transferring|sending|putting)\b/gi;
const MONEY = /^[^.!?]{0,60}?(?:\b(?:money|funds?|savings|balance|cash|amount|everything|it|them|all)\b|[$£€]\s?\d)/i;
const OWN_MONEY = /^[^.!?]{0,30}?\b(?:your|the (?:full|whole|entire|remaining|rest)|everything|all|it|them)\b/i;

// Where the money is to go.
const SAFE = /\bsafe(?:ty|r|guarded)?["']? (?:\w+ ){0,2}(?:account|wallet)\b|\bsafekeeping account\b/i;
const GUARDED = /\b(?:secured?|protected|holding|temporary|escrow|ring-?fenced|reserve|shielded|quarantined?|government|police|verified|clean|interim|clearing)["']? (?:\w+ ){0,2}(?:account|wallet|vault)\b/i;
const OTHER = /\b(?:new|another|different|separate|second|backup|replacement|fresh)\s+(?!(?:\w+ )?(?:savings?|saver|current|joint|business|isa|student|premium|cash)\b)(?:\w+ ){0,2}account\b|\baccount\b[^.!?]{0,30}\b(?:in your (?:own )?name|(?:we|i)(?:'ve| have)? (?:just )?(?:opened|set up|created|made|give|gave|will give))\b|\bsomewhere safe\b/i;
// Why, as a scammer has it. A bank's own mail about a new account has none of these.
const REASON = /\b(?:compromised|at risk|hacked|under attack|cloned|investigat\w+|police|detective|officer|inspector|corrupt|insiders?|breached?|frozen|not (?:safe|protected)|unsafe|unauthori[sz]ed|suspicious|fraudulent|being emptied|(?:tried|trying) to (?:take|steal|withdraw|empty)|money launder\w+|(?:staff|employees?|branch|cashiers?)\b[^.!?]{0,40}\b(?:involved|suspe\w+|stealing|inside))\b/i;
const SECRET = /\b(?:do not|don't|must not|never) (?:tell|discuss|mention|speak|talk|inform|warn|alert|say)\b|\btell (?:no ?one|nobody)\b|\bkeep (?:this|it) (?:\w+ )?(?:private|secret|confidential|quiet|between us)\b|\bstay on the (?:line|phone)\b|\bdo not hang up\b/i;

// The words between the start of the clause and the verb.
const PLAIN = /^(?:["'\s]|\b(?:please|kindly|now|just|then|and|so|or|but|immediately|simply|quickly|first|next|today|also|at once|right away|urgently|therefore|instead|always|you|must|need to|should|have to|will need to|need only|ought to|are (?:required|advised|requested|asked|instructed|told) to)\b)*$/i;
const MUST = /\b(?:you|customers)(?: (?:now|also|will|therefore|urgently|only|just))* (?:must|need to|should|have to|has to|ought to|are (?:required|advised|requested|instructed|asked|told) to)(?: (?:now|immediately|urgently|quickly|please))?\s*$/i;
const ASKED = /\b(?:ask|asks|asking|need|needs|want|wants|advise|advises|require|requires|instruct|instructs|urge|urges|recommend|recommends|request|requests|tell|telling|order|orders|help|helping)(?: that)? you(?: to| should| must)?(?: (?:now|please|urgently|immediately))?\s*$/i;
const FAVOUR = /\b(?:can|could|will|would) you(?: please| kindly)?\s*$/i;
const WAY = /\b(?:is|was) (?:for you )?to\s*$|\bby\s*$/i;
const OR_ELSE = /\b(?:if you (?:do not|don't|fail to|refuse to)|unless you)\s*$/i;
const NO = /\b(?:never|not|nobody|no one|none|neither|nor|cannot|\w+n't|no (?:\w+ ){0,2}(?:banks?|police|officers?|compan(?:y|ies)|staff))\b/i;
const UNLESS = /^[^.!?]*\b(?:but|unless|except|until|however)\b/i;
const REPORTED = new RegExp(`\\b${THIRD}\\b(?:(?!\\b(?:we|i|our)\\b)[^.!?])*\\b${SAYS}\\b[^.!?]*$|\\b${SAYS} (?:me|him|her|them|us)\\b[^.!?]*$|\\b(?<!\\byou )(?:was|were|been|being|is|are) (?:being )?(?:persuaded|convinced|tricked|conned|pressured|told|asked) (?:to|into)\\b[^.!?]*$|\\b(?:pos(?:e|es|ed|ing) as|pretend\\w*|imperson\\w*|claim\\w* to be)\\b[^.!?]*$`, 'i');
const SUPPOSED = /\b(?:if|when|whenever|has|have|had|did|does|are|were|being|been|get|getting|got)\b[^.!?]*$/i;
const WARNS = /\b(?:scams?|scammed|scammers?|fraudsters?|tricks?|tricked|beware|victims?|no such thing|crime ?stoppers|action fraud|awareness|criminals?|conned|con ?(?:men|man|artists?))\b|(?<!\bnot )(?<!n't )(?<!\bnever )\b(?:hang|hung) up\b|\bcall 159\b|\bend the call\b/i;

const plainQuotes = (s) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

/** Is the reader told to do what the verb at `at` in this sentence says? */
function isDemand(sentence, at, length) {
  const front = sentence.slice(0, at);
  const cut = Math.max(...[',', ':', '"', '(', ' - ', '\u2013', '\u2014'].map((c) => { const i = front.lastIndexOf(c); return i < 0 ? 0 : i + c.length; }));
  const clause = front.slice(cut);
  const gerund = /ing$/i.test(sentence.slice(at, at + length));
  const spoken = /[:"]\s*$/.test(front.slice(0, cut));
  if (gerund) return /\bby\s*$/i.test(clause) && !NO.test(front) && !REPORTED.test(front) && !WARNS.test(sentence);
  if (OR_ELSE.test(clause)) return !REPORTED.test(front.slice(0, cut));
  // An order: nothing before the verb in its clause. What someone else is quoted as saying is not one.
  if (PLAIN.test(clause)) return !(sentence.trim().endsWith('?') && /\b(?:are|told|asked)\b/i.test(clause)) && !(spoken && REPORTED.test(front.slice(0, cut)));
  if (FAVOUR.test(clause)) return !REPORTED.test(front);
  // "So move...", "Before they empty it move...": the order begins after its reason.
  if (/\b(?:so|then|and|but|just|now|please)(?: please| now| just)?\s*$/i.test(clause) && !/\b(?:to|not|never|or)\b[^,]*$/i.test(clause) && !SUPPOSED.test(clause)) return !REPORTED.test(front);
  if (MUST.test(clause) || ASKED.test(clause) || WAY.test(clause)) {
    if (NO.test(front) && ASKED.test(clause)) return UNLESS.test(sentence.slice(at));
    // Who asks: the words right before it. "Fraudsters are in your account and the police ask you to" is the police asking.
    const own = /\b(?:we|i|police|bank|officers?|team|department|detectives?|manager)\b(?:\s+(?:now|urgently|will|must|may|also|have to|are|am|is|has|have))*\s+\w+(?: that)? you(?: to| should| must)?[^,]*$/i.test(clause)
      && !/\b(?:if|when|whenever|pos(?:e|ing) as|pretend\w*|claim\w*)\b/i.test(front);
    if (own) return true;
    return !REPORTED.test(front) && !(ASKED.test(clause) && SUPPOSED.test(front)) && !(/\b(?:asked|told|instructed) to\s*$/i.test(clause) && (SUPPOSED.test(front.replace(/\byou are (?:asked|told|instructed) to\s*$/i, '')) || /\?\s*$/.test(sentence)));
  }
  return false;
}

/**
 * @param {string} raw
 * @returns {null | { level: 'demand' | 'unsure', start: number, end: number }} offsets into the text
 */
function safeAccount(raw) {
  const text = plainQuotes(String(raw || ''));
  if (!/\b(?:account|wallet|vault|somewhere safe)\b/i.test(text)) return null;
  let unsure = null, warning = WARNS.test(text);
  for (const s of text.matchAll(/[^.!?\n]+(?:[.](?=\d)[^.!?\n]*)*[.!?\n]*/g)) {
    for (const v of s[0].matchAll(VERB)) {
      const after = s[0].slice(v.index + v[0].length);
      const at = s.index + v.index;
      if (!MONEY.test(after)) continue;
      // The account is named beside the order, or just before or after it.
      const near = text.slice(Math.max(0, s.index - 260), s.index + s[0].length + 160);
      const same = s[0].slice(v.index);
      const safe = SAFE.test(near), own = OWN_MONEY.test(after);
      if (!safe && !(own && (GUARDED.test(near) || OTHER.test(near)))) continue;
      const end = at + v[0].length + (/^[^.!?]*?\b(?:account|wallet|vault)\b/i.exec(after) || MONEY.exec(after))[0].length;
      const hit = { start: at, end };
      if (isDemand(s[0], v.index, v[0].length)) {
        if ((SAFE.test(same) || own) && (safe || REASON.test(text) || SECRET.test(text))) return { level: 'demand', ...hit };
        if (GUARDED.test(near)) unsure = unsure || hit;
      } else if (NO.test(s[0].slice(0, v.index)) || REPORTED.test(s[0].slice(0, v.index)) || SUPPOSED.test(s[0].slice(0, v.index))) warning = true;
      else if (safe) unsure = unsure || hit;
    }
  }
  return unsure && !warning ? { level: 'unsure', ...unsure } : null;
}

module.exports = { safeAccount };
