'use strict';
// Are the marks of the page before still on the screen over the page that has taken its place? Told from pictures of the screen
// (scripts/live-glue.ps1 -Mode old), on the test desktop only. Told, never failed. Which page a picture shows is said by its
// stripe: cyan on the results page, orange on the page that never has a mark, whose place for marks is plain white.
// Usage: node scripts/old-check.js <folder with glue/ and frames.txt>
const fs = require('fs');
const path = require('path');
const G = require('./glue-check.js');

const [FROM, TO] = G.PAGES.results.lane;
/** Which page is in the picture: 'results', 'plain' or 'other' (an empty tab, a page being drawn). */
function shows(px, w) {
  let cyan = 0, orange = 0;
  for (let y = 12; y < 52; y += 4) { const i = (y * w + 555) * 4, b = px[i], g = px[i + 1], r = px[i + 2]; if (r < 60 && g > 200 && b > 200) cyan++; if (r > 220 && g > 100 && g < 170 && b < 60) orange++; }
  return cyan >= 8 ? 'results' : orange >= 8 ? 'plain' : 'other';
}
/** Pixels where marks stand: all that are not white, and those as dark as a scam mark's tile. */
function ink(px, w, h) {
  let any = 0, dark = 0;
  for (let y = 66; y < h - 6; y++) for (let x = FROM; x < TO; x++) { const i = (y * w + x) * 4, m = Math.max(px[i], px[i + 1], px[i + 2]); if (Math.min(px[i], px[i + 1], px[i + 2]) < 215) any++; if (m < 60) dark++; }
  return { any, dark };
}
/** One recording: how long marks were seen over the plain page, and from when the results page had its marks. */
function judge(rec) {
  const seen = rec.seen.map(([t, i], k) => ({ t, i, till: k + 1 < rec.seen.length ? rec.seen[k + 1][0] : rec.end })), known = new Map();
  const out = { page: rec.page, name: rec.name, plainAt: null, resultsAt: null, over: 0, overDark: 0, overOther: 0, last: null, marksAt: null, blank: 0, picture: null };
  let had = false;
  for (const f of seen) {
    if (!known.has(f.i)) { const px = rec.picture(f.i); known.set(f.i, { page: shows(px, rec.w), ...ink(px, rec.w, rec.h) }); }
    const k = known.get(f.i), ms = f.till - f.t;
    if (k.page === 'plain') { out.plainAt ??= f.t; if (k.any >= 20) { out.over += ms; out.last = f.till; } if (k.dark >= 60) { out.overDark += ms; out.picture ??= f.i; } }
    if (k.page === 'other' && k.dark >= 60) out.overOther += ms;
    if (k.page === 'results') { out.resultsAt ??= f.t; if (k.dark >= 60) { out.marksAt ??= f.t; had = true; } else if (had && out.plainAt === null) out.blank += ms; }
  }
  return out;
}

if (require.main === module) {
  const dir = path.join(process.argv[2], 'glue'), all = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    // Nothing changed on the screen while it was recorded: no picture at all.
    if (!JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\ufeff/, '')).seen.length) { console.log(`${file.replace('.json', '')}: nothing moved on the screen`); continue; }
    const rec = G.load(dir, file), o = judge(rec);
    all.push({ file: file.replace('.json', ''), began: rec.began, ...o });
    if (o.picture !== null && all.filter((a) => a.picture !== null).length <= 6) {
      const px = rec.picture(o.picture), rgb = Buffer.alloc(rec.w * rec.h * 3);
      for (let i = 0; i < rec.w * rec.h; i++) { rgb[i * 3] = px[i * 4 + 2]; rgb[i * 3 + 1] = px[i * 4 + 1]; rgb[i * 3 + 2] = px[i * 4]; }
      fs.writeFileSync(path.join(process.argv[2], `old-${file.replace('.json', '')}.png`), G.png(rgb, rec.w, rec.h));
    }
    const n = (v) => (v === null ? '-' : String(Math.round(v)));
    console.log(`${o.page}, ${o.name}: plain page from ${n(o.plainAt)}, a mark over it for ${n(o.over)} ms, a scam mark ${n(o.overDark)} (over an empty tab ${n(o.overOther)}) | results page from ${n(o.resultsAt)}, its scam mark from ${n(o.marksAt)}, gone again for ${n(o.blank)}`);
  }
  fs.writeFileSync(path.join(process.argv[2], 'old.json'), JSON.stringify(all));
}
module.exports = { shows, ink, judge };
