'use strict';
// "Someone contacted me": the same three ways in on top of the call, text and number pages, and one way to them in the top bar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

test('the call, text and number pages open with the same three ways in, each marking its own', () => {
  const plain = [];
  for (const page of ['call', 'text', 'number']) {
    const html = read(`web/${page}.html`);
    const ways = /<nav class="ways" aria-label="Someone contacted me">[^]*?<\/nav>/.exec(html);
    assert.ok(ways && ways.index < html.indexOf('<h1>'), `${page}: above its heading, in the page itself`);
    assert.deepEqual([...ways[0].matchAll(/href="([^"]+)" aria-current="page"/g)].map((m) => m[1]), [`/${page}`]);
    plain.push(ways[0].replace(' aria-current="page"', ''));
  }
  assert.equal(new Set(plain).size, 1, 'the same words and order on all three');
  assert.deepEqual([...plain[0].matchAll(/href="([^"]+)">([^<]+)</g)].map((m) => [m[1], m[2]]), [['/call', 'They called'], ['/text', 'They texted'], ['/number', 'I missed a call']]);
  assert.match(read('web/partials/nav.html'), /<a href="\/call">Call or text\?<\/a>/);
});
