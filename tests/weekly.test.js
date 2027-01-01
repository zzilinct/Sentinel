'use strict';
// The week's live scanning time, used up and back: known dangers still bring their warning, the person is told once,
// the new week is noticed after a sleep or a changed clock, and no minute is counted while nobody is there.
// The clock is made up, and nothing is started: the page reader and the app beside the server are stand-ins.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const cp = require('node:child_process');
const { startApp, client } = require('./fixtures');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const MONDAY = Date.UTC(2031, 0, 6);          // 00:00 UTC, the start of a week
const BAD = 'https://paypa1-secure-login.com/sign-in';   // on Sentinel's own list (server/lib/scan/lists.js)
const PLAIN = 'https://garden-shop.example/';
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/* --------------------------------------------------------- the server */

let app;
test.before(async () => { app = await startApp(); });
test.after(() => { delete process.parentPort; app.server.close(); });

let n = 0;
async function person() {
  const c = client(app.base);
  const who = { email: `weekly${++n}_${Math.random().toString(36).slice(2)}@example.com`, password: 'Correct-Horse-42' };
  assert.equal((await c.post('/api/v1/auth/signup', { ...who, firstName: 'Test', ageConfirmed: true, termsAccepted: true })).status, 201);
  assert.equal((await c.post('/api/v1/auth/login', who)).status, 200);
  const { id } = (await c.get('/api/v1/auth/me')).data.user;
  const { db } = require('../server/lib/db');
  return {
    c, id,
    visit: (url, more = {}) => c.post('/api/v1/live/visit', { url, ...more }),
    used: () => require('../server/lib/plans').fastMinutesUsed(id),
    /** `count` minutes used from `from` on, never the current one: a minute already counted stays usable. */
    use(from, count) {
      const now = Math.floor(Date.now() / MIN);
      for (let m = Math.ceil(from / MIN), left = count; left; m++) if (m !== now) { db.prepare('INSERT OR IGNORE INTO fast_minutes (user_id, minute) VALUES (?, ?)').run(id, m); left--; }
    }
  };
}
const weekStart = () => require('../server/lib/plans').weekStart();

test('used up: the refusal still names a site on the lists, and says nothing about any other', async () => {
  const p = await person();
  p.use(weekStart(), 15);
  const bad = await p.visit(BAD);
  assert.equal(bad.status, 429);
  assert.equal(bad.data.error.code, 'live_hours_exhausted');
  assert.equal(bad.data.error.known.overall.badge, 'red');
  assert.ok(bad.data.error.resetsAt > Date.now());
  for (const url of [PLAIN, 'https://paypal.com.account-verify.example/login']) {
    const r = await p.visit(url);
    assert.equal(r.status, 429);
    assert.equal(r.data.error.known, undefined, `${url} is judged only while there is time`);
  }
  assert.equal(p.used(), 15);
  // What the person decided about a site holds here too.
  const { db } = require('../server/lib/db');
  const rule = db.prepare('INSERT INTO overrides (user_id, host, action, created_at) VALUES (?, ?, ?, ?)');
  rule.run(p.id, 'garden-shop.example', 'block', Date.now());
  rule.run(p.id, 'paypa1-secure-login.com', 'allow', Date.now());
  assert.equal((await p.visit(PLAIN)).data.error.known.overall.label, 'Blocked by you');
  assert.equal((await p.visit(BAD)).data.error.known, undefined);
});

test('minutes counted while the clock was ahead do not fill the real week', async () => {
  const p = await person();
  p.use(weekStart() + 400 * DAY, 15);
  assert.equal(p.used(), 0);
  assert.equal((await p.visit(PLAIN)).status, 200);
});

