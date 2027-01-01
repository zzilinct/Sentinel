'use strict';
/**
 * Live scanning like glue (1.23.1): the marks stay on their results and messages while the page scrolls. What the
 * reader says about the page's position (watch.js) and what the overlay makes of it (pages/overlay-page.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const overlaySandbox = require('./overlay-sandbox');
const { SCRIPT } = require('../desktop/src/watch.js')._test;

const WINDOWS = { skip: process.platform !== 'win32' };
const script = SCRIPT.replace(/\r\n/g, '\n');

/** Runs PowerShell with the reader's compiled helper loaded; returns what it printed, a line at a time. */
function reader(body) {
  const file = path.join(os.tmpdir(), `sentinel-glue-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  fs.writeFileSync(`${file}.cs`, /\$src = @"([\s\S]*?)"@/.exec(script)[1], 'utf8');
  fs.writeFileSync(`${file}.ps1`, `Add-Type -TypeDefinition ([IO.File]::ReadAllText('${file}.cs')) -ReferencedAssemblies System.Windows.Forms, System.Drawing\n${body}`, 'utf8');
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${file}.ps1`], { encoding: 'utf8', timeout: 90000, windowsHide: true });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(r.stderr, '');
    return r.stdout.trim().split(/\r?\n/);
  } finally { for (const x of ['.cs', '.ps1']) fs.rmSync(file + x, { force: true }); }
}
/** One of the reader's own functions: on one line, or up to its closing brace. */
const fn = (name) => {
  const from = script.slice(script.indexOf(`\nfunction ${name}`) + 1);
  const line = from.slice(0, from.indexOf('\n') + 1);
  return line.endsWith('}\n') ? line : from.slice(0, from.indexOf('\n}\n') + 3);
};

// A page of rows, some scams, as the reader reports what is on screen: each mark's y is its row's.
const ROW = 40;
const SCAM = new Set([1, 4, 7, 11, 15, 20]);
const inbox = (at) => Array.from({ length: 24 }, (_, i) => ({ k: `m${i}`, row: true, x: 0, y: i * ROW + at, w: 800, h: ROW, badge: SCAM.has(i) ? 'red' : null, kind: 'scam', label: '', reason: '' }))
  .filter((m) => m.y > -ROW && m.y < 560);
/** Scam marks that stand beside a row that is honest, with the page really at `at`. */
const wrong = (o, at) => (o.stepAside() ? [] : o.marks().filter((m) => m.state !== 'clear' && !SCAM.has(Math.round((m.y - at - 9) / ROW))));

test('a read in the middle of a scroll never puts a scam mark beside an honest email (run 51490622530, the first touch after a rest)', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0) });
  // As recorded: two notches of 100 px seen by the pixels, then a read whose rows were where they had been one notch
  // earlier, two notches more, and the read at the end.
  let page = 0;
  const bad = [];
  o.run(1200, (t) => {
    const px = (dy) => { page += dy; o.send('overlay:px', { dy, p: page }); };
    if (t === 32 || t === 160 || t === 304 || t === 464) px(-100);
    if (t === 240) o.send('overlay:marks', { epoch: 2, p: -100, rest: false, marks: inbox(-100) });
    if (t === 1040) o.send('overlay:marks', { epoch: 3, p: -400, rest: true, marks: inbox(-400) });
  }, (t) => { if (t > 60) for (const m of wrong(o, page)) if (![32, 160, 304, 464].some((n) => t >= n && t < n + 64)) bad.push(`${t} ms: ${m.y}`); });
  assert.deepEqual(bad, []);
  assert.equal(o.stepAside(), false);
  assert.equal(o.marks().filter((m) => m.state !== 'clear').length, inbox(-400).filter((m) => m.badge).length, 'and every scam in view has its mark');
});

test('a new read moves nothing by itself: the marks go on from where they are drawn, and none is cleared', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 5000, rest: true, marks: inbox(0) });
  const ys = [];
  o.run(400, (t) => {
    if (t === 16) o.send('overlay:px', { dy: -60, p: 4940 });
    if (t === 160) o.send('overlay:marks', { epoch: 2, p: 4940, rest: true, marks: inbox(-60) });
  }, () => ys.push(o.marks().find((m) => m.state !== 'clear').y));
  const settled = ys.slice(9);
  assert.ok(settled.length > 10 && settled.every((y) => y === settled[0]), settled.join(' '));
});

test('marks that stepped aside come back only on a word that can be trusted, at once and in place', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0) });
  o.send('overlay:px', { dy: -40, p: -40, lone: true });
  assert.equal(o.stepAside(), true);
  o.send('overlay:wheel', { delta: -120 });
  o.run(200);
  assert.equal(o.stepAside(), true, 'a wheel turned meanwhile does not say where the page is');
  // Run 51490622530, a Firefox page: a report that nothing had moved kept the marks hidden for another 700 ms.
  o.send('overlay:shift', { dx: 0, p: -140, sure: true });
  o.run(216);
  assert.equal(o.stepAside(), false);
  assert.equal(o.marks()[4].y, inbox(-140).find((m) => m.k === 'm4').y + 9, 'drawn where the page is, not sliding there');
  assert.match(script, /\[Math\]::Abs\(\$readP \+ \$dy - \[Glide\]::Total\) -le 2\) \{ 'sure' \}/, 'sure: the browser and the pixels agree');
});

test('a read is stamped with where the page was when its positions were true, and a torn one is thrown away', WINDOWS, () => {
  const out = reader(`
    ${fn('AnchorDy')}${fn('PageAt')}${fn('Resting')}
    $anchorName = 'Netflix'; $anchorY = 300; $readP = -900
    $anchor = New-Object psobject -Property @{ Current = (New-Object psobject -Property @{ Name = 'Netflix'; BoundingRectangle = (New-Object psobject -Property @{ X = 0.0; Y = 200.0; Width = 800.0; Height = 40.0 }) }) }
    $d = AnchorDy; "$d"
    "$(PageAt $d $d)"
    "[$(PageAt $d ($d - 100))]"
    $anchor.Current.Name = 'Venmo'; "[$(AnchorDy)]"
    [Glide]::LastMove = [Environment]::TickCount; "[$(PageAt $null $null)]"
    [Glide]::LastMove = [Environment]::TickCount - 800; "$(PageAt $null $null)"`);
  assert.deepEqual(out, ['-100', '-1000', '[]', '[]', '[]', '0'], 'placed; torn; its row holds another message; page moving; page at rest: the pixels\' count');
});

test('the pixels keep one count: a moved band is no scroll, a look that fails loses nothing, and what nothing explains is said to be so', WINDOWS, () => {
  const out = reader(`
    $r = New-Object Random 7
    $page = [int[]](1..2400 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    function At($y) { return [int[]]$page[$y..($y + 599)] }
    $noise = [int[]](1..600 | ForEach-Object { $r.Next(0, 70000) })
    [Glide]::Poke(60000)
    [Glide]::Look((At 100), 10, 80)
    [Glide]::Look((At 101), 10, 79); 'band moved up a row: ' + [Glide]::Total
    [Glide]::Look((At 137), 10, 79)
    [Glide]::Look($noise, 10, 79); 'half drawn: ' + [Glide]::Total + ' ' + [Glide]::Unsure
    [Glide]::Look((At 237), 10, 79); 'lined up again: ' + [Glide]::Total
    $half = At 237; for ($i = 0; $i -lt 300; $i++) { $half[$i] = $noise[$i] }
    [Glide]::Look($half, 10, 79); [Glide]::Look((At 237), 10, 79); 'a video: ' + [Glide]::Total + ' ' + [Glide]::Unsure
    [Glide]::Look((At 1100), 10, 79); Start-Sleep -Milliseconds 200; [Glide]::Look((At 1100), 10, 79); 'too far: ' + [Glide]::Unsure
    [Glide]::Right(-1000); 'put right: ' + [Glide]::Total + ' ' + [Glide]::Unsure`);
  const px = out.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l).px);
  assert.deepEqual(out.filter((l) => !l.startsWith('{')), ['band moved up a row: 0', 'half drawn: -36 False', 'lined up again: -136', 'a video: -136 False', 'too far: True', 'put right: -1000 False']);
  assert.deepEqual(px.map((p) => [p.dy, p.p, p.lone]), [[-36, -36, undefined], [-100, -136, undefined], [0, -136, 1]]);
  const clock = Number(process.hrtime.bigint()) / 1e6;
  assert.ok(px.every((p) => p.t <= clock && p.t > clock - 90000), 'timed by the performance counter, the same clock the app has');
  const alone = reader(`
    $r = New-Object Random 7
    $page = [int[]](1..900 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    [Glide]::Look([int[]]$page[0..599], 10, 80); [Glide]::Look([int[]]$page[40..639], 10, 80)
    [Glide]::Poke(500); [Glide]::Look([int[]]$page[60..659], 10, 80); [Glide]::Real(-58); [Glide]::Look([int[]]$page[80..679], 10, 80)`).map((l) => JSON.parse(l).px);
  assert.deepEqual(alone.map((p) => [p.p, p.lone]), [[-40, 1], [-60, 1], [-80, undefined]], 'a wheel afterwards explains nothing; the browser\'s own word, when it is where the count is, does');
  // Rows repainted in place, and a scroll in the same breath: one run to the pixels, and the browser speaks of the scroll.
  const once = reader(`
    $r = New-Object Random 7
    $page = [int[]](1..900 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    [Glide]::Look([int[]]$page[0..599], 10, 80); [Glide]::Look([int[]]$page[40..639], 10, 80)
    [Glide]::Poke(5000); [Glide]::Look([int[]]$page[60..659], 10, 80); [Glide]::Real(-10); [Glide]::Look([int[]]$page[80..679], 10, 80)
    [Glide]::Real(-37); [Glide]::Look([int[]]$page[90..689], 10, 80)`).map((l) => JSON.parse(l).px);
  assert.deepEqual(once.map((p) => [p.p, p.lone]), [[-40, 1], [-60, 1], [-80, 1], [-90, 1]], 'the count is 40 px off, and stays doubted until the page is read');
  // Rows repainted in place (40 px by the pixels, none by the browser), and a scroll 200 ms later: the browser's word is
  // about the scroll. Only a place it agrees with ends the doubt.
  const twice = reader(`
    $r = New-Object Random 7
    $page = [int[]](1..900 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    [Glide]::Look([int[]]$page[0..599], 10, 80); [Glide]::Look([int[]]$page[40..639], 10, 80); Start-Sleep -Milliseconds 200
    [Glide]::Poke(5000); [Glide]::Real(-10); [Glide]::Look([int[]]$page[60..659], 10, 80); [Glide]::Real(-20); [Glide]::Look([int[]]$page[80..679], 10, 80)
    [Glide]::Real(-80); [Glide]::Look([int[]]$page[90..689], 10, 80)`).map((l) => JSON.parse(l).px);
  assert.deepEqual(twice.map((p) => [p.p, p.lone]), [[-40, 1], [-60, 1], [-80, 1], [-90, undefined]], 'until 1.23.2 the marks came back 40 px off here');
});

test('a wheel turned at the end of an inbox moves no mark, and one short of it stops there', () => {
  const turn = (room) => {
    const o = overlaySandbox();
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0), room });
    return Math.min(...o.run(400, (t) => { if (t === 32) o.send('overlay:wheel', { delta: -360 }); }));
  };
  assert.equal(turn({ up: 900, down: 0 }), 0, 'the list is at its end');
  assert.equal(turn({ up: 900, down: 70 }), -70, 'seventy pixels are left');
  assert.equal(turn(null), 0, 'without the browser\'s word nothing is guessed: the first movement of the pixels tells');
});

test('the page is followed by the results\' own column, never by the rail beside them; a list by its own scroller', WINDOWS, () => {
  // Google in run 51490622530: a rail of icons at x 10, results at x 88; the tabs row each at its own x.
  const out = reader(`
    ${fn('Column')}${fn('Scroller')}${fn('Room')}
    Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes
    $l = @(@{x=10;w=53}, @{x=10;w=53}, @{x=10;w=53}, @{x=10;w=53}, @{x=88;w=281}, @{x=88;w=233}, @{x=88;w=262}, @{x=150;w=60}, @{x=620;w=180})
    "$(@(Column $l).Count) at $(@(Column $l)[0].x)"
    "$(@(Column @($l[7]))[0].x) $(@(Column @()).Count)"
    # Google in run 53088391384, at its top: one result in view and two cards beside the answer; the other results are just below.
    $top = @(@{x=88;w=330}, @{x=707;w=276}, @{x=707;w=276}, @{x=174;w=130})
    "$(@(Column $top @{ 88 = $true; 485 = $true })[0].x)"
    # A list beside the results that goes on far below: with more results under these, and with these the last.
    $side = @(@{x=88;w=330}, @{x=88;w=281}, @{x=88;w=262}, @{x=707;w=276})
    "$(@(Column $side @{ 88 = $true; 707 = $true })[0].x) $(@(Column $side @{ 707 = $true })[0].x)"
    function El($name, $parent, $scrolls) {
      $e = New-Object psobject -Property @{ Name = $name; Parent = $parent; Scrolls = $scrolls; Current = (New-Object psobject -Property @{ BoundingRectangle = (New-Object psobject -Property @{ Height = 500.0 }) }) }
      $e | Add-Member ScriptMethod TryGetCurrentPattern { param($p, $o) $o.Value = $this.GetCurrentPattern($p); return $this.Scrolls -ne $null }
      $e | Add-Member ScriptMethod GetCurrentPattern { param($p) New-Object psobject -Property @{ Current = (New-Object psobject -Property @{ VerticallyScrollable = [bool]$this.Scrolls; VerticalViewSize = 25.0; VerticalScrollPercent = 40.0 }) } }
      return $e
    }
    $walker = New-Object psobject; $walker | Add-Member ScriptMethod GetParent { param($e) $e.Parent }
    $page = El 'page' $null $true; $list = El 'list' $page $true; $table = El 'table' $list $false; $row = El 'row' $table $null
    (Scroller $walker.GetParent($row)).Name
    "$(Room $list) [$(Room $table)]"`);
  assert.deepEqual(out, ['3 at 88', '150 0', '88', '88 88', 'list', '600 900 []']);
});

test('where the browser names no scroller (Firefox), a list is cut by the box it scrolls in, not by its rows', WINDOWS, () => {
  const out = reader(`
    ${fn('Frame')}${fn('Room')}${fn('Deep')}
    Add-Type -AssemblyName WindowsBase
    function El($name, $parent, $top, $high) { New-Object psobject -Property @{ Name = $name; Parent = $parent; Current = (New-Object psobject -Property @{ BoundingRectangle = (New-Object System.Windows.Rect 8, $top, 632, $high) }) } }
    $walker = New-Object psobject; $walker | Add-Member ScriptMethod GetParent { param($e) $e.Parent }
    $r = New-Object System.Windows.Rect 0, 85, 1024, 635
    # The glue inbox: a page of 635, the list's box of 567 under a toolbar of 64, 200 rows of 40 in it; 13 px on, at its start, at its end.
    $page = El 'page' $null 85 635; $box = El 'box' $page 149 567
    foreach ($at in 136, 149, -7284) { "$((Frame (El 'row' (El 'grid' $box $at 8000) 136 40)).Name) $(Deep)" }
    "[$((Frame (El 'row' (El 'grid' $box 149 200) 149 40)).Name)]"
    "[$((Frame (El 'row' (El 'grid' (El 'body' $page 85 635) 85 8000) 149 40)).Name)]"`);
  assert.deepEqual(out, ['box 136', 'box 149', 'box -7284', '[]', '[]'], 'a list that fits, and a page that scrolls as a whole, have none');
});

test('the bar at the top of a results page is found from the rows that do not move with the page (pictures of run 51490622530)', WINDOWS, () => {
  // tests/live-bars.json: the brightness of each row of the results' column, from the run's pictures of Google, Bing and
  // DuckDuckGo (numbers only). The page starts at row 80 of the screen.
  const file = path.join(__dirname, 'live-bars.json');
  const out = reader(`
    $p = [IO.File]::ReadAllText('${file}') | ConvertFrom-Json
    function Bar($a, $b, $moved) { $x = [int[]]($p.$a | ForEach-Object { $_ * 10 }); $y = [int[]]($p.$b | ForEach-Object { $_ * 10 }); return 80 + [Glide]::Bar($x, $y, $moved) }
    Bar 'google-wheel2' 'google-wheel3' 100
    Bar 'google-wheel3' 'google-wheel4' 100
    Bar 'google-wheel4' 'google-wheel3' -100
    Bar 'google-page1' 'google-page2' 0
    Bar 'bing-page2' 'bing-page3' 0
    Bar 'bing-results' 'bing-wheel1' 100
    Bar 'bing-wheel1' 'bing-results' -100
    Bar 'ddg-page1' 'ddg-page2' 0
    Bar 'google-page1' 'google-page1' 0`).map(Number);
  assert.deepEqual(out.slice(0, 3), [153, 153, 153], 'Google\'s bar ends at row 153, down and back up');
  assert.ok(Math.abs(out[3] - 153) <= 1 && out[4] >= 143 && out[4] <= 147, `after a page's jump: ${out.slice(3, 5)}`);
  assert.deepEqual(out.slice(5, 8), [80, 80, 80], 'no bar, no edge');
  assert.equal(out[8], 79, 'two copies alike say nothing');
});

