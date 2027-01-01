'use strict';
// The ransomware guard's decisions (desktop/src/ransomguard.js) and the odd startup check (oddstartup.js). What it does
// to real programs and real files is measured on a GitHub Windows machine: scripts/desktop-ransom-e2e.ps1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const guard = require('../desktop/src/ransomguard.js');
const oddstartup = require('../desktop/src/oddstartup.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const settle = () => new Promise((r) => setTimeout(r, 20));

function make(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ransom-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = { asked: [], told: [], ended: [], quarantined: [], log: [], listening: null };
  const data = { ...(over.data || {}) };
  const g = guard.create({
    helper: { ransomListen: (x) => { seen.listening = x; }, ransomTell: (l) => seen.told.push(l) },
    store: { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = v; } },
    me: 'C:\\S\\Sentinel.exe', dirs: () => ({ watch: ['C:\\Users\\a\\Documents'], decoys: [dir] }),
    signedBy: async () => over.publisher || null, byDefault: over.byDefault,
    stopProgram: async (file) => { seen.quarantined.push(file); return { quarantined: 'q', actions: [] }; },
    alive: () => !over.gone, stoppedNow: () => over.stopped || null, graceMs: 0,
    endTree: async (pid) => { seen.ended.push(pid); return over.ends !== false; },
    ask: (mode, d) => seen.asked.push(d), onChange: () => {}, log: (l) => seen.log.push(l)
  });
  return { g, seen, data, dir };
}
const paused = (exe, { files = 7, decoy = 0, who = '40:9,41:8' } = {}) => `paused|${who}|${files}|${decoy}|120|0,5,9|${b64(exe)}`;

test('a paused program is asked about, and nothing is ended before the answer', async (t) => {
  const { g, seen, data } = make(t);
  await g._hear(paused('C:\\Users\\a\\AppData\\Local\\x\\straße.exe'));
  assert.deepEqual(seen.asked, [{ state: 'paused', files: 7, name: 'straße.exe', pid: 40 }]);
  assert.deepEqual(seen.ended, []);
  assert.equal(data.ransomHeld.length, 1, 'kept, so it is asked again after a restart');
  assert.deepEqual(await g.stop(40), { ok: true, quarantined: true });
  assert.deepEqual(seen.ended, [40, 41], 'every process of it');
  assert.equal(data.ransomHeld.length, 0);
});

test('one program, two guards: the run guard stopping it answers the question here, and there is one window', async (t) => {
  const exe = 'C:\\x\\a.exe';
  const { g, seen, data } = make(t);
  await g._hear(paused(exe));
  assert.equal(g.ended({ path: 'C:\\x\\other.exe', stopped: { failed: [] } }), false, 'another program is not this guard\'s to tell about');
  assert.equal(g.ended({ path: exe.toUpperCase(), stopped: { failed: [] } }), true);
  assert.deepEqual(seen.asked.map((a) => a.state), ['paused', 'ended']);
  assert.equal(data.ransomHeld.length, 0);
  assert.deepEqual(seen.quarantined, [], 'and it is not stopped a second time');
  assert.equal(g.ended({ path: exe, stopped: { failed: [] } }), false);
  // Stopped there first: what is heard here afterwards is told as ended, not asked about.
  const late = make(t, { stopped: { path: exe, name: 'a.exe' } });
  await late.g._hear(paused(exe).replace('paused', 'over'));
  await late.g._hear('unknown|7');
  assert.deepEqual(late.seen.asked.map((a) => [a.state, a.name]), [['ended', 'a.exe'], ['ended', 'a.exe']]);
  const nobody = make(t);
  await nobody.g._hear('unknown|7');
  assert.equal(nobody.seen.asked[0].state, 'unknown');
  // Found while the other question was being held back: only the program that was found is asked about.
  const found = make(t);
  const slow = found.g._hear('unknown|88');
  await found.g._hear(paused(exe));
  await slow;
  assert.deepEqual(found.seen.asked.map((a) => a.state), ['paused']);
  // Already ended by the shared response: nothing is left for this guard to end.
  const gone = make(t, { gone: true });
  await gone.g._hear(paused(exe));
  assert.deepEqual(await gone.g.stop(40), { ok: true, quarantined: true });
  assert.deepEqual(gone.seen.ended, []);
});

