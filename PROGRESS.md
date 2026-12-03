# 1.22.4 CI reliability: paused by the owner

Branch work/e2e-r1224-ci. Nothing released, tagged, merged or published. All runs cancelled.

## Causes found
1. Publish site: it runs npm test on ubuntu, Test runs on windows. desktop/src/arrival.js `usable()` used path.isAbsolute, false for 'D:\Saves' on Linux (run 47211729847, tests/arrival.test.js:45). Not the node version (probe 47216520054: ubuntu node 22 and 24 both failed before the fix). Fix: path.win32 in usable(). Probe 47220278208 npm test passes on ubuntu node 22 and 24.
2. Pages deploy: the artifact list is eventually consistent (probe: 6 of 30 uploads listed 0 for up to 1.4 s, flapping 0/1). Runs 47212474067 attempt 1 and 47213817187 saw "Found 0". "Found 2" in attempt 2 of 47212474067 was attempt 1's artifact, since the list is per run. Fix in deploy/pages-static.yml (copied by publish-site.js): artifact named per run_attempt, three deploy tries with sleeps. Not testable without publishing.
3. arrival-big-tree-quiet: real cost, not noise. Failing runs: control 0.02 to 0.03 s, Desktop 1.66 to 1.75 s. Run 47216610357: the main process paid it (main 1.52 s, renderer/gpu/utility 0.00). Plain node recursive watch of 3000 files: about 0.2 s on D:, 0.5 s on the C: Desktop (probe). Handler JS is 1 to 3 ms, so the cost is native event delivery (about 2500 events), about 3x higher inside Electron. No fix yet. Options: back off to a non-recursive watch when events burst, or fewer events. The gate was already raised from 0.5 to 1.5 in 6a27c42, and 1.45 to 1.77 spans it, so the gate sits in the runner variance band. Do not loosen without a decision.
4. verify-web: momentum rest window: time to rest measured 6.0 to 7.25 s after a long scroll (nominal 6.5 s); the check waited a fixed 7 s. No scroll, resize or layout shift events, and only momentum.js animation callbacks, in the window: mask3d spin is not the cause. Fix in 27-momentum.js: wait for rest, gate time to rest under 9 s. Scroll cue: a 0.9 to 1.0 s long frame from mask3d.js (mask build) at the start of the glide delays it (GSAP lag smoothing). Fix attempt: mask3d.src.js start() delays builds until 250 ms after the last scroll (max 4 s), and the check now fails on any frame of 500 ms or more.

## State of the last attempt (commit 98868be)
Run 47220969015 (motion,momentum x6) FAILED on the new "no long frame" check in 4 of 6 rounds, with longest frames 1.4 to 1.75 s from mask3d.js. The scroll deferral did not remove the stall: the stall comes mid-glide, so it is probably not the build mounted via start() but the first draw of a data-points mask (shader compile) or a mask becoming visible. Next: find which mask and call (LoAF scripts show only mask3d.js durations), and compile or draw it ahead when the page is not scrolling (e.g. warm the shared renderer's shaders at mount), then rerun.
Also still to do: item 3 fix, three green repeats per item, remove the probe (.github/workflows/ci-probe-r1224.yml, .github/probes, scripts/ci-probe), npm test with sync-shared line-ending revert.

## Uncommitted state
None except this file.
