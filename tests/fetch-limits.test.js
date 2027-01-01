'use strict';
/** Pages opened for a scan (scan/netguard.js): how many at once, how long, and that nobody's finished wait leaves one open. */
process.env.NODE_ENV = 'test';
process.env.RESEARCH_ALLOW_PRIVATE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { safeFetch, MAX_OPEN } = require('../server/lib/scan/netguard');
const { research } = require('../server/lib/scan/research');
const { analyze } = require('../server/lib/scan/url');

let server, open = 0, most = 0, held = [], sentBody = 0;
const until = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
test.before(async () => {
  server = http.createServer((req, res) => {
    most = Math.max(most, ++open);
    res.on('close', () => { open--; });
    if (req.url.startsWith('/drip')) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.write('<p>slow'); return; }
    if (req.url.startsWith('/held')) { held.push(() => res.end('<p>ok')); return; }
    if (req.url.startsWith('/moved')) { res.writeHead(302, { Location: '/end' }); res.write('x'.repeat(100)); sentBody++; return; }   // its body never ends
    if (req.url.startsWith('/round')) { setTimeout(() => { res.writeHead(302, { Location: `${req.url}1` }); res.end(); }, 3000); return; }
    res.end('<p>end');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.RESEARCH_TEST_PORT = String(server.address().port);
});
test.after(() => { server.closeAllConnections(); server.close(); });

test('a live scan that ran out of time ends its download', async () => {
  const facts = await Promise.all(Array.from({ length: 12 }, (_, i) => research(analyze(`https://slow${i}.example/drip`), { budgetMs: 200 })));
  for (const f of facts) assert.equal(f.http.error, 'not answered in time');
  await until(() => open === 0);
});

test('no more than MAX_OPEN pages are open at once, and the ones waiting get their turn', async () => {
  most = 0;
  const all = Array.from({ length: MAX_OPEN + 15 }, (_, i) => safeFetch(`https://many${i}.example/held`));
  await until(() => held.length === MAX_OPEN);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(held.length, MAX_OPEN);
  // One that stops waiting leaves the line and takes nobody's place.
  const gone = new AbortController();
  const left = assert.rejects(safeFetch('https://left.example/held', { signal: gone.signal }), { code: 'timeout' });
  gone.abort();
  await left;
  let done = false;
  Promise.all(all).then(() => { done = true; });
  while (!done) { for (const end of held.splice(0)) end(); await new Promise((r) => setTimeout(r, 10)); }
  assert.equal(most, MAX_OPEN);
});

test('a redirect is followed without waiting for its body', async () => {
  const t = Date.now();
  const res = await safeFetch('https://moved.example/moved');
  assert.equal(res.finalUrl.endsWith('/end'), true);
  assert.equal(sentBody, 1);
  assert.ok(Date.now() - t < 3000);
  await until(() => open === 0);
});

test('a chain of slow redirects ends within the one deadline', async () => {
  const t = Date.now();
  await assert.rejects(safeFetch('https://round.example/round'), { code: 'timeout' });
  assert.ok(Date.now() - t < 14000, `${Date.now() - t} ms`);
  await until(() => open === 0);
});