test('ended without asking only when nobody signed it and it scrambled the decoy too', async (t) => {
  const one = make(t);
  await one.g._hear(paused('C:\\x\\a.exe', { files: 3, decoy: 1 }));
  assert.equal(one.seen.asked[0].state, 'ended');
  assert.deepEqual(one.seen.quarantined, ['C:\\x\\a.exe']);
  const signed = make(t, { publisher: 'Somebody Ltd' });
  await signed.g._hear(paused('C:\\x\\a.exe', { files: 3, decoy: 1 }));
  assert.equal(signed.seen.asked[0].state, 'paused');
  assert.equal(signed.seen.asked[0].publisher, 'Somebody Ltd');
  assert.deepEqual(signed.seen.ended, []);
  const script = make(t);
  await script.g._hear(paused('C:\\py\\python.exe', { files: 30, decoy: 1 }));
  assert.equal(script.seen.asked[0].state, 'paused', 'a program that runs scripts is not the culprit itself');
  await script.g.stop(40);
  assert.deepEqual(script.seen.quarantined, [], 'and is never quarantined');
});

test('a signed program that is stopped is ended, not quarantined; one that will not end stays in the list', async (t) => {
  const { g, seen } = make(t, { publisher: 'Somebody Ltd', ends: false });
  await g._hear(paused('C:\\Program Files\\Tool\\tool.exe'));
  assert.deepEqual(await g.stop(40), { ok: false, quarantined: false });
  assert.deepEqual(seen.quarantined, []);
  assert.equal(g.status().held.length, 1);
});

test('"let it go on" is remembered for that very program, and for a script runner not at all', async (t) => {
  const { g, seen, data, dir } = make(t);
  const exe = path.join(dir, 'mytool.exe');
  fs.writeFileSync(exe, 'one');
  await g._hear(paused(exe));
  assert.deepEqual(g.allow(40), { ok: true });
  assert.deepEqual(seen.told, ['let 40']);
  assert.equal(data.ransomAllowed.length, 1);
  await g.start();
  const lines = () => Buffer.from(seen.listening.start().slice(6), 'base64').toString('utf8').split('\n');
  assert.ok(lines().includes(`allow ${exe}`));
  fs.writeFileSync(exe, 'another program');
  assert.ok(!lines().includes(`allow ${exe}`), 'replaced since: asked about again');
  await g._hear(paused('C:\\Windows\\System32\\wscript.exe', { who: '50:1' }));
  g.allow(50);
  assert.equal(data.ransomAllowed.length, 1);
});

test('off: paused programs go on, nothing is watched, and only our own decoy is removed', async (t) => {
  const { g, seen, dir } = make(t);
  await g._hear(paused('C:\\x\\a.exe'));
  const decoy = path.join(dir, guard.DECOY);
  fs.writeFileSync(decoy, guard.DECOY_TEXT);
  await g.off();
  assert.deepEqual(seen.told, ['resume 40']);
  assert.equal(seen.listening, null);
  assert.ok(!fs.existsSync(decoy));
  fs.writeFileSync(decoy, 'my own words');
  await g.off();
  assert.ok(fs.existsSync(decoy), 'a file of that name that says something else is somebody\'s');
});

test('the program is found later, was innocent, or cannot be paused: each is said once in its own way', async (t) => {
  const { g, seen } = make(t);
  await g._hear('unknown|9');
  await g._hear(`sync|7:1|9|0|50|0,1,2|${b64('C:\\x\\OneDrive.exe')}`);
  await g._hear(`cannot|7:1|9|0|50|0,1,2|${b64('C:\\x\\boss.exe')}`);
  assert.deepEqual(seen.asked.map((a) => a.state), ['unknown', 'sync', 'cannot']);
  await g._hear(paused('C:\\x\\a.exe', { who: '40:9' }));
  await g._hear('wrong|40');
  assert.equal(g.status().held.length, 0);
  await g._hear(paused('C:\\x\\b.exe', { who: '60:9' }));
  await g._hear('gone|60:9');
  assert.equal(g.status().held.length, 0);
});

test('one that closed itself before it could be paused is named, and can still be quarantined', async (t) => {
  const { g, seen, data } = make(t, { gone: true });
  await g._hear(`over|7:1|30|0|50|0,1,2|${b64('C:\\x\\quick.exe')}`);
  assert.equal(seen.asked[0].state, 'over');
  assert.equal(data.ransomHeld.length, 0, 'nothing is waiting: it is not running');
  assert.deepEqual(await g.stop(7), { ok: true, quarantined: true });
});

