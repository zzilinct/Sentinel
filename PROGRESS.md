# r1221-desk (branch work/e2e-r1221-desk, from 1.22.0 a34c8e7). Not merged, not released.

## 1. arrival-big-tree-quiet (3000 small files on the Desktop)
Finding (runs 46554870851, 46556597372, 46557996007): the main process's JavaScript was 99.9 % idle during the burst
(about 11 ms of JS), yet one thread spent 2.0 to 2.2 s. With Sentinel's folder watches stopped the same files cost
nothing extra. The cost is Windows reporting every change under a recursively watched tree and waking the listener for
each, though the filter threw each one away. A bare node process on the same files: about 0.4 s (files made fast, so
events batch); made one by one, as the test does, each report is its own wake-up. Moving the recursive watch to a
worker thread did not help (the thread itself burned 2 s). The JS filter, coalescing and per-event allocations are
not the cause.

Design now: `desktop/src/arrival-worker.js` watches only the folder itself (not recursive). A change to a subfolder
that goes quiet for 3 s (at most 20 s after it began) makes the worker read that folder (max 4 deep, 5000 entries,
off the main thread) and pass on programs, installers and scripts whose creation time is since the change began, still
through the per-minute allowances (`nestedAccepted`). `arrival.watch` keeps its API; a folder that cannot be watched
now reports through onError a moment later instead of throwing (defense.js drops its label).

Coverage gap: a program written into an already existing folder two or more levels below the watched folder, when
nothing changes the watched folder's own entries, is not seen. Unpacking an archive into a fresh folder, or a folder
gaining new entries, is seen (checks arrival-unpacked, -scripts, -text-ignored pass).

CPU (extra over the same files in an unwatched folder, per round):
- before (1.22.0): 1.02, 2.17, 1.73 s on earlier runs; 1.30, 1.50, about 1.4 s profiled; gate 1.5 s
- worker only, still recursive: 1.48, 1.66 s
- new design, 3 profiled rounds (run 46559565669): -0.19, 0.09 (round 1's control was noisy); full run
  46561174078: 0.03 s
- gate set to 0.5 s: worst 0.09 + 0.4 s for the runner's noise.

## 2. reader-cost roblox-read ("0 messages")
Not reproduced, so not fixed. The arrival burst is not in that job (reader-cost is its own job), so it cannot starve it.
In 3 cold-start rounds (run 46554870851) the reader was ready 0.9 to 2.0 s after starting, first answer 1.2 to 2.7 s
after Roblox came to the front. Run 46543368994's screenshot shows the chat on screen and the reader running by
00:19; leading hypothesis (unproven): a first look judged the chat closed and the retry waits 5 s or longer. Added
log lines (numbers only): Roblox in front, reader starting, reader ready N ms, first answer N ms after it came to the
front, Roblox chat box open or closed. Next failure will say which. reader-cost now takes -Repeat (cold rounds).

## Tooling added
scripts/e2e-prof.js, e2e-watch-bench.js; desktop-core-qa.ps1 -Focus bigtree (profile, per-thread CPU, watches-stopped
window); workflow input `focus`.

## Runs
46554870851 diagnostic, 46556597372 worker only, 46557996007 threads and unwatched window, 46559565669 new design x3,
46561174078 full: all green except `look` (taskbar-live-sapphire/rose/teal colour checks, a part this branch does not
touch).

## Changelog
Folder watching for new downloads no longer costs the computer processor time while thousands of small files are made.
Chat safety writes when Roblox came to the front and when its first read happened to the log, numbers only.
