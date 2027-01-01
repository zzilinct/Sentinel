'use strict';
/**
 * The answer about one pasted text, put together from the rules in texts.js and slowscam.js and the verdicts of its
 * links. Three callers, so they cannot drift apart: the app's text scan (routes/scan.routes.js), whose links were checked
 * by the engine; the Windows app's "Check something on screen" (desktop/src/snip.js); and the public website's page
 * "Check a text message", where there is no server: there texthere.js calls it in the
 * visitor's browser. Nothing here sends or keeps a word.
 */
const texts = require('./texts');
const { judgeConversation } = require('./slowscam');

/** Each link of a text with what its check said, in the order they stand. */
const linksOf = (r, byUrl) => r.links.map((url) => {
  const v = byUrl && byUrl[url];
  const ok = v && v.ok;
  return { url, host: ok ? v.host : null, badge: ok ? v.overall.badge : null, label: ok ? v.overall.label : 'Not checked', reason: ok && v.reasons[0] ? v.reasons[0].text : null };
});

/**
 * Quiet words with a suspicious link (yellow: withLinks counts only orange and red) are not "no signs of a scam".
 * For a text withLinks has nothing on. `link`: it is about the link alone, a caution and never a proven scam. Texts in
 * Phone Link get it too (desktop/src/chatwatch.js).
 */
function carefulLink(r, byUrl) {
  const doubt = linksOf(r, byUrl).find((l) => l.badge);
  return doubt ? { level: 'warn', family: 'scam', link: true, title: 'Be careful with the link in this text', detail: `${doubt.host}: ${doubt.reason || doubt.label}`, advice: 'Do not tap the link until you are sure who sent it. If it says it is from a company, open its app or type its address yourself.' } : null;
}

/** @param {object} r judgeText()'s answer  @param {object} byUrl each link's verdict, by the link as it was found */
function answer({ from, text }, r, byUrl) {
  const flag = texts.withLinks(r, byUrl);
  const convo = judgeConversation(text);
  const stronger = convo && (!flag || (convo.level === 'danger' && (flag.level !== 'danger' || flag.check)));
  return {
    flag: stronger ? { level: convo.level, family: convo.family, words: true, title: convo.title, detail: convo.detail, advice: convo.advice } : flag || carefulLink(r, byUrl),
    conversation: convo ? { stages: convo.stages, at: convo.at, next: convo.next, level: convo.level } : null,
    sender: texts.senderKind(from),
    links: linksOf(r, byUrl)
  };
}

module.exports = { answer, carefulLink };
