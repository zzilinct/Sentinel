'use strict';
// What today's rules say to every row, as the public page answers it. Writes id -> 0, 1 (warned) or 2 (red). Prints no text.
// node rules.js <folder with rows.jsonl>
const fs = require('fs'), p = require('path');
const { here } = require('../../server/lib/scan/texthere');
const dir = process.argv[2], part = process.argv[3] || 'open';
// A masked link is a link to an unknown address, a masked phone number a number nobody knows, in every class alike.
const body = (t) => t.replace(/<url>|\[url\]|<link>|\[link\]|\{url\}/gi, 'https://unknown-site.example/a').replace(/<phone_number>/gi, '202-555-0143');
const out = {};
for (const line of fs.readFileSync(p.join(dir, 'rows.jsonl'), 'utf8').split('\n')) {
  if (!line) continue;
  const r = JSON.parse(line);
  if (r.part !== part || !r.one) continue;
  const a = here({ text: body(r.text) });
  if (!Object.keys(out).length) console.log('fields', Object.keys(a).join(' '));
  out[r.id] = a.flag ? (a.flag.level === 'danger' ? 2 : 1) : 0;
}
fs.writeFileSync(p.join(dir, `rules-${part}.json`), JSON.stringify(out));
console.log(part, Object.keys(out).length);