test('nobody at the computer: pages are checked and no minute is counted; someone there: it is', async () => {
  const p = await person();
  const port = new EventEmitter();
  let there = false;
  port.postMessage = (m) => { if (m.type === 'there') setImmediate(() => port.emit('message', { data: { type: 'there', id: m.id, there } })); };
  process.parentPort = port;
  for (const [i, url] of [BAD, `${PLAIN}?1`, `${PLAIN}?2`].entries()) {
    const r = await p.visit(url);
    assert.equal(r.status, 200);
    if (!i) assert.equal(r.data.verdict.overall.badge, 'red', 'still protected');
  }
  assert.equal((await p.c.post('/api/v1/live/batch', { urls: [PLAIN] })).status, 200);
  assert.equal(p.used(), 0, 'a page that reloads itself on a locked computer uses nothing up');
  there = true;
  assert.equal((await p.visit(PLAIN)).status, 200);
  assert.ok(p.used() >= 1);
  // An app that does not answer is not waited for, and the minute counts as it always did.
  const q = await person();
  port.postMessage = () => {};
  assert.equal((await q.visit(PLAIN)).status, 200);
  assert.ok(q.used() >= 1);
  delete process.parentPort;
});

test('the app answers from Windows: idle for a minute, locked, or another program in front is nobody there', () => {
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8');
  const at = src.indexOf('function someoneThere()');
  const ask = (state, front) => new Function('powerMonitor', 'browsers', `${src.slice(at, src.indexOf('\n}', at) + 2)}; return someoneThere();`)({ getSystemIdleState: (s) => { assert.equal(s, 60); return state; } }, { inFront: () => front });
  assert.equal(ask('active', 'chrome'), true);
  assert.equal(ask('active', undefined), true, 'not known: counted');
  assert.equal(ask('active', null), false);
  assert.equal(ask('idle', 'chrome'), false);
  assert.equal(ask('locked', 'chrome'), false);
});

/* ------------------------------------------------------ the app's side */

// Loaded as on Windows wherever the test runs, with a reader that is never started.
const readers = [];
const realSpawn = cp.spawn;
cp.spawn = () => {
  const r = new EventEmitter();
  Object.assign(r, { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { write: (l) => r.told.push(l.trim()) }), told: [], kill() { r.killed = true; }, say: (m) => r.stdout.emit('data', Buffer.from(`${JSON.stringify(m)}\n`)) });
  readers.push(r);
  return r;
};
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
const watch = require('../desktop/src/watch.js');
Object.defineProperty(process, 'platform', platform);
cp.spawn = realSpawn;

const nextMonday = (t) => MONDAY + (Math.floor((t - MONDAY) / (7 * DAY)) + 1) * 7 * DAY;

/** Live scanning at `now`, with the week's 15 minutes used up until the next Monday of whatever the clock says. */
async function scanning(t, now, { mode = 'fast', delicate = null } = {}) {
  t.mock.method(fs, 'writeFileSync', () => {});
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  // The minute's look counts real minutes, whatever is done to the clock: run by hand.
  const every = new Set();
  t.mock.method(globalThis, 'setInterval', (run, ms) => { const i = { run, ms }; every.add(i); return i; });
  t.mock.method(globalThis, 'clearInterval', (i) => { every.delete(i); });
  const spentWeek = nextMonday(now);
  const seen = { asked: [], threats: [], verdicts: [], unchecked: [], told: [], marks: [], log: [], mode, delicate };   // delicate: { used, limit } on a plan that has it
  const d = () => seen.delicate || { used: 0, limit: 0 };
  const left = () => d().used < d().limit;
  const spent = () => nextMonday(Date.now()) === spentWeek && !(seen.mode === 'delicate' && left());
  watch.init({
    origin: 'http://127.0.0.1:1', enabled: () => true, getToken: () => 'x', mode: () => seen.mode,
    api: async (path, body) => {
      if (path.endsWith('/auth/me')) return { plan: { features: { liveFast: true } }, week: { resetsAt: nextMonday(Date.now()) }, usage: { fastMinutes: { used: seen.meUsed || 0, limit: 15 }, liveMinutes: d() } };
      seen.asked.push(path.replace('/api/v1/live/', ''));
      const red = { overall: { badge: 'red', label: 'Confirmed scam' }, threats: {}, reasons: [] };
      if (spent()) throw Object.assign(new Error('used up'), { status: 429, code: 'live_hours_exhausted', resetsAt: spentWeek, ...(left() ? { left: 'delicate' } : {}), ...(body.url === BAD ? { known: red } : {}) });
      const clean = { overall: { badge: null, label: 'No issues found' }, threats: {}, reasons: [] };
      return path.endsWith('/batch') ? { byUrl: Object.fromEntries(body.urls.map((u) => [u, clean])), mode: 'fast' } : { verdict: body.url === BAD ? red : clean, mode: 'fast' };
    },
    onThreat: (x) => seen.threats.push(x.url), onVerdict: (v) => seen.verdicts.push(v.badge), onUnchecked: (s) => seen.unchecked.push(s),
    onSpent: (s) => seen.told.push(s), onMarks: (m) => seen.marks.push(m.marks.length), onLog: (l) => seen.log.push(l)
  });
  await settle();
  const reader = readers.at(-1);
  reader.say({ ready: true });
  t.after(() => watch.stop(null, true));
  return {
    seen, reader, spentWeek,
    minute: async () => { t.mock.timers.setTime(Date.now() + MIN); for (const i of [...every]) { assert.equal(i.ms, MIN); i.run(); } await settle(); },
    open: async (url, more = {}) => { reader.say({ browser: 'msedge', url, private: false, search: false, ...more }); t.mock.timers.tick(400); await settle(); },
    links: async () => { reader.say({ links: [{ u: PLAIN, x: 1, y: 1, w: 300, h: 25 }], for: 'https://www.bing.com/search?q=a', p: 0, ms: 1 }); await settle(); }
  };
}