test('a page that stands and draws something on itself again does not make the bar taller (run 52007872114: the first result had no mark)', WINDOWS, () => {
  // Real pages of run 51490622530, with something new at two places below the bar (a mark, a sweep, a result drawn again),
  // against the jump of a whole page on the same two sites.
  const file = path.join(__dirname, 'live-bars.json');
  const out = reader(`
    $p = [IO.File]::ReadAllText('${file}') | ConvertFrom-Json
    function Rows($a) { return [int[]]($p.$a | ForEach-Object { $_ * 10 }) }
    foreach ($s in 'google', 'bing') {
      $was = Rows "$s-page2"; $new = [int[]]$was.Clone()
      foreach ($at in 124, 420) { for ($i = $at; $i -lt $at + 25; $i++) { $new[$i] = $new[$i] - 30000 } }
      [Glide]::Bar($was, $new, 0); [Glide]::Bar($new, $was, 0)
      [Glide]::NewPage($true); [Glide]::Look($was, 10, 80); [Glide]::Learn(60, $false, $false)
      [Glide]::Learn([Glide]::Bar($was, $new, 0), $true, $false); [Glide]::Top
    }
    [Glide]::Bar((Rows 'google-page1'), (Rows 'google-page2'), 0); [Glide]::Bar((Rows 'bing-page2'), (Rows 'bing-page3'), 0)`).filter((l) => !l.startsWith('{')).map(Number);   // on a slow machine the marks' edge is told in between
  assert.deepEqual(out.slice(0, 6), [-1, -1, 140, -1, -1, 140], 'nothing is said about the bar, and the one known stays');
  assert.ok(Math.abs(out[6] - 73) <= 1 && out[7] >= 63 && out[7] <= 67, `a jump still says it: ${out.slice(6)}`);
});

test('the opening sweep over a page that stands is not the page jumping: the marks stay; a page that jumps under it still hides them', WINDOWS, () => {
  // Rows of a real results page (run 51490622530). The sweep's tint grows over all of them, its line and the light behind it
  // go down 90 rows from copy to copy.
  const file = path.join(__dirname, 'live-bars.json');
  const out = reader(`
    $p = [IO.File]::ReadAllText('${file}') | ConvertFrom-Json
    function Rows($a) { return [int[]]($p.$a | ForEach-Object { $_ * 10 }) }
    function Swept($rows, $k) { $n = [int[]]$rows.Clone(); for ($i = 0; $i -lt $n.Length; $i++) { $n[$i] -= 300 * $k; if ($i -gt 90 * $k - 60 -and $i -le 90 * $k) { $n[$i] -= 9000 + 150 * ($i - 90 * $k + 60) } }; return ,$n }
    foreach ($s in 'google', 'bing') {
      $stands = Rows $(if ($s -eq 'google') { 'google-page1' } else { 'bing-page2' }); $jumped = Rows $(if ($s -eq 'google') { 'google-page2' } else { 'bing-page3' })
      foreach ($search in $true, $false) {
        [Glide]::Right([Glide]::Total); [Glide]::NewPage($search); [Glide].GetMethod('Anew', [Reflection.BindingFlags]'NonPublic,Static').Invoke($null, @()); [Glide]::Poke(60000)
        [Glide]::Look($stands, 10, 80)
        for ($k = 1; $k -le 6; $k++) { [Glide]::Look((Swept $stands $k), 10, 80); Start-Sleep -Milliseconds 60 }
        "$s search $search stands: $([Glide]::Unsure)"
        if ($search) { for ($k = 1; $k -le 4; $k++) { [Glide]::Look((Swept $jumped $k), 10, 80); Start-Sleep -Milliseconds 60 }; "$s jumps: $([Glide]::Unsure)" }
      }
    }`).filter((l) => !l.startsWith('{'));
  assert.deepEqual(out, ['google', 'bing'].flatMap((s) => [`${s} search True stands: False`, `${s} jumps: True`, `${s} search False stands: True`]));
  // The time the sweep is given covers the sweep.
  const plays = Number(/classList\.remove\('sweeping'\); \}, (\d+)\)/.exec(fs.readFileSync(path.join(__dirname, '../desktop/src/pages/overlay-page.js'), 'utf8'))[1]);
  assert.ok(Number(/learnBar \? (\d+) : 0/.exec(script)[1]) >= plays + 500);
});

test('another tab is chosen: the page with the window\'s title is the one in front, and the old marks do not fade out over it', WINDOWS, () => {
  // Firefox calls the old page and the new one on screen for about a second. Each page: its title, its width, whether it is on screen.
  const from = script.indexOf('      foreach ($d in $docs) {'), choose = script.slice(from, script.indexOf('      $doc = $best\n', from));
  const ways = {
    'new page': [['Results', 1000, 1], ['Hidden', 1000, 0], ['Notes', 1000, 1]],
    'new page first': [['Notes', 1000, 1], ['Results', 1000, 1]],
    'a frame that fills its page': [['Notes', 1000, 1], ['Results', 1000, 1], ['', 1000, 1]],
    'a smaller frame with the title': [['Results', 1000, 1], ['Notes', 900, 1]],
    'nobody has the title': [['Results', 1000, 1], ['Mail', 1000, 1]],
    'two tabs with one title': [['Notes', 1000, 1], ['Notes', 1000, 1]]
  };
  const out = reader(`
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]
    ${fn('Titled')}
    function Page($name, $w, $on, $n) {
      $p = New-Object psobject -Property @{ Current = (New-Object psobject -Property @{ Name = $name }); w = $w; on = $on; n = $n }
      $p | Add-Member ScriptMethod GetCachedPropertyValue { param($x) if ($x -eq $A::IsOffscreenProperty) { -not $this.on } else { New-Object System.Windows.Rect 0, 80, $this.w, 600 } }
      return $p
    }
    $title = 'Notes - Mozilla Firefox'
    ${Object.entries(ways).map(([what, docs]) => `$docs = @(${docs.map(([n, w, on], i) => `(Page '${n}' ${w} $${Boolean(on)} ${i})`).join(', ')}); $best = $null; $bestArea = 0
${choose}
    "${what}: $($best.n)"`).join('\n')}`);
  assert.deepEqual(out, ['new page: 2', 'new page first: 0', 'a frame that fills its page: 0', 'a smaller frame with the title: 0', 'nobody has the title: 0', 'two tabs with one title: 0']);
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0) });
  assert.ok(o.marks().length > 5);
  o.send('overlay:marks', { epoch: 2, p: null, marks: [] });   // the reader: the page went behind another tab (Edge says so first)
  o.send('overlay:marks', { epoch: 0, p: null, marks: [] });   // and then: another page
  assert.equal(o.marks().length + o.leaving(), 0, 'gone at once, none of them left to fade');
  o.send('overlay:marks', { epoch: 3, p: 0, rest: true, marks: inbox(0) });
  const shown = o.marks().length;
  o.send('overlay:marks', { epoch: 4, p: 0, rest: true, marks: [] });
  assert.equal(o.leaving(), shown, 'a read of the same page that finds none for a moment: they ease out, no blink');
});

test('a browser that comes to the front is told at once, though Windows names it before it is there', WINDOWS, () => {
  // The helper's own class, with a stand-in for Windows: it says which window is in front and sends the events. Nothing is shown.
  const helper = require('../desktop/src/browsers.js')._test.WATCH_SCRIPT.replace(/\r\n/g, '\n');
  const from = helper.indexOf('public static class Front {');
  const front = helper.slice(from, helper.indexOf('\n}', from) + 2)
    .replace(/\[DllImport[^\]]*\] static extern IntPtr SetWinEventHook[^;]*;/, 'static IntPtr SetWinEventHook(uint a, uint b, IntPtr c, Heard f, uint d, uint e, uint g) { Up.Set(); return IntPtr.Zero; } public static ManualResetEvent Up = new ManualResetEvent(false); public static void Event(int h) { keep(IntPtr.Zero, 3, (IntPtr)h, 0, 0, 0, 0); }')
    .replace(/\[DllImport[^\]]*\] static extern IntPtr GetForegroundWindow\(\);/, 'public static volatile int Now = 1, Asked; static IntPtr GetForegroundWindow() { Asked++; return (IntPtr)Now; }')
    .replace(/\[DllImport[^\]]*\] static extern int GetWindowThreadProcessId[^;]*;/, 'static int GetWindowThreadProcessId(IntPtr h, out int p) { p = -1; return 0; }');
  const out = reader(`
    Add-Type -TypeDefinition @'
using System; using System.Threading; using System.Diagnostics; using System.Runtime.InteropServices;
public static class Clip { public static string Said = ""; public static void Say(string s) { lock (typeof(Clip)) Said += s + " "; } public static void Pump() { } }
${front}
'@
    [Front]::Start(); [void][Front]::Up.WaitOne(5000); Start-Sleep -Milliseconds 300
    [Front]::Event(2); "as it is named: $([Clip]::Said)"
    Start-Sleep -Milliseconds 100; [Front]::Now = 2; Start-Sleep -Milliseconds 600; "once it is there: $([Clip]::Said)"
    [Front]::Event(3); Start-Sleep -Milliseconds 2500; $n = [Front]::Asked; Start-Sleep -Milliseconds 300; "one that never comes: $([Clip]::Said)and $([Front]::Asked - $n) more looks"`);
  assert.deepEqual(out, ['as it is named: front:|1 ', 'once it is there: front:|1 front:|2 ', 'one that never comes: front:|1 front:|2 and 0 more looks']);
});

test('a hidden window of the browser in front (a link brought to a running Firefox) is not where its page is looked for', WINDOWS, () => {
  // Nothing is shown: a window that is only made, and the desktop itself as one that can be seen.
  const out = reader(`${fn('Shown')}
    $form = New-Object System.Windows.Forms.Form; $hidden = $form.Handle; $seen = [SW]::GetAncestor($hidden, 1)
    $p = New-Object PSObject -Property @{ MainWindowHandle = [IntPtr]::Zero; now = [IntPtr]77 }
    $p | Add-Member ScriptMethod Refresh { $this.MainWindowHandle = $this.now }
    $fp = 5; $browserPid = 5; $browserH = $seen
    "in front and seen: $((Shown $seen $p) -eq $seen)"
    "watched before: $((Shown $hidden $p) -eq $seen)"
    $browserPid = 6
    "another program's before: $(Shown $hidden $p)"
    $browserPid = 5; $browserH = $hidden
    "watched one hidden too: $(Shown $hidden $p)"
    $p.now = [IntPtr]::Zero
    "none to be seen: $((Shown $hidden $p) -eq $hidden)"`);
  assert.deepEqual(out, ['in front and seen: True', 'watched before: True', "another program's before: 77", 'watched one hidden too: 77', 'none to be seen: True']);
  assert.match(script, /\$h = Shown \$h \$p\n  if \(\[SW\]::IsIconic\(\$h\)\)/);
});

