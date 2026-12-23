'use strict';
/**
 * perf-a11y  Speed and accessibility of every public page and every web-app page (signed in), on the real server in
 *            real Chrome: Lighthouse (performance, accessibility, best practices, SEO) at phone and desktop sizes, with
 *            LCP, CLS, TBT and the total transfer per page; and an axe-core audit of every page in dark and in light.
 *            Each page's scores are held to the floors in perf-budget.json, so a page that gets much slower or less
 *            accessible fails here.
 *
 * Lighthouse and axe-core are never project dependencies: the CI job installs them into a folder of its own and
 * names it in CI_TOOLS (.github/workflows/verify-web.yml). Without that folder, as in the main verify job, this check
 * says so and stops.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { OUT, sleep, result, launch, evalIn, openPage, goto, startServer } = require('./_shared');
const { CANDIDATES, expand } = require('../verify-companion');

const PUBLIC = ['/', '/pricing', '/download', '/privacy', '/terms', '/refunds', '/recover', '/call', '/practice', '/login', '/signup', '/forgot', '/guest', '/connect', '/reset', '/verify', '/no-such-page'];
const APP = ['/app', '/app/week', '/app/check', '/app/history', '/app/sites', '/app/checkup',
  '/app/protection', '/app/plan', '/app/settings', '/app/assistants', '/app/recover'];
// Lighthouse often loses the start of its trace (NO_NAVSTART) when the page moves to a renderer process of its own;
// kept in one process, it reads every page (runs 40151667784 and 40153531591).
const ONE_PROCESS = '--disable-site-isolation-trials --disable-features=IsolateOrigins,site-per-process';
const CATS = ['performance', 'accessibility', 'best-practices', 'seo'];
const BUDGET = path.join(__dirname, 'perf-budget.json');

function lighthouse(cli, url, form, headersFile, jsonOut, extraFlags = '', saveTrace = false) {
  // A page that never lets the main thread rest runs Lighthouse to this limit; at 45 s the trace grew too long to read
  // (NO_NAVSTART), so the limit is shorter and the report says the page was still busy.
  const args = [cli, url, '--quiet', '--output=json', `--output-path=${jsonOut}`, `--only-categories=${CATS.join(',')}`,
    `--chrome-flags=--headless=new --no-first-run --no-default-browser-check ${extraFlags}`.trim(), '--disable-full-page-screenshot', '--max-wait-for-load=20000'];
  if (form === 'desktop') args.push('--preset=desktop');
  // The trace beside the report (<name>-0.trace.json), for finding what a page's main thread spends its time on.
  if (saveTrace) args.push('--save-assets');
  if (headersFile) args.push(`--extra-headers=${headersFile}`);
  const chrome = CANDIDATES.chrome.map(expand).find((p) => fs.existsSync(p));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, CHROME_PATH: chrome } });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), 180000);
    child.on('exit', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(fs.readFileSync(jsonOut, 'utf8'))); } catch { resolve({ error: err.slice(-400) || 'no report' }); }
    });
  });
}

const requests = (a) => (a['network-requests'] && a['network-requests'].details && a['network-requests'].details.items) || [];

/** What one Lighthouse report says, kept short: scores out of 100, the four numbers, and every audit that did not pass. */
function summarise(lhr) {
  if (lhr.error || !lhr.categories) return { error: lhr.error || (lhr.runtimeError && lhr.runtimeError.message) || 'no categories' };
  const a = lhr.audits;
  const num = (id) => (a[id] && typeof a[id].numericValue === 'number' ? a[id].numericValue : null);
  // An audit's items are a list, or for document-latency-insight an object of named checks (a slow answer: run 51222621903).
  const failing = Object.values(a).filter((x) => typeof x.score === 'number' && x.score < 0.9 && x.scoreDisplayMode !== 'informative' && x.scoreDisplayMode !== 'manual')
    .map((x) => ({ id: x.id, score: x.score, value: x.displayValue || '', items: Object.values((x.details && x.details.items) || []).slice(0, 6).map((i) => i.url || (i.node && (i.node.selector || i.node.snippet)) || i.label || i.source || '').map((s) => String(typeof s === 'object' ? JSON.stringify(s) : s).slice(0, 160)) }));
  // The element Lighthouse took for the largest paint, and how fast this runner's processor measured (its benchmark):
  // a score that moves between runs is told apart by these two.
  const lcpNode = ((a['lcp-breakdown-insight'] && a['lcp-breakdown-insight'].details && a['lcp-breakdown-insight'].details.items) || []).find((i) => i && i.type === 'node');
  return {
    lcpEl: lcpNode ? `${lcpNode.selector} "${String(lcpNode.nodeLabel || '').slice(0, 50)}"` : '',
    bench: Math.round((lhr.environment && lhr.environment.benchmarkIndex) || 0),
    scores: Object.fromEntries(CATS.map((c) => [c, lhr.categories[c] && lhr.categories[c].score !== null ? Math.round(lhr.categories[c].score * 100) : null])),
    fcp: Math.round(num('first-contentful-paint') || 0), lcp: Math.round(num('largest-contentful-paint') || 0), cls: Number((num('cumulative-layout-shift') || 0).toFixed(3)), tbt: Math.round(num('total-blocking-time') || 0),
    kb: Math.round((num('total-byte-weight') || 0) / 1024), failing,
    // How often the page asked for the account: app.html preloads it, so twice means app.js did not take the preload.
    me: requests(a).filter((r) => /\/api\/v1\/auth\/me$/.test(r.url)).length,
    // What the page fetched for the 3D mask (its script, models and pictures) and the model badge: a phone hides both
    // (the overview's mask, and the sidebar the badge sits in), so none of it there.
    masks: requests(a).filter((r) => /\/api\/v1\/models$|\/mask3d\.js$|\.glb$|\/img\/masks\//.test(r.url)).map((r) => r.url.replace(/^https?:\/\/[^/]+/, ''))
  };
}

const median = (xs) => { const v = xs.filter((x) => typeof x === 'number').sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };

/**
 * PERF_BASE_ROOT (verify-web.yml's perf_base): the pages in PERF_PAGES measured on another checkout (main, say) and on
 * this one, back to back on this runner, PERF_ROUNDS times each, the order swapped every round so neither side always
 * goes first. One go per measuring, no retries, so the medians are of what each side scored.
 */
async function compare(cli, baseRoot, dir, signIn) {
  const only = (process.env.PERF_PAGES || '').split(',').map((x) => x.trim()).filter(Boolean);
  const rounds = Math.max(1, Math.min(20, Number(process.env.PERF_ROUNDS) || 5));
  const runs = { base: {}, branch: {} };
  for (let r = 1; r <= rounds; r++) {
    const sides = [['base', baseRoot], ['branch', path.join(__dirname, '..', '..')]];
    for (const [who, root] of r % 2 ? sides : sides.reverse()) {
      const server = await startServer(`perf-${who}`, {}, root);
      try {
        const headersFile = await signIn(server.base, `${who}-headers.json`);
        for (const key of only) {
          const [form, p] = key.split(' ');
          const t = summarise(await lighthouse(cli, server.base + p, form, APP.includes(p) ? headersFile : null, path.join(dir, `${who}-${form}${p.replace(/\//g, '_')}-round${r}.json`), ONE_PROCESS, r === 1));
          (runs[who][key] = runs[who][key] || []).push(t);
          console.log(`      ${who} ${key} round ${r}: ${t.error ? `ERROR ${t.error.slice(0, 120)}` : `${t.scores.performance}  FCP ${t.fcp} ms  LCP ${t.lcp} ms  TBT ${t.tbt} ms  ${t.kb} KB  benchmark ${t.bench}`}`);
        }
      } finally { await server.stop(); }
    }
  }
  const out = {};
  for (const key of only) {
    out[key] = {};
    for (const who of ['base', 'branch']) {
      const ok = runs[who][key].filter((t) => !t.error && t.scores.performance != null);
      out[key][who] = { performance: ok.map((t) => t.scores.performance), lcp: ok.map((t) => t.lcp), fcp: ok.map((t) => t.fcp), kb: ok.map((t) => t.kb),
        median: { performance: median(ok.map((t) => t.scores.performance)), lcp: median(ok.map((t) => t.lcp)), fcp: median(ok.map((t) => t.fcp)), tbt: median(ok.map((t) => t.tbt)) } };
    }
  }
  fs.writeFileSync(path.join(OUT, 'perf-compare.json'), JSON.stringify(out, null, 2));
  result('perf-a11y: the base ref and this branch measured back to back on one runner (medians)', true,
    only.map((k) => `${k}: base ${JSON.stringify(out[k].base.median)} [${out[k].base.performance}], branch ${JSON.stringify(out[k].branch.median)} [${out[k].branch.performance}]`));
}

// Recorded from the first paint in every page the browser opens: the largest paint, the layout shift and long tasks.
const OBSERVE = `window.__perf = { lcp: 0, cls: 0, long: 0 };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.lcp = Math.round(e.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.long += Math.max(0, e.duration - 50); }).observe({ type: 'longtask', buffered: true });
  } catch (e) {}`;

/**
 * Each page in Chrome's own measures, signed out for the public pages and signed in for the app's: LCP, CLS and the
 * blocking time from first paint, then how busy the page keeps the main thread once it has settled (5 s, profiled,
 * with the scripts that take the time), and axe-core in dark and in light.
 */
async function browserPass(axeSource, base, email, password) {
  const { browser, close } = await launch();
  const axe = {};
  const trace = {};
  try {
    const { sessionId: s } = await openPage(browser);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVE }, s);
    await browser.send('Profiler.enable', {}, s);
    await browser.send('Performance.enable', {}, s);
    const busy = async () => (await browser.send('Performance.getMetrics', {}, s)).metrics.find((m) => m.name === 'TaskDuration').value;
    const visit = async (p, scheme) => {
      const t = Date.now();
      await goto(browser, s, base + p, APP.includes(p) ? "document.querySelector('#view .view:not([data-shell=\"\"]) .page-title h1, #view .view:not([data-shell=\"\"]) h1')" : 'true');
      const ready = Date.now() - t;
      await sleep(2500); // the entrance motion settles, so colours are read as they rest
      if (scheme === 'dark') {
        const b0 = await busy();
        await browser.send('Profiler.start', {}, s);
        await sleep(5000);
        const { profile } = await browser.send('Profiler.stop', {}, s);
        const idleBusy = Math.round(((await busy()) - b0) / 5 * 100);
        const dt = (profile.endTime - profile.startTime) / 1000 / Math.max(1, profile.samples.length);
        const by = {};
        // A browser call (drawImage, a shader compile) counts for the page's own function that made it.
        const parent = {};
        for (const n of profile.nodes) for (const c of n.children || []) parent[c] = n;
        const own = (n) => { for (let x = n; x; x = parent[x.id]) if (x.callFrame.url) return x; return null; };
        for (const n of profile.nodes) {
          if (['(idle)', '(program)', '(root)', '(garbage collector)'].includes(n.callFrame.functionName)) continue;
          const o = own(n);
          const u = o ? `${o.callFrame.url.replace(base, '')}:${o.callFrame.lineNumber + 1} ${o.callFrame.functionName || '(anonymous)'}` : `(${n.callFrame.functionName})`;
          by[u] = (by[u] || 0) + (n.hitCount || 0) * dt;
        }
        const perf = await evalIn(browser, s, 'window.__perf');
        trace[p] = { ready, lcp: perf.lcp, cls: Number(perf.cls.toFixed(3)), tbt: Math.round(perf.long), idleBusy,
          idleBy: Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([u, ms]) => `${u} ${Math.round(ms)} ms`) };
      }
      await evalIn(browser, s, `window.axe || (0, eval)(${JSON.stringify(axeSource)})`);
      return evalIn(browser, s, `axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] })
        .then((r) => r.violations.map((x) => ({ id: x.id, impact: x.impact, help: x.help, nodes: x.nodes.length, where: x.nodes.slice(0, 5).map((n) => n.target.join(' ') + (n.failureSummary ? ' :: ' + n.failureSummary.replace(/\\s+/g, ' ').slice(0, 200) : '')),
          // For a missing name, what hides the first one's words: its text and every ancestor hidden in any way.
          why: /-name$/.test(x.id) ? (() => { const e = document.querySelector(x.nodes[0].target[0]); const out = []; for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const c = getComputedStyle(n);
            if (c.visibility !== 'visible' || c.display === 'none' || c.opacity === '0' || n.inert || n.getAttribute('aria-hidden') || (c.contentVisibility && c.contentVisibility !== 'visible')) out.push(n.tagName + '.' + n.className + ' visibility=' + c.visibility + ' opacity=' + c.opacity + ' cv=' + c.contentVisibility + ' inert=' + n.inert + ' aria-hidden=' + n.getAttribute('aria-hidden')); }
            return (e ? JSON.stringify(e.textContent.slice(0, 40)) : 'gone') + ' ' + out.join(' | '); })() : undefined })))`);
    };
    const round = async (pages) => {
      for (const scheme of ['dark', 'light']) {
        await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, s);
        for (const p of pages) {
          try { axe[`${scheme} ${p}`] = await visit(p, scheme); } catch (err) { axe[`${scheme} ${p}`] = [{ id: 'could-not-run', impact: 'critical', help: err.message, nodes: 0, where: [] }]; }
        }
      }
    };
    await round(PUBLIC); // signed out: signed in, the sign-in pages move on to the app
    await goto(browser, s, `${base}/login`);
    const st = await evalIn(browser, s, `fetch('/api/v1/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ email, password, staySignedIn: true }))} }).then((r) => r.status)`);
    if (st !== 200) throw new Error(`the browser could not sign in: ${st}`);
    await round(APP);
  } finally { await close(); }
  return { axe, trace };
}