test('used up: the reader goes on, a listed site is warned about, other pages and links wait, and it is said once', async (t) => {
  const { seen, reader, spentWeek, open, links } = await scanning(t, MONDAY + 3 * DAY);
  await open(PLAIN);
  assert.equal(reader.killed, undefined);
  assert.equal(watch.status().active, true);
  assert.equal(watch.status().spent.until, spentWeek);
  assert.match(seen.unchecked.at(-1).says, /known dangers still bring a warning.*not checked until (Sunday|Monday), January 1[23] at /);
  await open(BAD);
  assert.deepEqual(seen.threats, [BAD]);
  assert.equal(seen.verdicts.at(-1), 'red');
  await open('https://www.bing.com/search?q=a', { search: true });
  const asked = seen.asked.length;
  await links();
  assert.equal(seen.asked.length, asked, 'no link is asked about');
  assert.ok(seen.unchecked.at(-1).says, 'and the results page says why');
  await open(`${PLAIN}2`);
  assert.equal(seen.told.length, 1, 'said once');
  assert.doesNotMatch(Object.values(seen.told[0]).join(' '), /upgrade|\bPro\b|\bplan/i, 'nothing is sold');
});

test('the time runs out on a results page: its marks go and it says why', async (t) => {
  const { seen, open, links } = await scanning(t, MONDAY + 3 * DAY);
  await open('https://www.bing.com/search?q=a', { search: true });
  await links();
  assert.ok(watch.status().spent);
  assert.equal(seen.marks.at(-1), 0);
  assert.ok(seen.unchecked.at(-1).says);
});

test('a start in a used-up week knows it at once', async (t) => {
  const { seen } = await scanning(t, MONDAY + 3 * DAY);
  seen.meUsed = 15;
  await watch.restart();
  assert.ok(watch.status().spent);
  assert.equal(seen.told.length, 1);
});

test('the new week is noticed within a minute, with the same page still open', async (t) => {
  const { seen, reader, open, minute, spentWeek } = await scanning(t, MONDAY + 7 * DAY - 5 * MIN);
  await open(PLAIN);
  for (let i = 0; i < 4; i++) await minute();
  assert.ok(watch.status().spent, 'not before its time');
  await minute();
  assert.ok(Date.now() >= spentWeek);
  assert.equal(watch.status().spent, null);
  assert.equal(seen.verdicts.at(-1), null, 'the page in front is checked');
  assert.ok(reader.told.includes('reread'));
});

