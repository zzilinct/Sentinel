'use strict';
// The Pages repository's deploy workflow (deploy/pages-static.yml, written there by scripts/publish-site.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const workflow = fs.readFileSync(path.join(root, 'deploy', 'pages-static.yml'), 'utf8').replace(/\r\n/g, '\n');   // a Windows checkout has CRLF

test('the deploy names its artifact for the attempt, so a re-run never finds two', () => {
  assert.match(workflow, /ARTIFACT: github-pages-\$\{\{ github\.run_attempt \}\}/);
  assert.equal((workflow.match(/artifact_name: \$\{\{ env\.ARTIFACT \}\}/g) || []).length, 3, 'every deploy step asks for that name');
  assert.match(workflow, /upload-pages-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+name: \$\{\{ env\.ARTIFACT \}\}/);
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

test('every action is pinned to a commit, as the source repository\'s own workflows are', () => {
  for (const line of workflow.split('\n').filter((l) => /^\s+(- )?uses: /.test(l))) assert.match(line, /@[0-9a-f]{40} # v\d/, line);
});

test('publishing the site writes that workflow into the Pages repository', () => {
  const script = fs.readFileSync(path.join(root, 'scripts', 'publish-site.js'), 'utf8');
  assert.match(script, /deploy', 'pages-static\.yml'/);
  assert.match(script, /'\.github', 'workflows', 'static\.yml'/);
});

test('workflow files are checked out with LF on every runner, so these patterns hold on Windows too', () => {
  assert.match(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8'), /^\*\.yml text eol=lf$/m);
});