test('the band the page is followed by ends where the shortest title does: none of our own marks is in it (run 52006001593: marks went and came 44 times in 6 s)', WINDOWS, () => {
  // The results of that run: x, the box's width, and how far the title reaches where that was asked.
  const rows = [[40, 94], [40, 294, 294], [40, 67], [40, 597, 81], [40, 57], [40, 73], [96, 20]];
  const ps = (list) => `@(${list.map(([x, w, tw]) => `@{ x = ${x}; w = ${w}${tw ? `; tw = ${tw}` : ''} }`).join(', ')})`;
  const out = reader(`${fn('Strip')}
    Strip ${ps(rows)} 40 160
    Strip ${ps([[40, 294, 294], [40, 597, 597]])} 40 160
    Strip ${ps([[40, 294, 294], [40, 597, 597]])} 40 57
    Strip ${ps([[40, 40, 12]])} 40 160`).map(Number);
  assert.deepEqual(out, [57, 160, 57, 30], 'the shortest title of the column; long ones only; never wider again on the page; not under 30 px');
  // Where the overlay puts the marks of these rows: each to the right of the band.
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: rows.slice(0, 6).map(([x, w, tw], i) => ({ k: `r${i}`, x, y: 100 + i * 60, w, h: 26, tw: tw || 0, badge: null, kind: 'scam', label: '', reason: '' })) });
  o.run(100, () => {});
  const lefts = o.marks().map((m) => m.x);
  assert.equal(lefts.length, 6);
  assert.ok(lefts.every((x) => x >= 40 + out[0]), `marks at ${lefts}`);
  // Taken anew for every page, from every row that can have a mark, and given to the band.
  assert.match(script, /if \(-not \$banded\) \{ \$strip = 160 \}\n[\s\S]{0,300}\$strip = Strip \(@\(\$list\) \+ @\(\$ahead\)\) \$bx \$strip\n\s*try \{ \[Glide\]::Region\(\$bx, \$by, \[int\]\[Math\]::Min\(\$strip, /);
});

test('nothing of ours over the bar: the marks are cut at once where the bar can be, and let up late', WINDOWS, () => {
  const out = reader(`
    $n = [Reflection.BindingFlags]'NonPublic,Static'; $r = New-Object Random 7
    $page = [int[]](1..4000 | ForEach-Object { if (($_ % 23) -lt 14) { 140000 + $r.Next(0, 60000) } else { 204000 } })
    $head = [int[]](1..200 | ForEach-Object { 100000 + $r.Next(0, 90000) })
    # The page at $y, with the last $high rows of a bar $tall rows high over its top.
    function Look($y, $high, $tall) {
      $a = [int[]]$page[$y..($y + 634)]; for ($i = 0; $i -lt $high; $i++) { $a[$i] = $head[$tall - $high + $i] }
      [Glide]::Look($a, 10, 80)
    }
    function Top($what) { "$what $([Glide]::Top - 80)" }
    function New($bottom) { [Glide]::NewPage($true); [Glide].GetMethod('Anew', $n).Invoke($null, @()); [Glide]::Whole(80 + $bottom); [Glide]::Rests(80 + $bottom) }
    function Wait { Start-Sleep -Milliseconds 320 }
    [Glide]::Poke(60000)
    # A bar of 64 that hides on the way down and comes back on the way up.
    New 64; Look 100 64 64; Look 110 64 64; Top 'stands'
    Look 130 40 64; Look 150 10 64; Look 170 4 64; Top 'slides away'
    Wait; Look 190 0 64; Look 210 0 64; Top 'gone'
    [Glide]::Up(); Top 'a wheel up'
    Look 200 13 64; Look 190 34 64; Top 'comes back'; Look 180 64 64; Look 170 64 64; Wait; Look 160 64 64; Top 'back'
    Look 180 0 64; Look 200 0 64; Wait; Look 220 0 64; Look 200 0 64; Top 'up by touch'
    Wait; Look 190 0 64; Top 'none came'; [Glide]::Up(); Look 180 0 64; Top 'not again'
    # A header of 139 that goes up with the page until its last 73 stay.
    New 139; Look 0 139 139; Look 20 119 139; Look 50 89 139; Top 'a header that may stick'
    Look 80 73 139; Look 100 73 139; Look 120 73 139; Top 'stuck'; Look 119 0 139; Look 121 0 139; Top 'a wrong word'
    # A copy whose upper part had gone on 12 px further than the rest makes no taller bar; one that stands does.
    New 73; Look 100 73 73; Look 124 73 73; Look 148 73 73
    $a = [int[]]$page[172..806]; for ($i = 0; $i -lt 73; $i++) { $a[$i] = $head[$i] }; for ($i = 73; $i -lt 95; $i++) { $a[$i] = $page[184 + $i] }
    [Glide]::Look($a, 10, 80); Top 'a torn copy'
    # The part of a busy Firefox's copy that was not the next picture has too few lines to say how far on it is.
    $a = [int[]]$page[172..806]; for ($i = 0; $i -lt 73; $i++) { $a[$i] = $head[$i] }; for ($i = 73; $i -lt 161; $i++) { $a[$i] = $(if ($i % 40 -lt 9) { 150000 } else { 204000 }) }
    New 73; Look 100 73 73; Look 124 73 73; Look 148 73 73; [Glide]::Look($a, 10, 80); Top 'a few lines'
    New 73; Look 100 73 73; Look 124 73 73; Look 148 73 73; Look 172 100 100; Look 196 100 100; Top 'a taller one'
    # A header of 105 that goes away with the page, and nothing found where it was at rest.
    New 105; Look 0 105 105; Look 40 65 105; Wait; Look 80 25 105; Top 'half way'; Look 120 0 105; Look 140 0 105; Wait; Look 150 0 105; Top 'past it'
    [Glide]::Up(); Look 140 0 105; Top 'no bar to come back'
    # A header of 139 that goes up with the page, which stops with 39 of it left; then up again. Then 73 of it stick in the
    # middle of a step: that step does not count until the browser is asked (89, not 39 with 73 there).
    New 139; Look 0 139 139; Look 40 99 139; Look 100 39 139; Top 'on its way'; Wait; Look 100 39 139; Top 'what is left'
    [Glide]::Up(); Top 'up again'; Look 90 49 139; Look 80 59 139; Wait; Look 80 59 139; Top 'and stands'; Look 60 79 139; Look 58 81 139; Top 'up by hand'
    New 139; Look 0 139 139; Look 50 89 139; Look 100 73 139; Wait; Look 100 73 139; Top 'stops as it sticks'
    # The page zoomed out: the bar is no longer as tall as it was.
    New 64; Look 100 64 64; Look 110 64 64; [Glide]::Rests(130); [Glide]::Rests(130); Look 130 0 64; Look 150 0 64; Wait; Look 160 0 64; [Glide]::Up(); Top 'zoomed out'
    # Asked once with the bar half way in, it is still the whole one that comes at the next step up.
    New 64; Look 100 64 64; Look 110 64 64; Look 130 0 64; Look 150 0 64; [Glide]::Rests(105); [Glide]::Rests(144); [Glide]::Rests(0); Look 170 0 64; Look 190 0 64; Wait; Look 200 0 64; [Glide]::Up(); Top 'once half way'
    # The page's place put right at rest, further up than was counted: the wheel up after it is still the first.
    New 64; Look 100 64 64; Look 110 64 64; Look 130 0 64; Look 150 0 64; Wait; Look 160 0 64; [Glide]::Right([Glide]::Total + 9); Wait; Look 160 0 64; Look 160 0 64; Top 'put right'; [Glide]::Up(); Top 'then up'
    # A bar that came back at rest, told by the browser as 61: the page's place put right after it lets it stand.
    New 64; Look 100 64 64; Look 110 64 64; Look 130 0 64; Look 150 0 64; Wait; Look 160 0 64; [Glide]::Rests(141); [Glide]::Right([Glide]::Total + 9); Wait; Look 160 64 64; Top 'put right with a bar'
    # A torn copy told a bar of 188 with none on the screen: put right when the browser is asked.
    New 64; [Glide]::Rests(0); [Glide].GetField('bar', $n).SetValue($null, 188); [Glide].GetField('whole', $n).SetValue($null, 268); Top 'torn'; [Glide]::Rests(0, 64); Top 'torn, asked'
    # A bar of 73 that sticks, of a header of 139 that the browser says has gone: it stays.
    New 139; [Glide].GetField('bar', $n).SetValue($null, 73); [Glide]::Rests(0, 139); Top 'said gone'
    New 105; [Glide]::Rests(0); Look 500 0 0; Top 'at rest, none'
    # A bar that hides at the first step down: the browser alone has told it, at rest, near and then far from there.
    function Away { Look 330 0 64; Look 360 0 64; Look 390 0 64; Wait; Look 400 0 64; [Glide]::Up() }
    New 64; Look 270 64 64; Look 300 0 64; [Glide]::Rests(144); Away; Top 'told near'
    New 64; Look 100 64 64; Look 200 0 64; Look 300 0 64; [Glide]::Rests(144); Away; Top 'told far'
    New 64; Look 100 64 64; Look 200 0 64; [Glide]::Rests(90); Look 300 0 64; [Glide]::Rests(144); Away; Top 'half way in between'
    # Asked while it slides in, two times 30 px apart, and each time once more when it stood.
    [Glide]::NewPage($true); [Glide].GetMethod('Anew', $n).Invoke($null, @()); Look 300 0 64; [Glide]::Rests(106); [Glide]::Rests(144); Look 315 0 64; Look 330 0 64; [Glide]::Rests(106); [Glide]::Rests(144); Start-Sleep -Milliseconds 40; Look 350 0 64; Look 370 0 64; Wait; Look 380 0 64; [Glide]::Up(); Top 'asked as it slides in'
    # A header of 139 that sticks as 73, the page stopped on its way up: Firefox has the header in the middle of the page.
    New 139; Look 0 139 139; Look 40 99 139; Look 100 73 139; Look 160 73 139; Look 220 73 139; [Glide]::Rests(219); Look 210 73 139; Look 200 73 139; Wait; Look 200 73 139
    [Glide]::Astray(); Top 'astray, stuck'; [Glide]::Astray(); [Glide]::Up(); Top 'and on up'
    # The same, and the last copy of the way up was torn: 120 told once, taken for a bar of 151 coming back.
    New 139; Look 0 139 139; Look 40 99 139; Look 100 73 139; Look 160 73 139; Look 220 73 139; [Glide]::Rests(219); Look 210 73 139; Look 200 73 139; Wait; Look 200 73 139
    [Glide].GetField('bar', $n).SetValue($null, 151); [Glide]::Astray(); Top 'astray, torn'
    [Glide].GetField('bar', $n).SetValue($null, 185); [Glide]::Rests(0, 139); Top 'said gone, torn'
    # At the top of the page the browser has the header itself: what little was told twice on the way there says nothing.
    New 139; Look 0 139 139; [Glide].GetField('stood', $n).SetValue($null, 8); [Glide].GetField('bar', $n).SetValue($null, 73); [Glide]::Rests(219); 'at the top bar ' + [Glide].GetField('bar', $n).GetValue($null)
    # A header that has just stuck, told as 10 on its way, and nothing told since: the cut stays.
    New 73; Look 100 73 73; Look 124 73 73; [Glide].GetField('lowAt', $n).SetValue($null, [Environment]::TickCount - 1000); [Glide].GetField('bar', $n).SetValue($null, 10); [Glide].GetField('told', $n).SetValue($null, -1)
    $let = [Glide].GetMethod('LetUp', $n); $let.Invoke($null, @()); Top 'not told'; [Glide].GetField('told', $n).SetValue($null, 10); $let.Invoke($null, @()); Top 'told so'
    # 3 of a bar of 73 told in a torn copy, then a jump the copies cannot follow, put right by the browser: the cut stays.
    New 73; Look 100 73 73; Look 124 73 73; Look 148 73 73; Look 172 3 73; Look 196 3 73; Look 1500 3 73; Start-Sleep -Milliseconds 170; Look 2300 3 73; "lost $([Glide]::Unsure)"; [Glide]::Right([Glide]::Total - 2104); Wait; Look 2300 3 73; Look 2300 3 73; Top 'lost, put right'
    # The same with nobody to say where the bar ends: 1.5 s after the page last moved the cut ends.
    [Glide].GetField('LastMove').SetValue($null, [Environment]::TickCount - 1600); $let.Invoke($null, @()); Top 'nobody says'
    # On the way up, 84 of a bar of 73 that stands, told in a torn copy: not the whole header of 139 coming back.
    New 139; [Glide].GetField('stood', $n).SetValue($null, 73); [Glide].GetField('was', $n).SetValue($null, 73); [Glide].GetField('bar', $n).SetValue($null, 73); [Glide]::Learn(84, $false, $true); 'stands ' + [Glide].GetField('bar', $n).GetValue($null)
    [Glide].GetField('stood', $n).SetValue($null, 0); [Glide].GetField('was', $n).SetValue($null, 0); [Glide]::Learn(84, $false, $true); 'comes ' + [Glide].GetField('bar', $n).GetValue($null)
    # Told in the middle of the page: where it has stood, or nowhere when none has.
    Wait; New 73; Look 100 73 73; Look 124 73 73; Look 100 73 73; Look 60 0 73; Look 20 0 73; Look 0 0 73; Wait; Look 0 0 73; Top 'gone at the top'; [Glide]::Astray(); Top 'astray'
    [Glide]::NewPage($true); [Glide]::Astray(); Top 'astray, none known'
    # The bar let up after a jump, and found again by a read at rest that has nothing else to say.
    New 64; Look 100 64 64; Look 110 64 64; Look 130 0 64; Look 150 0 64; Wait; Look 160 0 64; 'again'; [Glide]::Rests(144)`);
  assert.equal(out.slice(out.indexOf('again') + 1).join(), '{"px":{"top":144}}', 'a bar found at rest is told at once');
  out.splice(out.indexOf('again'));
  const said = out.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l).px).filter((p) => p.dy === undefined);
  assert.deepEqual(out.filter((l) => !l.startsWith('{')), ['stands 64', 'slides away 64', 'gone 0', 'a wheel up 64', 'comes back 64', 'back 64', 'up by touch 64', 'none came 0', 'not again 0',
    'a header that may stick 139', 'stuck 73', 'a wrong word 73', 'a torn copy 73', 'a few lines 73', 'a taller one 100', 'half way 65', 'past it 0', 'no bar to come back 0',
    'on its way 139', 'what is left 39', 'up again 139', 'and stands 59', 'up by hand 81', 'stops as it sticks 89', 'zoomed out 50', 'once half way 64', 'put right 0', 'then up 64', 'put right with a bar 61', 'torn 188', 'torn, asked 64', 'said gone 73', 'at rest, none -81', 'told near 0', 'told far 64',
    'half way in between 64', 'asked as it slides in 64', 'astray, stuck 73', 'and on up 139', 'astray, torn 73', 'said gone, torn 73', 'at the top bar 73', 'not told 73', 'told so 10', 'lost True', 'lost, put right 73', 'nobody says 3', 'stands 84', 'comes 139', 'gone at the top 0', 'astray 73', 'astray, none known -81']);
  assert.ok(said.some((p) => p.top === 144) && said.some((p) => p.top === 80), 'and the overlay is told without waiting for the page to move');
});

test('the overlay cuts the marks where it is told, also when the page has not moved', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, clip: { top: 0, bottom: 500 }, marks: [{ k: 'a', x: 40, y: 30, w: 300, h: 26, tw: 100, badge: null, kind: 'scam', label: '', reason: '' }] });
  o.send('overlay:px', { dy: NaN, p: null, t: null, lone: false, top: 64 });
  assert.match(o.clip(), /^inset\(65px /);
  assert.equal(o.stepAside(), false);
});

test('a read that puts a jump right and makes the band narrower leaves no doubt behind', WINDOWS, () => {
  const out = reader(`
    $n = [Reflection.BindingFlags]'NonPublic,Static'; $r = New-Object Random 7
    $page = [int[]](1..2400 | ForEach-Object { if (($_ % 23) -lt 14) { 140000 + $r.Next(0, 60000) } else { 204000 } })
    function At($y, $wide) { return [int[]]($page[$y..($y + 634)] | ForEach-Object { [int]($_ * $wide / 160) }) }
    [Glide]::Poke(60000)
    [Glide]::Look((At 100 160), 10, 80); [Glide]::Look((At 1100 160), 10, 80); Start-Sleep -Milliseconds 200; [Glide]::Look((At 1100 160), 10, 80); "$([Glide]::Unsure)"
    [Glide]::Right(-1000); [Glide].GetMethod('Anew', $n).Invoke($null, @())
    1..3 | ForEach-Object { [Glide]::Look((At 1100 60), 10, 80); Start-Sleep -Milliseconds 200 }; "$([Glide]::Unsure)"
    [Glide]::Look((At 1130 60), 10, 80); "$([Glide]::Unsure) $([Glide]::Total)"`).filter((l) => !l.startsWith('{'));
  assert.deepEqual(out, ['True', 'False', 'False -1030'], 'lost; put right, in a narrower band; and followed again');
});

test('a copy whose upper part is of another picture does not make the bar taller (Firefox, run 51709820680: marks beside rows in full view went)', WINDOWS, () => {
  // As there: the page 12 px on, its rows down to the 190th already 22 on; then a whole copy again. And a second bar under
  // the first, which stands still, still counts.
  const out = reader(`
    $r = New-Object Random 7
    $page = [int[]](1..2400 | ForEach-Object { if (($_ % 23) -lt 14) { 140000 + $r.Next(0, 60000) } else { 204000 } })
    $bar = [int[]](1..110 | ForEach-Object { 100000 + $r.Next(0, 90000) })
    function At($y, $high, $upper, $to) {
      $a = [int[]]$page[$y..($y + 634)]
      if ($to) { for ($i = 0; $i -lt $to; $i++) { $a[$i] = $page[$upper + $i] } }
      for ($i = 0; $i -lt $high; $i++) { $a[$i] = $bar[$i] }
      return $a
    }
    function Known { [Glide]::NewPage($true); [Glide]::Learn(73, $false, $false) }
    Known; "$([Glide]::Bar((At 200 73), (At 212 73 222 190), 12)) $([Glide]::Bar((At 212 73 222 190), (At 240 73), 28)) $([Glide]::Bar((At 240 73), (At 260 73), 20))"
    "$([Glide]::Bar((At 200 110), (At 212 110), 12))"
    [Glide]::NewPage($true); "$([Glide]::Bar((At 200 73), (At 212 73), 12))"`);
  assert.deepEqual(out, ['-1 -1 73', '110', '73'], 'torn, the one after it, a whole one; a taller bar; none known yet');
});

test('a bar that comes counts at once, one that goes 0.3 s after the pixels say so, and each movement carries the edge', WINDOWS, () => {
  const out = reader(`
    $r = New-Object Random 7
    $page = [int[]](1..2400 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    $bar = [int[]](1..70 | ForEach-Object { if (($_ % 9) -lt 5) { 30000 + $r.Next(0, 9000) } else { 60000 } })
    function At($y, $on) { $a = [int[]]$page[$y..($y + 599)]; if ($on) { for ($i = 0; $i -lt 70; $i++) { $a[$i] = $bar[$i] } }; return $a }
    [Glide]::NewPage($true); [Glide]::Poke(60000)
    [Glide]::Look((At 100 $false), 10, 80); [Glide]::Top
    [Glide]::Look((At 140 $true), 10, 80); [Glide]::Look((At 180 $true), 10, 80); [Glide]::Top
    [Glide]::Look((At 150 $false), 10, 80); 'one: ' + [Glide]::Top
    [Glide]::Look((At 120 $false), 10, 80); [Glide]::Look((At 100 $false), 10, 80); 'two: ' + [Glide]::Top
    Start-Sleep -Milliseconds 320; [Glide]::Look((At 80 $false), 10, 80); 'late: ' + [Glide]::Top
    [Glide]::NewPage($false); [Glide]::Look((At 140 $true), 10, 80); [Glide]::Top`);
  const px = out.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l).px).filter((p) => p.dy !== undefined).map((p) => p.top);
  const said = out.filter((l) => !l.startsWith('{'));
  assert.equal(said[0], '-1');
  assert.ok(Math.abs(said[1] - 150) <= 2, said[1]);
  // The synthetic bar's last rows can look like the page's by chance: a few rows either way.
  assert.ok(Math.abs(Number(said[2].slice(5)) - 150) <= 4, said[2]);
  assert.ok(Math.abs(Number(said[3].slice(5)) - 150) <= 4, said[3]);
  assert.equal(said[4], 'late: 80');
  assert.equal(said[5], '-1', 'a message list has its own box');
  assert.equal(String(px[1]), said[1]);
  assert.equal(px[px.length - 1], undefined);
});

