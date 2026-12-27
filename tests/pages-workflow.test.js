'use strict';
// How the website is published: .github/workflows/pages.yml, the only publisher, and the pages that send visitors of
// the old address on (deploy/old-site).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'pages.yml'), 'utf8').replace(/\r\n/g, '\n');   // a Windows checkout has CRLF

test('nothing is published unless the tests pass and the threat lists loaded', () => {
  const [build, deploy] = workflow.split(/\n  deploy:\n/);
  assert.match(deploy, /^    needs: build$/m);
  const order = ['- run: npm test\n', '- run: node scripts/admin.js refresh-feeds\n', 'build-static.js --out dist-static --require-lists', 'upload-pages-artifact@'].map((s) => build.indexOf(s));
  assert.ok(order.every((at, i) => at > 0 && (!i || at > order[i - 1])), `the build's steps, in order: ${order}`);
  assert.doesNotMatch(build, /continue-on-error|\|\||always\(\)/);
  assert.match(workflow, /push:\n    branches: \[main\]\n/);
});

test('a published build fails when the threat lists did not load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-lists-'));
  const run = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-static.js'), '--require-lists', '--out', dir],
    { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', DB_PATH: ':memory:' } });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /the public lists did not load/);
});

test('and is made, with the count on the home page, when they did', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-lists-'));
  const loaded = path.join(dir, 'loaded.js'), out = path.join(dir, 'out');
  fs.writeFileSync(loaded, `require(${JSON.stringify(path.join(root, 'server', 'lib', 'figures'))}).measured = () => ({ threats: 500000, on: new Date() });`);
  const run = spawnSync(process.execPath, ['-r', loaded, path.join(root, 'scripts', 'build-static.js'), '--require-lists', '--out', out],
    { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', DB_PATH: ':memory:' } });
  const home = run.status === 0 ? fs.readFileSync(path.join(out, 'index.html'), 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(home, /data-count="500000"/);
});

test('the deploy asks for the artifact that was built, so a re-run never finds two', () => {
  assert.match(workflow, /outputs:\n      artifact: github-pages-\$\{\{ github\.run_attempt \}\}/);
  assert.match(workflow, /upload-pages-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+name: github-pages-\$\{\{ github\.run_attempt \}\}/);
  assert.equal((workflow.match(/artifact_name: \$\{\{ needs\.build\.outputs\.artifact \}\}/g) || []).length, 3, 'every deploy step asks for that name');
});

test('a lookup that finds nothing is tried again twice after a wait, and the last try ends the job red', () => {
  const steps = workflow.split(/\n      - /).filter((s) => /deploy-pages@/.test(s));
  assert.equal(steps.length, 3);
  assert.match(steps[0], /continue-on-error: true/);
  assert.match(steps[1], /continue-on-error: true/);
  assert.doesNotMatch(steps[2], /continue-on-error/, 'the last try is allowed to fail the job');
  assert.match(workflow, /sleep 20/);
  assert.match(workflow, /sleep 40/);
});

test('every action is pinned to a commit', () => {
  for (const line of workflow.split('\n').filter((l) => /^\s+(- )?uses: /.test(l))) assert.match(line, /@[0-9a-f]{40} # v\d/, line);
});

test('workflow files are checked out with LF on every runner, so these patterns hold on Windows too', () => {
  assert.match(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8'), /^\*\.yml text eol=lf$/m);
});

test('the old address sends every page to the same page at the new one', () => {
  const dir = path.join(root, 'deploy', 'old-site');
  const pages = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
  assert.equal(pages.length, 11);
  const site = 'https://zzilinct.github.io/Sentinel/';
  for (const page of pages) {
    const html = fs.readFileSync(path.join(dir, page), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    const from = (href) => {
      const { pathname, search, hash } = new URL(href);
      let to = null;
      vm.runInNewContext(script, { location: { pathname, search, hash, replace: (url) => { to = url; } } });
      return to;
    };
    const name = page.replace('.html', '');
    const old = 'https://wyattbombara.github.io/sentinel';
    assert.equal(from(`${old}/${page}?a=1&b=2#top`), `${site}${page}?a=1&b=2#top`);
    assert.equal(from(`${old}/${name}#top`), `${site}${name}#top`);
    assert.equal(from(`${old}/`), site);
    assert.equal(from(old), site);
    assert.equal(from(`${old}/gone/deep?x=/sentinel/`), `${site}gone/deep?x=/sentinel/`);
    assert.ok(from(`${old}//evil.example/x`).startsWith(site), 'it never leaves the new site');
    const target = site + (['index', '404'].includes(name) ? '' : name);
    assert.ok(html.includes(`<link rel="canonical" href="${target}">`), `${page}: canonical`);
    assert.ok(html.includes(`<a href="${target}">`), `${page}: a plain link`);
    assert.doesNotMatch(html, /noindex|nofollow/);
  }
});
