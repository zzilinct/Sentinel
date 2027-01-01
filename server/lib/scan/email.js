'use strict';
/**
 * Email checklist. Works on what a mail client shows: sender, reply-to,
 * subject, body text, links and attachment names. Link targets go through the
 * full URL pipeline separately; this module covers the message itself.
 */
const L = require('./lists');
const { analyze, brandInfo, bareSites, hostWords, isUserContent, isWellKnown, popularSites, shownVersusReal, trackerTarget, unwrapLink } = require('./url');
const { classify: classifyQr } = require('./qr');
const { senderProof } = require('./sender');
const { safeAccount } = require('./safeaccount');
const { borrowedName } = require('./borrowed');

// These are visible names, never attachment contents. Keep both ends of a
// long label so shortening it cannot turn "statement.pdf.exe" into a PDF.
const ATTACHMENT_LIMIT = 256;
const NAME_LIMIT = 255;
function attachmentList(mail) {
  const names = Array.isArray(mail.attachments) ? mail.attachments : [];
  let attachmentNamesShortened = mail.attachmentNamesShortened === true;
  const attachments = names.slice(0, ATTACHMENT_LIMIT).map((value) => {
    const name = String(value || '').trim();
    if (name.length <= NAME_LIMIT) return name;
    attachmentNamesShortened = true;
    return name.slice(0, 127) + '…' + name.slice(-127);
  });
  return { attachments, attachmentsTruncated: mail.attachmentsTruncated === true || names.length > ATTACHMENT_LIMIT,
    attachmentNamesShortened };
}

const fail = (points, detail) => ({ status: 'fail', points, detail });
const warn = (points, detail) => ({ status: 'warn', points, detail });
const pass = (detail, points = 0) => ({ status: 'pass', points, detail });
const skip = (detail) => ({ status: 'skip', points: 0, detail });

// Said of what an honest message and a scam write in the same words (`both`): what it asks, never that it is a scam.
const DETAILS_ASKED = 'Asks you to confirm or update your details. Real companies and scammers both write this';
const CALL_ASKED = 'Asks you to call a number about a charge, a refund or your account. Real companies and scammers both write this';