test('folders: each once, none inside another, no drive and no other computer; decoys never where files sync', () => {
  assert.deepEqual(guard.roots(['C:\\U\\Documents', 'C:\\U\\documents\\', 'C:\\U\\Documents\\Pictures', 'D:\\', '\\\\nas\\x', null, 'E:\\Photos']), ['C:\\U\\Documents', 'E:\\Photos']);
  for (const d of ['C:\\Users\\a\\OneDrive\\Documents', 'C:\\Users\\a\\OneDrive - School\\Pictures', 'D:\\Dropbox', 'C:\\Users\\a\\iCloudDrive\\x']) assert.ok(guard.synced(d, {}), d);
  assert.ok(guard.synced('E:\\Cloud\\Documents', { OneDrive: 'E:\\Cloud' }));
  assert.ok(!guard.synced('C:\\Users\\a\\Documents', { OneDrive: 'C:\\Users\\a\\OneDrive' }));
});

test('the decoy says what it is, and the uninstaller removes the same file from the same three places', () => {
  assert.match(guard.DECOY_TEXT, /^\{\\rtf1.*decoy from Sentinel.*You can delete it.*\}$/);
  assert.ok(!guard.DECOY_TEXT.includes('\n') && guard.DECOY_TEXT.length < 512);
  const nsh = read('desktop/build/installer.nsh');
  for (const d of ['$DOCUMENTS', '$PICTURES', '$DESKTOP']) assert.ok(nsh.includes(`Delete "${d}\\${guard.DECOY}"`), d);
});

test('the log never has a file or folder name in it', async (t) => {
  const { g, seen } = make(t);
  await g._hear(paused('C:\\Users\\Sam\\AppData\\x\\a.exe'));
  await g.stop(40);
  assert.ok(!seen.log.join('\n').includes('Sam'));
  // The helper says counts and the program's own path, nothing about a file.
  const said = read('desktop/src/ransomguard.cs').split('\n').filter((l) => /Say\(/.test(l) && !/static void Say/.test(l)).join('\n');
  assert.ok(!/e\.path|key|Damage/.test(said));
});

test('the helper still fits on a Windows command line, and says when the guard could not be compiled', () => {
  const { WATCH_SCRIPT: script, helperArgs } = require('../desktop/src/browsers.js')._test;
  // As it is sent: without its comment lines, with every program it looks for.
  const sent = helperArgs(require('../desktop/src/remoteguard.js').PROCESS_NAMES).pop();
  assert.ok(sent.length < 31500, `${sent.length}`);
  assert.match(script, /ransom:off\|compile/);
});

test('odd startup: new, unsigned and out of place, all three', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'tool.exe');
  fs.writeFileSync(exe, 'x');
  const env = { APPDATA: dir };
  const item = { path: exe, name: 'tool.exe', how: 'startup entry HKCU Run\\Tool', badge: null };
  const none = { signedBy: async () => null, env };
  assert.equal(await oddstartup.look(item, { ...none, signedBy: async () => 'Somebody Ltd' }), null, 'signed');
  assert.equal(await oddstartup.look(item, { ...none, env: { APPDATA: path.dirname(dir) } }), null, 'a folder of its own');
  assert.equal(await oddstartup.look({ ...item, how: 'arrived' }, none), null, 'not a startup entry');
  assert.equal(await oddstartup.look(item, { ...none, now: Date.now() + 2 * 60 * 60 * 1000 }), null, 'not new');
  const odd = await oddstartup.look(item, none);
  assert.equal(odd.badge, 'orange');
  assert.match(odd.reason, /Nobody has signed it, and it sits loose/);
  assert.equal(await oddstartup.look(item, none), null, 'said once');
  assert.match(oddstartup.odd('C:\\Users\\a\\AppData\\Local\\x\\svchost.exe', {}), /name of a part of Windows/);
  assert.equal(oddstartup.odd('C:\\Users\\a\\AppData\\Local\\Discord\\Update.exe', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }), null);
});