test('a mark slides under the page\'s bar: cut at its edge, digits too, and no tip opens for one that is under it', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0), clip: { top: 0, bottom: 560 } });
  assert.equal(o.clip(), 'inset(0px 0 140px 0)');
  o.send('overlay:px', { dy: -10, p: -10, top: 73 });
  assert.equal(o.clip(), 'inset(74px 0 140px 0)', 'in the same message as the movement, to the pixel');
  const html = fs.readFileSync(path.join(__dirname, '../desktop/src/pages/overlay.html'), 'utf8');
  assert.match(html, /#clip, \.binary-veil \{ clip-path: var\(--clip, none\); \}/);
  const page = fs.readFileSync(path.join(__dirname, '../desktop/src/pages/overlay-page.js'), 'utf8');
  assert.match(page, /if \(shows\(m\._cy \+ shiftY\) && Math\.abs\(ev\.clientX/);
});

test('the rows an inbox holds ready are read one screen each way at most, and only from the list on screen', WINDOWS, () => {
  const out = reader(`
    ${fn('Near')}
    function B($x, $y, $w, $h) { New-Object System.Windows.Rect $x, $y, $w, $h }
    Add-Type -AssemblyName WindowsBase
    $box = B 184 144 820 560; $like = B 184 304 800 40
    "$(Near (B 184 704 800 40) $like $box) $(Near (B 184 1240 800 40) $like $box) $(Near (B 184 104 800 40) $like $box)"
    "$(Near (B 184 1264 800 40) $like $box) $(Near (B 184 -460 800 40) $like $box)"
    "$(Near (B 10 704 800 40) $like $box) $(Near (B 184 704 500 40) $like $box) $(Near (B 184 704 800 5) $like $box) $(Near (B 184 400 800 40) $like $box)"`);
  assert.deepEqual(out, ['True True True', 'False False', 'False False False False'], 'just outside; past one screen; another list, another width, no height, hidden within the list');
  assert.match(script, /if \(\$box -and -not \[double\]::IsInfinity\(\$box\.Height\) -and \$box\.Height -ge 120\) \{\n\s*foreach \(\$row in \$off\)/, 'none without the list\'s own box');
  assert.doesNotMatch(script, /ScrollIntoView|\.SetScrollPercent|\.ScrollVertical|\.Scroll\(|\.Realize\(|\.Invoke\(|\.Select\(/, 'nothing is scrolled, loaded or opened');
});

test('only the rows to check are asked for their words: on screen, or one screen of the list away; never the rest of the page', WINDOWS, () => {
  const from = script.indexOf('    $list = New-Object System.Collections.ArrayList; $off =');
  const loops = script.slice(from, script.indexOf('    $sw.Stop(); $readMs', from));
  const out = reader(`
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]
    $asked = New-Object System.Collections.ArrayList; $moveBy = 0; $step = 0; $jumps = -1; $swapAt = 999
    $wordCache = 'words'
    ${fn('Gecko')}${fn('Words')}
    ${fn('Near')}${fn('Matched')}${fn('Known')}
    function Scroller { 'the list' | Add-Member -PassThru NoteProperty Current (New-Object PSObject -Property @{ BoundingRectangle = (New-Object System.Windows.Rect 184, 144, 820, 560) }) }
    function Room { @(0, 5000) }; function PlaceBar { }
    $walker = New-Object PSObject | Add-Member -PassThru ScriptMethod GetParent { 'parent' }
    function Row($i, $x, $y, $hidden) {
      $o = New-Object PSObject -Property @{ i = $i; hidden = $hidden; at = (New-Object System.Windows.Rect $x, $y, 800, 40) }
      $o | Add-Member ScriptMethod GetCachedPropertyValue { param($p) if ($p -eq $A::IsOffscreenProperty) { $this.hidden } elseif ($p -eq $A::BoundingRectangleProperty) { $this.at } else { throw 'its words came unasked' } }
      $o | Add-Member -PassThru ScriptMethod GetUpdatedCache { param($c)
        [void]$asked.Add($this.i); $script:moveBy += $step
        $w = New-Object PSObject -Property @{ i = $(if ($asked.Count -gt $swapAt) { $this.i + 1 } else { $this.i }); at = (New-Object System.Windows.Rect $this.at.X, ($this.at.Y + $moveBy + $(if ($this.i -eq $jumps) { 1040 } else { 0 })), 800, 40) }
        $w | Add-Member -PassThru ScriptMethod GetCachedPropertyValue { param($p) if ($p -eq $A::BoundingRectangleProperty) { $this.at } else { "Sender $($this.i), a subject and a preview" } } }
    }
    $r = New-Object System.Windows.Rect 0, 80, 1024, 640; $scrollEl = $null; $lastDy = 0
    # 200 rows of one list, 14 of them in view, and another list (a folder's) hidden beside it.
    function Rows($at) { @(0..199 | ForEach-Object { $y = 144 + ($_ - 60) * 40 + $at; Row $_ 184 $y ($y -lt 144 -or $y -ge 704) }) + @(0..9 | ForEach-Object { Row (900 + $_) 10 (704 + $_ * 40) $true }) }
    $rows = Rows 0
    ${loops}
    "$($list.Count) $($ahead.Count) $(($asked | Measure-Object -Minimum).Minimum)-$(($asked | Measure-Object -Maximum).Maximum) $($asked.Count) $torn"
    # The next reads, with the list on its way: 80 px further on when the places are asked, and 5 more at every row after that.
    Known (@($list) + @($ahead)) 0
    function Again { $script:asked.Clear(); $script:moveBy = 0; $script:lastDy = 0 }
    # Edge drops such a read at the first row that has moved.
    $rows = Rows -80; $step = -5; $fname = 'msedge'; Again
    ${loops}
    "$($asked.Count) $torn"
    $fname = 'firefox'; Again
    ${loops}
    "$($asked.Count) $torn $(Matched (@($list) + @($ahead)))"
    $jumps = 70; Again
    ${loops}
    "$torn"
    $jumps = -1; $swapAt = 30; Again
    ${loops}
    "$($asked.Count) $torn"
    $swapAt = 999; $step = 0; Again
    foreach ($q in $rows) { if ($q.i -ge 66) { $q.at = New-Object System.Windows.Rect $q.at.X, ($q.at.Y - 16), 800, 40 } }
    ${loops}
    "$torn [$(Matched (@($list) + @($ahead)))]"`);
  assert.deepEqual(out, ['14 28 46-87 42 False', '1 True', '43 False -80', 'True', '43 True', 'False []'],
    '14 in view and 14 each way of 210; a list on its way is placed by its messages; a row given another message, messages changed halfway, and places of two moments are not');
  assert.doesNotMatch(script, /\$rowCache\.Add\(\$A::NameProperty\)/);
  assert.match(script, /if \(\$torn\) \{ \$at = \$null \}\n/, 'and such a read is not used');
});

test('rows waiting outside the list are checked after those on screen, and count only once they scroll in', async () => {
  const file = path.join(__dirname, '../desktop/src/watch.js');
  const m = new (require('module'))(file, module);
  m.filename = file; m.paths = module.paths;
  m._compile(`${fs.readFileSync(file, 'utf8')}\nmodule.exports = { onMail, use: (o) => { opts = o; }, counts: () => state.counts };`, file);
  const asked = [], said = [];
  m.exports.use({ log() {}, onMarks: (p) => said.push(p), api: async (_url, body) => {
    asked.push(body.emails.map((e) => e.subject));
    return { results: body.emails.map((e) => ({ key: e.key, verdict: { overall: { badge: /prize/.test(e.subject) ? 'red' : null, label: 'x' }, threats: {}, reasons: [] } })) };
  } });
  const row = (i, y, a) => ({ t: `Sender ${i}, ${i === 2 ? 'prize' : 'note'} ${i}, the preview of it`, x: 0, y, w: 800, h: 40, ...(a ? { a: 1 } : {}) });
  const read = (at, p) => ({ for: 'https://mail.google.com/mail/u/0/', p, rest: 1, clip: { top: 100, bottom: 180 }, mail: [0, 1, 2, 3].map((i) => row(i, 100 + i * 40 + at, i * 40 + at >= 80 || i * 40 + at < 0)) });
  await m.exports.onMail(read(0, 0));
  assert.equal(asked.length, 2);
  assert.equal(asked[0].length, 2, 'those on screen first');
  assert.equal(asked[1].length, 2);
  assert.deepEqual(m.exports.counts(), { checked: 2, flagged: 0 });
  const last = said[said.length - 1].marks;
  assert.equal(last.length, 4, 'and all four have their marks ready');
  assert.equal(last.filter((x) => x.pending).length, 0);
  assert.equal(said[0].checking, 2);
  await m.exports.onMail(read(-80, -80));
  assert.equal(asked.length, 2, 'nothing asked twice');
  assert.deepEqual(m.exports.counts(), { checked: 4, flagged: 1 });
  // The page reuses a waiting row for another email: its old mark is gone with the next read, before it can scroll in.
  const recycled = read(0, 0);
  recycled.mail[2].t = 'Sender 9, note 9, another message now';
  await m.exports.onMail(recycled);
  const marks = said[said.length - 1].marks;
  assert.equal(marks.find((x) => x.y === 180).badge, null);
  assert.equal(marks.filter((x) => x.badge).length, 0);
});

test('an email whose sender\'s address was not read gets a warning or no mark, never a tick, and is not counted as "No warning"', () => {
  const o = overlaySandbox();
  const rows = [0, 1, 2, 3].map((i) => ({ k: `m${i}`, row: true, x: 0, y: 100 + i * ROW, w: 800, h: ROW, badge: i === 1 ? 'red' : null, kind: 'scam', label: '', reason: '', partial: i > 0 }));
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: rows.map((m) => ({ ...m, badge: null, partial: false, pending: true })) });
  assert.equal(o.marks().length, 4, 'while it is checked, each row says so');
  o.send('overlay:marks', { epoch: 2, p: 0, rest: true, marks: rows });
  o.run(400);
  assert.deepEqual(o.marks().map((m) => m.state), ['clear', 'red:scam'], 'the row with its address keeps its tick, the warning stays, the other two have none');
});

test('the app draws no tick from a verdict that is only partial', async () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(src('desktop/src/watch.js'), /partial: v\.overall\.partial === true/);
  assert.match(src('desktop/src/overlay.js'), /partial: Boolean\(m\.partial\)/);
});   // The companion's own rows: tests/extension.test.js runs its script.

test('a result read before it is in view is not counted in the corner until it scrolls in', () => {
  const o = overlaySandbox();
  const rows = [0, 1, 2, 3].map((i) => ({ k: `r${i}`, x: 88, y: 100 + i * 100, w: 300, h: 27, badge: i === 3 ? 'red' : null, kind: 'scam', label: '', reason: '', ahead: i > 1 }));
  o.send('overlay:page', { host: 'duckduckgo.com', search: true });
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: rows, clip: { top: 80, bottom: 280 } });
  o.run(200);
  const before = o.words();
  assert.doesNotMatch(before, /flagged/, before);
  o.send('overlay:marks', { epoch: 2, p: -200, rest: true, marks: rows.map((r) => ({ ...r, y: r.y - 200 })), clip: { top: 80, bottom: 280 } });
  o.run(600);
  assert.match(o.words(), /1 flagged/);
});

test('a read made on the way marks only rows whose place is sure: known, or found there twice (Firefox answers over two pictures, run 52023276344)', WINDOWS, () => {
  const place = (start, first = '    $at = PageAt $before (AnchorDy)\n') => { const from = script.indexOf(first, script.indexOf(start)); return script.slice(from, script.indexOf('    $wasOwed = $owed', from)); };
  for (const [by, code] of [['u', place('    $sig = ((@($list)', '    $dyNow = AnchorDy\n')], ['t', place('    $sig = (@($list)')]]) {
    const out = reader(`
      ${fn('Gecko')}${fn('Matched')}${fn('Known')}${fn('Sure')}
      $fname = 'firefox'
      function PageAt { $null }; function AnchorDy { 1 }; function Resting { $false }
      $column = @(@{ x = 10 }); $torn = $false; $maybe = @{}; $probe = 'p'; $probeB = @{ X = 10; Y = 0 }; $probeT = ''
      function Row($n, $y) { @{ '${by}' = "row $n"; x = 10; y = $y } }
      function Read($rows, $next, $follow) { $script:list = $rows; $script:ahead = $next; $script:sig = 'all'; $script:fy = $follow; $script:probeB.Y = $rows[0].y }
      function Said($what) { "$what $at $sig " + ((@($list) + @($ahead) | ForEach-Object { $_['${by}'] -replace 'row ' }) -join ',') }
      Known @((Row 1 100), (Row 2 200), (Row 3 300)) 0
      # 40 px further on, and the two new rows were told a step of 27 px later.
      Read @((Row 1 60), (Row 2 160), (Row 3 260)) @((Row 4 333), (Row 5 433)) 60
      ${code}
      Said 'torn'; Known (@($list) + @($ahead)) $at
      # The next read has them where they are, which is not where the last one did; the one after agrees with it.
      Read @((Row 1 30), (Row 2 130), (Row 3 230)) @((Row 4 330), (Row 5 430)) 30
      ${code}
      Said 'other'; Known (@($list) + @($ahead)) $at
      # The same again with the page where it was says nothing new. A row that is there twice keeps both its marks.
      Read @((Row 1 30), (Row 2 130), (Row 3 230)) @((Row 4 330), (Row 5 430)) 30
      ${code}
      Said 'the same'; Known (@($list) + @($ahead)) $at
      Read @((Row 1 10), (Row 2 110), (Row 3 210)) @((Row 4 310), (Row 5 410)) 10
      ${code}
      Said 'twice'; Known (@($list) + @($ahead)) $at
      Read @((Row 5 300), (Row 4 200)) @((Row 6 400)) 400
      ${code}
      Said 'followed'
      Known @((Row 1 100), (Row 2 200), (Row 3 300), (Row 3 400)) 0
      Read @((Row 1 60), (Row 2 160), (Row 3 260), (Row 3 360)) @() 60
      ${code}
      Said 'two alike'
      # The torn one again, in Edge.
      $fname = 'msedge'; $maybe = @{}
      Known @((Row 1 100), (Row 2 200), (Row 3 300)) 0
      Read @((Row 1 60), (Row 2 160), (Row 3 260)) @((Row 4 333), (Row 5 433)) 60
      ${code}
      Said 'Edge'`.replace(/Known (.*?)(?=\n|;|$)/g, `Known $1 '${by}'`));
    assert.deepEqual(out, ['torn -40 all|some 1,2,3', 'other -70 all|some 1,2,3', 'the same -70 all|some 1,2,3', 'twice -90 all 1,2,3,4,5',
      by === 't' ? 'followed -200 all|some 5,4' : 'followed  all|some 5,4', 'two alike -40 all 1,2,3,3',
      by === 't' ? 'Edge -40 all 1,2,3,4,5' : 'Edge -40 all|some 1,2,3'], `${by}: an inbox outside Firefox is placed as in 1.23.5`);
  }
});

test('a jump that falls into a read of resting results is left to the follower to see, never settled by that read (runs 52185510554 and 52185514167)', WINDOWS, () => {
  const from = script.indexOf('    $dyNow = AnchorDy\n');
  assert.ok(from > 0);
  const code = script.slice(from, script.indexOf('    $rest = Resting\n', from));
  const out = reader(`
    ${fn('PageAt')}${fn('Matched')}${fn('Known')}${fn('Sure')}
    [Glide]::Right(100)
    function AnchorDy { $script:after }; function Resting { $script:still }
    $column = @(@{ x = 10 }); $maybe = @{}; $readP = 100; $sig = ''
    function Case($name, $was, $before, $after, $still) {
      Known @(@{ u = 'a'; y = 300 }, @{ u = 'b'; y = 400 }) 100 'u'
      $lastDy = $was; $script:after = $after; $script:still = $still
      $list = @(@{ u = 'a'; x = 10; y = 856 }, @{ u = 'b'; x = 10; y = 956 }); $ahead = @(); $fy = 856
      ${code}
      "$name [$at]"
    }
    Case 'jumped during it' 0 0 556 $true
    Case 'jumped just before it' 0 556 556 $true
    Case 'stood' 0 0 0 $true
    Case 'moved and seen' 556 556 556 $true
    Case 'on the way' 0 0 556 $false`);
  assert.deepEqual(out, ['jumped during it []', 'jumped just before it []', 'stood [100]', 'moved and seen [656]', 'on the way [656]']);
});

test('a Firefox inbox is placed by one read with nothing drawn meanwhile and the list where the pixels have it, before the page counts as at rest', WINDOWS, () => {
  const from = script.indexOf('    $at = PageAt $before (AnchorDy)\n', script.indexOf('$url -match $mail) {\n    $sw'));
  const end = '$owed = -not $sure\n';
  assert.ok(from > 0 && script.indexOf(end, from) > from);
  const code = script.slice(from, script.indexOf(end, from) + end.length);
  const out = reader(`
    ${fn('Gecko')}${fn('Matched')}${fn('Known')}${fn('Sure')}
    function PageAt { if (Resting) { [Glide]::Total } }; function AnchorDy { }; function Resting { $script:resting }; function Deep { $script:after }
    [Glide]::Right(-900); $deepWas = 149; $deepAt = 0; $deep = -751; $column = @(); $readP = 0; $known = @{}; $maybe = @{}; $spots = @{}; $fname = 'firefox'; $owed = $true; $script:resting = $false
    # One read: whether the list was drawn while it went on, and whether it came out torn.
    function Read($name, $deep, $after, $drew, $torn, $went) {
      $script:after = $after; $sig = 'a'
      $before = $null; $list = @(@{ t = $sig; x = 0; y = 5 }); $ahead = @(); $probe = $null; $fy = 5
      $drawn = [Glide]::Drawn; if ($drew) { [Glide]::Drawn = $drawn + 30 }
      . { ${code} } | Out-Null
      $script:owed = $owed
      "$name [$at] $rest $owed"
    }
    Read 'stood' -751 -751 $false $false 0
    Read 'the page was busy' -451 -451 $false $false 0
    Read 'three px off' -748 -748 $false $false 0
    Read 'went on in it' -751 -760 $false $false 0
    Read 'no word of the list' $null $null $false $false 0
    Read 'drawn meanwhile' -751 -751 $true $false 0
    Read 'torn' -751 -751 $false $true 0
    Read 'moved in it' -751 -751 $false $false 4
    $private = [Reflection.BindingFlags]'NonPublic,Static'
    [Glide].GetField('lost', $private).SetValue($null, $true); Read 'lost' -751 -751 $false $false 0; [Glide].GetField('lost', $private).SetValue($null, $false)
    [Glide].GetField('unsureAt', $private).SetValue($null, 5); Read 'jumped' -751 -751 $false $false 0; [Glide].GetField('unsureAt', $private).SetValue($null, 0)
    $fname = 'msedge'
    Read 'Edge' -751 -751 $false $false 0
    $script:resting = $true
    Read 'at rest' $null $null $false $false 0`);
  assert.deepEqual(out, ['stood [-900] True True', 'the page was busy [] False True', 'three px off [] False True', 'went on in it [] False True', 'no word of the list [] False True', 'drawn meanwhile [] False True',
    'torn [] False True', 'moved in it [] False True', 'lost [] False True', 'jumped [] False True', 'Edge [] False True', 'at rest [-900] True False']);
});

test('in Firefox the word of the browser settles a results page the pixels have lost, once both have stood', WINDOWS, () => {
  const out = reader(`
    # One clock for the whole test: with the real one a slow machine made "20 ms ago" 150 ms ago before it was asked.
    ${fn('Gecko')}${fn('Settled').replace('[Environment]::TickCount', '$now')}
    $search = 'results'; $mail = 'mail'; $readP = -200; $now = [Environment]::TickCount
    function Case($name, $browser, $page, $total, $moved, $drawn, $wheel) {
      $script:fname = $browser; $script:url = $page; [Glide]::Right($total); [Glide]::Drawn = $now - $drawn; $script:lastMoveAt = $now - $moved
      [Wheel].GetField('LastWheel').SetValue($null, $now - $wheel)
      "$name $(Settled 30)"
    }
    Case 'counted short' 'firefox' 'results' -140 160 160 300
    Case 'the same place' 'firefox' 'results' -169 160 160 300
    Case 'the word is new' 'firefox' 'results' -140 20 160 300
    Case 'the picture is new' 'firefox' 'results' -140 160 20 300
    Case 'the wheel just turned' 'firefox' 'results' -140 160 160 60
    Case 'Edge' 'msedge' 'results' -140 160 160 300
    Case 'an inbox' 'firefox' 'mail' -140 160 160 300
    [Glide].GetField('lost', [Reflection.BindingFlags]'NonPublic,Static').SetValue($null, $true)
    $lost = [Glide]::Unsure; $script:url = 'results'; [Glide]::Drawn = $now - 160
    "lost $lost $(Settled 60)"
    [Glide]::Right(-140); [Glide].GetField('lost', [Reflection.BindingFlags]'NonPublic,Static').SetValue($null, $true)
    $script:lastMoveAt = $now - 400; "lost, stopped there $(Settled 60)"; $script:lastMoveAt = $now - 5000; "changed in place $(Settled 60)"`);
  assert.deepEqual(out, ['counted short True', 'the same place False', 'the word is new False', 'the picture is new False', 'the wheel just turned False', 'Edge False', 'an inbox False', 'lost True True', 'lost, stopped there True', 'changed in place False']);
  assert.match(script, /if \(Settled \$dy\) \{ \[Glide\]::Right\(\$readP \+ \$dy\); Shifted 'settle' \}/);
});

test('a Firefox inbox that stands elsewhere than was counted has no marks until the two agree or the page is read', WINDOWS, () => {
  const out = reader(`
    ${fn('Shifted')}${fn('Gecko')}${fn('Doubted')}
    $search = '/search'; $url = 'mail'; $fname = 'firefox'; $lastDx = 0; $lastDy = 0; $readP = 0; $toldAt = $null; $toldOn = 0
    # The browser says so, and has said so for 100 ms.
    function Told($at) { Doubted $at; $script:toldOn -= 100; Doubted $at }
    [Glide]::Right(-729)
    [Glide]::Drawn = [Environment]::TickCount; Told -684; "moving $([Glide]::Unsure)"
    [Glide]::Drawn = [Environment]::TickCount - 100; Told -724; "near $([Glide]::Unsure)"
    Told -684; Told -684; "stands elsewhere $([Glide]::Unsure)"
    [Glide]::Drawn = [Environment]::TickCount; Told -729; "met on the way $([Glide]::Unsure)"
    [Glide]::Drawn = [Environment]::TickCount - 100; Told -729; "agree $([Glide]::Unsure)"
    Doubted -684; "just said $([Glide]::Unsure)"; Told -684; [Glide]::Right(-684); "read $([Glide]::Unsure)"
    Told -500; [Glide]::NewPage($true); "another page $([Glide]::Unsure)"
    $url = 'x/search'; Told -100; "results $([Glide]::Unsure)"
    $url = 'mail'; $fname = 'msedge'; Told -100; "Edge $([Glide]::Unsure)"`);
  assert.deepEqual(out.filter((l) => !l.startsWith('{')), ['moving False', 'near False', 'stands elsewhere True', 'met on the way True', 'agree False', 'just said False', 'read False', 'another page False', 'results False', 'Edge False']);
  const said = out.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  assert.deepEqual(said.map((s) => (s.px ? ['lone', s.px.lone] : ['sure', s.shift.sure, s.shift.p])), [['lone', 1], ['sure', 1, -729], ['lone', 1], ['lone', 1]], 'told once each: away, back in place, away, away');
  assert.match(script, /Doubted \(\$readP \+ \$dy\)/); assert.match(script, /Doubted \(\$deepAt \+ \$deep - \$deepWas\)/);
});

test('rows that all went another way than the page make no bar as tall as the search for one goes', WINDOWS, () => {
  const out = reader(`
    [Glide]::NewPage($true)
    # Text all the way down under a bar of 73, and the page 3 further on: told so, told another step than those rows went, and with a taller bar.
    function Page($bar, $at) { [int[]]@(0..634 | ForEach-Object { if ($_ -lt $bar) { 100000 + 9000 * ($_ % 7) } elseif ((($_ + $at) % 23) -lt 9) { 150000 + 700 * (($_ + $at) % 97) } else { 204000 } }) }
    "$([Glide]::Bar((Page 73 0), (Page 73 3), 3)) $([Glide]::Bar((Page 73 0), (Page 73 3), 2)) $([Glide]::Bar((Page 139 0), (Page 139 3), 3))"`);
  assert.deepEqual(out, ['73 -1 139']);
});

test('the header kept from one tab is not asked about the same address in another', WINDOWS, () => {
  const out = reader(`
    ${fn('Another').replace('[System.Windows.Automation.Automation]::Compare($script:partsOf, $d)', '($script:partsOf -eq $d)')}
    function Say($name) { "$name $barEl $boxEl $scrollEl $barTries $barLow" }
    $url = 'shop'; $search = 'results'; Another 'tab 1'; $barEl = 'bar'; $boxEl = 'box'; $scrollEl = 'list'; $barTries = 2; $barLow = 158
    Another 'tab 1'; Say 'same'
    Another $null; Say 'none'
    Another 'tab 2'; Say 'other'
    $search = 'results'; $last = 'key'; $url = 'shop'; Another 'tab 3'; "a shop $last"; $url = 'results'; Another 'tab 3'; "same results $last"; Another 'tab 4'; "other results $last."`);
  assert.deepEqual(out, ['same bar box list 2 158', 'none bar box list 2 158', 'other    0 0', 'a shop key', 'same results key', 'other results .']);
  assert.match(script, /if \(-not \$reuse\) \{ Another \$doc \}\n/);
});

test('the list box is guessed only in Firefox, which names no scroller', WINDOWS, () => {
  const line = script.split('\n').find((l) => l.includes('$scrollEl = Frame $firstEl'));
  assert.deepEqual(reader(`${fn('Gecko')}
    function Frame { 'guessed' }; $firstEl = 1
    foreach ($fname in 'firefox', 'librewolf', 'msedge', 'chrome') { $scrollEl = $null
    ${line}
    "$fname [$scrollEl]" }`), ['firefox [guessed]', 'librewolf [guessed]', 'msedge []', 'chrome []']);
});

test('a moving page that could not be placed is read again soon, a resting one after the usual pause', WINDOWS, () => {
  const lines = script.split('\n').filter((l) => l.includes('if ($null -eq $at) { $forceRead = $true'));
  assert.equal(lines.length, 2, 'the results and the inbox');
  for (const line of lines) for (const browser of ['firefox', 'msedge']) assert.deepEqual(reader(`${fn('Gecko')}
    $fname = '${browser}'; foreach ($at in $null, 5) { foreach ($rest in $false, $true) { $pause = 300; $forceRead = $false
    ${line}
    "[$at] $rest $pause $forceRead" } }`), [`[] False ${browser === 'msedge' ? 300 : 60} True`, '[] True 300 True', '[5] False 300 False', '[5] True 300 False']);
});

test('the search box of a bar that ends higher up covers no result, whatever the browser says is there', WINDOWS, () => {
  const covered = (fn('Stands') + fn('Within') + fn('Covered')).replace('$A::FromPoint(', '(FromPoint ').replace(/\[System\.Windows\.Automation\.Automation\]::Compare\(([^)]*)\)/g, '(@($1) -join "," | ForEach-Object { $z = $_ -split ","; $z[0] -eq $z[1] })').replace(/\[Glide\]::Top/g, '$edge');
  const out = reader(`
    Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes
    function Thing($name, $y, $h) { $o = New-Object PSObject -Property @{ Name = $name; Current = (New-Object PSObject -Property @{ BoundingRectangle = (New-Object System.Windows.Rect 84, $y, 322, $h); ProcessId = 7; ClassName = ''; ControlType = @{ ProgrammaticName = $name } }) }; $o | Add-Member -Force ScriptMethod ToString { $this.Name }; $o }
    $fp = 7; $r = New-Object System.Windows.Rect 0, 85, 1000, 600; $boxEl = Thing 'box' 313 46; $barEl = Thing 'header' 232 139; $menu = Thing 'menu' 200 300; $link = Thing 'link' 257 70; $tab = Thing 'tab' 300 40; $apps = Thing 'apps' 300 200
    $walker = New-Object PSObject; $walker | Add-Member ScriptMethod GetParent { param($e) if ("$e" -in 'tab', 'apps') { $barEl } }
    function FromPoint($p) { $script:over }
    ${covered}
    foreach ($edge in 158, -1, 340) { foreach ($over in $boxEl, $barEl, $menu, $tab, $apps) { "$edge $over $(Covered $link $link.Current.BoundingRectangle)" } }`);
  assert.deepEqual(out, ['158 box False', '158 header False', '158 menu True', '158 tab False', '158 apps True', '-1 box True', '-1 header True', '-1 menu True', '-1 tab True', '-1 apps True',
    '340 box True', '340 header True', '340 menu True', '340 tab True', '340 apps True'], 'a link of the misplaced header covers nothing, a menu hung from it does');
});

