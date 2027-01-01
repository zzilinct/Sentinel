'use strict';
// No link in the website's pages, the app, the emails or the scripts leads to a place in a page that is not there, and every
// place the home page has ever had a link to or a chapter mark for still lands, though its section may have moved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const whole = (f) => read(f).replace(/<!--\s*@include\s+([a-z0-9-]+)\s*-->/g, (m, n) => (fs.existsSync(path.join(ROOT, 'web/partials', `${n}.html`)) ? read(`web/partials/${n}.html`) : ''));
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const pages = fs.readdirSync(path.join(ROOT, 'web')).filter((f) => f.endsWith('.html'));

function files(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (/^(node_modules|vendor|dist.*|shared)$/.test(e.name)) continue;
    const f = `${dir}/${e.name}`;
    if (e.isDirectory()) files(f, out); else if (/\.(js|html)$/.test(e.name) && e.name !== 'mask3d.js') out.push(f);
  }
  return out;
}

test('every link to a place in a public page lands on it', () => {
  const lost = [];
  for (const f of [...files('web'), ...files('server'), ...files('desktop/src'), ...files('extension')]) {
    const text = read(f);
    // "/#how", "/pricing#faq", and the same with the site's own address in front. "/recover#happened=card" is no place:
    // recover.js reads it.
    for (const m of text.matchAll(/["'(](?:https?:\/\/(?:www\.)?usesentinel\.technology)?\/([a-z-]*)#([a-z][\w-]*)(?![\w=-])/g)) {
      const page = m[1] ? `${m[1]}.html` : 'index.html';
      if (!pages.includes(page) || page === 'app.html') continue;
      if (!ids(whole(`web/${page}`)).has(m[2])) lost.push(`${f}: ${m[0].slice(1)}`);
    }
  }
  for (const f of pages) {
    const html = whole(`web/${f}`), here = ids(html);
    for (const m of html.matchAll(/href="#([^"]+)"/g)) if (!here.has(m[1])) lost.push(`web/${f}: #${m[1]}`);
  }
  assert.deepEqual(lost, []);
});

test('the home page keeps every address it has had', () => {
  const here = ids(whole('web/index.html'));
  for (const id of ['top', 'try', 'masquerade', 'everywhere', 'new', 'masks', 'how', 'security', 'pricing', 'colour', 'faq']) assert.ok(here.has(id), `#${id}`);
});