// A computer that slept: its clock has moved on and no timer has run.
for (const [name, from, to] of [
  ['slept over the change of week', MONDAY + 4 * DAY, MONDAY + 9 * DAY],
  ['clock put forward into another week', MONDAY + 4 * DAY, MONDAY + 30 * DAY],
  ['clock put back to an earlier week', MONDAY + 11 * DAY, MONDAY + 2 * DAY]
]) {
  test(`${name}: it starts again by itself`, async (t) => {
    const { open, minute } = await scanning(t, from);
    await open(PLAIN);
    assert.ok(watch.status().spent);
    t.mock.timers.setTime(to);
    await minute();
    assert.equal(watch.status().spent, null, 'within a minute of waking');
  });
  test(`${name}: a page opened before that minute is over is checked`, async (t) => {
    const { seen, open } = await scanning(t, from);
    await open(PLAIN);
    t.mock.timers.setTime(to);
    await open(`${PLAIN}new`);
    assert.equal(watch.status().spent, null);
    assert.equal(seen.verdicts.at(-1), null);
    assert.equal(seen.verdicts.length, 1);
  });
}

test('another time zone moves the words, never the moment', async (t) => {
  const { open, spentWeek } = await scanning(t, MONDAY + 3 * DAY);
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  process.env.TZ = 'America/Los_Angeles';
  await open(PLAIN);
  const there = watch.status().spent;
  process.env.TZ = 'Asia/Tokyo';
  const here = watch.status().spent;
  assert.equal(there.until, spentWeek);
  assert.equal(here.until, spentWeek);
  assert.match(there.back, /^Sunday, January 12 at/);
  assert.match(here.back, /^Monday, January 13 at/);
});