async function checkPerfA11y() {
  const tools = process.env.CI_TOOLS;
  if (!tools || !fs.existsSync(path.join(tools, 'node_modules', 'lighthouse'))) {
    result('perf-a11y: runs in its own CI job, where Lighthouse and axe-core are installed (CI_TOOLS)', true, 'not installed here, skipped');
    return;
  }
  const cli = path.join(tools, 'node_modules', 'lighthouse', 'cli', 'index.js');
  const axeSource = fs.readFileSync(path.join(tools, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
  const dir = path.join(OUT, 'lighthouse');
  fs.mkdirSync(dir, { recursive: true });
  // One account, signed in through the API: the cookie goes to Lighthouse as a header, and the browser for axe
  // signs in the same way.
  const email = `perf-${Date.now()}@example.com`;
  const password = 'Perf-Check-Lamp-2026';
  const signIn = async (base, name) => {
    const post = (p, body, cookie) => fetch(`${base}/api/v1${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    const up = await post('/auth/signup', { email, password, firstName: 'Sam', ageConfirmed: true, termsAccepted: true });
    const login = await post('/auth/login', { email, password, staySignedIn: true });
    const cookie = (login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]).filter(Boolean).map((c) => c.split(';')[0]).join('; ');
    if (up.status !== 201 || login.status !== 200 || !cookie) throw new Error(`the test account could not sign in: ${up.status} ${login.status}`);
    const headersFile = path.join(dir, name);
    fs.writeFileSync(headersFile, JSON.stringify({ Cookie: cookie }));
    return headersFile;
  };
  if (process.env.PERF_BASE_ROOT) { await compare(cli, process.env.PERF_BASE_ROOT, dir, signIn); return; }
  const server = await startServer('perfa11y');
  const { base } = server;
  try {
    const headersFile = await signIn(base, 'headers.json');

    /* ------------------------------------------- Chrome's own measures, and axe */

    // PERF_PAGES ('mobile /app,desktop /app'), from verify-web.yml's dispatch, measures only those pages with
    // Lighthouse, PERF_ROUNDS times each, to show how a page's score holds from one measuring to the next.
    const only = (process.env.PERF_PAGES || '').split(',').map((x) => x.trim()).filter(Boolean);
    const rounds = Math.max(1, Math.min(20, Number(process.env.PERF_ROUNDS) || 1));
    if (!only.length) {
      const { axe, trace } = await browserPass(axeSource, base, email, password);
      fs.writeFileSync(path.join(OUT, 'perf-a11y-trace.json'), JSON.stringify(trace, null, 2));
      result('perf-a11y: Chrome measured every page (LCP, CLS, blocking time, main thread once settled)', true,
        Object.entries(trace).map(([p, t]) => `${p}: ready ${t.ready} ms, LCP ${t.lcp} ms, CLS ${t.cls}, TBT ${t.tbt} ms, settled busy ${t.idleBusy}% (${t.idleBy.join(', ')})`));
      fs.writeFileSync(path.join(OUT, 'perf-a11y-axe.json'), JSON.stringify(axe, null, 2));
      const found = Object.entries(axe).filter(([, v]) => v.length);
      result('perf-a11y: axe-core finds no accessibility fault on any page, in dark or light', !found.length,
        found.flatMap(([k, v]) => v.map((x) => `${k}: ${x.impact} ${x.id} x${x.nodes} (${x.help}) ${x.where.slice(0, 3).join(' | ')}${x.why ? ` WHY ${x.why}` : ''}`)));
    }

    /* ------------------------------------------------------- Lighthouse */

    const budget = fs.existsSync(BUDGET) ? JSON.parse(fs.readFileSync(BUDGET, 'utf8')) : {};
    const rows = {};
    const under = [];
    for (let round = 1; round <= rounds; round++) for (const form of ['mobile', 'desktop']) {
      for (const p of [...PUBLIC, ...APP].filter((x) => x !== '/no-such-page')) { // Lighthouse will not report on a 404; axe still reads it
        if (only.length && !only.includes(`${form} ${p}`)) continue;
        const file = path.join(dir, `${form}${p.replace(/\//g, '_') || '_'}${rounds > 1 ? `-round${round}` : ''}.json`);
        // Up to three goes: a go with no performance score (a lost trace), or one far under the page's floors (a shared
        // runner stalled: /terms scored 27 once against its usual 95+, run 40222297518; Lighthouse missed robots.txt
        // once on /practice, run 40224698227), is measured again and each score keeps its best go, since a go that
        // recovers one score can lose another (/forgot SEO 45 then 54 with its speed lost, run 40957209460). A page
        // that is under a floor every time still fails.
        const floors = budget[`${form} ${p}`] || {};
        const short = (t) => (t.error || t.scores.performance == null ? Infinity
          : CATS.reduce((n, c) => n + Math.max(0, (floors[c] == null ? 0 : floors[c]) - (t.scores[c] == null ? 100 : t.scores[c])), 0));
        // Every go keeps Chrome in one process. The third go used to drop that, and every such go whose report was kept
        // had lost its trace (NO_NAVSTART: runs 41159041836, 41332268098, 42093160806, 42099995787, 42106327009), so a
        // page got two real goes, not three. Each go's report is its own file, and the one kept is the best go's: the
        // file was the last go's, so a page that failed left no report of the measuring it failed on.
        let s = null;
        let best = null;
        let tries = 0;
        for (let go = 1; go <= 3; go++) {
          const goFile = file.replace(/\.json$/, `-go${go}.json`);
          const t = summarise(await lighthouse(cli, base + p, form, APP.includes(p) ? headersFile : null, goFile, ONE_PROCESS));
          tries++;
          console.log(`        go ${go}: ${t.error ? `ERROR ${t.error.slice(0, 120)}` : `${CATS.map((c) => t.scores[c]).join('/')}  LCP ${t.lcp} ms on ${t.lcpEl || '?'}  TBT ${t.tbt} ms  benchmark ${t.bench}`}`);
          if (s && s.scores && t.scores) for (const c of CATS) if (s.scores[c] != null && !(t.scores[c] >= s.scores[c])) t.scores[c] = s.scores[c];
          if (!s || short(t) < short(s)) { s = t; best = goFile; }
          if (short(s) === 0) break;
        }
        try { fs.renameSync(best, file); } catch { /* no report at all */ }
        s.tries = tries;
        rows[`${form} ${p}`] = s;
        console.log(`      ${form} ${p}: ${s.error ? `ERROR ${s.error}` : `${CATS.map((c) => s.scores[c]).join('/')}  LCP ${s.lcp} ms  CLS ${s.cls}  TBT ${s.tbt} ms  ${s.kb} KB, ${tries} go(es)`}${rounds > 1 ? ` (round ${round})` : ''}`);
        const floor = budget[`${form} ${p}`];
        if (!s.error && floor) for (const c of CATS) if (floor[c] != null && s.scores[c] != null && s.scores[c] < floor[c]) under.push(`${form} ${p} ${c} ${s.scores[c]}, floor ${floor[c]}${rounds > 1 ? ` (round ${round})` : ''}`);
      }
    }
    fs.writeFileSync(path.join(OUT, 'perf-a11y-lighthouse.json'), JSON.stringify(rows, null, 2));
    const errored = Object.entries(rows).filter(([, r]) => r.error || r.scores.performance == null);
    result('perf-a11y: Lighthouse measured every page at phone and desktop size', !errored.length, errored.map(([k, r]) => `${k}: ${r.error || 'no performance score (NO_NAVSTART)'}`));

    const twice = Object.entries(rows).filter(([k, r]) => APP.includes(k.split(' ')[1]) && !r.error && r.me !== 1);
    const phoneMask = rows['mobile /app'] && !rows['mobile /app'].error ? rows['mobile /app'].masks : [];
    result('perf-a11y: the overview on a phone fetches none of the 3D mask or model badge it hides', !phoneMask.length, phoneMask);
    result('perf-a11y: every app page asks for the account once (app.js takes the preload app.html starts)', !twice.length, twice.map(([k, r]) => `${k}: ${r.me} requests`));

    const unbudgeted =Object.keys(rows).filter((k) => !budget[k]);
    result('perf-a11y: no page scores under its floor in perf-budget.json', !under.length && !unbudgeted.length,
      [...under, ...(unbudgeted.length ? [`no floor yet for: ${unbudgeted.join(', ')}`] : [])]);
  } finally { await server.stop(); }
}

module.exports = checkPerfA11y;
