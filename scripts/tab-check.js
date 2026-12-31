'use strict';
// How long until the address of a page in a new tab is known, and its marks are sent? From the app's own trace and the page's
// word on when it was drawn (scripts/live-glue.ps1 -Mode tab), on the test desktop only. Told, never failed.
// Usage: node scripts/tab-check.js <folder with frames.txt and web.txt>
const fs = require('fs');
const path = require('path');

/** Each opening: when it was asked for, drawn, its address known and its marks sent (ms since 1970), and what was tried. */
function openings(trace, web) {
  const all = [];
  let now = null;
  for (const l of trace) {
    let m;
    if ((m = /^# tab (\d+) (.+) wall (\d+)/.exec(l))) { now = { id: m[1], way: m[2], at: Number(m[3]), drawn: null, known: null, marks: null, tried: [], looks: [] }; all.push(now); continue; }
    if (!now) continue;
    if ((m = /^# try \d+ (\w+) wall (\d+)/.exec(l))) { now.tried.push([m[1], Number(m[2])]); continue; }
    if ((m = /^B look (\d+) (.*)$/.exec(l))) {
      now.looks.push([Number(m[1]), m[2]]);
      if (now.known === null && new RegExp(`^address \\S*fresh=${now.id} `).test(m[2])) now.known = Number(m[1]);
      continue;
    }
    if ((m = /^L (\d+) (\d+)/.exec(l)) && now.known !== null && now.marks === null && Number(m[2]) > 0) now.marks = Number(m[1]);
  }
  for (const l of web) { const m = /drawn\?fresh=(\d+)&at=(\d+)&seen=(\w+)&focus=(\w+)/.exec(l), o = m && all.find((x) => x.id === m[1]); if (o && o.drawn === null) { o.drawn = Number(m[2]); o.seen = m[3]; o.focus = m[4]; } }
  return all;
}

if (require.main === module) {
  const read = (f) => fs.readFileSync(path.join(process.argv[2], f), 'utf8').replace(/\0/g, '').split(/\r?\n/);
  const all = openings(read('frames.txt'), read('web.txt'));
  console.log('new tab: ms after it was asked for: drawn, address known, marks sent | what was tried when there was no address after 20 s | what the browser said');
  for (const o of all) {
    const t = (v) => (v === null ? '-' : String(v - o.at));
    console.log(`${o.id} ${o.way}: ${t(o.drawn)} ${t(o.known)} ${t(o.marks)} | ${o.seen || '-'} focus ${o.focus || '-'} | ${o.tried.map(([w, at]) => `${w} ${at - o.at}`).join(', ') || 'nothing'} | ${o.looks.map(([at, w]) => `${at - o.at}: ${w}`).join(' ; ').slice(0, 900)}`);
  }
  fs.writeFileSync(path.join(process.argv[2], 'tab.json'), JSON.stringify(all));
}
module.exports = { openings };