test('every screen of the app takes its words from there', () => {
  const read = (f) => fs.readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  const main = read('desktop/src/main.js');
  assert.match(main, /notify\(spent\.title, spent\.says,/);
  assert.match(main, /unchecked: true, \.\.\.\(spent \? \{ spent: spent\.says \}/, 'the island');
  assert.equal(main.split('pw.spent.tray').length, 3, 'the tray and its tooltip');
  assert.match(read('desktop/src/pages/overlay-page.js'), /why\.textContent = s\.spent && !s\.paused \? s\.spent/);
  const settings = read('web/assets/js/app/settings.js');
  assert.match(settings, /live\.spent \? live\.spent\.says/);
  assert.match(settings, /s2\.spent\) text\.textContent = s2\.spent\.says/);
  assert.match(settings, /liveOn && !spent, lock \|\| \(spent \? 'Paused' : 'Off'\)/, 'the marks are not called On');
});

/* ------------------------------------- one kind used up, the other not */

test('fast used up with delicate time left: the server says so, and never on Free or once both are gone', async () => {
  const p = await person();
  p.use(weekStart(), 15);
  assert.equal((await p.visit(PLAIN)).data.error.left, undefined, 'Free has no other kind');
  assert.equal((await p.c.post('/api/v1/billing/plan', { plan: 'pro' })).status, 200);
  const { limits } = (await p.c.get('/api/v1/auth/me')).data.plan;
  p.use(weekStart(), limits.fastMinutes);
  const r = await p.visit(PLAIN, { mode: 'fast' });
  assert.equal(r.status, 429);
  assert.equal(r.data.error.left, 'delicate');
  const { db } = require('../server/lib/db');
  const now = Math.floor(Date.now() / MIN);
  const put = db.prepare('INSERT INTO live_minutes (user_id, minute) VALUES (?, ?)');
  for (let m = weekStart() / MIN, n = limits.liveMinutes; n; m++) if (Math.abs(m - now) > 2) { put.run(p.id, m); n--; }
  const gone = await p.visit(PLAIN, { mode: 'fast' });
  assert.equal(gone.status, 429);
  assert.equal(gone.data.error.left, undefined);
});

test('fast alone used up: the words name it and the way to delicate; a used-up week without another kind reads as before', async (t) => {
  const { open, seen } = await scanning(t, MONDAY + 3 * DAY, { delicate: { used: 10, limit: 240 } });
  await open(PLAIN);
  const s = watch.status().spent;
  assert.match(s.title, /^Fast scanning is paused until /);
  assert.match(s.says, /^This week's fast scanning time is used up\..* Delicate scanning still has time: you can switch to it in Settings, under Scanning mode\.$/);
  assert.match(s.tray, /^fast time used up .*delicate can be chosen in Settings$/);
  assert.equal(seen.mode, 'fast', 'nothing is switched for the person');
  seen.delicate = null;
  await open(`${PLAIN}2`);
  assert.match(watch.status().spent.says, /^This week's live scanning time is used up\..*not checked until [^.]*\.$/);
  assert.match(watch.status().spent.title, /^Live scanning is paused until /);
});

test('the mode is changed while time is used up: the open page is checked at once if that mode has time', async (t) => {
  const { open, seen, reader } = await scanning(t, MONDAY + 3 * DAY, { delicate: { used: 10, limit: 240 } });
  seen.meUsed = 15;
  await open(PLAIN);
  assert.ok(watch.status().spent);
  seen.mode = 'delicate';
  await watch.modeChanged(); await settle();
  assert.equal(watch.status().spent, null);
  assert.equal(seen.verdicts.at(-1), null);
  assert.equal(seen.verdicts.length, 1);
  assert.ok(reader.told.includes('reread'));
});

test('the mode is changed and that one is used up as well: it stays paused, without a moment of "ready"', async (t) => {
  const { open, seen } = await scanning(t, MONDAY + 3 * DAY, { delicate: { used: 240, limit: 240 } });
  seen.meUsed = 15;
  await open(PLAIN);
  const asked = seen.asked.length;
  seen.mode = 'delicate';
  await watch.modeChanged(); await settle();
  assert.ok(watch.status().spent);
  assert.equal(seen.asked.length, asked);
  assert.equal(seen.told.length, 1);
});

test('fast used up on Tuesday and delicate on Friday are two notices, each said once', async (t) => {
  const { open, seen } = await scanning(t, MONDAY + DAY, { delicate: { used: 10, limit: 240 } });
  seen.meUsed = 15;
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8');
  const at = src.indexOf('onSpent: (spent) => {');
  const kept = {}, notes = [];
  const say = new Function('store', 'notify', 'showWindow', `return { ${src.slice(at, src.indexOf('\n    },', at) + 6)} }.onSpent;`)(
    { get: (k, d) => (k in kept ? kept[k] : d), set: (k, v) => { kept[k] = v; } }, (title) => notes.push(title), () => {});
  const tell = () => seen.told.splice(0).forEach(say);
  await open(PLAIN); tell();
  await watch.restart(); tell();
  seen.mode = 'delicate';
  await watch.modeChanged(); await settle(); tell();
  t.mock.timers.setTime(MONDAY + 4 * DAY);
  seen.delicate = { used: 240, limit: 240 };
  await open(`${PLAIN}2`); tell();
  await watch.restart(); tell();
  assert.deepEqual(notes.map((x) => x.split(' ')[0]), ['Fast', 'Live']);
});

test('choosing a mode in Settings reaches the scanner, in scanning that auto scanning started as well', () => {
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'desktop', 'src', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const at = src.indexOf("handle('sentinel:live-mode'");
  assert.match(src.slice(at, src.indexOf('\n  });', at)), /if \(spent\) store\.set\('modeChosenUntil', spent\.until\);\n    watch\.modeChanged\(\)/);
  const line = /\n    mode: (\(\) => .*),\n/.exec(src)[1];
  const mode = (until) => new Function('autoSession', 'store', `return (${line})();`)(true, { get: (k, d) => ({ liveMode: 'delicate', modeChosenUntil: until }[k] ?? d) });
  assert.equal(mode(undefined), 'fast', 'auto scanning is fast');
  assert.equal(mode(Date.now() + DAY), 'delicate');
  assert.equal(mode(Date.now() - DAY), 'fast', 'for that week only');
});
