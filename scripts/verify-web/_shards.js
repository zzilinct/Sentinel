'use strict';
/**
 * Which checks each of verify-web.yml's browser jobs runs: every check there is, shared out so that the jobs end at about
 * the same time. times.json holds how many seconds each check took on a runner (scripts/verify-web.js prints them as it
 * goes); a check not in it yet counts as a minute, and runs all the same.
 */
const TIMES = require('./times.json');

// It always ran in both of the jobs that were here before, so it still runs twice.
const TWICE = ['number'];

/** `names` in `n` lists, the longest check first and each into the list that is shortest so far. */
function shards(names, n) {
  const time = (name) => TIMES[name] || 60;
  const out = Array.from({ length: n }, () => ({ seconds: 0, names: [] }));
  for (const name of [...names, ...TWICE].sort((a, b) => time(b) - time(a))) {
    const least = out.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.names.push(name);
    least.seconds += time(name);
  }
  // Each list in the order of the checks' numbers, as they always ran.
  for (const s of out) s.names.sort((a, b) => names.indexOf(a) - names.indexOf(b));
  return out;
}

module.exports = { shards, TWICE };