test('a box the link stands deep inside covers nothing, a panel as large and the dimmed page do', WINDOWS, () => {
  const covered = fn('Covered').replace('$A::FromPoint(', '(FromPoint ').replace(/\[System\.Windows\.Automation\.Automation\]::Compare\(([^)]*)\)/g, '(@($1) -join "," | ForEach-Object { $z = $_ -split ","; $z[0] -eq $z[1] })').replace(/\[Glide\]::Top/g, '-1');
  const out = reader(`
    Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes
    function Thing($name, $kind, $x, $y, $w, $h) { $o = New-Object PSObject -Property @{ Name = $name; Current = (New-Object PSObject -Property @{ BoundingRectangle = (New-Object System.Windows.Rect $x, $y, $w, $h); ProcessId = 7; ClassName = ''; ControlType = @{ ProgrammaticName = "ControlType.$kind" } }) }; $o | Add-Member -Force ScriptMethod ToString { $this.Name }; $o }
    $fp = 7; $r = New-Object System.Windows.Rect 4, 80, 1016, 636; $link = Thing 'n0' 'Hyperlink' 707 311 276 122
    $box = Thing 'n17' 'Group' 88 258 898 384; $page = Thing 'n22' 'Document' 4 80 1016 636; $panel = Thing 'panel' 'Group' 88 258 898 384; $strip = Thing 'n17' 'Group' 88 258 898 100
    $walker = New-Object PSObject; $walker | Add-Member ScriptMethod GetParent { param($e) $script:steps++; if ("$e" -match '^n(\\d+)$' -and [int]$Matches[1] -lt 30) { "n$(1 + $Matches[1])" } }
    function FromPoint($p) { $script:asked++; if ($script:asked -eq 2 -and $script:then) { $script:then } else { $script:over } }
    ${covered}
    foreach ($over in $link, $box, $panel, $page, $strip) { $asked = 0; $coverEl = $null; "$over $(Covered $link $link.Current.BoundingRectangle) $asked" }
    $over = $box; foreach ($then in $panel, $link) { $asked = 0; $coverEl = $null; "$over then $then $(Covered $link $link.Current.BoundingRectangle) $asked" }
    $then = $null; $over = $panel; $coverEl = $null; foreach ($turn in 1, 2) { $steps = 0; "$over $turn $(Covered $link $link.Current.BoundingRectangle) $steps" }`);
  assert.deepEqual(out, ['n0 False 1', 'n17 False 2', 'panel True 1', 'n22 True 1', 'n17 True 1', 'n17 then panel True 2', 'n17 then n0 False 2', 'panel 1 True 32', 'panel 2 True 14'], 'the box is asked about once more: a late answer hides a menu; the long look up is made once for a panel');
});

test('a link there was no time to ask about keeps its last answer and is asked first at the next read', WINDOWS, () => {
  const out = reader(`
    Add-Type -AssemblyName UIAutomationClient, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]; $unasked = @{}; $hidden = @{ u3 = 'old' }; $coverHit = 'panel'; $hitBudget = 2
    $links = 1..3 | ForEach-Object { $o = New-Object PSObject -Property @{ i = $_; at = (New-Object System.Windows.Rect 84, ($_ * 50), 300, 27) }; $o | Add-Member -PassThru ScriptMethod GetCachedPropertyValue { param($p) if ($p -eq $A::BoundingRectangleProperty) { $this.at } else { $false } } }
    function Covered($l, $b) { $sw.ElapsedMilliseconds++; [void]$asked.Add($l.i); $true }
    ${fn('Over')}${fn('First')}
    foreach ($read in 1..4) {
      $sw = New-Object PSObject -Property @{ ElapsedMilliseconds = 0 }; $asked = New-Object System.Collections.ArrayList; $seen = @{}
      First $links
      $said = $links | ForEach-Object { $by = Over $_ $_.at "u$($_.i)"; $seen["u$($_.i)"] = $by; $by }
      $hidden = $seen; "$asked : $said"
    }`);
  assert.deepEqual(out, ['1 2 : panel panel old', '3 1 : panel panel panel', '2 1 : panel panel panel', '3 1 : panel panel panel']);
});

test('a press asks for one read of a resting results page, once a second at most; none for a page it scrolled', WINDOWS, () => {
  const cut = (a, b) => { const i = script.indexOf(a); assert.ok(i > 0, a); return script.slice(i, script.indexOf(b, i)); };
  const ask = cut('    $press = [SW]::Pressed()', '    # A touch of the mouse').replace('[SW]::Pressed()', '$at');
  const due = cut('  if ($pressDue -and $tick', '  # The page\'s pixels say');
  const out = reader(`
    function Resting { $rests }
    $search = 'results'; $pressDue = 0; $pressRead = 0
    function Turn($at, $tick, $url, $rests) { $script:until = 99999; $forceRead = $false; . { ${ask} }; $script:pressDue = $pressDue; . { ${due} }; $script:pressDue = $pressDue; $script:pressRead = $pressRead; "$until $forceRead" }
    Turn 5000 5010 'results' $true; Turn 0 5301 'results' $true; Turn 5400 5410 'results' $true; Turn 0 6302 'results' $true
    Turn 9000 9010 'results' $true; Turn 0 9300 'results' $false; Turn 0 9400 'results' $true; Turn 9500 9900 'other' $true`);
  assert.deepEqual(out, ['5300 False', '5300 True', '6301 False', '6301 True', '9300 False', '9300 False', '99999 False', '99999 False']);
});

test('results: only links in view, or in the results\' column up to one screen away, are asked for their address and words', WINDOWS, () => {
  const from = script.indexOf('    $list = New-Object System.Collections.ArrayList\n    # While the page moves, what lies over');
  const loops = script.slice(from, script.indexOf('    $sw.Stop(); $readMs', from));
  assert.ok(from > 0);
  const out = reader(`
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]; $VP = [System.Windows.Automation.ValuePattern]
    $asked = New-Object System.Collections.ArrayList; $linkCache = 'address and words'; $hidden = @{}; $unasked = @{}; $moveBy = 0; $step = 0
    ${fn('Column')}${fn('Next')}${fn('Matched')}${fn('Known')}
    function Resting { $true }; function BarBottom { 80 }; function Covered { $false }; ${fn('Over')}${fn('First')} function TitleReach { 200 }
    function Link($i, $x, $y) {
      $o = New-Object PSObject -Property @{ i = $i; hidden = ($y -lt 60 -or $y -ge 680); at = (New-Object System.Windows.Rect $x, $y, 300, 27) }
      $o | Add-Member ScriptMethod GetCachedPropertyValue { param($p) if ($p -eq $A::IsOffscreenProperty) { $this.hidden } elseif ($p -eq $A::BoundingRectangleProperty) { $this.at } else { throw 'its address or words came unasked' } }
      $o | Add-Member -PassThru ScriptMethod GetUpdatedCache { param($c)
        [void]$asked.Add($this.i); $script:moveBy += $step
        New-Object PSObject -Property @{ i = $this.i; at = (New-Object System.Windows.Rect $this.at.X, ($this.at.Y + $moveBy), 300, 27) } | Add-Member -PassThru ScriptMethod GetCachedPropertyValue { param($p) if ($p -eq $A::BoundingRectangleProperty) { $this.at } elseif ($p -eq $VP::ValueProperty) { "https://site$($this.i).example/" } else { "Title $($this.i)" } } }
    }
    $r = New-Object System.Windows.Rect 0, 80, 1024, 600; $sw = [Diagnostics.Stopwatch]::StartNew()
    # A result every 100 px down a long page, 6 of them in view; a rail and a hidden menu at another left edge.
    $found = @(0..59 | ForEach-Object { Link $_ 88 (100 + ($_ - 30) * 100) }) + @(0..4 | ForEach-Object { Link (900 + $_) 600 (700 + $_ * 30) })
    ${loops}
    "$(($list | ForEach-Object { $_.u -replace '\\D' }) -join ',') | $(($ahead | ForEach-Object { $_.u -replace '\\D' }) -join ',')"
    "$($asked -join ',')"
    "$($fn) $(@($ahead | Where-Object { $_.a -eq 1 -and $_.n -and $_.tw -eq 200 }).Count)"
    # The next read, with the page on its way: 60 px further on when the places are asked, and 5 more at every link after that.
    Known (@($list) + @($ahead)) 0 'u'
    $found = @(0..59 | ForEach-Object { Link $_ 88 (40 + ($_ - 30) * 100) }); $step = -5
    ${loops}
    "$(Matched (@($list) + @($ahead)) 'u') $(($list | ForEach-Object { $_.y }) -join ',')"`);
  assert.equal(out.pop(), '-60 140,240,340,440,540,640', 'placed by its results, each where it was with all the others');
  assert.deepEqual(out, ['30,31,32,33,34,35 | 24,25,26,27,28,29,36,37,38,39,40,41', '30,31,32,33,34,35,24,25,26,27,28,29,36,37,38,39,40,41', 'Title 33 12'],
    'those in view first, six above and six below of 65, and the page is followed by one in view');
  assert.doesNotMatch(script, /\$cache\.Add\(\$(VP|A)::(Value|Name)Property\)/);
});