test('off by default is one word: then nothing starts, no decoy is made, and the helper is given nothing to do', async (t) => {
  const off = make(t, { byDefault: false });
  await off.g.begin();
  assert.equal(off.seen.listening, null, 'the helper never gets the guard\'s code');
  assert.deepEqual(off.seen.told, []);
  assert.deepEqual(fs.readdirSync(off.dir), [], 'no decoy');
  assert.deepEqual([off.g.status().enabled, off.g.status().testing, off.g.status().active, off.g.status().decoys], [false, true, false, 0]);
  // The person's own choice counts for more than the default, either way.
  const chosen = make(t, { byDefault: false, data: { ransomGuard: true } });
  await chosen.g.begin();
  assert.ok(chosen.seen.listening);
  const refused = make(t, { byDefault: true, data: { ransomGuard: false } });
  await refused.g.begin();
  assert.equal(refused.seen.listening, null);
  const on = make(t, { byDefault: true });
  await on.g.begin();
  assert.ok(on.seen.listening);
  assert.equal(on.g.status().testing, false);
});

test('Settings says it is being tested while it is off by default, and the privacy page tells the same default', () => {
  const row = read('web/assets/js/app/settings.js').split('\n').find((l) => l.includes('Still being tested'));
  const say = new Function('i', /state: \(i\) => \{(.*)\},$/.exec(row.trim())[1]);
  const r = { reason: null, folders: 6, decoys: 3 };
  assert.equal(say({ ransomGuard: { ...r, testing: true, enabled: false, active: false } }), 'Still being tested, so it is off until you switch it on. While it is off it watches nothing and there are no decoy files.');
  assert.equal(say({ ransomGuard: { ...r, testing: true, enabled: true, active: true } }), 'Watching 6 folders, with 3 hidden decoys. Still being tested.');
  assert.equal(say({ ransomGuard: { ...r, testing: false, enabled: false, active: false } }), '');
  assert.equal(say({ ransomGuard: { ...r, testing: false, enabled: true, active: true } }), 'Watching 6 folders, with 3 hidden decoys.');
  const words = guard.ON_BY_DEFAULT ? 'On unless you turn it off.' : 'Off unless you turn it on.';
  assert.ok(read('web/privacy.html').includes(`<b>Ransomware guard in the Windows app.</b> ${words}`), `the privacy page has to say: ${words}`);
});

