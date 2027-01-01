'use strict';
/**
 * One pasted text judged with no server, for the public website's page "Check a text message": scripts/build-static.js
 * bundles this file and it runs in the visitor's browser. The answer itself is textanswer.js, which the app uses too; the
 * Windows app carries a copy of that one and not of this, since it has its own scanner for the links.
 */
const texts = require('./texts');
const { answer } = require('./textanswer');
const { scanAddress, _test: { checksOf } } = require('./offline');

// The most of a conversation that is read, and how much of that is its start: as the app's Check page sends it.
const MOST = 40000;
const START = 10000;

/** The same with nothing but what ships inside Sentinel: no threat lists, no database, no network (offline.js). */
function here(m) {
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

module.exports = { here };