test('results just out of view get their marks ready after those in view, with no registry asked, nothing counted, and no minute of their own', async () => {
  const file = path.join(__dirname, '../desktop/src/watch.js');
  const m = new (require('module'))(file, module);
  m.filename = file; m.paths = module.paths;
  m._compile(`${fs.readFileSync(file, 'utf8')}\nmodule.exports = { onLinks, use: (o) => { opts = o; }, counts: () => state.counts };`, file);
  const asked = [], said = [], now = Date.now;
  let clock = 30 * 60000 + 5000;
  Date.now = () => clock;
  try {
    m.exports.use({ log() {}, settings: () => ({}), onMarks: (p) => said.push(p), api: async (_url, body) => {
      asked.push({ hosts: body.urls.map((u) => new URL(u).hostname).join(), ahead: body.ahead === true, quick: body.quick === true });
      return { mode: 'fast', byUrl: Object.fromEntries(body.urls.map((u) => [u, { overall: { badge: /bad/.test(u) ? 'red' : null, label: 'x' }, threats: {}, reasons: [] }])) };
    } });
    const names = ['one', 'two', 'three', 'bad', 'five', 'six'];
    // Two in view, the rest below; read again after a scroll of `at` px.
    const read = (at, upTo = 6) => ({ for: 'https://duckduckgo.com/?q=x', p: at, rest: 1, clip: { top: 100, bottom: 300 }, room: [-at, 2000 + at], links: names.slice(0, upTo).map((n, i) => ({ u: `https://${n}.example/`, x: 88, y: 100 + i * 100 + at, w: 300, h: 27, n, ...(100 + i * 100 + at >= 300 || 100 + i * 100 + at < 100 ? { a: 1 } : {}) })) });
    await m.exports.onLinks(read(0, 4));
    assert.deepEqual(asked, [{ hosts: 'one.example,two.example', ahead: false, quick: false }, { hosts: 'three.example,bad.example', ahead: true, quick: true }]);
    assert.deepEqual(m.exports.counts(), { checked: 2, flagged: 0 });
    assert.equal(said[0].checking, 2);
    assert.deepEqual(said.at(-1).marks.map((x) => [x.y, x.badge, x.ahead]), [[100, null, false], [200, null, false], [300, null, true], [400, 'red', true]]);
    // A minute later, nothing new in view: those now just outside are not asked about, or they would use a minute of their own.
    clock += 60000; asked.length = 0;
    await m.exports.onLinks(read(0));
    assert.deepEqual(asked, []);
    // Scrolled in: shown at once, and checked and counted as any other, which is what uses the minute, now as before.
    said.length = 0;
    await m.exports.onLinks(read(-200));
    assert.equal(said[0].marks.find((x) => x.y === 200).badge, 'red', 'the mark was ready');
    assert.deepEqual(asked, [{ hosts: 'three.example,bad.example', ahead: false, quick: false }, { hosts: 'five.example,six.example', ahead: true, quick: true }]);
    assert.deepEqual(m.exports.counts(), { checked: 4, flagged: 1 });
  } finally { Date.now = now; }
});

test('a mark made ready outside the list stays under its edge, uncounted and without a tip, until its row scrolls in', () => {
  const o = overlaySandbox();
  const rows = Array.from({ length: 24 }, (_, i) => ({ k: `m${i}`, row: true, x: 0, y: 100 + i * ROW, w: 800, h: ROW, badge: SCAM.has(i) ? 'red' : null, kind: 'scam', label: '', reason: '' }));
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: rows, clip: { top: 100, bottom: 300 } });
  assert.equal(o.marks().length, 24);
  assert.equal(o.clip(), 'inset(101px 0 400px 0)');
  assert.equal(o.words(), '<b>2 flagged</b>', 'rows 1 and 4 of the five in view');
  o.send('overlay:px', { dy: -120, p: -120 });
  o.send('overlay:marks', { epoch: 2, p: -120, rest: true, marks: rows.map((r) => ({ ...r, y: r.y - 120 })), clip: { top: 100, bottom: 300 } });
  o.run(900);
  assert.equal(o.words(), '<b>3 flagged</b>', 'and row 7 when it comes');
});

test('a read is still placed when the row that was followed now holds another email (run 51660024408: no marks for 3.2 s)', WINDOWS, () => {
  const out = reader(`
    ${fn('Matched')}
    function Row($t, $y) { @{ t = $t; y = $y } }
    $known = @{}
    foreach ($r in (Row 'a mail' 100), (Row 'b mail' 140), (Row 'c mail' 180)) { $known[$r.t.GetHashCode()] = $r.y - 5000 }
    $known['twice'.GetHashCode()] = [double]::NaN
    "$(Matched @((Row 'new' 60), (Row 'b mail' 20), (Row 'c mail' 60), (Row 'twice' 300)))"
    "[$(Matched @((Row 'b mail' 20), (Row 'c mail' 100)))]"
    "[$(Matched @((Row 'c mail' 60), (Row 'twice' 300)))] [$(Matched @())]"`);
  assert.deepEqual(out, ['4880', '[]', '[] []'], 'by the rows both reads hold; not when they disagree, nor by one alone');
  assert.match(script, /-and \[string\]\$anchor\.Current\.Name -cne \$anchorName\) \{/, 'and its new place is never said as the page\'s');
});

test('rows drawn again in place are followed on: the read that finds nothing new still takes a new row to follow', WINDOWS, () => {
  const out = reader(`
    ${fn('Shifted')}
    ${fn('SameAgain')}
    $anchor = $null; $firstEl = 'the new row'; $fx = 12; $fy = 340; $fn = 'its words'; $anchorX = 12; $anchorY = 340; $anchorName = 'its words'; $lastDx = 3; $lastDy = -40; $readP = 5000
    $rest = $true; $glideOff = $false; $moved = $false; $wasOwed = $true
    SameAgain; "$anchor $anchorY $lastDx $lastDy $([Glide]::Total)"
    $firstEl = 'another'; $wasOwed = $false; SameAgain; "$anchor"
    $anchor = $null; $rest = $false; $lastDy = -40; SameAgain; "$anchor $lastDy"`);
  assert.match(out[0], /"p":5000,.*"settle":1/);
  assert.deepEqual(out.slice(1), ['the new row 340 0 0 5000', 'the new row', 'another 0'], 'one that is still there is kept');
  assert.equal(script.match(/\} else \{ SameAgain \}/g).length, 2, 'results and messages alike');
});

test('marks that stepped aside are not left away by a wheel turned just before the reader\'s word reached them', () => {
  // The reader's own line, run with a page at rest: what it says half a second after that wheel.
  const line = /\n\s*(Shifted \$\(if \(\(Resting\)[^\n]*)\n/.exec(script);
  assert.ok(line, 'said again after a wheel');
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0), room: { up: 0, down: 2000 } });
  o.send('overlay:px', { dy: -40, p: -40, lone: true });
  assert.equal(o.stepAside(), true);
  const told = [];
  o.run(1500, (t) => {
    if (t === 704) o.send('overlay:wheel', { delta: -120, t: 704 });
    if (t === 720) o.send('overlay:shift', { dx: 0, p: 0, t: 700, settle: true });
    if (t === 1232) o.send('overlay:shift', { dx: 0, p: 0, t: 1230, settle: / 'settle' \}\)$/.test(line[1]) });
  }, (t) => { if (t > 1260) told.push(o.stepAside(), wrong(o, 0).length); });
  assert.ok(told.every((v) => !v), 'back, and in place');
});

test('Page Down with animations off: one jump, the browser\'s word for a page step and a page that stands bring the marks back (2.2 s in run 51667690883)', WINDOWS, () => {
  const out = reader(`
    ${fn('Jumped')}
    $r = New-Object Random 7
    $page = [int[]](1..4000 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 9000) } else { 60000 } })
    $box = -1
    function At($y) { $a = [int[]]$page[$y..($y + 635)]; if ($box -ge 0) { for ($i = $box; $i -lt $box + 44; $i++) { $a[$i] = 60000 } }; return $a }
    function Look($y) { [Glide]::Look((At $y), 10, 80) }
    # A press: looked at every 20 ms from the jump on; when is the browser's word taken?
    function Press($places, [int]$dy) {
      [Glide]::Poke(60000)
      foreach ($y in $places) { Look $y; if (Jumped $dy) { return 'too soon' }; Start-Sleep -Milliseconds 20 }
      for ($i = 0; $i -lt 14; $i++) { if (Jumped $dy) { return 'taken' }; Look $places[-1]; Start-Sleep -Milliseconds 20 }
      return 'not taken'
    }
    $pageStep = 556; $farEnds = @(0, 1900); $readP = 0
    function Again { [Glide]::Right(0); [Glide]::Look((At 100), 11, 80); Look 100; Look 100 }
    Again; "a step down: $(Press @(656) -556)"
    [Glide]::Right(-556); Look 656; Look 656; "and it is followed on: $([Glide]::Unsure) $([Glide]::Total)"; Look 696; "$([Glide]::Total)"
    Again; "a word 40 px short of a step: $(Press @(656) -516)"
    Again; "the page's end: $(Press @(2000) -1900)"
    $box = 80; Again; [Glide]::Poke(60000); Look 656; $box = 14; "the search box left out at another place from the next look on: $(Press @(656) -556)"; $box = -1
    # At the top of the page, 100 px by wheel that the browser has not told of yet, then a jump: its old word, then its new one.
    Again; [void](Jumped 0); Look 200; Start-Sleep -Milliseconds 20; "the old word at the page's top: $(Press @(725) 0) $([Glide]::Total) $([Glide]::Unsure)"
    $pageStep = 525; "its next one: $(Jumped -625)"; $pageStep = 556
    # The browser's word comes first, and the page is looked at once more before its picture changes.
    Again; Start-Sleep -Milliseconds 120; Look 100; [void](Jumped -556); Look 100; "a word that comes before its picture: $(Press @(656) -556)"
    # Back at the top, which the browser says at once; a notch down, still at rest for one more look, and a jump, all within 100 ms.
    Again; Start-Sleep -Milliseconds 120; [void](Jumped 60); Start-Sleep -Milliseconds 120; [void](Jumped 0); Look 200; Look 200; "up, down and a jump at once: $(Press @(725) 0)"
    Again; "rows swapped, no link moved: $(Press @(2300) 0)"
    Again; "rows swapped, then swapped back: $(Press @(2300, 1500) 0)"
    Again; "a key held down: $(Press @(656, 1212) -556)"
    Again; "a smooth scroll too fast to follow: $(Press @(900, 1500, 2100, 656) -556)"
    $pageStep = 0; $farEnds = $null; Again; "nothing known of the page: $(Press @(656) -556)"`).filter((l) => !l.startsWith('{'));
  assert.deepEqual(out, ['a step down: taken', 'and it is followed on: False -556', '-596', 'a word 40 px short of a step: not taken', 'the page\'s end: taken',
    'the search box left out at another place from the next look on: taken', 'the old word at the page\'s top: not taken -100 True', 'its next one: True', 'a word that comes before its picture: taken', 'up, down and a jump at once: not taken', 'rows swapped, no link moved: not taken', 'rows swapped, then swapped back: not taken', 'a key held down: not taken', 'a smooth scroll too fast to follow: not taken', 'nothing known of the page: not taken']);
  // A held key repeats about every 33 ms. Only a key alone loses the page at once, which cannot be made here: by its text.
  assert.match(script, /if \(bw != w \|\| bh != h\) Anew\(\);/, 'a new place for the search box starts nothing over');
  assert.match(script, /jumps == 1 && Environment\.TickCount - jumpAt >= 60/);
  assert.match(script, /if \(Jumped \$dy\) \{ \[Glide\]::Right\(\$readP \+ \$dy\); Shifted 'sure' \}/, 'and the overlay shows them on that word (follow)');
});

test('a result that has just left the view keeps its mark for the way back, unless the page around it changed', () => {
  const { stillNear } = require('../desktop/src/watch.js')._test;
  const clip = { top: 100, bottom: 600 };
  const was = { for: 'g', p: 0, links: [{ u: 'a', y: 150, h: 20 }, { u: 'b', y: 300, h: 20 }, { u: 'c', y: 550, h: 20 }] };
  const now = (y) => [{ u: 'c', y, h: 20 }];
  assert.deepEqual(stillNear(was, now(300), { for: 'g', p: -250, clip }).map((l) => [l.u, l.y, l.ahead]), [['a', -100, true], ['b', 50, true]]);
  assert.deepEqual(stillNear(was, now(340), { for: 'g', p: -250, clip }), [], 'something above it grew: the old places are wrong');
  assert.deepEqual(stillNear(was, [], { for: 'g', p: -40, clip }), [], 'in view and no longer read: gone from the page');
  assert.deepEqual(stillNear(was, [], { for: 'g', p: -1200, clip }), [], 'further than a screen away');
  assert.deepEqual(stillNear(was, now(300), { for: 'other', p: -250, clip }), []);
  // Something opened below the last result in view: nothing both reads hold has moved, but the page is taller.
  const page = { ...was, room: { up: 0, down: 2000 } };
  const read = (room, rest) => stillNear(page, now(300), { for: 'g', p: -250, clip, rest, room }).length;
  assert.equal(read([250, 1750], 1), 2, 'as tall as it was');
  assert.equal(read([250, 2050], 1), 0, 'and 300 px taller: until 1.23.2 a scam mark could come in beside another result');
  assert.equal(read(null, 1), 0, 'no height given and one result in common: no proof at rest');
  assert.equal(read(null, 0), 2, 'while it scrolls, the next read at rest will tell');
});

test('a bar that slides back in counts as whole from its first picture, and goes 0.3 s after the first word of it', WINDOWS, () => {
  const out = reader(`
    function Late { Start-Sleep -Milliseconds 320; [Glide].GetMethod('LetUp', [Reflection.BindingFlags]'NonPublic,Static').Invoke($null, @()); [Glide]::Top }
    [Glide]::NewPage($true)
    function See($rows) { (@($rows) | ForEach-Object { [Glide]::Learn($_, $false, $true); [Glide]::Top }) -join ' ' }
    See 64, 64
    See 40, 12, 0, 0; Late
    See 24, 43, 54, 60, 58
    See 0, 0; Late
    [Glide]::NewPage($true)
    See 24, 43
    # Told by the browser alone, and its first picture shows four rows.
    [Glide]::NewPage($true); [Glide]::Whole(64); See 1, 4, 4`).filter((l) => !l.startsWith('{'));
  assert.deepEqual(out, ['64 64', '64 64 64 64', '0', '64 64 64 64 64', '64 64', '0', '24 43', '1 64 64'], 'nothing is guessed on a page whose bar has not been seen whole');
});

test('the rows the search box stands in are never copied, and say nothing about the bar around them', WINDOWS, () => {
  const out = reader(`
    Add-Type -AssemblyName System.Drawing
    # In place of the screen: a red picture.
    Add-Type -Namespace T -Name Gdi -MemberDefinition '[DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr h); [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr d, IntPtr o); [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr d);'
    $from = New-Object System.Drawing.Bitmap 200, 300; $f = [System.Drawing.Graphics]::FromImage($from); $f.Clear([System.Drawing.Color]::Red); $f.Dispose()
    $dc = [T.Gdi]::CreateCompatibleDC([IntPtr]::Zero); [void][T.Gdi]::SelectObject($dc, $from.GetHbitmap())
    $to = New-Object System.Drawing.Bitmap 160, 200, ([System.Drawing.Imaging.PixelFormat]::Format32bppRgb); $g = [System.Drawing.Graphics]::FromImage($to)
    [Glide]::Copy($g, $dc, 10, 20, 160, 200, 30, 70)
    (0, 29, 30, 69, 70, 199 | ForEach-Object { $to.GetPixel(80, $_).R }) -join ' '
    $to = New-Object System.Drawing.Bitmap 160, 200, ([System.Drawing.Imaging.PixelFormat]::Format32bppRgb); $g = [System.Drawing.Graphics]::FromImage($to)
    [Glide]::Copy($g, $dc, 10, 20, 160, 200, 0, 0); "$($to.GetPixel(80, 50).R)"
    [void][T.Gdi]::DeleteDC($dc)
    # A page that moved 30 px under nothing: with the box's rows left out, no bar is seen; with a real one below them, it is.
    $n = [Reflection.BindingFlags]'NonPublic,Static'; $r = New-Object Random 7
    $page = [int[]](1..900 | ForEach-Object { 20000 + $r.Next(0, 90000) })
    [Glide].GetField('hole0', $n).SetValue($null, 20); [Glide].GetField('hole1', $n).SetValue($null, 60)
    function At($y, $bar) { $a = [int[]]$page[$y..($y + 599)]; for ($i = 0; $i -lt $bar; $i++) { $a[$i] = 1000 * $i }; for ($i = 20; $i -lt 60; $i++) { $a[$i] = 5 }; return $a }
    "$([Glide]::Bar((At 100 0), (At 130 0), 30)) $([Glide]::Bar((At 100 73), (At 130 73), 30))"
    # Told where the bar ends before the band has its place (the first results page of a session, 80 px down the screen).
    [Glide]::NewPage($true); [Glide]::Whole(144); [Glide]::Look((At 100 0), 10, 80); [Glide]::Look((At 100 0), 10, 80); [Glide]::Learn(64, $false, $true); "$([Glide]::Top)"`);
  assert.deepEqual(out, ['255 255 0 0 255 255', '255', '0 73', '144'], 'until 1.23.2 the last was 224');
  const { SCRIPT: s } = require('../desktop/src/watch.js')._test;
  assert.match(s, /\[Glide\]::Without\(\[int\]\[Math\]::Floor\(\$box\.Top\), \[int\]\[Math\]::Ceiling\(\$box\.Bottom\)\)/);
  assert.match(s, /\$top = if \(\$still -or -not \$banded\) \{ BarBottom \}/, 'known before the first copy');
});

