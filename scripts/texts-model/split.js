'use strict';
// Splits every collection into learn/ and locked/ by a fixed seed, before anything is read. Prints counts only.
const fs = require('fs'), p = require('path'), crypto = require('crypto'), csv = require('./csv');
const SEED = 'sentinel-texts-2027-01-01';
const R = (f) => csv(fs.readFileSync(p.join(__dirname, 'raw', f), 'utf8'));
const letters = (s) => s.toLowerCase().replace(/https?:\/\/\S+|<[a-z_ ]+>|\[[a-z_ ]+\]/g, '').replace(/[^\p{L}]/gu, '');
const all = [];
const add = (group, label, text, from, kind) => { if (text && text.trim().length > 3) all.push({ group, label, text: text.trim(), from: from || '', kind: kind || '' }); };
const ss = R('scamshield-train.csv');
const safeImc = new Set();
for (const r of ss) if (r.channel === 'sms' && r.label === 'safe') {
  if (r.source === 'imc2025') { safeImc.add(letters(r.text)); add('imc-honest', 'honest', r.text, '', r.family); }
  else if (r.origin === 'written') add('written-honest', 'honest', r.text, '', r.family);
}
for (const r of R('imc25.csv')) if (r.language === 'English' && r.scam_type && r.scam_type !== 'spam' && !safeImc.has(letters(r.text))) add('imc-scam', 'scam', r.text, r.sender_id, r.scam_type);
for (const r of R('zenodo-mixed.csv')) { if (r.label === 'ham') add({ mis: 'old-personal', amo: 'old-personal', exais: 'exais', audr: 'audr' }[r.objectID], 'honest', r.message, r.src); else add('ncsu-scam', 'scam', r.message, r.src); }
// Exact repeats once; honest beats scam never happens silently: a text in both labels is dropped from both.
const by = new Map();
for (const m of all) { const k = letters(m.text) || m.text; const o = by.get(k); if (!o) by.set(k, { ...m, k }); else if (o.label !== m.label) o.clash = true; }
const list = [...by.values()].filter((m) => !m.clash);
// Same start or same end (40 letters) = same template = same half.
const up = new Map(); const find = (x) => { while (up.get(x) !== x) { up.set(x, up.get(up.get(x))); x = up.get(x); } return x; };
const root = (x) => { if (!up.has(x)) up.set(x, x); return find(x); };
for (const m of list) { const a = root('s' + m.k.slice(0, 40)); if (m.k.length >= 60) { const b = root('e' + m.k.slice(-40)); if (a !== b) up.set(b, a); } }
const size = {}; const count = {};
const out = { learn: [], locked: [] };
for (const m of list) { const t = find('s' + m.k.slice(0, 40)); size[t] = (size[t] || 0) + 1; const half = crypto.createHash('sha256').update(SEED + t).digest()[0] & 1 ? 'locked' : 'learn'; delete m.k; out[half].push(m); const c = `${m.group} ${half}`; count[c] = (count[c] || 0) + 1; }
for (const h of Object.keys(out)) fs.writeFileSync(p.join(__dirname, `${h}.jsonl`), out[h].map((m) => JSON.stringify(m)).join('\n'));
console.log('clashes', [...by.values()].filter((m) => m.clash).length, 'largest templates', Object.values(size).sort((a, b) => b - a).slice(0, 6));
console.log(Object.entries(count).sort().map((e) => e.join(': ')).join('\n'));
