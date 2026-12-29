'use strict';
/**
 * The "safe account" trick: someone posing as a bank, the police or a fraud team has the reader move their own money to
 * an account that is said to be safe. Honest warnings about it use the same words, so what counts is who is told to do
 * what. Each place where money is moved is read by itself:
 *   a demand   tells the reader to do it: "Move your savings to...", "you must transfer...", "the police ask you to send..."
 *   anything else denies it ("we will never ask you to"), reports it ("a caller told her to", "if someone asks you to")
 *   or explains it ("moving money to a safe account is always a trick").
 * One demand is enough, whatever stands beside it: a scam may well add "your bank will never ask for your PIN".
 * Many never give the order in so many words. Three of these four together, with no warning in the message, are unclear
 * enough to say "check with your bank first": a reason to be afraid, an account made ready for the reader, the reader's
 * money on its way there, and coaching (tell nobody, what to answer the bank, stay away from the branch).
 */
const THIRD = "(?:scammers?|fraudsters?|criminals?|crooks?|thie(?:f|ves)|con ?(?:men|man|artists?)|impostors?|imposters?|callers?|someone|somebody|anyone|anybody|strangers?|people|persons?|m[ae]n|wom[ae]n|voices?|they|he|she|calls?|texts?|messages?|emails?|letters?)";
const SAYS = '(?:say|says|said|saying|tell|tells|told|telling|ask|asks|asked|asking|claim|claims|claimed|claiming|insist|insists|insisted|pretend|pretends|pretended|pretending|persuade[sd]?|persuading|convince[sd]?|convincing|trick(?:s|ed|ing)?|pressure[sd]?|warn|warns|warned|warning)';
const VERB = /\b(move|transfer|send|put|shift|relocate|withdraw|park|switch|zelle|pay|wire|deposit|place|make a (?:payment|transfer|deposit)|moving|transferring|sending|putting)\b/gi;
const MONEY = /^[^.!?]{0,60}?(?:\b(?:money|funds?|savings|deposits?|balance|cash|amount|everything|it|them|all)\b|[$£€]\s?\d|\b\d{1,3}(?:,\d{3})+\b)/i;
const OWN_MONEY = /^[^.!?]{0,30}?(?:\b(?:your|the (?:full|whole|entire|remaining|rest|same|available|funds?|money|balance)|everything|all|it|them)\b|\b\d{1,3}(?:,\d{3})+\b)/i;
// The reader's own everyday accounts: money between those is theirs to move.
const EVERYDAY = /\b(?:savings?|saver|current|checking|joint|business|isa|student|premium|cash) account\b/i;