const URGENT_SUBJECT = /(urgent|immediately|action required|final notice|suspended|locked|verify|unusual (sign-?in|activity)|payment (failed|declined)|overdue|expires? today|last chance|security alert|confirm your)/i;
const CREDENTIAL_ASK = /(verify your (account|identity)|confirm your (online )?(banking )?(password|account|details|information|(credit |debit |bank )?card( details| number)?)|enter your (credit |debit )?card (details|number)|update your (payment|billing)|log ?in to (restore|avoid|keep)|re-?enter your|validate your (account|mailbox)|mailbox (is )?(full|quota))/i;
// A request to pay in a way that cannot be undone, not the words alone: a Coinbase price alert says "bitcoin", an
// insurance letter says "beneficiary", a store sells gift cards.
// A handling fee only when it is asked for: airlines and shops name theirs in every fare and order.
// Not a receipt ("your purchase of an Apple Gift Card") or a gift someone sent ("redeem your gift card code").
const MONEY_ASK = /((pay|send|buy|deposit|transfer)\b.{0,40}\b(gift ?cards?|bitcoin|btc|usdt|ethereum|crypto(currency)?|western union|moneygram|wire transfer)|gift ?cards?\b.{0,40}\b(scratch|photos?|pictures?)|\b(send|share|text|email|read)\b[^.]{0,40}\b(gift ?card|card) (codes?|pins?|numbers?)|(processing|release|clearance|unlock) fee|(pay|send|cover|settle|transfer|remit|deposit|owe|require[sd]?)\b[^.!?]{0,60}\bhandling fee|handling fee\b[^.!?]{0,60}\b(to (release|receive|claim|deliver)|before|must be paid|is (due|required))|release (the|your) funds|inheritance (funds|claim|transfer)|next of kin|lottery (win|winner|prize)|you have won)/i;
const GENERIC_GREETING = /^(\s*)(dear (customer|user|client|member|account holder|valued customer|sir\/madam|friend)|hello (customer|user)|dear [a-z0-9._%+-]+@)/i;
const THREAT = /(legal action against you|arrest warrant|lawsuit against you|report you to|(account|mailbox|profile|card|subscription|access)\b.{0,60}\b(will be|to be|is being) (closed|terminated|suspended|deleted|disabled|locked)|permanently (disabled|deleted|locked))/i;
const QR = /(scan (the|this) qr|qr code (below|attached))/i;
// Told to pay WITH gift cards, crypto or a wire transfer (not a receipt for buying a gift card): "pay the $299 fee with
// Google Play gift cards", "send 0.1 BTC", "send us the codes".
const PAY_UNTRACEABLY = /\b(pay|send|transfer|deposit)\b[^.!?]{0,60}\b(with|in|using|via|by)\b[^.!?]{0,30}\b(gift ?cards?|google play|itunes|steam cards?|bitcoin|btc|ethereum|crypto(currency)?|usdt|wire transfer|western union|moneygram)\b|\bsend\b[^!?]{0,15}?\b\d+(\.\d+)?\s*(btc|eth|usdt|bitcoin)\b|\b(send|share|give)\b[^.!?]{0,30}\b(card )?(codes|pins)\b/i;
// A sender presenting as a company, an agency, support or a prize desk.
const AUTHORITY = /\b(irs|internal revenue|tax (refund|office|department)|social security|medicare|government|federal|police|sheriff|court|customs|support( team)?|security (team|department|center)|help ?desk|billing (team|department)|account (team|services)|lottery|giveaway|prize|claims? department)\b/i;
// A fee to release a parcel. USPS never emails or texts asking for one; other couriers do bill customs duties.
const PARCEL_FEE = /\b(re-?delivery|redeliver|delivery|shipping|postage|customs|parcel|package)\b[^.!?]{0,60}\b(fee|charge)\b|\b(fee|charge)\b[^.!?]{0,60}\b(parcel|package|redelivery|delivery)\b/i;
const COURIER = /\b(ups|fedex|dhl|royal mail|canada post|auspost|evri|hermes|courier|postal|post office|delivery)\b/i;
// A number to call about a charge, a refund, a virus or a cut-off: the callback scam ("your Norton renewal of $399 was
// charged, call +1-8xx to cancel"). Real companies send you to your account, not to a phone number, for these.
const PHONE = /(\+?1[\s.-]?)?\(?\b[2-9]\d{2}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;
const CALLBACK_REASON = /\b(refund|cancel|renew(al|ed)?|auto-?renew|charged|unauthori[sz]ed|dispute|infected|virus|trojan|spyware|hacked|disconnect(ed|ion)?|shut ?off|suspend(ed)?|locked)\b/i;
// "Reply with your Social Security number and bank account": nobody legitimate asks for these in a reply.
// Asked of you ("reply with your…", "send us your…"), never a promise ("we will never send you an email asking for
// your password") or a code sent to you ("we'll text you a PIN").
const SENSITIVE_REPLY = /\b(reply|respond)\b[^.!?]{0,15}\b(with|including)\b[^.!?]{0,70}?\b(social security|ssn|bank (details|account|information)|account number|routing number|copy of your (id|passport|driver'?s licen[cs]e)|passport|password|pin)\b|\b(send|email|text)\b (us|me|back)\b[^.!?]{0,30}\byour\b[^.!?]{0,20}\b(social security|ssn|bank (details|account|information)|account number|routing number|id|passport|driver'?s licen[cs]e|password|pin)\b/i;
const CODE_REPLY = /\b(?:reply (?:back )?with|respond with|(?:send|give|text|email|forward|read|tell) (?:us|me|back)|share (?:with us |with me )?your)\b[^.!?\n]{0,44}?\b(?:(?:one[ -]time|sign[ -]?in|login|verification|authentication|security|(?:six|6)[ -]digit|2fa|mfa|recovery|backup) (?:verification )?(?:code|password)s?|otp|(?:wallet |secret )?(?:seed|recovery) phrase)\b/i;
const REFUND_DETAILS = /\b(?:confirm|submit|enter|provide|verify|send)\b[^.!?\n]{0,32}?\b(?:card (?:details|number)|bank (?:details|account number)|security code|cvv)\b/i;
const KEEP_PASSWORD = /\b(?:keep|retain|reuse)(?: using)? (?:my|your|the) (?:current|existing|same) password\b/i;
// What only a stolen-login page wants, whoever it says it is. A mail server's own notices send you to your settings.
const MAIL_HELD = /\b(?:messages?|e-?mails?|mails?)\b[^!?]{0,80}\b(?:on hold|held|not (?:be )?delivered|undelivered|quarantined|pending|blocked)\b[^!?]{0,60}\bbecause\b[^.!?]{0,20}\b(?:account|mailbox|e-?mail address|domain)\b[^.!?]{0,30}\b(?:validated|verified|confirmed|updated|synchroni[sz]ed)\b/i;
const MAIL_CLOSE = /\brequest to (?:deactivate|remove|delete|close|terminate|cancel|shut down) (?:your|this) (?:e-?mail|mail|mailbox|webmail)(?: account| address)?\b/i;
const LOGIN_FORM = /\b(?:form|page|link|message|e-?mail|reply)\b[^.!?]{0,30}\bwith your (?:current |full |e-?mail |mail )*(?:login (?:details|credentials)|user ?name(?:,| and) (?:\w+ )?password|credentials|e-?mail (?:address )?and (?:\w+ )?password)\b/i;
const VOICE_LOGIN = /\b(?:sign|log) ?(?:in|on)\b[^.!?]{0,30}\b(?:e-?mail|office|work|company|microsoft|outlook)\b[^.!?]{0,24}\b(?:account|password|address|login|credentials)\b|\b(?:office|work|e-?mail|company) (?:e-?mail )?(?:and )?(?:password|login|credentials)\b|\bwith your (?:office|work|e-?mail|company|microsoft) (?:account|password|login|credentials)\b|\bsign[ -]?in (?:is )?required\b|\b(?:authenticate|verify|validate|confirm) (?:your (?:mailbox|e-?mail|identity|account) )?to (?:read|listen|hear|play|access)\b|\b(?:verify|validate) your (?:mailbox|e-?mail|identity)\b/i;
// Read the clause before a request too. "Never reply with your password"
// used to match from "reply", cutting the most important word off.
const ADVICE = /\b(?:(?:never|do not|don['’]?t|will not|won['’]?t|should not|shouldn['’]?t|no need to)\s+(?:(?:ever|ask|asks|asking|you|anyone|please|to|have|need|be|required|for|or|and)\s+){0,9}|(?:beware of|watch out for) (?:requests? to )?)$/i;
// "We will never ask you to confirm your password": only this clause is not a request. Not ADVICE, whose "do not" also
// begins "if you do not verify your account".
const DENIAL = /\b(?:never|not|won['’]?t|don['’]?t|doesn['’]?t|wouldn['’]?t)\s+(?:ever\s+)?ask\s+(?:you|anyone|customers)\s+(?:to|for)\s+$/i;
function requestSpan(re, fields, unless = ADVICE) {
  for (const [field, text] of fields) {
    for (const m of text.matchAll(new RegExp(re.source, 'gi'))) {
      if (unless.test(text.slice(Math.max(0, m.index - 96), m.index))) continue;
      return span(field, text, m.index, m.index + m[0].length);
    }
  }
  return [];
}
// The boss who is "in a meeting" and needs gift cards bought, or a confidential wire sent today (business email compromise).
const FAVOR = /\b(gift ?cards?)\b[\s\S]{0,160}\b(client|asap|meeting|can'?t talk|quick(ly)?|favou?r|today|how many)\b|\b(wire|bank) transfer\b[\s\S]{0,160}\b(confidential|don'?t discuss|new vendor|today|urgent(ly)?|bank details)\b/i;
// Money for a stranger's journey, or a fortune waiting to be claimed.
const STRANGER_MONEY = /\b(help|lend|send|need)\b[^.!?]{0,40}\b(small amount|money|funds)\b[^.!?]{0,40}\b(flight|ticket|visa|hospital|customs|travel)\b|\b(estate|inheritance)\b[\s\S]{0,200}\b(unclaimed|sum of|million)\b|\bunclaimed\b[\s\S]{0,200}\b(estate|inheritance|next of kin)\b/i;
// Unpaid tolls and traffic fines demanded by email: toll agencies and courts write from their own or .gov addresses.
const TOLL_FINE = /\b(unpaid|outstanding|overdue)\b[^.!?]{0,30}\btolls?\b|\btoll (balance|notice|violation|invoice)\b|\btraffic (violation|citation|ticket|fine)\b|\b(dmv|motor vehicles?)\b[^.!?]{0,60}\b(fine|citation|fee|suspend)/i;
const OFFICIAL_NAME =/\b(bank|support|security|billing|invoice|account|hr|human resources|recruit(ment|er|ing)?|careers?|payroll|windows|defender|microsoft|apple|amazon|irs|revenue|power|utility|electric|water|gas company|dept|department|office|police|court|customs)\b/i;
// Its password, given in the same message: "Password: Ab12", "the password is 7714". Not "the one we agreed on".
const ARCHIVE_PASSWORD =/(password|pwd|pass)\s*[:=]\s*\S{3,}|\b(password|passcode|pwd|code)( to open it| for (it|the (file|zip|archive|document)))? is:?\s+["']?(?=\S*\d)[\w!@#$%&*-]{3,}/i;
// Told how to switch a document's hidden commands on: no sender of an honest document has to.
const ENABLE_MACROS = /\b(?:enable|allow|activate|turn on|press|click|choose)\b[^.!?]{0,30}\b(?:macros|content|editing)\b|\b(?:yellow|security) (?:bar|banner)\b/i;
// The same for a document whose name does not say it can hold commands (an old .doc can): only the plain instruction.
const ENABLE_CONTENT = /\benable\b[^.!?]{0,30}\b(?:macros|content)\b|\b(?:yellow|security) (?:bar|banner)\b/i;
const OFFICE_DOC = /\.(?:docx?|xlsx?|pptx?|rtf)$/i;
// What no real company or agency writes, in words that hold together, so it counts in an inbox row without an address
// (E35). Hours alone, a lock alone, "address and pay" alone are everyday mail (honestRows in scripts/evaluate-emails.json):
// scams that say no more than those stay unmarked on purpose. Do not widen it for a scam without new honest rows.
const SECRET_ASK = /\b(?:verify|confirm|validate) your (?:login credentials|email password)\b|\b(?:verify|confirm|validate|re-?enter) your (?:online )?banking (?:details|password)\b/i;
const ACCOUNT_LOSS = /\b(?:suspen(?:ded|sion)|deactivated|closed|terminated|locked|disabled)\b/i;
const TAX_OFFICE = /^\W*(?:irs|internal revenue|hmrc|hm revenue)\b/i;
const TAX_FORM = /\btax refund of [$£€]\s?\d[^!?]{0,40}\b(?:submit|complete|fill (?:in|out)) (?:the|this|your) (?:form|bank details|details) to (?:claim|receive)\b/i;
const CARRIER = /^\W*(?:usps|ups|fedex|dhl|royal mail|post office|evri|dpd|canada post|australia post)\b/i;
const ADDRESS_FEE = /\b(?:update|confirm|correct) your (?:delivery |shipping )?address and pay\b/i;
const CUT_OFF_SOON = /\b(?:electric\w*|power|gas|water)\b[^!?]{0,60}\b(?:disconnected|cut off|shut off)\b[^.!?]{0,20}\bin (?:\d+ minutes|[1-9] hours?|an hour)\b/i;
const UNPAID = /\bunpaid\b|\bnon-?payment\b|\bpay (?:now|immediately)\b/i;
// A warning about scams quotes them.
const ABOUT_SCAMS = /\b(?:scams?|scammers?|phishing|fraudsters?)\b/i;
// A real voicemail waits for weeks. One gone within hours is there to make you hurry to its link.
const VOICE_HURRY = /\b(?:deleted|expires?|removed|erased|lost)\b[^.!?]{0,40}\b(?:\d+ ?(?:hours?|hrs?|h)|today|tonight)\b|\bor (?:they|it) will be (?:lost|deleted|removed)\b/i;
const LEGAL = /\b(?:court action|legal action|final notice before|we will (?:file|sue|start proceedings|take you to court)|file with the court)\b/i;
const INVOICE = /invoice|receipt|payment advice|remittance|purchase order/i;
const MONEY_PAPER = /\b(?:payments?|salary|payroll|payslips?|refund|quotation|contract|bank (?:details|transfer)|statement)\b/i;
// Fax services and office scanners attach a picture or a PDF, never a web page.
const SCANNER = /\bmultifunction (?:device|printer)\b|\bscan ?to ?e?-?mail\b|\bcopier\b|\bworkcent(?:re|er)\b/i;
const FAX = /\be-?fax\b|\bfax (?:message|received|document)\b|\bnew fax\b|\bscan(?:ned)? (?:document|copy|file|from)\b/i;
const VOICEMAIL = /\bvoice ?-?mails?\b|\bvoice (?:messages?|notes?)\b|\b(?:audio|recorded) message\b|\btranscript\b|\bmissed call\b/i;

// A file, a document, an album, a place or a meeting shared by its link, as friends and small firms do from any mailbox: no page to hold
// against a stranger. Google's forms (docs.google.com/forms) are pages, and stay.
const SHARED_FILE = /^(?:docs\.google\.com\/(?!forms\/)|(?:drive|lookerstudio)\.google\.com\/|(?:photos|maps)\.app\.goo\.gl\/|onedrive\.live\.com\/|1drv\.ms\/|app\.box\.com\/|dl\.dropboxusercontent\.com\/|(?:acrobat|indd)\.adobe\.com\/|teams\.live\.com\/|[^/]*\.sharepoint\.com\/)/;
/**
 * The only links of a mail from somebody unknown, when every one of them goes to a page on a site where anyone can make one,
 * or is a short link: { short, host }, else null. Links to well-known sites are left aside, but more than three links in all
 * is a newsletter. One link to any other site, the sender's own included, and nothing is said.
 */
function onlyBuiltPages(links, senderUrl) {
  const popular = popularSites();
  if (!senderUrl || (!L.FREE_MAIL_PROVIDERS.has(senderUrl.host) && isWellKnown(senderUrl, popular))) return null;
  const pages = [...new Map(links.map((l) => analyze(unwrapLink(l.href))).filter(Boolean).map((p) => [p.url, p])).values()];
  if (pages.length > 3) return null;
  let found = null;
  for (const p of pages) {
    if (p.registrable === senderUrl.registrable) return null;
    const short = L.URL_SHORTENERS.has(p.registrable);
    if (!short && !isUserContent(p.host)) {
      if (isWellKnown(p, popular)) continue;
      return null;
    }
    if (SHARED_FILE.test(p.host + p.path) || [...L.CLICK_TRACKERS, ...L.ARCHIVES].some((d) => p.host === d || p.host.endsWith('.' + d))) return null;
    found = found || { short, host: p.host };
  }
  return found;
}

/**
 * Where a finding sits in the message, so the app can mark it in the email itself: [{ field, start, end }], with
 * offsets into the field as it was sent (from, replyTo, subject, body, and attachments joined with ", "). Only
 * offsets: no text of the message goes back in them.
 */
function span(field, text, start, end) {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return end > start ? [{ field, start, end }] : [];
}
/** The first match of `re` in the first of `fields` ([name, text] pairs) that has one. */
function locate(re, fields) {
  for (const [field, text] of fields) {
    const m = re.exec(text);
    if (m) return span(field, text, m.index, m.index + m[0].length);
  }
  return [];
}
/** A host named in the message: the whole address it is part of in the body, else where the sender's address has it. */
function markHost(mail, host) {
  const needle = String(host || '').toLowerCase();
  if (!needle) return [];
  for (const field of ['body', 'from']) {
    const text = String(mail[field] || '');
    const i = text.toLowerCase().indexOf(needle);
    if (i < 0) continue;
    if (field === 'from') return span(field, text, i, i + needle.length);
    let start = i; let end = i + needle.length;
    while (start > 0 && !/[\s<>"'(\[]/.test(text[start - 1])) start--;
    while (end < text.length && !/[\s<>"')\]]/.test(text[end])) end++;
    return span(field, text, start, end);
  }
  return [];
}

function parseAddress(raw) {
  const s = String(raw || '').trim();
  // Only a name, no address (what an inbox list shows: "PayPal Support Team"). It used to be taken for an address,
  // leaving the name empty, so a preview's sender never counted as claiming a brand.
  if (!s.includes('@') && !s.includes('<')) return { name: s.replace(/^["'\s]+|["'\s]+$/g, ''), address: '', domain: '' };
  const m = /^(.*?)<\s*([^>]+)\s*>$/.exec(s);
  const name = (m ? m[1] : '').replace(/^["'\s]+|["'\s]+$/g, '');
  const address = (m ? m[2] : s).toLowerCase();
  const domain = address.includes('@') ? address.split('@').pop() : '';
  return { name, address, domain };
}

const ONE_ADDRESS = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+$/;
/**
 * Who sent it: { name, address, domain }. A displayed name (fromName) is the sender's own choice, so an address written
 * in it is a name like any other and never the address, and neither is an inbox row's `from` without its <address>.
 */
function senderOf(mail, preview) {
  if (mail.from && mail.from !== mail.fromName) {
    const s = String(mail.from);
    return preview && !/<[^>]*@[^>]*>\s*$/.test(s) ? { name: s.trim(), address: '', domain: '' } : parseAddress(s);
  }
  const given = String(mail.fromAddress || '').trim();
  if (!mail.fromName && !preview) return parseAddress(given);
  const address = ONE_ADDRESS.test(given) ? given.toLowerCase() : '';
  return { name: String(mail.fromName || '').replace(/^["'\s]+|["'\s]+$/g, ''), address, domain: address.split('@')[1] || '' };
}

/**
 * A brand named in a sender name or subject: as a word, or at the start of one ("PayPalSupport"), never inside
 * another word ("purchase" is not Chase, "pineapple" is not Apple). In a subject the name must also be written as a
 * name, capitalised: "Weekly market outlook" is about markets, "Your Outlook storage is full" is about Outlook.
 */
function brandIn(text, { asName = false } = {}) {
  const raw = String(text || '');
  const single = raw.split(/[^A-Za-z0-9]+/).filter(Boolean);
  // Names written as several words ("Bank of America", "Wells Fargo") are compared joined up, as the brand is listed.
  // Joined runs must equal the brand exactly: "App Leader" joined is "appleader", which starts with "apple".
  const joined = [];
  for (let i = 0; i < single.length; i++) for (let n = 2; n <= 3 && i + n <= single.length; n++) joined.push(single.slice(i, i + n));
  return L.PROTECTED_BRANDS.find((b) => joined.some((run) => run.join('').toLowerCase() === b.token && (!asName || /^[A-Z0-9]/.test(run[0]))) || single.some((w) => {
    const lower = w.toLowerCase();
    const hit = lower === b.token || (b.token.length >= 5 && lower.startsWith(b.token));
    return hit && (!asName || /^[A-Z0-9]/.test(w));
  })) || null;
}

// Meta as a sender's name, with what it writes about: "Meta Support", "Meta for Business". Not in the brand list, where the
// word would count inside any web address; "Meta Analysis Weekly" is not the company.
const META = { token: 'meta', domains: ['meta.com', 'facebook.com', 'facebookmail.com', 'metamail.com', 'fb.com', 'instagram.com', 'whatsapp.com', 'oculus.com', 'metacareers.com'] };
// A subject about the reader's own dealings with a company, not news or an offer.
const ACCOUNT_SUBJECT = /\b(accounts?|invoices?|payments?|paid|charged?|orders?|ordered|refund\w*|receipt|transactions?|verif\w*|confirm\w*|suspen\w*|locked|limited access|unusual|unauthori[sz]ed|sign-?(?:in|on)|log-?(?:in|on)|password|passcode|action required|security alert|invit\w*|shared|helpdesk|support)\b/i;
const META_NAME = /^Meta(?:\s+(?:for Business|Business|Support|Help|Ads?|Platforms|Verified|Security|Policy|Policies|Appeals?|Pages?|Accounts?|Community|Copyright|Compliance|Team|Pay|Quest|Store|Careers)\b.*)?$/;
// Words that say what a message is about, never who sends it. A sender called only that ("Voice Mail", "Mail
// Administrator") at an address made of three or more of them ("mail-quota-center.com") names nobody at all: a real
// phone system, an IT department or a supplier writes from its own name.
const NOBODY = new Set(('mail email webmail mailbox inbox message messages messaging msg voice voicemail vm fax efax phone call calls missed audio recording scan scanner scanned '
  + 'note notes notify notifier notification notifications notice notices alert alerts update updates reminder info information report reports '
  + 'admin admins administrator administration postmaster support help helpdesk desk service services center centre centres team teams dept department system systems server portal hub '
  + 'account accounts accounting billing bill bills invoice invoices invoicing payment payments pay payroll receipt receipts remittance finance statement statements order orders '
  + 'doc docs document documents file files share shared sharing esign signature delivery deliver online web cloud digital log daily activate activation listen sync secure secured security safe safety trust verify verification validate validation confirm '
  + 'auth authentication access login logon signin sign in password passwords quota storage limit upgrade renew renewal expiry policy violation appeal appeals review compliance copyright '
  + 'ict gateway vmail hosting host domain domains cpanel smtp imap exchange owa status migration relay mx quarantine inbound outbound recovery reset compensation salary bonus benefits '
  + 'noreply no reply user users customer customers client clients member staff employee hr it tech m365 o365 mfa sso the your my new and for of to').split(' '));
const allOf = (words) => words.length > 0 && words.every((w) => NOBODY.has(w) || /^\d+$/.test(w));

// What each check looks at. A message that came without it (an inbox row has no address, links or attachments; a blank
// email has no text) gave the check nothing to look at: it is skipped, never passed. A finding always stands.
const READS = {
  E01: 'address', E04: 'address', E18: 'address', E05: 'subject', E08: 'body', E12: 'body', E10: 'links', E11: 'links', E29: 'links',
  E38: ['address', 'links'], E13: 'attachments', E14: 'attachments', E15: 'attachments', E16: ['attachments', 'body'], E17: ['attachments', 'text'], E27: 'attachments',
  E06: 'text', E07: 'text', E09: 'text', E19: 'text', E20: 'text', E21: 'text', E22: 'text', E23: 'text', E24: 'text', E25: 'text', E28: 'text', E32: 'text', E33: 'text', E34: 'text', E35: 'text', E36: 'text', E37: 'text'
};
const NOTHING = { address: 'No sender address', subject: 'No subject', body: 'No text', text: 'No text', links: 'No links', attachments: 'No attachments' };

/**
 * @param {object} mail
 * @param {{preview?: boolean}} [how] preview: what an inbox list shows (sender name, subject, a line of text), with
 *   no sender address and no links. Checks that need those are skipped, not guessed (see READS).
 * @returns {{checks: object[], links: string[], sender: object}}
 */
function analyzeEmail(mail, how = {}) {
  const from = senderOf(mail, how.preview);
  const replyTo = mail.replyTo ? parseAddress(mail.replyTo) : null;
  const subject = String(mail.subject || '').slice(0, 500);
  const body = String(mail.body || '').slice(0, 20000);
  // What a list shows of the mail is read the same way once it is open: opening adds to what is known, so a mark given in
  // the list goes only when something further down explains it.
  const first = how.preview ? `${subject} ${body}` : `${subject} ${body.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300)}`;
  const links = (Array.isArray(mail.links) ? mail.links : []).slice(0, 60).filter(l => l && typeof l === 'object');
  // The API and mailbox previews may provide plain text without parsed anchors.
  for (const m of body.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    let href = m[0].replace(/[.,;!?]+$/, '');
    for (const [open, close] of [['(', ')'], ['[', ']']]) {
      while (href.endsWith(close) && href.split(close).length > href.split(open).length) href = href.slice(0, -1);
    }
    // A plain-text or printed email writes a link as its words, then its address: "www.paypal.com <https://...>".
    // Not the end of the link before it: in a row of links ("<https://a.example/> <https://b.example/>") each stands alone.
    const before = /(\S+)\s*[<[(]$/.exec(body.slice(Math.max(0, m.index - 200), m.index));
    const shown = before && !/:\/\/.*[>\])]$/.test(before[1]) ? before : null;
    const start = shown ? m.index - shown[0].length : m.index;
    links.push({ href, text: shown ? shown[1] : '', at: span('body', body, start, m.index + href.length) });
  }
  // QR codes read from a screenshot of the email, on the person's device: what each holds. A link in one is checked
  // like any other link in the message; that is how a "scan to view your document" email hides its page.
  const codes = (Array.isArray(mail.qr) ? mail.qr : []).slice(0, 5).map((t) => classifyQr(String(t)));
  for (const c of codes) if (c.url) links.push({ href: c.url, text: 'QR code' });
  // A mailing service's click counter is judged by the address it leads to: its own holds that address as text, which
  // would read as a stranger's page dressed up as the company that sent the mail.
  const targets = [...new Set(links.map(l => analyze(trackerTarget(l.href) || String(l.href || ''))?.url).filter(Boolean))];
  // An inbox row has no links to read, but its line of text often names the site: that site is judged as a link to it
  // would be, on this device's own list and rules. So is the site of an address shown as the sender's name while the
  // real one is not known: it can only add a warning.
  const named = [];
  const shownAs = from.domain ? [] : [...from.name.matchAll(/@((?:[\p{L}\p{N}-]+\.)+[a-z]{2,24})/giu)].map((m) => `https://${m[1]}`);
  for (const site of [...(from.domain || how.preview ? bareSites(first) : []), ...shownAs]) {
    const url = analyze(site)?.url;
    if (url && !targets.includes(url)) { targets.push(url); named.push(url); }
  }
  const { attachments, attachmentsTruncated, attachmentNamesShortened } = attachmentList(mail);
  const checks = [];
  // `where` says where a finding is in the message (see span), asked only of a check that failed or warned.
  const has = { address: from.domain, subject: subject.trim(), body: body.trim(), text: (subject + body).trim(), links: links.length, attachments: attachments.length };
  const add = (id, threat, title, result, where) => {
    const gone = result.status === 'pass' && [READS[id] || []].flat().find((part) => !has[part]);
    if (gone) result = skip(NOTHING[gone]);
    const marks = where && (result.status === 'fail' || result.status === 'warn') ? where() : [];
    checks.push({ id, threat, group: 'Email', title, ...result, ...(marks.length ? { marks } : {}) });
  };
  const fromRaw = String(mail.from || '');
  const SUBJECT = ['subject', subject];
  const BODY = ['body', body];
  // The name is found from the front, a domain from the back (after the @).
  const inFrom = (part, name = false) => { const i = part ? fromRaw.toLowerCase()[name ? 'indexOf' : 'lastIndexOf'](part.toLowerCase()) : -1; return i < 0 ? [] : span('from', fromRaw, i, i + part.length); };
  const linkAt = (l) => {
    if (l.at) return l.at;
    const shown = markHost({ body }, String(l.text || ''));
    return shown.length ? shown : markHost({ body }, (analyze(String(l.href || '')) || {}).host);
  };
  const positions = new Map();
  let offset = 0;
  for (const name of attachments) {
    if (!positions.has(name)) positions.set(name, { field: 'attachments', start: offset, end: offset + name.length });
    offset += name.length + 2;
  }
  const attachmentAt = (name) => positions.get(name) || [];

  const senderUrl = from.domain ? analyze(`https://${from.domain}`) : null;
  const senderBrand = senderUrl ? brandInfo(senderUrl) : { official: null };
  // A company's own address naming another company in the subject ("Receipt for your payment to Spotify" from
  // paypal.com) is not claiming to be it: only the sender's name counts then.
  // Nor is a well-known site writing under its own name: "T-Mobile Offer: 4 lines for $40" from Tom's Hardware at
  // tomshardware.com is an advert, "A Google update" from Moz Top 10 at moz.com is news. Three are needed: an address on the
  // list of well-known sites, the one thing a scammer cannot give himself; a name that holds the site's, which a hacked
  // mailbox there would not use; and a subject that is not about an account or a payment, for a stranger can have a
  // well-known service send an invitation with a title of his own.
  const site = senderUrl ? senderUrl.sld.replace(/-/g, '') : '';
  const nameHolds = site.length >= 5 ? from.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(site) : site.length >= 3 && from.name.toLowerCase().split(/[^a-z0-9]+/).includes(site);
  const ownSite = nameHolds && !L.FREE_MAIL_PROVIDERS.has(from.domain) && isWellKnown(senderUrl, popularSites()) && !ACCOUNT_SUBJECT.test(subject)
    && (senderProof(mail.headers, from.domain) || {}).status !== 'not';
  // What the address check says of a company's name in the sender's address (U22).
  const borrowed = senderBrand.inDomain ? borrowedName({ brand: senderBrand, p: senderUrl }) : null;
  // "Applebee's" from applebees.com: the name is the address, in one piece, and that is a longer name of its own. Not "Apple
  // Home" from applehome.com, where a person reads the company first.
  const longerName = borrowed && borrowed.status === 'warn' && from.name.toLowerCase().replace(/[^a-z0-9]/g, '') === site
    && !from.name.toLowerCase().split(/[^a-z0-9]+/).includes(senderBrand.inDomain.token);
  // A long-standing organisation's own name ("Norton Healthcare" from nortonhealthcare.com, see LONGER_NAMES) is taken out
  // before looking for a company's; any other company named beside it still counts.
  const ownLonger = senderUrl && L.LONGER_NAMES.has(senderUrl.registrable) ? new RegExp(site.split('').join('[^a-z0-9]*'), 'gi') : null;
  const unnamed = (s) => (ownLonger ? s.replace(ownLonger, ' ') : s);
  const claimed = (longerName ? null : brandIn(unnamed(from.name))) || (META_NAME.test(from.name) ? META : null) || (senderBrand.official || ownSite ? null : brandIn(unnamed(subject), { asName: true }));

  // Pasted with its headers: whether the mail service that received it found it really came from the From domain.
  const proof = senderProof(mail.headers, from.domain);
  add('E31', 'scam', 'Really sent by the domain it says it is from', (() => {
    if (!proof) return skip(mail.headers ? 'The pasted headers hold no sender checks' : 'No headers pasted');
    if (proof.status === 'really') return pass(proof.text);
    if (proof.status === 'unknown') return skip(proof.text);
    // Checks the domain set up that failed: someone else wrote its name on the message. Passed only for another
    // domain, with no DMARC answer, is how a mailing service sends for a company that never set DMARC up: noted, and
    // more firmly for a brand's own domain, but not called a forgery.
    if (proof.checksFailed) return fail(44, proof.text);
    return warn(senderBrand.official ? 24 : 12, proof.text);
  })(), () => inFrom(from.domain));

  add('E01', 'scam', 'Sender name matches the sending domain', (() => {
    if (!claimed) return pass('Sender does not claim a brand');
    if (!from.domain) return skip('No sender address');
    const official = claimed.domains.some((d) => from.domain === d || from.domain.endsWith('.' + d));
    return official ? pass(`Really from ${from.domain}`) : fail(38, `Claims to be ${claimed.token} but was sent from ${from.domain}`);
  })(), () => inFrom(from.name, true));

  add('E02', 'scam', 'Sending domain is not a brand look-alike', (() => {
    if (!senderUrl) return skip('No sender domain');
    if (senderBrand.official) return pass('Official brand domain');
    if (senderBrand.lookalike) return fail(44, `${from.domain} imitates ${senderBrand.lookalike.domains[0]}`);
    // Read as the address check reads it (U22): "applebees.com" and "legalzoom.com" are longer names of their own that only
    // hold a company's, a note there and so a note here. One of the two kinds stays a note only while nothing else in the
    // message speaks against it (below).
    if (senderBrand.inDomain) {
      if (borrowed.status === 'warn') return borrowed;
      return { ...fail(34, `${from.domain} borrows the ${senderBrand.inDomain.token} name`), ...(borrowed.alone ? { alone: borrowed.alone } : {}) };
    }
    if (senderBrand.inSubdomain) return fail(34, `${from.domain} plants ${senderBrand.inSubdomain.token} in a subdomain`);
    return pass('No look-alike');
  })(), () => inFrom(from.domain));

  add('E03', 'scam', 'Replies go back to the sender', (() => {
    if (!replyTo || !replyTo.domain) return skip('No separate reply-to');
    // The same company's own addresses (news@email.nytimes.com replying to help@nytimes.com) are one sender.
    const site = (d) => (analyze(`https://${d}`) || {}).registrable || d;
    return site(replyTo.domain) !== site(from.domain) ? fail(22, `Replies are redirected to ${replyTo.address}`) : pass('Same organisation');
  })(), () => span('replyTo', String(mail.replyTo), 0, String(mail.replyTo).length));

  add('E04', 'scam', 'A company is not writing from a free mailbox', (() => {
    if (!L.FREE_MAIL_PROVIDERS.has(from.domain)) return pass('Not a free mailbox');
    return claimed || OFFICIAL_NAME.test(from.name) || AUTHORITY.test(from.name)
      ? fail(26, `"${from.name}" writing from a free ${from.domain} address`) : pass('Personal mailbox');
  })(), () => inFrom(from.domain));

  // Sent from the brand's own domain (as the mail provider delivered it): "verify", "security alert", "confirm
  // your account" are how Google, Canva or a bank write to their own users. Those words say nothing more there.
  // Not a free mailbox: gmail.com and outlook.com belong to Google and Microsoft, but anyone can write from them.
  // Not when the pasted headers show the message did not come from there.
  const fromOfficial = Boolean(from.domain && !L.FREE_MAIL_PROVIDERS.has(from.domain) && !(proof && proof.status === 'not') && (senderBrand.official || (claimed && claimed.domains.some((d) => from.domain === d || from.domain.endsWith('.' + d)))));
  const siteOf = (domain) => (analyze(`https://${domain}`) || {}).registrable || domain;
  const nameWords = from.name.toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean);
  const wording = (check) => (fromOfficial && check.status !== 'pass' ? pass(`Sent from ${from.domain}: ${check.detail}`) : check);
  add('E05', 'scam', 'Subject is not built to rush you', wording(URGENT_SUBJECT.test(subject) ? warn(10, `"${subject.slice(0, 80)}"`) : pass('Calm subject')), () => locate(URGENT_SUBJECT, [SUBJECT]));
  const details = requestSpan(CREDENTIAL_ASK, [SUBJECT, BODY], DENIAL);
  add('E06', 'scam', 'Does not ask you to confirm login or payment details', wording(details.length
    // A row without its sender's address has nothing to hold the request against: noted, never decisive on its own.
    ? (how.preview && !from.domain ? warn(12, DETAILS_ASKED)
      // Real refunds go back to the card you paid with: none needs your card details first.
      : /\b(refund|overcharg\w*|reimburse\w*)\b/i.test(subject + ' ' + body) ? fail(34, 'Offers a refund but first wants your card or account details: real refunds go back to how you paid')
      : { ...fail(24, DETAILS_ASKED), both: true })
    : pass('No credential request')), () => details);
  // Gift cards, crypto, wire transfers, "release fees": the one request a real company never makes by email. Weighted to
  // mark on its own, even in an inbox preview.
  const money = requestSpan(MONEY_ASK, [BODY, SUBJECT]);
  add('E07', 'scam', 'Does not ask for untraceable payment', money.length ? fail(44, 'Asks for payment in gift cards, crypto, a wire transfer or a release fee') : pass('No payment demand'), () => money);
  add('E08', 'scam', 'Addresses you personally', wording(GENERIC_GREETING.test(body) ? warn(6, 'Generic greeting') : pass('No generic greeting')), () => locate(GENERIC_GREETING, [BODY]));
  add('E09', 'scam', 'No threats of closure or legal action', wording(THREAT.test(subject + ' ' + body) ? warn(12, 'Threatens your account or legal consequences if you do not act') : pass('No threats')), () => locate(THREAT, [SUBJECT, BODY]));

  // The same comparison as a hovered link's (url.js shownVersusReal): wrappers unwrapped, one owner's sites and the
  // mail services' own click counters left alone.
  // Nor a well-known site's own digest, which names where a story comes from beside the link to its own page of it
  // ("(twitter.com)" over news.ycombinator.com, from ycombinator.com). Not for a protected brand's address, nor over a page a
  // user of that site could have made.
  const ownPage = (l, m) => {
    const real = analyze(String(l.href || ''));
    return Boolean(senderUrl && real && real.registrable === senderUrl.registrable && !isUserContent(real.host) && isWellKnown(real, popularSites())
      && !brandInfo(analyze(`https://${m.shown}`)).owner);
  };
  const mismatched = links.map((l) => ({ l, m: shownVersusReal(l.text, String(l.href || '')) })).filter((x) => x.m && !ownPage(x.l, x.m));
  add('E10', 'scam', 'Links go where they say they go', mismatched.length
    ? fail(30, `Link text shows ${mismatched[0].m.shown} but opens ${mismatched[0].m.real}`)
    : pass(`${links.length} link(s) checked`), () => mismatched.flatMap((x) => linkAt(x.l)));

  const shortLinks = links.filter((l) => { const a = analyze(String(l.href || '')); return a && L.URL_SHORTENERS.has(a.registrable); });
  add('E11', 'scam', 'Links are not disguised with shorteners', shortLinks.length ? warn(12, `${shortLinks.length} shortened link(s)`) : pass('None'), () => shortLinks.flatMap(linkAt));
  add('E12', 'scam', 'No QR code phishing lure', QR.test(body) ? warn(14, 'Asks you to scan a QR code: a way to move you off a protected computer') : pass('None'), () => locate(QR, [BODY]));
  if (codes.length) {
    // A code that signs someone into your account, connects your wallet or takes a crypto payment is the scam itself.
    const signIn = codes.find((c) => c.kind === 'signin');
    const wallet = codes.find((c) => c.kind === 'wallet');
    const payment = codes.find((c) => c.kind === 'payment');
    const hosts = [...new Set(codes.filter((c) => c.host).map((c) => c.host))];
    add('E30', 'scam', 'Its QR code does not sign anyone in, connect a wallet or take a payment', signIn
      ? fail(50, `Its QR code is a ${signIn.app} sign-in code: scanning it signs the sender into your ${signIn.app} account`)
      : wallet ? fail(44, 'Its QR code connects a crypto wallet to a website')
        : payment ? fail(44, 'Its QR code asks for a cryptocurrency payment')
          : pass(hosts.length ? `Its QR code leads to ${hosts.join(', ')}, checked with the links` : `${codes.length} QR code(s), none a link`));
  }

  const risky = attachments.filter((n) => { const x = n.toLowerCase().split('.'); return x.length > 1 && (L.EXECUTABLE_EXT.has(x.pop()) ); });
  add('E13', 'virus', 'No program attachments', risky.length ? fail(45, `Attached program: ${risky[0]}`) : pass(`No program extension among ${attachments.length} checked attachment name${attachments.length === 1 ? '' : 's'}`), () => risky.flatMap(attachmentAt));

  const doubled = attachments.filter((n) => { const x = n.toLowerCase().split('.'); return x.length > 2 && L.DOC_EXT.has(x[x.length - 2]) && (L.EXECUTABLE_EXT.has(x[x.length - 1]) || L.ARCHIVE_EXT.has(x[x.length - 1]) || /^s?html?$/.test(x[x.length - 1])); });
  add('E14', 'virus', 'No disguised attachment names', doubled.length ? fail(50, `"${doubled[0]}" hides its real type`) : pass('No disguised extension found in the names checked'), () => doubled.flatMap(attachmentAt));

  // A binary workbook (.xlsb) holds commands as an .xlsm does, without its name saying so.
  const macro = attachments.filter((n) => L.MACRO_DOC_EXT.has(n.toLowerCase().split('.').pop()) || /\.xlsb$/i.test(n));
  const office = attachments.filter((n) => OFFICE_DOC.test(n));
  const paid = Boolean(MONEY_PAPER.test(`${subject} ${body}`) && from.domain);
  const html = attachments.filter((n) => /\.(html?|shtml|svg)$/i.test(n));
  add('E15', 'malware', 'No macro-enabled documents', macro.length ? (ENABLE_MACROS.test(body) ? fail(46, `Macro-enabled document ${macro[0]}, and the message says how to switch its hidden commands on`) : paid ? fail(38, `Speaks of money or papers, and ${macro[0]} can run commands`) : fail(34, `Macro-enabled document: ${macro[0]}`))
    : office.length && ENABLE_CONTENT.test(body) ? fail(38, `The message says how to switch hidden commands on in ${office[0]}`) : pass('None'), () => (macro.length ? macro : office).flatMap(attachmentAt));
  // A web page sent as a file opens a sign-in form from your own computer, where no address bar can give it away.
  add('E27', 'scam', 'No web page sent as an attachment', html.length ? fail(34, `HTML/SVG attachment ${html[0]}: often a hidden login page`) : pass('None'), () => html.flatMap(attachmentAt));

  const archived = attachments.some((n) => L.ARCHIVE_EXT.has(n.toLowerCase().split('.').pop()));
  add('E16', 'malware', 'No password-protected archive trick', archived && ARCHIVE_PASSWORD.test(body)
    ? fail(40, 'Sends an archive together with its password: used to hide malware from scanners') : pass('None'), () => locate(ARCHIVE_PASSWORD, [BODY]));

  add('E17', 'scam', 'Invoice lure does not pair with a risky attachment',
    INVOICE.test(subject + ' ' + body) && (risky.length || macro.length || html.length || archived)
      ? fail(38, 'Invoice-themed message with a risky attachment')
      : LEGAL.test(`${subject} ${body}`) && (risky.length || macro.length || html.length || archived) ? fail(38, 'A legal threat with a risky attachment')
        // Yellow together with what the file itself says (E27).
        : paid && html.length ? fail(8, 'Speaks of money or papers, but the file is one that can show a login page')
          : pass('No invoice lure'), () => locate([INVOICE, LEGAL, MONEY_PAPER].find((re) => re.test(`${subject} ${body}`)), [SUBJECT, BODY]));

  // What the message asks you to do, whoever sent it: a scam needs no link when it can get you to call, reply or pay.
  // Not softened for a company's own address: scammers send real PayPal invoices that carry their phone number.
  const text = `${subject} ${body}`;
  const callback = requestSpan(/\b(?:call|phone|dial)\b/i, [BODY, SUBJECT]);
  add('E21', 'scam', 'Does not push you to call a number about a charge', (() => {
    // Preview snippets often end before the number. A monetary amount, a
    // renewal or invoice, and a specific instruction to call to undo it
    // must all be present. Ordinary bank alerts and receipts are left alone.
    const cancellation = /\b(?:cancel|refund|did not authori[sz]e)\b[^.!?]{0,54}\b(?:call|phone|dial)\b|\bcall\b[^.!?]{0,54}\b(?:cancel|refund)\b/i;
    if (callback.length && /[$£€]\s?\d/.test(text) && /\b(?:invoice|renew(?:al|ed|ing)?|auto-renewed)\b/i.test(text)
      && cancellation.test(text) && (!fromOfficial || /\binvoice\b/i.test(text))) {
      return { ...fail(42, CALL_ASKED), both: true };
    }
    if (!callback.length || !CALLBACK_REASON.test(text)) return pass('No callback request');
    if (!PHONE.test(text) && !(/\bcall\b[^.!?]{0,32}\bsupport\b/i.test(first)
      && /\b(?:your computer|your pc|your device)\b/i.test(text) && /\b(infected|trojan|spyware)\b/i.test(text))) return pass('No callback number');
    // "Your computer is infected, call us": no real company or antivirus sends that, from any address.
    if (/\b(infected|virus|trojan|spyware|hacked)\b/i.test(text)) return fail(44, 'Says your computer is infected and asks you to phone a number: the tech-support scam');
    // Banks write "if you did not make this charge, call us": from their own address that is a real alert. Only an
    // invoice or money request sent through it (scammers send real PayPal invoices carrying their number) counts.
    if (fromOfficial) return /\binvoice\b|money request|payment request/i.test(text) ? { ...fail(44, `An invoice sent through ${from.domain} that asks you to call a number. Scammers send real invoices too`), both: true } : pass(`Sent from ${from.domain}`);
    if (how.preview) return warn(14, CALL_ASKED);
    return { ...fail(44, CALL_ASKED), both: true };
  })(), () => PHONE.test(text) ? locate(PHONE, [SUBJECT, BODY]) : callback);
  const privateReply = requestSpan(SENSITIVE_REPLY, [BODY, SUBJECT]);
  add('E22', 'scam', 'Does not ask for private details by reply', privateReply.length
    ? fail(44, 'Asks you to send your ID, bank details, Social Security number or password') : pass('No request for private details'), () => privateReply);
  const secret = requestSpan(CODE_REPLY, [BODY, SUBJECT]);
  add('E32', 'scam', 'Does not ask you to hand over a login code or recovery phrase', secret.length
    ? fail(48, 'Asks you to share a login code or recovery secret with another person') : pass('No request to hand over a secret'), () => secret);
  const refund = requestSpan(REFUND_DETAILS, [BODY, SUBJECT]);
  add('E33', 'scam', 'No request for card or bank details to release a refund',
    refund.length && /\b(?:receive|claim|get|release|process|collect)\b[^.!?\n]{0,24}\b(?:refund|reimbursement)\b/i.test(text)
      ? fail(40, 'Asks for sensitive financial details before you can receive a refund') : pass('No financial details requested for a refund'), () => refund);
  const keep = requestSpan(KEEP_PASSWORD, [BODY, SUBJECT]);
  add('E34', 'scam', 'No offer to keep an expiring password',
    keep.length && /\bpassword\b[^.!?\n]{0,28}\bexpir(?:es?|ing|ed)\b/i.test(text) && !fromOfficial
      ? fail(40, 'Pairs an expiring password with an offer to keep that same password') : pass('No password reuse request'), () => keep);
  // A mail server that holds your mail, closes your mailbox or wants your login typed into a form.
  const mailbox = [MAIL_HELD, MAIL_CLOSE, LOGIN_FORM].find((re) => requestSpan(re, [['body', text]], DENIAL).length);
  add('E37', 'scam', 'No mailbox trouble that ends in giving away your login', wording(mailbox
    ? fail(38, mailbox === LOGIN_FORM ? 'Wants your username or password sent in a form or a reply: no real IT desk does' : 'Says your mail is held or your mailbox is being closed, so that you sign in through its link')
    : pass('None')), () => locate(mailbox, [BODY, SUBJECT]));
  add('E23', 'scam', 'Not an urgent favour with gift cards or a wire', FAVOR.test(text)
    ? fail(44, 'An urgent, private favour involving gift cards or a wire transfer: how impostors of a boss or colleague work') : pass('No favour request'), () => locate(FAVOR, [SUBJECT, BODY]));
  add('E25', 'scam', 'No toll or fine demanded from an unofficial address', (() => {
    if (!TOLL_FINE.test(text) || !/\b(pay(ment|ing)?|settle(ment)?)\b/i.test(text)) return pass('No toll or fine demand');
    const gov = /\.gov(\.[a-z]{2})?$|\.us$/.test(from.domain || '');
    if (fromOfficial || gov) return pass(`Sent from ${from.domain}`);
    return fail(44, `Demands an unpaid toll or fine, but writes from ${from.domain || 'an unknown address'}: toll agencies and courts use their own addresses`);
  })(), () => locate(TOLL_FINE, [SUBJECT, BODY]));
  add('E24', 'scam', 'No stranger asking for money or offering a fortune', STRANGER_MONEY.test(text)
    ? fail(44, 'Asks for money for travel, or offers an unclaimed fortune') : pass('None'), () => locate(STRANGER_MONEY, [SUBJECT, BODY]));

  // What no real company or agency does: an inbox preview has no sender address, but "Apple Support" or "IRS Tax
  // Refund Department" telling you to pay in gift cards or crypto needs none.
  const presentsAs = claimed ? `${claimed.token} (as "${from.name || subject.slice(0, 40)}")` : (AUTHORITY.test(from.name) || AUTHORITY.test(subject)) ? `"${from.name || subject.slice(0, 40)}"` : null;
  const pay = requestSpan(PAY_UNTRACEABLY, [SUBJECT, BODY]);
  add('E19', 'scam', 'Nobody official asks for untraceable payment', wording(pay.length && presentsAs
    ? fail(40, `Presents as ${presentsAs} and asks to be paid in gift cards, crypto or a wire transfer: no real company or agency does`)
    : pass('No official-looking payment demand')), () => pay);

  add('E20', 'scam', 'No fee to release a parcel', wording((() => {
    const text = subject + ' ' + body;
    if (!PARCEL_FEE.test(text) || !/\b(pay|settle|payment|required|due)\b/i.test(text)) return pass('No parcel fee');
    const usps = (claimed && claimed.token === 'usps') || /\b(usps|postal service)\b/i.test(from.name + ' ' + subject);
    if (usps) return fail(70, 'Claims to be USPS and asks for a delivery fee: USPS never emails or texts to charge one');
    return COURIER.test(from.name + ' ' + subject) ? warn(18, 'Asks for a fee to release a parcel') : pass('No courier fee');
  })()), () => locate(PARCEL_FEE, [SUBJECT, BODY]));

  // "Earn $300-$800 daily rating products, message me on WhatsApp": the task scam, which ends in "deposits" to
  // unlock your earnings. Real offers do not quote daily pay for liking or rating things.
  const PAY_CLAIM = /\b(earn|make|income of)\s+(up to\s+)?[$£€]?\s?\d[\d,]*(\s*(-|to|–)\s*[$£€]?\s?\d[\d,]*)?\s*(usd|dollars)?\s*(\/|a|per)?\s*(day|daily|hour|hourly)\b/i;
  const TASKS = /\b(rate|rating|review|reviewing|like|liking|boost|boosting)\s+(products?|videos?|apps?|hotels?|movies?)\b|\bsimple (online )?tasks?\b/i;   // not "no experience needed": real gig ads say it too
  const OFF_PLATFORM = /\b(whatsapp|telegram|signal)\b/i;
  add('E28', 'scam', 'Not a "paid tasks" job offer', PAY_CLAIM.test(text) && (TASKS.test(text) || OFF_PLATFORM.test(text))
    ? fail(40, 'Promises daily pay for simple online tasks: the task scam, which ends with you paying to unlock "earnings"') : pass('None'), () => locate(PAY_CLAIM, [SUBJECT, BODY]));

  // A voicemail you can only hear through a link, which will be "deleted" soon: the sign-in page waiting behind it.
  // Office phone systems do email voicemail with a link, so the link alone is only noted.
  // One sent as a web page or an archive is no recording: those services attach a sound file.
  // The strongest sign counts, strongest first. The link used to be looked at first, and hid the others in an opened mail.
  const voicemail = !fromOfficial && (VOICEMAIL.test(text) || VOICEMAIL.test(from.name));
  // "Message Centre" at a bakery's address, with a link to a third site: a phone system links to itself.
  const elsewhere = from.domain && allOf(nameWords) && links.length > 0 && links.every((l) => {
    const to = analyze(String(l.href || ''))?.registrable;
    return to && to !== siteOf(from.domain) && !popularSites().has(to);
  });
  const paper = FAX.test(text) || SCANNER.test(text) || /\bfax\b/i.test(text);
  add('E29', 'scam', 'Not a voicemail lure',
    voicemail && (html.length || archived) ? fail(38, 'A voicemail sent as a web page or an archive: a real one is a sound file')
      : voicemail && from.domain && VOICE_HURRY.test(first) ? fail(38, 'A voicemail that is gone within hours: a real one waits, this wants you to hurry to its link')
        // A school's transcript behind the student's own sign-in is no voicemail.
        : voicemail && VOICE_LOGIN.test(text) && VOICEMAIL.test(`${from.name} ${text}`.replace(/\btranscripts?\b/gi, ' ')) ? fail(38, 'A voicemail that wants your email login before you can hear it: a sign-in page posing as a message')
          : voicemail && elsewhere ? fail(38, `A voicemail from "${from.name}", which names nobody, with a link to a site that is not its own`)
            : voicemail && links.length && /\b(deleted|expire[sd]?|removed)\b.{0,40}\b(\d+\s*(hours?|days?)|today|soon)\b/i.test(text) ? fail(30, 'A voicemail behind a link that will "expire": a sign-in page posing as a message')
              : (html.length && paper) || (archived && (SCANNER.test(text) || (/\bfax\b/i.test(text) && FAX.test(text)))) ? fail(38, 'A fax or scan sent as a web page or an archive: a real one is a PDF or a picture')
                : voicemail && links.length ? warn(10, 'A voicemail you can only hear through a link')
                  : pass('None'), () => { const at = locate(voicemail ? VOICEMAIL : FAX.test(text) ? FAX : SCANNER.test(text) ? SCANNER : /\bfax\b/i, [SUBJECT, BODY]); return at.length ? at : inFrom(from.name, true); });

  // Only the opening is read: in a long mail the parts could come from anywhere. What stands in quotes is someone else's.
  // Yellow, never more by itself: it fills up what the wording rules above noted to just over the line, not on top of it.
  const opening = `${subject} ${body.slice(0, 300)}`.replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, ' ');
  const sentBy = from.name || subject;
  const threat = ABOUT_SCAMS.test(opening) ? null
    : requestSpan(SECRET_ASK, [['body', opening]], DENIAL).length && ACCOUNT_LOSS.test(opening) ? [SECRET_ASK, 'Asks for your sign-in or banking details to keep an account open: no real company does']
        : TAX_OFFICE.test(sentBy) && TAX_FORM.test(opening) ? [TAX_FORM, 'Presents as a tax office and offers a refund for filling in a form: tax offices do not send these']
          : CARRIER.test(sentBy) && ADDRESS_FEE.test(opening) ? [ADDRESS_FEE, 'Presents as a parcel service and wants your address and a fee: the redelivery scam']
            : CUT_OFF_SOON.test(opening) && UNPAID.test(opening) ? [CUT_OFF_SOON, 'Threatens to cut off your power or water within hours unless you pay: real utilities send dated notices'] : null;
  // Who is told to do what (safeaccount.js). A clear demand is not softened for a company's own address: a bank's name on a
  // text or an email is easily borrowed, and no bank asks this. Unclear: what to do, which is right for both.
  const told = [SUBJECT, BODY].map(([field, t]) => [field, t, safeAccount(t)]).find(([, , r]) => r && r.level === 'demand')
    || [['body', body, safeAccount(body)]].find(([, , r]) => r && !fromOfficial);
  add('E36', 'scam', 'No request to move money to a "safe account"', !told ? pass('None')
    : told[2].level === 'demand' ? fail(70, 'Tells you to move your money to a "safe account": no real bank asks this')
      : { ...fail(38, 'Speaks of moving your money to an account said to be safe or made ready for you'), ask: true }, () => span(told[0], told[1], told[2].start, told[2].end));

  const noted = checks.reduce((n, c) => n + (c.threat === 'scam' && (c.status === 'warn' || c.status === 'fail') ? c.points : 0), 0);
  add('E35', 'scam', 'No demand that real companies never make', wording(threat ? fail(Math.max(6, 38 - noted), threat[1]) : pass('None')), () => (threat[0] === SECRET_ASK ? requestSpan(SECRET_ASK, [SUBJECT, BODY], DENIAL) : locate(threat[0], [SUBJECT, BODY])));

  const stitched = senderUrl && /-/.test(senderUrl.sld) && !senderBrand.official ? [...hostWords(senderUrl.sld)] : [];
  const nameless = stitched.length >= 3 && allOf(stitched) && allOf(nameWords) && !popularSites().has(senderUrl.registrable);
  add('E18', 'scam', 'Sender domain is not freshly invented',
    nameless ? fail(38, `"${from.name}" at ${from.domain} names no company or person: only what the message is about`)
      : stitched.length >= 3
      ? warn(8, `${from.domain} is a stitched-together multi-word domain`) : pass('Ordinary sender domain'), () => inFrom(from.domain));

  for (const c of checks.filter((x) => x.alone)) {
    const { alone } = c;
    delete c.alone;
    if (!checks.some((x) => x !== c && x.points > 0 && (x.status === 'fail' || x.status === 'warn'))) Object.assign(c, alone);
  }

  // Yellow at most, and only when nothing else marks the mail: scanEmail gives it the points that are missing for that.
  const built = how.preview ? null : onlyBuiltPages(links, senderUrl);
  add('E38', 'scam', 'A stranger\'s only link is not a page anyone can make', built
    ? fail(38, built.short ? `Sends you to a short link (${built.host}) that hides where it goes, from a sender Sentinel does not know` : `Sends you to a page on ${built.host}, where anyone can make one, from a sender Sentinel does not know`)
    : pass('None'), () => markHost({ body }, built.host));

  return {
    checks,
    sender: { name: from.name, address: from.address, domain: from.domain, ...(proof ? { proof: { status: proof.status, text: proof.text } } : {}) },
    links: targets.slice(0, 60),
    named,
    attachmentsChecked: attachments.length, attachmentsTruncated, attachmentNamesShortened,
    linksTruncated: targets.length > 60 || (Array.isArray(mail.links) && mail.links.length > 60) || mail.linksTruncated === true,
    senderUrl: senderUrl ? senderUrl.url : null
  };
}

module.exports = { analyzeEmail, markHost, attachmentList, ATTACHMENT_LIMIT, NAME_LIMIT };