test('a header that shrinks to a bar is only as tall as it still is, and its edge is seen although the box was left out elsewhere', WINDOWS, () => {
  // The stand-in results page at its top, then from the first notch: a header of 139 px whose lower 73 px stay, white, with
  // the search box in it and a line at its foot. The box's rows are left out where it stood at the last read: 80 to 124.
  const out = reader(`
    $n = [Reflection.BindingFlags]'NonPublic,Static'; $r = New-Object Random 7
    [Glide].GetField('hole0', $n).SetValue($null, 80); [Glide].GetField('hole1', $n).SetValue($null, 124)
    $page = [int[]](1..1200 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 30000) } else { 90000 } })
    function At($y) {
      $a = [int[]]$page[$y..($y + 599)]
      for ($i = 0; $i -lt 73; $i++) { $a[$i] = if ($i -eq 72) { 70000 } elseif ($i -ge 14 -and $i -lt 58) { 20000 + 1100 * $i } else { 90000 } }
      for ($i = 80; $i -lt 124; $i++) { $a[$i] = $a[79] }
      return $a
    }
    $edges = foreach ($d in 3, 8, 15, 26, 40, 60, -8, -26, -60) { [Glide]::Bar((At 200), (At (200 + $d)), $d) }
    "$edges"
    # The box left out further down, below the bar that is known: what the page went over it says nothing of the bar's rows.
    [Glide].GetField('hole0', $n).SetValue($null, 113); [Glide].GetField('hole1', $n).SetValue($null, 159); [Glide].GetField('stays', $n).SetValue($null, 73 + [Glide].GetField('atY', $n).GetValue($null))
    function Low($y) { $a = At $y; for ($i = 80; $i -lt 124; $i++) { $a[$i] = $page[$y + $i] }; for ($i = 113; $i -lt 159; $i++) { $a[$i] = $a[112] }; return $a }
    "$(foreach ($d in 60, 76, 80, 95) { [Glide]::Bar((Low 200), (Low (200 + $d)), $d) })"
    [Glide].GetField('hole0', $n).SetValue($null, 80); [Glide].GetField('hole1', $n).SetValue($null, 124)
    [Glide]::NewPage($true); [Glide]::Whole(219); [Glide]::Look((At 200), 10, 80); [Glide]::Learn(73, $false, $false); "$([Glide]::Top)"
    [Glide]::Whole(153); [Glide]::Learn(0, $true, $false); [Glide]::Learn(0, $false, $true); [Glide]::Learn(0, $false, $true); [Glide]::Learn(20, $false, $true); "$([Glide]::Top)"`);
  // Blank rows of the page just under it can pass for its own; its line can look like the page's text (one row too few).
  assert.ok(out[0].split(' ').every((e) => e >= 72 && e <= 80), out[0]);
  assert.ok(out[1].split(' ').every((e) => e >= 72 && e <= 80), out[1]);
  assert.deepEqual(out.slice(2), ['153', '153'], 'not 219, where it ended at the page\'s top');
  assert.match(script, /-and \$bar\.Bottom -gt \$r\.Top -and \$bar\.Bottom -le \$third\) \{ \$low = \[int\]\$bar\.Bottom; \[Glide\]::Whole\(\$low\); \[Glide\]::Rests\(\$low\) \}/, 'and it is asked again where its top has gone');
});

test('a search box the page draws again is looked for again, and its whole bar is left out until it is found', WINDOWS, () => {
  const out = reader(`
    Add-Type -AssemblyName UIAutomationTypes, UIAutomationClient, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]
    ${fn('Stands')}
    ${fn('BarBottom')}
    $n = [Reflection.BindingFlags]'NonPublic,Static'
    function Get($f) { [Glide].GetField($f, $n).GetValue($null) }
    # An element: where it is, and gone (its place cannot be asked) once the page has let go of it.
    function El($y, $w, $h, $parent) {
      $o = New-Object PSObject -Property @{ y = $y; w = $w; h = $h; parent = $parent; gone = $false }
      $o | Add-Member ScriptProperty Current { if ($this.gone) { throw 'gone' }; New-Object PSObject -Property @{ BoundingRectangle = (New-Object Windows.Rect 0, $this.y, $this.w, $this.h) } }
      $o | Add-Member ScriptMethod GetCachedPropertyValue { param($p) $this.Current.BoundingRectangle }
      return $o
    }
    $walker = New-Object PSObject; $walker | Add-Member ScriptMethod GetParent { param($e) $e.parent }
    $docCache = New-Object PSObject; $docCache | Add-Member ScriptMethod Activate { New-Object IO.MemoryStream }
    $doc = New-Object PSObject; $doc | Add-Member ScriptMethod FindAll { param($a, $b) $script:asked++; if ($script:fails) { throw 'busy' }; @($script:there | Where-Object { $_ }) }
    $r = New-Object Windows.Rect 0, 80, 1000, 636; $boxCond = 1; $asked = 0; $fails = $false
    $tick = 1000; $recheckAt = 0
    function Say($what) { $script:recheckAt = 0; $low = BarBottom; "$what $low $(Get boxTop) $(Get boxEnd) $(Get boxBar) $asked$(if ($recheckAt) { " again at $recheckAt" })" }
    $body = El 80 1000 3000 $null
    function Fresh { $script:barEl = $script:boxEl = $null; $script:barTries = $script:barAsked = $script:barLow = $script:asked = 0; $script:bar = El 80 1000 73 $body; $script:one = El 94 320 44 $script:bar; $script:there = $script:one }
    Fresh; Say 'found:'; Say 'again:'
    $one.gone = $true; $there = $null; Say 'drawn again, not there yet:'; $fails = $true; Say 'the browser is busy:'; $fails = $false
    $there = El 90 320 44 $bar; Say 'there:'
    Fresh; Say 'found:'; $one.gone = $true; $there = El 100 320 44 $bar; Say 'another in its place at once:'
    Fresh; Say 'found:'; $one.gone = $bar.gone = $true; $there = $null; Say 'the bar gone with it:'; Say 'and again:'; Say 'none on this page now:'; Say 'not asked at every read:'
    $barAsked -= 10001; $two = El 80 1000 60 $body; $there = El 90 320 40 $two; Say 'drawn at last:'
    Fresh; Say 'found:'; $one.gone = $true; $bar.y = -20; $there = $null; Say 'the bar slid away:'
    # The pixels cannot see a bar that is left out: it counts as standing.
    [Glide]::NewPage($true); [Glide].GetField('atY', $n).SetValue($null, 80); [Glide].GetField('hole1', $n).SetValue($null, 73)
    [Glide]::Learn(73, $false, $false)
    foreach ($whole in $true, $false) { [Glide].GetField('holeBar', $n).SetValue($null, $whole); [Glide]::Learn(0, $false, $false); [Glide]::Learn(0, $false, $false); Start-Sleep -Milliseconds 320; [Glide].GetMethod('LetUp', $n).Invoke($null, @()); "$([Glide]::Top)" }`).filter((l) => !l.startsWith('{'));
  assert.deepEqual(out, [
    'found: 153 94 138 False 1', 'again: 153 94 138 False 1',
    'drawn again, not there yet: 153 80 153 True 2 again at 1450', 'the browser is busy: 153 80 153 True 3 again at 1450', 'there: 153 90 134 False 4',
    'found: 153 94 138 False 1', 'another in its place at once: 153 100 144 False 2',
    'found: 153 94 138 False 1', 'the bar gone with it: 153 80 153 True 2 again at 1450', 'and again: 153 80 153 True 3 again at 1450', 'none on this page now: 80 0 0 False 4', 'not asked at every read: 80 0 0 False 4',
    'drawn at last: 140 90 130 False 5',
    'found: 153 94 138 False 1', 'the bar slid away: 80 0 0 False 2',
    '153', '80'], 'until 1.23.2 nothing was cut out and nothing was looked for');
  assert.match(script, /holeBar = boxBar && end > top;/, 'told to the follower with the rows themselves');
});

test('the end-to-end run is told what made the bar\'s edge change, with the rows it can be replayed from; nobody else is', WINDOWS, () => {
  const body = `
    $r = New-Object Random 7
    $page = [int[]](1..1200 | ForEach-Object { if (($_ % 23) -lt 14) { 20000 + $r.Next(0, 30000) } else { 90000 } })
    function At($y) { $a = [int[]]$page[$y..($y + 599)]; for ($i = 0; $i -lt 73; $i++) { $a[$i] = 1000 * ($i + 1) }; return $a }
    [Glide]::NewPage($true); foreach ($y in 100, 120, 140, 160) { [Glide]::Look((At $y), 10, 80) }`;
  const rest = `
    [Glide]::Rested($true); [Glide]::Mark(4); for ($i = 0; $i -lt 200000; $i++) { }; [Glide]::Mark(3); [Glide]::Mark(0); [Glide]::Rested($false)`;
  const notes = (lines) => lines.filter((l) => l.startsWith('{"note"')).map((l) => JSON.parse(l).note);
  assert.deepEqual(notes(reader(body + rest)), []);
  const was = process.env.SENTINEL_OVERLAY_TRACE;
  process.env.SENTINEL_OVERLAY_TRACE = path.join(os.tmpdir(), 'never-written');
  let told;
  try { told = notes(reader(body + rest)); } finally { if (was === undefined) delete process.env.SENTINEL_OVERLAY_TRACE; else process.env.SENTINEL_OVERLAY_TRACE = was; }
  assert.equal(told.length, 2, 'only when it changes');
  const spent = /^rest [\d.]+ all (\d+) pixels 0\/0 follow (\d+)\/1 page 0\/0 due 0\/0 read (\d+)\/1 other 0\/0 find 0\/0 box 0\/0 links 0\/0 ahead 0\/0$/.exec(told[1]);
  assert.ok(spent && Number(spent[3]) > 10 * Number(spent[2]) && Number(spent[1]) >= Number(spent[3]), `where the time at rest went: ${told[1]}`);
  const m = /^bar [\d.]+ -1>73 told 73 moved 20 at 80 whole 153 out 0-0 of 600 a ([\d,]+) b ([\d,]+)$/.exec(told[0]);
  assert.ok(m, told[0].slice(0, 200));
  const [a, b] = [m[1], m[2]].map((x) => x.split(',').map(Number));
  assert.equal(a.length, 201); assert.equal(b.length, 201);
  assert.ok(a[72] === 73000 && b[72] === 73000 && a[120] === b[100], 'the page moved 20 rows under a bar that stood');
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), 'never-written')));
});

test('a look that cannot be lined up does not cancel the wait before the next one', WINDOWS, () => {
  const out = reader(`
    $n = [Reflection.BindingFlags]'NonPublic,Static'; $r = New-Object Random 3
    $wake = [Glide].GetField('wake', $n).GetValue($null)
    function Band { [int[]](1..600 | ForEach-Object { $r.Next(0, 90000) }) }
    $self = [Glide].GetField('self', $n); if ($self) { $self.SetValue($null, [System.Threading.Thread]::CurrentThread) }
    [Glide]::Poke(700); [void]$wake.WaitOne(0); $until = [Glide]::Until; Start-Sleep -Milliseconds 350
    [Glide]::Look((Band), 0, 0); [Glide]::Look((Band), 0, 0)
    "$($wake.WaitOne(0)) $([Glide]::Until -gt $until)"
    if ($self) { $self.SetValue($null, $null) }
    [Glide]::Poke(700); "$($wake.WaitOne(0))"`);
  assert.deepEqual(out, ['False True', 'True'], 'watched for longer, and still paced; anyone else wakes it');
});

test('on a screen at 150% every place the reader says reaches the marks in the overlay\'s own pixels', () => {
  const Module = require('module'), load = Module._load, sent = {};
  class Window {
    constructor() {
      this.webContents = { on() {}, once: (n, f) => f(), setWindowOpenHandler() {}, send: (channel, p) => { sent[channel] = p; } };
      for (const k of ['setIgnoreMouseEvents', 'setSkipTaskbar', 'setMenu', 'on', 'loadFile', 'showInactive', 'destroy']) this[k] = () => {};
      this.isDestroyed = () => false; this.isVisible = () => true;
      this.setBounds = (b) => { this.b = b; }; this.getBounds = () => this.b;
    }
  }
  const electron = { BrowserWindow: Window, ipcMain: { on() {}, handle() {} }, screen: {
    screenToDipRect: (w, r) => ({ x: r.x / 1.5, y: r.y / 1.5, width: r.width / 1.5, height: r.height / 1.5 }),
    getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 5000, height: 5000 } }) } };
  const file = require.resolve('../desktop/src/overlay.js');
  let overlay;
  delete require.cache[file];
  Module._load = (req, ...rest) => (req === 'electron' ? electron : load(req, ...rest));
  try { overlay = require(file); } finally { Module._load = load; delete require.cache[file]; }
  overlay.setWindow({ x: 300, y: 150, w: 1500, h: 900, browser: 'chrome', private: false });
  overlay.setMarks({ marks: [{ x: 450, y: 300, w: 900, h: 60, row: true, badge: 'red' }, { x: 450, y: 1200, w: 900, h: 40, ahead: true, badge: 'red' }], epoch: 1, p: -600, rest: true, clip: { top: 240, bottom: 1050 }, ends: '11', room: { up: 600, down: 3000 } });
  const m = sent['overlay:marks'];
  assert.deepEqual(m.marks.map((x) => x.ahead), [false, true]);
  assert.deepEqual([m.marks[0].x, m.marks[0].y, m.marks[0].w, m.marks[0].h], [100, 100, 600, 40]);
  assert.deepEqual([m.p, m.room, m.clip], [-400, { up: 400, down: 2000 }, { top: 60, bottom: 600 }]);
  overlay.pixels({ dy: -30, p: -630, t: 5, took: 1, top: 255 });
  assert.deepEqual([sent['overlay:px'].dy, sent['overlay:px'].p, sent['overlay:px'].top], [-20, -420, 70], 'and the bar\'s edge counts from the overlay\'s top');
  overlay.shift({ dx: 0, dy: -30, p: -660, t: 6 });
  assert.equal(sent['overlay:shift'].p, -440);
  overlay.grab({ x: 1500, y: 600, t: 7 });
  assert.deepEqual([sent['overlay:grab'].x, sent['overlay:grab'].y], [1000, 400]);
});

test('a read at rest puts the count right, one in mid scroll does not, and nothing of a page or window place stays for the next', WINDOWS, () => {
  // The reader's own lines, from the count of a read to its anchor, for results and for messages.
  const part = (from, to, after = 0) => { const a = script.indexOf(from, after), b = script.indexOf(to, a); assert.ok(a > 0 && b > a, from); return script.slice(a, b + to.length); };
  const results = part('    $dyNow = AnchorDy', '\n    } else { SameAgain }', script.indexOf('$url -match $search) {\n    $sw'));
  const mail = part('    $at = PageAt $before (AnchorDy)', '\n    } else { SameAgain }', script.indexOf('$url -match $mail) {\n    $sw'));
  assert.notEqual(results, mail);
  const run = (block) => `
    foreach ($standing in $true, $false) {
      [Glide]::Right(0); $lastLinks = ''; $sig = 'new'
      [void]$(${'\n'}${block}${'\n'})
      "$([Glide]::Total)"
    }`;
  const out = reader(`
    $sw = [Diagnostics.Stopwatch]::StartNew(); $r = New-Object PSObject -Property @{ X = 0; Y = 80; Left = 0; Right = 1000; Top = 80; Bottom = 680; Width = 1000; Height = 600 }
    $list = New-Object System.Collections.ArrayList; $ahead = @(); $column = @(); $top = 80; $box = $null; $fb = $null; $torn = $false; $url = 'x'; $room = $null
    $lastDy = 0
    function PageAt { -300 }; function AnchorDy { 0 }; function Resting { $standing }; function SameAgain { }
    ${fn('Ahead')}${fn('Known')}${fn('Gecko')}
    ${run(results)}
    ${run(mail)}
    function Reset {
      foreach ($n in 'known', 'hidden') { Set-Variable $n @{ old = 1 } -Scope Script }
      foreach ($n in 'scrollEl', 'barEl', 'boxEl') { Set-Variable $n 'the old one' -Scope Script }
      $script:barTries = 3; $script:banded = $true; [Glide]::Whole(500); [Wheel]::Over(1, 1, 1, 1)
    }
    foreach ($q in @('msedge', 'm'), @('msedge', 's'), @('firefox', 'm')) { $fname = $q[0]; $url = $q[1]; $mail = 'm'; $search = 's'; $key = "$q"; $last = ''
      [void]$(${'\n'}${part('  if ($key -ne $last) {', '\n  }\n')}${'\n'}); "lifts $([SW]::Lifts)" }
    $url = 'x'
    function State { "$($known.Count) $($hidden.Count) [$scrollEl$barEl$boxEl] $barTries $banded $([Wheel]::Turns(900, 900))" }
    $search = 'x'; $tick = 1
    $winKey = 'moved'; $lastWin = 'before'; Reset
    [void]$(${'\n'}${part('  if ($winKey -ne $lastWin) {', '\n  }\n')}${'\n'}); State
    $key = 'new'; $last = 'old'; Reset
    [void]$(${'\n'}${part('  if ($key -ne $last) {', '\n  }\n')}${'\n'}); State`);
  assert.deepEqual(out, ['-300', '0', '-300', '0', 'lifts False', 'lifts True', 'lifts True', '0 1 [] 0 False True', '0 0 [] 0 False True'], 'covered results are kept when only the window moved');
});

test('a wheel turned after a read at rest was made is not undone by it, and one from the page before moves nothing', () => {
  for (const late of ['read', 'word']) {
    const o = overlaySandbox();
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0), room: { up: 0, down: 2000 } });
    const seen = o.run(1200, (t) => {
      if (t === 608) o.send('overlay:wheel', { delta: -120, t: 608 });
      if (t === 720 && late === 'word') o.send('overlay:shift', { dx: 0, p: 0, t: 600, settle: true });
      if (t === 720 && late === 'read') o.send('overlay:marks', { epoch: 2, p: 0, rest: true, marks: inbox(0), room: { up: 0, down: 2000 } });
    });
    const before = seen[43], after = seen[47];   // 704 and 768 ms
    assert.ok(before < -5 && after < before, `${late}: the marks go on, ${before} then ${after}`);
  }
  // Turned while nobody could say whether the page scrolls: kept until something moves, but not for another page.
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0) });
  let next = [];
  o.run(900, (t) => {
    if (t === 304) o.send('overlay:wheel', { delta: -360, t: 304 });
    if (t === 320) { o.send('overlay:clear'); o.send('overlay:marks', { epoch: 3, p: 0, rest: false, marks: inbox(0) }); }
    if (t === 336) o.send('overlay:px', { dy: -4, p: -4, t: 336 });
    if (t === 368) o.send('overlay:px', { dy: 0, p: -4, t: 368 });
  }, () => next.push(o.marks()[0].y));
  assert.ok(Math.max(...next) - Math.min(...next) < 12, `three notches of the last page: ${Math.max(...next) - Math.min(...next)} px`);
});

