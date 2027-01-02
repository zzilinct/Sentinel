'use strict';
/**
 * Run guard: what is decided about a program that started (desktop/src/runguard.js) and how it is stopped
 * (desktop/src/defense.js). Noticing, holding and ending real programs is proved in CI on a Windows desktop
 * (scripts/desktop-runguard-e2e.ps1), never on a developer's computer.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('../desktop/scripts/sync-shared.js');
const defense = require('../desktop/src/defense.js');
const runguard = require('../desktop/src/runguard.js');
const { fakeStealerExe } = require('./fixtures.js');

const windows = { skip: process.platform !== 'win32' };
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const tick = () => new Promise((r) => setTimeout(r, 20));

function guard(check, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-runguard-'));
  const g = { dir, told: [], stopped: [], notes: [], asks: [] };
  runguard._test.reset();
  runguard.init({
    enabled: () => true, listen: (h) => { g.say = h || g.say; }, tell: (l) => { g.told.push(l); return true; },
    check: async (file, by) => check(file, by), stop: async (i) => { g.stopped.push(i); return i; },
    againMs: 30, note: (e) => { g.notes.push(e); return `id${g.notes.length}`; }, folders: () => ['C:\\Users\\x\\Downloads'], ownFiles: () => ['C:\\Sentinel\\Sentinel.exe'],
    dataDir: dir, onAsk: (q) => g.asks.push(q), ...more
  });
  g.say('on|1');
  g.start = (o = {}) => g.say(['new', o.pid || 42, 1000, o.held === false ? 0 : 1, o.place || 'hot', o.old ? 1 : 0, b64(o.by || ''), o.key || '1.2.3', b64(o.path || 'C:\\Users\\x\\Downloads\\a.exe'), b64('C:\\x.exe')].join('|'));
  g.done = () => { runguard.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return g;
}

test('run guard: the helper is told which file is Sentinel\'s own, never a folder', windows, () => {
  const g = guard(() => null);
  g.say('ready');
  const own = Buffer.from(g.told.find((l) => l.startsWith('guard start ')).split(' ')[3], 'base64').toString();
  assert.equal(own, 'C:\\Sentinel\\Sentinel.exe');
  g.done();
  assert.match(fs.readFileSync(path.join(__dirname, '../desktop/src/main.js'), 'utf8'), /ownFiles: \(\) => \[process\.execPath\]\.filter\(defense\.ours\)/);
  const cs = fs.readFileSync(path.join(__dirname, '../desktop/src/runguard.cs'), 'utf8');
  assert.match(cs, /own\.TryGetValue\(path, out mine\) && mine == Key\(path\)/, 'and the file is still the one it was');
  assert.doesNotMatch(cs, /Under\([^)]*, own\)/);
});

test('run guard: a clean program is let go, and is not checked again while it is unchanged', windows, async () => {
  let checks = 0;
  const g = guard(() => { checks++; return { badge: null, looked: 'all' }; });
  g.start(); await tick();
  assert.ok(g.told.includes('guard release 42 1000 clear'), g.told.join('\n'));
  g.start({ pid: 43 }); await tick();
  assert.equal(checks, 1);
  assert.ok(g.told.includes('guard release 43 1000 clear'), 'the second start is let go straight away');
  g.start({ pid: 44, key: '9.9.9' }); await tick();
  assert.equal(checks, 2, 'a changed file is another program');
  assert.deepEqual([g.stopped.length, g.asks.length, g.notes.length], [0, 0, 0]);
  g.done();
});

test('run guard: when the list of known threats does not answer, the program goes on and is asked about again, never remembered as clean', windows, async () => {
  let answers = false;
  const g = guard((f) => (answers ? { name: 'a.exe', path: f, badge: 'red', evidence: true } : { path: f, badge: null, looked: 'part', offline: true }));
  g.start(); await tick();
  assert.ok(g.told.includes('guard release 42 1000') && !g.told.some((l) => / clear$|^guard known/.test(l)), g.told.join('\n'));
  assert.equal(g.stopped.length, 0);
  answers = true;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(g.stopped.length, 1, 'stopped as soon as the list answers');
  g.done();
});

test('run guard: while the list does not answer, one program asks again for all of them; then every one is looked at', windows, async () => {
  let answers = false;
  const asked = [];
  const g = guard((f) => { asked.push(f); return answers ? { name: 'x.exe', path: f, badge: 'red', evidence: true } : { path: f, badge: null, looked: 'part', offline: true, size: /p3/.test(f) ? 1 : 500 }; });
  for (let i = 0; i < 12; i++) g.start({ pid: 100 + i, path: `C:\\Users\\x\\Downloads\\p${i}.exe`, held: false });
  await tick();
  assert.equal(asked.length, 12, 'each once when it starts');
  await new Promise((r) => setTimeout(r, 200));
  const more = asked.slice(12);
  assert.ok(more.length >= 2 && more.length <= 7, `asked again ${more.length} times in 200 ms at one every 30 ms`);
  assert.ok(more.every((f) => /p3\.exe$/.test(f)), 'always the smallest program');
  answers = true;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(new Set(g.stopped.map((i) => i.path)).size, 12, 'all of them, as soon as the list answers');
  g.done();
});

test('run guard: a program that starts while the list is asked again does not break the asking, and a doubt without the list is not remembered', windows, async () => {
  let answers = false;
  const wrong = [];
  const caught = (err) => wrong.push(err);
  process.on('unhandledRejection', caught);
  const g = guard(async (f) => {
    const said = answers;
    if (/a\.exe/.test(f) && said) await new Promise((r) => setTimeout(r, 40));   // the answer comes while b starts
    return said ? { badge: null, looked: 'all' } : { path: f, badge: /doubt/.test(f) ? 'yellow' : null, looked: 'part', offline: true, size: /a\.exe/.test(f) ? 1 : 9 };
  });
  g.start({ held: false }); await tick();
  answers = true;
  await new Promise((r) => setTimeout(r, 30));
  answers = false;
  g.start({ pid: 70, path: 'C:\\Users\\x\\Downloads\\b.exe', held: false });
  await tick();
  answers = true;
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(wrong, []);
  assert.ok(g.told.includes('guard release 70 1000 clear'), 'b is looked at once the list answers');
  answers = false;
  g.start({ pid: 71, path: 'C:\\Users\\x\\Downloads\\doubt.exe', held: false }); await tick();
  assert.ok(g.told.includes('guard release 71 1000'), 'let go, but not as clear');
  process.off('unhandledRejection', caught);
  g.done();
});

test('run guard: whatever goes wrong in a check, the program is let go', windows, async () => {
  const g = guard((f) => { if (/a\.exe/.test(f)) throw new Error('no'); return null; });
  g.start(); g.start({ pid: 50, path: 'C:\\Users\\x\\Downloads\\b.exe' }); await tick();
  assert.ok(g.told.includes('guard release 42 1000') && g.told.includes('guard release 50 1000'), g.told.join('\n'));
  g.done();
});

test('run guard: proof stops an unsigned program at once; a signed one is asked about, never ended', windows, async () => {
  const g = guard((f, by) => ({ name: 'a.exe', path: f, badge: 'red', evidence: true, signedBy: by }));
  g.start(); await tick();
  assert.equal(g.stopped.length, 1);
  assert.deepEqual([g.stopped[0].pid, g.stopped[0].start], ['42', '1000']);
  g.start({ pid: 60, by: 'Some Company Ltd', held: false, path: 'C:\\Users\\x\\Downloads\\tool.exe' }); await tick();
  assert.equal(g.stopped.length, 1, 'signed: not ended');
  assert.equal(g.asks.length, 1);
  g.done();
});

test('run guard: warning signs without proof are asked about, and no answer lets it run', windows, async () => {
  const g = guard((f) => ({ name: path.win32.basename(f), path: f, badge: 'orange', evidence: false }));
  g.start(); await tick();
  assert.equal(g.stopped.length, 0);
  assert.equal(g.asks.length, 1);
  assert.ok(g.told.includes(`guard hold 42 1000 ${runguard._test.ASK_S}`), 'held only while it is asked');
  assert.ok(runguard.handling('c:\\users\\x\\downloads\\A.EXE'), 'the arrival scan leaves the file alone meanwhile');
  g.asks[0].unanswered();
  assert.ok(g.told.includes('guard release 42 1000'));
  assert.ok(!runguard.handling('C:\\Users\\x\\Downloads\\a.exe'));
  g.start({ pid: 70 }); await tick();
  await g.asks[1].answer(true);
  assert.equal(g.stopped[0].asked, true, 'the person said stop');
  g.start({ pid: 71, path: 'D:\\Games\\mod.exe', place: 'near', held: false }); await tick();
  assert.equal(g.asks.length, 2, 'an installed program with warning signs is written down, not asked about');
  assert.equal(g.notes.at(-1).kind, 'noted');
  g.done();
});

test('run guard: a start while the file is being put away is ended at once, or held until the check is through', windows, async () => {
  let checks = 0; let now = null;
  const g = guard(async () => { checks++; await new Promise((r) => setTimeout(r, 30)); return { badge: null, looked: 'all' }; }, { moving: () => now });
  g.start({ path: 'D:\\x\\tool.exe' }); await new Promise((r) => setTimeout(r, 60));
  assert.equal(checks, 1, 'clean so far');
  now = { gentle: false };
  g.start({ pid: 50, path: 'D:\\x\\tool.exe' }); await tick();
  assert.deepEqual(g.stopped.map((i) => [i.path, i.pid, i.start]), [['D:\\x\\tool.exe', '50', '1000']], 'nothing is read again first, and what was known does not count');
  assert.equal(checks, 1);
  assert.ok(!g.told.some((l) => l.startsWith('guard release 50')));
  now = { gentle: true };
  g.start({ pid: 51, path: 'D:\\x\\tool.exe' }); await tick();
  assert.ok(g.told.some((l) => /^guard hold 51 1000 \d+$/.test(l)), 'longer than the usual three seconds');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(checks, 2);
  assert.ok(g.told.includes('guard release 51 1000 clear'));
  g.done();
  assert.match(fs.readFileSync(path.join(__dirname, '../desktop/src/main.js'), 'utf8'), /moving: \(file\) => defense\.responding\(file\)/);
});

test('run guard: ending is answered with who was ended, and never hangs without the helper', windows, async () => {
  const g = guard(() => null);
  const waiting = runguard.end({ path: 'C:\\t\\a.exe', pid: 42, start: 1000 });
  const id = g.told.at(-1).split(' ')[2];
  g.say(`ended|${id}|1|42,${b64('a.exe')};43,${b64('cmd.exe')}||44,${b64('notepad.exe')}|120|80`);
  assert.deepEqual(await waiting, { found: 1, ended: [{ pid: 42, name: 'a.exe' }, { pid: 43, name: 'cmd.exe' }], failed: [], left: [{ pid: 44, name: 'notepad.exe' }], ageMs: 120, ranMs: 80 });
  const cut = runguard.end({ path: 'C:\\t\\a.exe' });
  g.say('gone');
  assert.equal(await cut, null);
  assert.equal(await runguard.end({ path: 'C:\\t\\a.exe' }), null, 'not running: said at once');
  g.done();
});

function sandbox(known) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-stop-'));
  const threats = [];
  const ends = [];
  defense._test.configure({
    dataDir: path.join(dir, 'data'), quarantineDir: path.join(dir, 'data', 'quarantine'), downloads: dir, enabled: () => true,
    api: async () => (known ? { known: true, threat: 'malware', name: 'Test.Known' } : { known: false }), onThreat: (t) => threats.push(t),
    endRunning: async (i) => { ends.push(i.path); return { found: 1, ended: [{ pid: 7, name: 'a.exe' }], failed: [], left: [], ageMs: 90, ranMs: 60 }; }
  });
  return { dir, threats, ends, file: (n, b) => { const p = path.join(dir, n); fs.writeFileSync(p, b); return p; } };
}

test('defense: a running program on the list is answered from its fingerprint; a signed one gets only that', async () => {
  let box = sandbox(true);
  const f = box.file('a.exe', 'MZ harmless');
  const item = await defense.checkRunning(f);
  assert.deepEqual([item.badge, item.evidence, item.reason], ['red', true, 'Test.Known']);
  assert.ok(fs.existsSync(f), 'checking does nothing to it');
  fs.rmSync(box.dir, { recursive: true, force: true });
  box = sandbox(false);
  assert.equal((await defense.checkRunning(box.file('b.exe', fakeStealerExe()), 'Some Company Ltd')).badge, null, 'a guess is never held against a known publisher');
  const guess = await defense.checkRunning(box.file('c.exe', fakeStealerExe()));
  assert.ok(guess.badge && !guess.evidence, 'and without one it is a guess, not proof');
  fs.rmSync(box.dir, { recursive: true, force: true });
});

test('defense: stop and quarantine ends it first, once for everyone who asks, and the file can be put back', async () => {
  const box = sandbox(true);
  const f = box.file('a.exe', 'MZ harmless');
  const item = await defense.checkRunning(f);
  const [one, two] = await Promise.all([defense.stopAndQuarantine({ ...item, pid: 7, start: '1' }), defense.stopAndQuarantine({ ...item })]);
  assert.equal(one, two, 'one response');
  assert.deepEqual(box.ends, [f, f], 'ended for each of them, for it may have been started in between');
  assert.equal(box.threats.length, 1, 'one message');
  assert.deepEqual(one.actions.map((a) => a.did), ['ended process', 'quarantined']);
  assert.ok(!fs.existsSync(f) && fs.existsSync(one.quarantined));
  assert.equal(one.stopped.ranMs, 60);
  await defense.restore(one.entryId);
  assert.ok(fs.existsSync(f));
  defense._test.loadLedger();   // as after a restart
  assert.equal((await defense.checkRunning(f)).badge, null, 'put back by the person: not stopped again');
  fs.rmSync(box.dir, { recursive: true, force: true });
});

test('defense: a different file at the same place is ended with the program but never moved', async () => {
  const box = sandbox(true);
  const f = box.file('a.exe', 'MZ harmless');
  const item = await defense.checkRunning(f);
  fs.writeFileSync(f, 'MZ something else');
  const r = await defense.stopAndQuarantine(item);
  assert.ok(fs.existsSync(f));
  assert.ok(r.actions.some((a) => a.did === 'left in place'), JSON.stringify(r.actions));
  fs.rmSync(box.dir, { recursive: true, force: true });
});

test('run guard: no way to load a fingerprint list for tests exists in the app, and it only holds in the way that lets go by itself', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', f), 'utf8');
  for (const f of ['runguard.js', 'defense.js', 'runguard.cs']) assert.doesNotMatch(read(f), /process\.env\.SENTINEL|test.?(hash|fingerprint)/i, f);
  assert.doesNotMatch(read('runguard.cs'), /NtSuspendProcess|SuspendThread|DebugActiveProcess/);
  assert.match(read('main.js'), /store\.get\('runGuard', true\)/, 'on by default');
});

// The helper compiles both guards on the person's own computer, with Add-Type, for which a warning is an error too. An error in either only shows there, as a guard that never starts.
test('both guards compile with the compiler every Windows has', windows, () => {
  const csc = path.join(process.env.windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-csc-'));
  try {
    for (const f of ['runguard.cs', 'ransomguard.cs']) {
      const r = require('child_process').spawnSync(csc, ['/nologo', '/warnaserror', '/t:library', `/out:${path.join(out, `${f}.dll`)}`, path.join(__dirname, '..', 'desktop', 'src', f)], { encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 0, `${f}: ${r.stdout}${r.error || ''}`);
    }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

// Before it watches, the ransomware guard goes once through all it does at a first damaged file (Warm). That must not fail half
// way without a word, say anything, or leave a count, a question or a list of programs behind.
test('the ransomware guard gets ready without a word and leaves nothing behind', windows, () => {
  const csc = path.join(process.env.windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-warm-'));
  try {
    const main = path.join(dir, 'main.cs');
    fs.writeFileSync(main, `using System; using System.Collections; using System.Reflection;
static class Main1 { static int Main() {
  Type t = typeof(SB.Ransom); BindingFlags f = BindingFlags.Static | BindingFlags.NonPublic;
  Func<string, object> get = n => t.GetField(n, f).GetValue(null);
  string was = "", now = ""; string[] all = { "weight", "decoyHit", "firstAt", "lastAt", "pausedAt", "askedAt", "unknownSaid", "totalAt", "total", "steps", "trial", "trying", "hurtAt", "askMs", "settleAt", "lastPath", "baseAt", "evAt", "progs" };
  foreach (string n in all) if (n != "baseAt") was += n + "=" + get(n) + " ";
  object done = t.GetMethod("Warm", f).Invoke(null, null);
  done = (bool)done && (bool)t.GetMethod("Walk", f).Invoke(null, null);   // and again at rest
  foreach (string n in all) if (n != "baseAt") now += n + "=" + get(n) + " ";
  int left = 0; foreach (string n in new[] { "when", "damaged", "held", "q", "jobs", "answers" }) { object o = get(n); left += (int)o.GetType().GetProperty("Count").GetValue(o, null); }
  Console.Write((was == now ? "same" : was + "/ " + now) + "|" + left + "|" + done); return 0;
} }`);
    const exe = path.join(dir, 'warm.exe');
    const r = require('child_process').spawnSync(csc, ['/nologo', '/warnaserror', `/out:${exe}`, main, path.join(__dirname, '..', 'desktop', 'src', 'ransomguard.cs')], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stdout);
    assert.equal(require('child_process').spawnSync(exe, [], { encoding: 'utf8', windowsHide: true, timeout: 30000 }).stdout, 'same|0|True');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