test('wired: one default, behind the parent lock, one switch, and plain words', () => {
  const main = read('desktop/src/main.js');
  assert.match(main, /ransom\.begin\(\)/);
  assert.doesNotMatch(main, /store\.get\('ransomGuard'/, 'the default is decided in ransomguard.js only');
  assert.match(main, /lock\.guard\('the ransomware guard off', !enabled\)/);
  assert.match(main, /lock\.guard\('a paused program on', true/);
  const page = read('desktop/src/pages/guard-page.js');
  assert.match(page, /mode === 'ransom'\) ransom\(\)/);
  for (const f of ['desktop/src/ransomguard.js', 'desktop/src/ransomguard.cs', 'desktop/src/oddstartup.js', 'desktop/src/pages/guard-page.js']) assert.ok(!read(f).includes('\u2014'), f);
});

test('at full speed it is decided sooner only when one program alone fits, over as many files as ever', { skip: process.platform !== 'win32' }, (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ransom-cs-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  // Only the rule is called: nothing is watched and nothing is paused.
  fs.writeFileSync(path.join(out, 'ask.cs'), `static class A { static void Main() {
    foreach (int[] x in new int[][] { new int[]{4,1,6}, new int[]{3,1,6}, new int[]{4,2,6}, new int[]{9,2,11}, new int[]{9,0,11}, new int[]{9,2,12}, new int[]{0,0,12} })
      System.Console.Write(SB.Ransom.Enough(x[0], x[1], x[2]) ? "1" : "0");
    // One stray file half a second before the rest; three quick ones a minute before; every three seconds; at once; the first.
    foreach (int[] x in new int[][] { new int[]{1,500,0}, new int[]{3,60000,40}, new int[]{4,3000,9000}, new int[]{5,20,80}, new int[]{0,90000,0} })
      System.Console.Write(SB.Ransom.Rested(x[0], x[1], x[2]) ? "R" : "-");
    // The first damage 1.5 s after a busy program had the list made (run 52044960071: 95 writes against 5); just made; not the first.
    System.Console.Write(" " + (SB.Ransom.Anew(0, 1500) ? "A" : "-") + (SB.Ransom.Anew(0, 30) ? "A" : "-") + (SB.Ransom.Anew(1, 1500) ? "A" : "-"));
    // As recorded in run 52038949871, where the busy program was paused: files before, ms since the last one, how long those
    // took, writes so far. Two stray files, half a second, then the rest. Then a slow pace that stays slow: all of it counts.
    foreach (int[][] tape in new int[][][] {
      new int[][] { new int[]{1,1539,0,1}, new int[]{2,548,1539,37}, new int[]{3,3,2087,37}, new int[]{4,1,2090,37}, new int[]{5,6,2091,37}, new int[]{6,0,2097,38} },
      new int[][] { new int[]{1,205,0,11}, new int[]{2,205,205,22}, new int[]{3,205,410,33}, new int[]{4,205,615,44}, new int[]{5,205,820,55} } }) {
      ulong first = 0, last = 0, quiet = 0; long gap = 0; int credit = 0;
      foreach (int[] x in tape) if (SB.Ransom.Count((ulong)x[3], x[0], x[1], x[2], ref first, ref last, ref quiet, ref gap)) credit++;
      System.Console.Write(" " + credit + "," + (last - first));
    } } }`);
  const run = require('child_process').spawnSync;
  const exe = path.join(out, 'ask.exe');
  const made = run(path.join(process.env.windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', `/out:${exe}`, path.join(out, 'ask.cs'), path.join(__dirname, '..', 'desktop', 'src', 'ransomguard.cs')], { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stdout);
  assert.equal(run(exe, { encoding: 'utf8', windowsHide: true }).stdout, '1000011RR--- A-- 3,3 5,45');
  assert.doesNotMatch(read('desktop/src/ransomguard.cs'), /Who\(Dir\(/, 'having the folder open is no sign');
  assert.match(read('desktop/src/ransomguard.cs'), /RemoveAll\(p => !\(p\.credit >= 2 && p\.credit >= steps - 1\)/, 'one that wrote at every damaged file is never ruled out by a busier one');
  // What counts as damage and who can be paused for it are as they were.
  const src = read('desktop/src/ransomguard.cs');
  assert.match(src, /const int Need = 6, Decoy = 4;/);
  assert.match(src, /mix >= 0\.87 \* Math\.Log/);
  assert.match(src, /p\.hits >= 2 \|\| \(\(long\)wrote >= Math\.Max\(steps - 2, Math\.Min\(4, when\.Count - 2\)\) && p\.credit >= 2\)/);
});

test('the one who hears and decides never opens a changed file itself: an open can take half a second', () => {
  const src = read('desktop/src/ransomguard.cs');
  assert.equal(src.match(/\bLook\(/g).length, 2, 'written once, called once');
  assert.match(src, /static void Looker\(\) \{[\s\S]{0,900}j\.r = Look\(j\.path, out j\.young\)/);
  // An answer that comes late says nothing about who goes on after a pause.
  assert.match(src, /if \(evAt < triedAt\) return;/);
  // Who holds a file is not asked at the first look: that was one question for every file of a restore.
  assert.match(src, /who = tries > 0 && !Soon\(path, tries\)/);
  // Nor does what is told in the first moment after a pause. Longer than that is what the right one gets when it was the wrong one.
  assert.match(src, /const long LateMs = 100;/);
  assert.equal(src.match(/evAt - pausedAt < LateMs/g).length, 2);
  // The timing for the bench is compiled out of the app.
  assert.equal((src.match(/\[Conditional\("BENCH"\)\]/g) || []).length, 2);
  assert.doesNotMatch(src, /#define/);
});

test('the window says how many files were changed in the end, not how many when it was noticed, and never counts the decoy', async (t) => {
  const { g, seen } = make(t);
  const asking = g._hear(paused('C:\\x\\fast.exe'));
  await g._hear('total|104');
  await asking;
  assert.deepEqual(seen.asked.map((a) => [a.state, a.files]), [['paused', 104]]);
  assert.equal(g.status().held[0].files, 104, 'Settings says the same');
  const signed = make(t, { publisher: 'Somebody Ltd' });
  await signed.g._hear(paused('C:\\x\\a.exe', { files: 3, decoy: 1 }));
  assert.equal(signed.seen.asked[0].files, 2, 'two of the person\'s own, and the decoy');
  const page = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'src', 'pages', 'guard-page.js'), 'utf8');
  assert.doesNotMatch(page, /The rest were not touched/, 'not known, so not said');
});