test('where the browser does not say whether the page scrolls (Firefox), its first word of movement lets the notch go', () => {
  const at = (word) => {
    const o = overlaySandbox(); o.send('overlay:watching', { browser: 'firefox' });
    o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0) });
    return o.run(208, (t) => {
      if (t === 96) o.send('overlay:wheel', { delta: -120, t: 96 });
      if (t === 144) o.send('overlay:shift', { dx: 0, p: word, t: 144 });
    });
  };
  const down = at(-3);
  assert.equal(down[8], 0, 'nothing is guessed before it');
  assert.ok(down[13] < -20, `on the curve at once: ${down[13]} px 112 ms after the notch`);
  assert.ok(Math.min(...at(3)) >= 0, 'a page that went the other way did not follow this notch');
});

test('a wheel turned beside the message list or the page is not taken for a scroll of it', WINDOWS, () => {
  const at = (x, y) => `[Wheel]::Turns(${x}, ${y})`;
  const out = reader(`
    "$(${at(5000, 5000)})"
    [Wheel]::Over(184, 144, 300, 560)
    "$(${at(300, 400)}) $(${at(496, 400)}) $(${at(700, 400)}) $(${at(300, 100)}) $(${at(300, 704)}) $(${at(20, 400)})"
    [Glide]::NewPage($true); "$(${at(700, 400)})"`);
  assert.deepEqual(out, ['True', 'True True False False False False', 'True'], 'no box yet; the list and its scrollbar, and not the reading pane; a new page');
  assert.match(script, /if \(\(flags & 0x0400\) != 0 && Turns\(\)\) \{\s+short delta = [^\n]+\s+LastWheel = [^\n]+\s+Glide\.Poke\(700\);/, 'neither said nor counted as the cause of a movement');
  assert.match(script, /\[Wheel\]::Over\(\[int\]\$r\.X, \[int\]\$r\.Y, \[int\]\$r\.Width, \[int\]\$r\.Height\)/);
  assert.match(script, /\[Wheel\]::Over\(\[int\]\$wx\.X, \[int\]\$clipTop, \[int\]\$wx\.Width, \[int\]\(\$clipBottom - \$clipTop\)\)/);
});

test('a read in the middle of a scroll comes sooner when what was read ahead runs short, and never later (runs 51690973400 and 51690985691: the last rows of a burst waited 0.5 s; 51709820680: a held-back read left none)', WINDOWS, () => {
  // The browser's own steps in the first burst of those runs, from its first notch, with the reader's own rule between
  // them: a read is made of a page at that moment, and its marks are there 150 ms later.
  const rule = /\n\s*if \((\[Math\]::Abs\(\$dy\) -ge 40[^\n]*?)\) \{ \$forceRead = \$true; break \}/.exec(script);
  assert.ok(rule);
  const out = reader(`
    ${fn('Short')}${fn('Ahead')}
    $steps = @(@(0, 1), @(71, 72), @(148, 229), @(303, 774), @(478, 1194), @(634, 1200)); $readMs = 60
    function Rows($page) { foreach ($i in 0..60) { $y = 144 + 40 * $i - $page; if ($y -gt -416 -and $y -lt 1264) { @{ y = $y; h = 40 } } } }
    function Burst($ahead) {
      $base = 0; $page = 0; $readAt = -1000; $stepAt = 0; $reads = @()
      $script:ready = $(if ($ahead) { Ahead @(Rows 0) 144 704 } else { $null })
      for ($now = 0; $now -lt 1300; $now += 4) {
        foreach ($s in $steps) { if ($s[0] -gt $now - 4 -and $s[0] -le $now) { $page = $s[1]; $stepAt = $now } }
        $dy = $base - $page; $sinceStep = $now - $stepAt; $sinceRead = $now - $readAt
        if (${rule ? rule[1] : ''}) { $reads += "$page"; $base = $page; $readAt = $now; if ($ahead) { $script:ready = Ahead @(Rows $page) 144 704 } }
      }
      "$reads"
    }
    Burst $true; Burst $false
    $script:ready = Ahead @(@{ y = 104; h = 40 }, @{ y = 144; h = 40 }, @{ y = 1224; h = 40 }) 144 704
    "$($ready.up) $($ready.down) $($ready.high) $(Short (-200)) $(Short (-300)) $(Short 41)"`);
  assert.deepEqual(out, ['72 774 1194', '72 1194', '40 560 560 False True True'], 'the first read at the first step, the next as soon as rows run short; a list with nothing ready is read as before; up and down told apart');
  assert.match(script, /\$ready = Ahead \$ahead \(\[int\]\$r\.Top\) \(\[int\]\$r\.Bottom\)/);
  assert.match(script, /\$ready = \$\(if \(\$clip\) \{ Ahead \$ahead \$clipTop \$clipBottom \}\)/);
});

test('only a press on the scrollbar itself is followed: not one that selects text past the lower edge, nor where the bar is not known', WINDOWS, () => {
  const out = reader(`
    ${fn('Gecko')}${fn('PlaceBar')}
    Add-Type -AssemblyName UIAutomationTypes, UIAutomationClient, WindowsBase
    $pull = [Wheel].GetMethod('Pull', [Reflection.BindingFlags]'NonPublic,Static', $null, @([bool], [SW+PT]), $null)
    function Press($what) { $was = [Console]::Out; $to = New-Object IO.StringWriter; [Console]::SetOut($to); foreach ($down in $true, $false) { [void]$pull.Invoke($null, @($down, $p)) }; [Console]::SetOut($was); "$what $(([regex]::Matches($to.ToString(), 'grab')).Count)" }
    $p = New-Object SW+PT; $p.X = 700; $p.Y = 400
    Press 'not known:'
    [Wheel]::Bar($p.X - 5, $p.Y - 50, 15, 100); Press 'on the bar:'
    [Wheel]::Bar($p.X + 1, $p.Y - 50, 15, 100); Press 'beside it:'
    [Wheel]::Bar($p.X - 5, $p.Y - 100, 15, 100); Press 'past its end:'
    [Wheel]::Bar($p.X - 5, $p.Y - 50, 15, 100); [Glide]::NewPage($true); Press 'a new page:'
    # The page, a list in it, and Firefox's page, which ends before its bar.
    $browserH = [IntPtr]::Zero; $wide = [Wheel]::BarWide($browserH)
    function El($x, $w, $type) { $o = New-Object PSObject -Property @{ BoundingRectangle = (New-Object Windows.Rect $x, 80, $w, 600); ControlType = [Windows.Automation.ControlType]::$type }; New-Object PSObject -Property @{ Current = $o } }
    function Bars($what, $el, $room = @(0, 900)) { PlaceBar $el $el.Current.BoundingRectangle $room; $in = @(0..1100 | Where-Object { [Wheel]::OnBar($_, 300) }); "$what $(if ($in) { "$($in[0] - 1000) $($in.Count - $wide) $([Wheel]::OnBar($in[0], 79)) $([Wheel]::OnBar($in[0], 680))" } else { 'none' })" }
    $walker = New-Object PSObject; $walker | Add-Member ScriptMethod GetParent { $around }
    $fname = 'msedge'; Bars 'a page:' (El 0 1000 'Document'); Bars 'a list:' (El 200 800 'Pane'); Bars 'nothing to scroll:' (El 0 1000 'Document') $null
    $fname = 'firefox'; $around = El 0 (1000 + $wide) 'Pane'; Bars 'ends before it:' (El 0 1000 'Document'); Bars 'a list there:' (El 200 800 'Pane')
    $around = El 0 1000 'Pane'; Bars 'holds it:' (El 0 1000 'Document')
    $around = El 0 1300 'Pane'; Bars 'cannot be told:' (El 0 1000 'Document')
    "$wide"`);
  const wide = Number(out.pop());
  assert.ok(wide >= 10 && wide <= 60, `${wide}`);
  const inside = `${-wide} 0 False False`;
  assert.deepEqual(out, ['not known: 0', 'on the bar: 2', 'beside it: 0', 'past its end: 0', 'a new page: 0',
    `a page: ${inside}`, `a list: ${inside}`, 'nothing to scroll: none', 'ends before it: 0 0 False False', `a list there: ${inside}`, `holds it: ${inside}`, 'cannot be told: none']);
  assert.match(script, /\$room = Room \$doc\s+PlaceBar \$doc \$r \$room/);
  assert.match(script, /PlaceBar \$scrollEl \$box \$room/);
});

test('a read in the middle of a scroll starts right after a step of the browser\'s rows, or after the last one', () => {
  assert.match(script, /\$now - \$lastMoveAt\s+if \(\[Math\]::Abs\(\$dy\) -ge 40 -and \(\$sinceStep -lt 10 -or \$sinceStep -ge 200\) -and \(\(\$sinceRead -ge 250 /);
});

test('a dragged scrollbar reaches the marks from the mouse, and the button is only heard while marks are on screen', () => {
  const o = overlaySandbox();
  o.send('overlay:marks', { epoch: 1, p: 0, rest: true, marks: inbox(0) });
  let page = 0;
  const off = [];
  // 3 px of pointer a frame, 30 px of page two frames later; every other frame is seen, as on the runner.
  o.run(900, (t) => {
    const k = Math.min(30, t / 16);
    if (t <= 480) o.send('overlay:grab', { x: 990, y: 100 + 3 * k, t, up: t === 480 });
    const now = -30 * Math.max(0, k - 2);
    if (t % 32 === 0 && now !== page) { o.send('overlay:px', { dy: now - page, p: now, t }); page = now; }
    if (t === 544) o.send('overlay:px', { dy: 0, p: page, t });
  }, (t) => { if (t > 160 && t < 480) off.push(Math.abs(o.marks()[0] ? at0(o) + 30 * (t / 16 - 2 + 25 / 16) : 0)); });
  function at0(s) { return s.marks()[0].y - 9; }
  off.sort((a, b) => a - b);
  assert.ok(off[off.length >> 1] <= 12, `${off[off.length >> 1]} px off in the middle case`);
  assert.match(script, /if \(m\.Msg == 0x00FF && Enabled\)[\s\S]*if \(\(flags & 0x0001\) != 0 \|\| pulling\) Pull\(\(flags & 0x0002\) == 0\);/);
});

test('the page in front is asked for its address, its box and whether it is on screen in one question a pass', WINDOWS, () => {
  // Four until 1.23.5, each waking the browser and the reader once more, every second of a page nobody touches.
  const from = script.indexOf('  $reuse = $cachedDoc -and'), pass = script.slice(from, script.indexOf("  if ([Glide]::Trace) { [Glide]::Mark(1) }", from));
  const out = reader(`
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]; $VP = [System.Windows.Automation.ValuePattern]
    $script:asked = 0; $script:off = $false; $script:gone = $false; $script:has = $true
    function Page($name) {
      $p = New-Object psobject -Property @{ name = $name }
      $p | Add-Member ScriptProperty Current { $script:asked++; New-Object psobject -Property @{ IsOffscreen = $script:off; BoundingRectangle = (New-Object System.Windows.Rect 0, 80, 1000, 600) } }
      $p | Add-Member ScriptMethod GetCurrentPattern { param($x) $script:asked++; New-Object psobject -Property @{ Current = (New-Object psobject -Property @{ Value = 'https://a.test/' + $this.name }) } }
      $p | Add-Member ScriptMethod GetUpdatedCache { param($c) $script:asked++; if ($script:gone) { throw 'gone' }; $a = New-Object psobject -Property @{ name = $this.name; off = $script:off; has = $script:has }
        $a | Add-Member ScriptMethod GetCachedPropertyValue { param($x) if ($x -eq $VP::ValueProperty) { 'https://a.test/' + $this.name } elseif ($x -eq $A::IsOffscreenProperty) { $this.off } elseif ($x -eq $A::IsValuePatternAvailableProperty) { $this.has } else { New-Object System.Windows.Rect 0, 80, 1000, 600 } } -PassThru }
      return $p
    }
    $h = 5; $cachedFor = 5; $title = 't'; $cachedTitle = 't'; $quiet = $true; $tick = 9000; $cachedAt = 8000
    function Pass { $url = $null; $r = $null; $doc = $null
${pass.replace("$root = $A::FromHandle($h)", "$script:walks++; $script:off = $false; $script:gone = $false").replace(/      \$dscope = [\s\S]*?\n      \}\n(?=      \$doc = \$best)/, "      $best = Page 'found'\n")}
      "$url $($r.Y) asked $script:asked walks $script:walks"; $script:asked = 0; Set-Variable cachedDoc $cachedDoc -Scope Script }
    $script:walks = 0; $cachedDoc = Page 'kept'; Pass
    $script:off = $true; Pass
    $script:gone = $true; Pass
    $script:has = $false; Pass; "kept: $([bool]$cachedDoc)"; $script:has = $true; Pass`);
  assert.deepEqual(out, ['https://a.test/kept 80 asked 1 walks 0', 'https://a.test/found 80 asked 2 walks 1', 'https://a.test/found 80 asked 2 walks 2',
    '  asked 1 walks 2', 'kept: False', 'https://a.test/found 80 asked 1 walks 3'],
  'one while it is still the page in front; hidden, or gone, it is looked for again in the same pass; with no address to give, on the next');
});

test('a page that stands is asked about once, so the browser says its links\' places sooner', WINDOWS, () => {
  const from = script.indexOf('      if ([Environment]::TickCount - [Glide]::LastMove -lt 700 -and'), ask = script.slice(from, script.indexOf('    } catch { }\n', from));
  const out = reader(`
    Add-Type -AssemblyName WindowsBase
    Add-Type -ReferencedAssemblies WindowsBase 'public static class Asks { public static int N; public static bool Top = true; public static bool OnTop(System.IntPtr h, int x, int y) { return Top && h == (System.IntPtr)7 && x == 500 && y == 380; } public static object FromPoint(System.Windows.Point p) { if (p.X == 500 && p.Y == 380) N++; return null; } }'
    $A = [Asks]; $browserH = [IntPtr]7; $r = New-Object System.Windows.Rect 0, 80, 1000, 600; $readP = 0; $lastDy = 0; $askedAt = 0; $until = 0; $loopStart = 0
    function Loop($drawn, $move) { $n = [Environment]::TickCount; [Glide]::LastMove = $n - $move; if ($drawn -ge 0) { [Glide]::Drawn = $n - $drawn }; . { ${ask.replace('[SW]::OnTop(', '[Asks]::OnTop(')} }; [Asks]::N }
    # Once for nothing: PowerShell makes the block ready on its first call, which took longer than the times asked about here.
    $owed = $false; $null = . Loop 900 900; $owed = $true
    $said = @(); $said += . Loop 20 20; $said += . Loop 90 90; $said += . Loop -1 150; $said += . Loop 100 100
    $owed = $false; $said += . Loop 110 110; $owed = $true; $said += . Loop 900 900
    [Asks]::Top = $false; $said += . Loop 120 120; $said += [SW]::OnTop([IntPtr]7, 500, 380); $said += [SW]::OnTop([IntPtr]::Zero, -32000, -32000)
    $said -join ' '
    $rows = [int[]](1..600 | ForEach-Object { ($_ * 7919) % 60000 }); $other = [int[]](1..600 | ForEach-Object { ($_ * 104729) % 60000 })
    [Glide]::Look($rows, 10, 80); [Glide]::Drawn = 5; [Glide]::Look($rows, 10, 80); [Glide]::Drawn
    [Glide]::Look($other, 10, 80); [Glide]::Drawn -ne 5; [Glide]::Drawn = 5; [Glide]::Look($other, 10, 80); [Glide]::Drawn`).filter((l) => !l.startsWith('{'));   // whether a key was just used here changes what else is said
  assert.deepEqual(out, ['0 1 1 2 2 2 2 False False', '5', 'True', '5'],
    'not while it moves, once a stop, never with another program\'s window there, nor when the browser has said its place or the page has long rested; and a page that jumped out of reach stands as soon as its picture does');
});

test('on a page at rest nothing is worked out that cannot have changed', WINDOWS, () => {
  // New since 1.23.2, and with the rows read ahead most of what a still page had come to cost more (run 51993310762: 0.56% of one core, 0.52% before).
  assert.match(script, /if \(\[Glide\]::Word -ne \$readP \+ \$dy -or \[Glide\]::OneJump\) \{\n +if \(Jumped \$dy\)/, 'a jump is looked for when there is one, or a new word of the browser\'s');
  const from = script.indexOf('      $stale = $staleRead; $cx ='), loop = script.slice(from, script.indexOf('      if (-not $still) { $staleRead = $stale }', from));
  const out = reader(`
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $A = [System.Windows.Automation.AutomationElement]; $VP = [System.Windows.Automation.ValuePattern]; $r = New-Object System.Windows.Rect 0, 100, 1000, 600
    ${fn('Next').replace('function Next', 'function RealNext')}
    function Next($b, $x) { $script:asked++; RealNext $b $x }
    function TitleReach { 0 }
    function Link($x, $y) { $l = New-Object psobject -Property @{ b = (New-Object System.Windows.Rect $x, $y, 300, 20); u = "https://a.test/$x/$y" }
      $l | Add-Member ScriptMethod GetUpdatedCache { param($c) $this }
      $l | Add-Member ScriptMethod GetCachedPropertyValue { param($p) if ($p -eq $VP::ValueProperty) { $this.u } elseif ($p -eq $A::NameProperty) { 'n' } else { $this.b } } -PassThru }
    $off = @(); foreach ($y in 710, 750, 790, 830) { $off += Link 10 $y; foreach ($x in 200, 400, 600, 800) { $off += Link $x $y } }
    $column = @(@{ x = 10 }); $ahead = New-Object System.Collections.ArrayList; $script:asked = 0
${loop}
    "$($ahead.Count) of $($off.Count), calls $script:asked"`);
  assert.deepEqual(out, ['4 of 20, calls 4'], 'the links of other columns cost no call; those of the results\' own are asked as before');
});
