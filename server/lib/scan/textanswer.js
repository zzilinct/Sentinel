'use strict';
/**
 * The answer about one pasted text, put together from the rules in texts.js and slowscam.js and the verdicts of its
 * links. Three callers, so they cannot drift apart: the app's text scan (routes/scan.routes.js), whose links were checked
 * by the engine; the Windows app's "Check something on screen" (desktop/src/snip.js); and the public website's page
 * "Check a text message", where there is no server: there scripts/build-static.js bundles this file and `here` runs in
 * the visitor's browser. Nothing here sends or keeps a word.
 */
const texts = require('./texts');
const { judgeConversation } = require('./slowscam');

// The most of a conversation that is read, and how much of that is its start: as the app's Check page sends it.
const MOST = 40000;
const START = 10000;

/** @param {object} r judgeText()'s answer  @param {object} byUrl each link's verdict, by the link as it was found */
function answer({ from, text }, r, byUrl) {
  const flag = texts.withLinks(r, byUrl);
  const convo = judgeConversation(text);
  const stronger = convo && (!flag || (convo.level === 'danger' && (flag.level !== 'danger' || flag.check)));
  const links = r.links.map((url) => {
    const v = byUrl[url];
    const ok = v && v.ok;
    return { url, host: ok ? v.host : null, badge: ok ? v.overall.badge : null, label: ok ? v.overall.label : 'Not checked', reason: ok && v.reasons[0] ? v.reasons[0].text : null };
  });
  // Quiet words with a suspicious link (yellow: withLinks counts only orange and red) are not "no signs of a scam".
  const doubt = links.find((l) => l.badge);
  const careful = doubt ? { level: 'warn', family: 'scam', link: true, title: 'Be careful with the link in this text', detail: `${doubt.host}: ${doubt.reason || doubt.label}`, advice: 'Do not tap the link until you are sure who sent it. If it says it is from a company, open its app or type its address yourself.' } : null;
  return {
    flag: stronger ? { level: convo.level, family: convo.family, words: true, title: convo.title, detail: convo.detail, advice: convo.advice } : flag || careful,
    conversation: convo ? { stages: convo.stages, at: convo.at, next: convo.next, level: convo.level } : null,
    sender: texts.senderKind(from),
    links
  };
}

/** The same with nothing but what ships inside Sentinel: no threat lists, no database, no network (offline.js). */
function here(m) {
  const { scanAddress, _test: { checksOf } } = require('./offline');   // only here: the Windows app carries no copy of it
  const whole = String((m && m.text) || '');
  const text = whole.length > MOST ? `${whole.slice(0, START)}\n${whole.slice(START - MOST + 1)}` : whole;
  const from = String((m && m.from) || '').slice(0, 80);
  const r = texts.judgeText({ from, text });
  const byUrl = {};
  for (const url of r.links) {
    const v = scanAddress(url);
    // T01 is the check only a site on Sentinel's own verified list gets (verdict.js trustedChecks).
    byUrl[url] = v.ok ? { ...v, knowledge: { trusted: checksOf(url).some((c) => c.id === 'T01') } } : v;
  }
  return { ...answer({ from, text }, r, byUrl), cut: whole.length > MOST };
}

module.exports = { answer, here };