// Where the money is to go.
const SAFE = /\bsafe(?:ty|r|guarded)?["']? (?:\w+ ){0,2}(?:account|wallet)\b|\bsafekeeping account\b/i;
const GUARDED = /\b(?:secured?|protected|holding|temporary|escrow|ring-?fenced|reserve|shielded|quarantined?|government|police|verified|clean|interim|clearing|safeguard(?:ed|ing)|security|vault|replacement|client|custody|monitored|backup|back-up|reserve|[\w-]*insured|evidence)["']? (?:\w+ ){0,2}(?:account|wallet|vault)\b/i;
const READY = /\b(?:we|i|manager|adviser|advisor|bank|team|colleague)(?:'ve| have| has)?\b[^.!?]{0,40}\b(?:opened?|reserved?|prepared?|set up|created?|arranged?|made available)\b[^.!?]{0,40}\baccount\b|\baccount\b[^.!?]{0,60}\b(?:in|under|registered (?:in|to|under)) (?:your|you)\b|\baccount\b[^.!?]{0,40}\b(?:is (?:open|ready)|has been (?:created|opened|set up|prepared)|(?:we|i)(?:'ve| have)? (?:just )?(?:opened|prepared|set up)|(?:has|have) (?:prepared|opened))\b|\b(?:in|with) your own name\b|\byour new details are ready\b|\baccount (?:number|details)? ?(?:that )?(?:we|i)(?:'ll| will| am| are)\b[^.!?]{0,20}\bgive\b|\bread you the (?:account )?number\b|\bto yourself\b/i;
const OTHER = /\b(?:new|another|different|separate|second|backup|replacement|fresh)\s+(?!(?:\w+ )?(?:savings?|saver|current|joint|business|isa|student|premium|cash)\b)(?:\w+ ){0,2}account\b|\baccount\b[^.!?]{0,30}\b(?:in your (?:own )?name|(?:we|i)(?:'ve| have)? (?:just )?(?:opened|set up|created|made|give|gave|will give))\b|\bsomewhere safe\b/i;
// Why, as a scammer has it. A bank's own mail about a new account has none of these.
const REASON = /\b(?:compromised|at risk|hacked|under attack|cloned|investigat\w+|police|detective|officer|inspector|corrupt|insiders?|breached?|frozen|not (?:safe|protected)|unsafe|unauthori[sz]ed|suspicious|fraudulent|being emptied|(?:tried|trying) to (?:take|steal|withdraw|empty)|money launder\w+|(?:staff|employees?|branch|cashiers?)\b[^.!?]{0,40}\b(?:involved|suspe\w+|stealing|inside))\b/i;
const FEAR = /\b(?:hackers?|malware|attack|live case|as evidence|laundering|arrest(?:ed|ing)?|court|someone (?:in \w+ )?is trying|leaked|not covered|flagged|the (?:criminals?|thie(?:f|ves)|fraudsters?)|you did not recogni[sz]e|for your protection|to protect your|because of (?:internal )?fraud|was not you|last chance|higher level of protection|did you attempt)\b/i;
const POSING = /\b(?:from|this is|i am|i'm|it's) (?:\w+ ){0,5}(?:fraud|police|security|bank|detective|financial conduct|crime|investigat\w+)\b|\b(?:police|fraud|security) (?:notice|unit|service|bureau|centre|center|officer)\b|\bcrime (?:bureau|unit|agency)\b|\byour bank here\b|\bfraud (?:team|squad|desk|department|specialist|alert|prevention)\b|\b\w+ (?:alert|security)\b[:.,]|\bsecurity:/i;
// The reader's money on its way, said without an order. Not what already happened ("a transfer was stopped").
const GOING = /\byour (?:\w+ )?(?:money|funds?|savings|balance|deposits?|cash)\b[^.!?]{0,30}\b(?:must|should|needs? to|ha(?:s|ve) to)\b[^.!?]{0,20}\b(?:be (?:moved|transferred|relocated|shifted|switched|sent|secured|placed)|go|move)\b|\bkeep your (?:money|funds?|savings|balance)\b[^.!?]{0,20}\bin\b|\b(?:shift|move|transfer|relocate|send|switch) their (?:money|funds?|savings|balance|deposits?)\b|\benter the (?:account )?(?:numbers?|details)\b|\b(?:we|i)(?: are|'re| am|'m| will|'ll)(?: now)? (?:moving|parking|relocating|transferring|securing|move|park|relocate|transfer)\b[^.!?]{0,30}\b(?:your|customers)\b|\b(?:make|making|complete|start with|approve|confirm)\b[^.!?]{0,14}\b(?:transfer|payment)\b|\bfirst transfer\b|\bpaying into\b|\badd it as a payee\b|\bas the (?:recipient|payee|account holder)\b/i;
// What no bank tells a customer: how to get past the bank's own warnings and people.
const COACHED = /\b(?:answer|say|reply|select|choose|pick|tick|press|click|enter|put|give)\b[^.!?]{0,60}\b(?:as the (?:reason|purpose|reference|recipient|payee|account holder)|continue|ignore)\b|\b(?:asks?|asked)\b[^.!?]{0,60}\b(?:answer|say) (?:no|yes)\b|\b(?:if|when) (?:a|any|the) warning\b|\bso (?:the|that the) system\b|\bin smaller amounts\b|\b(?:do not|don't) (?:visit|phone|call|contact|go to|go into|use|log in to|open)\b[^.!?]{0,20}\b(?:branch|bank|app)\b|\bdelete the (?:\w+ )?app\b|\bwith your own name as\b|\b(?:your own name|same name) as the\b/i;
const BYPASS = /\b(?:just|then|simply|please) (?:press|click|tap|choose|select) ["']?(?:continue|ignore|proceed)\b|\b(?:choose|select|pick) ["'][^"']{2,60}["'] as the (?:reason|purpose)\b|\bif (?:anyone|the (?:bank|app|branch|cashier|teller)|they|staff) asks?\b[^.!?]{0,40}, (?:just )?(?:say|answer|tell them)\b/i;
const SECRET = /\b(?:do not|don't|must not|never) (?:tell|discuss|mention|speak|talk|inform|warn|alert|say)\b(?![^.!?]{0,30}\b(?:pin|codes?|passwords?|passcode|details|card number)\b)|\btell (?:no ?one|nobody)\b|\bkeep (?:this|it) (?:\w+ )?(?:private|secret|confidential|quiet|between us)\b|\bstay on the (?:line|phone)\b|\bdo not hang up\b|\bkeep (?:this|it) to yourself\b/i;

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
const TOLD_OF = /(?<!\byou )\b(?:was|were|been|being) (?:\w+ )?(?:asked|told|persuaded|convinced|instructed|pressured) (?:to|into)\s*$/i;
const SUPPOSED = /\b(?:if|when|whenever|has|have|had|did|does|are|were|being|been|get|getting|got)\b[^.!?]*$/i;
const WARNS = /\b(?:scams?|scammed|scammers?|fraudsters?|tricks?|tricked|beware|victims?|no such thing|crime ?stoppers|action fraud|awareness|(?:criminals?|thieves) (?:pretend|call|say|ask|tell|pose|posing|use|contact|will|may|are calling|who)|conned|con ?(?:men|man|artists?))\b|(?<!\bnot )(?<!n't )(?<!\bnever )\b(?:hang|hung) up\b|\bcall 159\b|\bend the call\b/i;

const plainQuotes = (s) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

/** Is the reader told to do what the verb at `at` in this sentence says? */
function isDemand(sentence, at, length) {
  const front = sentence.slice(0, at);
  const cut = Math.max(...[',', ':', '"', '(', ' - ', '\u2013', '\u2014'].map((c) => { const i = front.lastIndexOf(c); return i < 0 ? 0 : i + c.length; }));
  const clause = front.slice(cut);
  const gerund = /ing$/i.test(sentence.slice(at, at + length));
  const spoken = /[:"]\s*$/.test(front.slice(0, cut));
  if (/\byou(?: can)?\s*$/i.test(clause) && /\bto help you\s*$/i.test(clause)) return !REPORTED.test(front);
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
  let unsure = null, warning = WARNS.test(text) && !BYPASS.test(text), going = GOING.exec(text);
  for (const s of text.matchAll(/[^.!?\n]+(?:[.](?=\d)[^.!?\n]*)*[.!?\n]*/g)) {
    for (const v of s[0].matchAll(VERB)) {
      const after = s[0].slice(v.index + v[0].length);
      const at = s.index + v.index;
      if (!MONEY.test(after)) continue;
      // The account is named beside the order, or just before or after it.
      const same = s[0].slice(v.index);
      const near = text.slice(Math.max(0, s.index - 260), s.index + s[0].length + 160);
      const safe = SAFE.test(near), own = OWN_MONEY.test(after);
      const place = safe || GUARDED.test(near) || OTHER.test(near) || READY.test(near);
      const alarm = REASON.test(text) || FEAR.test(text) || SECRET.test(text) || COACHED.test(text) || BYPASS.test(text);
      // "A neighbour was asked to shift her savings to a holding account": told of someone else.
      if (TOLD_OF.test(s[0].slice(0, v.index)) && /^\s*(?:his|her|their)\b/i.test(after)) warning = true;
      if (!safe && !(own && (place || (alarm && /\b(?:account|number|iban|yourself)\b/i.test(same) && !EVERYDAY.test(same))))) continue;
      const end = at + v[0].length + (/^[^.!?]*?\b(?:account|wallet|vault)\b/i.exec(after) || MONEY.exec(after))[0].length;
      const hit = { start: at, end };
      if (isDemand(s[0], v.index, v[0].length)) {
        going = going || Object.assign([text.slice(at, end)], { index: at });
        if ((SAFE.test(same) || own) && (safe || (place && alarm))) return { level: 'demand', ...hit };
        if (GUARDED.test(near) || alarm) unsure = unsure || hit;
      } else if (NO.test(s[0].slice(0, v.index)) || REPORTED.test(s[0].slice(0, v.index)) || SUPPOSED.test(s[0].slice(0, v.index))) warning = true;
      else if (safe) unsure = unsure || hit;
    }
  }
  if (warning) return null;
  if (!unsure && [REASON.test(text) || FEAR.test(text) || POSING.test(text), READY.test(text) || GUARDED.test(text) || SAFE.test(text), Boolean(going), SECRET.test(text) || COACHED.test(text) || BYPASS.test(text)].filter(Boolean).length >= 3) {
    const m = going || READY.exec(text) || GUARDED.exec(text) || SAFE.exec(text);
    unsure = { start: m.index, end: m.index + m[0].length };
  }
  return unsure ? { level: 'unsure', ...unsure } : null;
}

module.exports = { safeAccount };
