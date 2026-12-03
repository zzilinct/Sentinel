'use strict';
// The call deploy-pages@v5 makes to find its artifact (ArtifactService/ListArtifacts through the run's own token),
// repeated, to see how soon after an upload the answer is one and whether it is ever 0 or 2 on the way there.
const token = process.env.ACTIONS_RUNTIME_TOKEN;
const origin = process.env.ACTIONS_RESULTS_URL;
const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
const scope = String(claims.scp).split(' ').find((s) => s.startsWith('Actions.Results:'));
const [, run, job] = scope.split(':');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function count() {
  const res = await fetch(`${origin.replace(/\/?$/, '/')}twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ workflow_run_backend_id: run, workflow_job_run_backend_id: job }),
  });
  const body = await res.json();
  return (body.artifacts || []).filter((a) => a.name === (process.env.PROBE_NAME || 'github-pages')).length;
}

(async () => {
  const t0 = Date.now();
  const seen = [];
  let last = -1;
  for (let i = 0; Date.now() - t0 < 10000; i++) {
    const n = await count();
    if (n !== last) { seen.push(`${Date.now() - t0} ms: ${n}`); last = n; }
    await sleep(100);
  }
  console.log(`github-pages artifacts as the service answers them, from the end of the upload: ${seen.join('  ->  ')}`);
})().catch((err) => { console.log(`probe failed: ${err.stack}`); process.exit(1); });
