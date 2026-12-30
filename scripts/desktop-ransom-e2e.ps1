# The ransomware guard, end to end, on a GitHub-hosted Windows desktop, never on a person's computer.
#   bench   the guard by itself against ordinary heavy work and against files being scrambled (scripts/ransom-bench.js)
#   app     the installed app: the program is paused, the person is asked, "Stop it" ends and quarantines it, the
#           recovery guide opens; the switch and the uninstaller remove the decoys; a new unsigned startup program in an
#           odd place is pointed out
# Everything is done by a small harmless program built here, only to folders this run made.
param([string]$Installer = '', [string]$Out = 'e2e-ransom', [ValidateSet('all', 'bench', 'app')][string]$Part = 'all')
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
. (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')
$tool = "$env:RUNNER_TEMP\worktool.exe"
Add-Type -Path (Join-Path $PSScriptRoot 'ransom-bench.cs') -OutputAssembly $tool -OutputType ConsoleApplication -ReferencedAssemblies System.Core, System.Drawing, System.IO.Compression, System.IO.Compression.FileSystem
if (-not (Test-Path $tool)) { Say 'the test program did not build'; exit 1 }

# The source the helper compiles, compiled here first: an error in it is said in full.
try { Add-Type -Path (Join-Path $PSScriptRoot '..\desktop\src\ransomguard.cs'); Say 'ransomguard.cs compiles' } catch { Say "ransomguard.cs does not compile: $($_.Exception.Message)"; $Error | Select-Object -First 20 | ForEach-Object { Say "  $_" }; exit 1 }

if ($Part -ne 'app') {
  node (Join-Path $PSScriptRoot 'ransom-bench.js') $tool 'C:\sentinel-ransom-bench' $Out
  if ($LASTEXITCODE) { $script:failed++ }
  Check 'bench-finished' ([string](Get-Content "$Out\ransom.txt" -Raw -ErrorAction SilentlyContinue) -match 'checks failed: \d') "the bench reached its end, exit $LASTEXITCODE"
}
if ($Part -eq 'bench') { Say "checks failed: $failed"; exit [int]($failed -gt 0) }

$docs = [Environment]::GetFolderPath('MyDocuments')
$mine = "$docs\sentinel-test-files"
& $tool seed $mine 400
# Made before the guard starts: a file it saw being made in the last two minutes is not yet one of the person's.
foreach ($w in '0', '20', 'ask', 'off') { & $tool seed "$docs\sentinel-both-$w" 400 }
$decoy = '!Sentinel decoy, safe to ignore.rtf'
$decoys = @('MyDocuments', 'MyPictures', 'DesktopDirectory') | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) $decoy }
$scrambled = { @(Get-ChildItem $mine -Recurse -Filter *.k3y9).Count }

Start-Process $Installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
Say "installed -> $((Get-Item $exe).VersionInfo.ProductVersion)"
New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":false,"openAtLogin":false,"ransomGuard":false,"runGuard":false}')
if (-not (StartSentinel)) { Check 'start' $false 'the installed app did not start'; Shot 'not-started'; exit 1 }

# What both guards cost together at rest: the one helper process and all of Sentinel, a minute without them and a minute with.
function Helper { $ids = @(Get-Process Sentinel -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }); return @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }) }
function Cost($name) {
  Start-Sleep 45
  $h = @(Helper); $a = ($h | Measure-Object CPU -Sum).Sum; $s = (Get-Process Sentinel | Measure-Object CPU -Sum).Sum
  Start-Sleep 60
  $h = @(Helper); $r = [pscustomobject]@{ Helpers = $h.Count; Ms = [int](1000 * (($h | Measure-Object CPU -Sum).Sum - $a)); AppMs = [int](1000 * ((Get-Process Sentinel | Measure-Object CPU -Sum).Sum - $s)); Mb = [int](($h | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB) }
  Say "cost, $($name): $($r.Helpers) helper process(es), $($r.Ms) ms of processor time in 60 s and $($r.Mb) MB private; Sentinel itself $($r.AppMs) ms"
  return $r
}
$without = Cost 'both guards off' | Select-Object -Last 1
[void](Info 'setRansomGuard(true)'); [void](Info 'setRunGuard(true)')
[void](Until 60 { $i = Info 'info()'; $i.ransomGuard.active -and $i.runGuard.active })
$with = Cost 'both guards on' | Select-Object -Last 1
Check 'cost-of-both' ($with.Helpers -eq $without.Helpers -and $with.Ms - $without.Ms -lt 600 -and $with.Mb - $without.Mb -lt 40) "both guards add $($with.Ms - $without.Ms) ms of processor time a minute (under 1% of one core is the limit) and $($with.Mb - $without.Mb) MB, in the same $($with.Helpers) helper process"
$s = (Info 'info()').ransomGuard
Check 'guard-on' ($s.active -and $s.enabled) "status: $($s | ConvertTo-Json -Compress)"
$there = @($decoys | Where-Object { (Test-Path -LiteralPath $_) -and ((Get-Item -LiteralPath $_ -Force).Attributes -band [IO.FileAttributes]::Hidden) })
Check 'decoys-placed' ($there.Count -eq $s.decoys -and $there.Count -gt 0) "hidden decoys: $($there.Count), $((Get-Item -LiteralPath $there[0] -Force).Length) bytes each; the app says $($s.decoys)"

# One program that sets off both guards: one answer, one line in the log, one window.
# Nobody is signed in yet: neither guard may need an account. Everything after this runs signed in on the Free plan.
function Fresh($path) { New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null; [IO.File]::WriteAllBytes($path, [IO.File]::ReadAllBytes($tool) + [Text.Encoding]::ASCII.GetBytes("#$(Get-Random)")) }
function Lines($path) { return @((Info 'defense()').ledger | Where-Object { $_.path -eq $path }) }
function Alive($path) { return @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $path }).Count }
function CloseCard { [void](Cdp 'guard.html' "window.sentinelDesktop.guardAction('dismiss'), 1"); Start-Sleep 1 }
function Card { return [string](Cdp 'guard.html' "location.search + ' ' + document.body.innerText.replace(/\s+/g, ' ')").value }
#   Known bad, run from a folder where programs are not held, scrambling as fast as it can and then at an ordinary pace:
#   whichever guard is first, the other one adds nothing.
foreach ($pace in '0', '20') {
  $work = "$docs\sentinel-both-$pace"
  $both = "$env:APPDATA\Both$pace\both$pace.exe"; Fresh $both
  $said = [string](node (Join-Path $PSScriptRoot 'e2e-fingerprint.js') "$data\sentinel.db" $both)
  Start-Process $both -ArgumentList 'noise-beside', "`"$work`"", $pace -WindowStyle Hidden
  $gone = Until 30 { -not (Test-Path $both) -and (Alive $both) -eq 0 }
  Start-Sleep 6
  $n = @(Get-ChildItem $work -Recurse -Filter *.k3y9).Count; $l = @(Lines $both); $card = Card
  Shot "both-$pace"
  CloseCard; Start-Sleep 8; $more = Card
  Check "both-known-$pace" ($said -match 'written: 1' -and $gone -and $l.Count -eq 1 -and $l[0].quarantined -and $card -match "both$pace\.exe" -and $card -notmatch 'state=(paused|over|unknown)|still running' -and $more -notmatch 'both|unknown' -and @((Info 'info()').ransomGuard.held).Count -eq 0) "files changed $n of 400; ended and quarantined $gone; lines in the Defense log $($l.Count) ($($l[0].label)); the window: $card; after closing it: '$more'"
  CloseCard
}
#   Only suspicious: asked about as it starts, the person lets it run, then it scrambles files.
$work = "$docs\sentinel-both-ask"
$both = "$env:LOCALAPPDATA\Temp\askboth\Photo helper.exe"; Fresh $both
node -e "const fs=require('fs');fs.appendFileSync(process.argv[1], require(process.argv[2]).fakeStealerExe())" $both (Join-Path $PSScriptRoot '..\tests\fixtures.js')
Start-Process $both -ArgumentList 'noise-beside', "`"$work`"", '20' -WindowStyle Hidden
#   New programs are looked for every 50 ms (TICK, runguard.cs), so one can run that long before it is held: at 20 ms a file
#   that is two files at most. Once it is held, not one more.
$asked = Until 30 { (Card) -match 'mode=ran-ask' }; $n1 = @(Get-ChildItem $work -Recurse -Filter *.k3y9).Count; Start-Sleep 2
$n0 = @(Get-ChildItem $work -Recurse -Filter *.k3y9).Count; Shot 'both-asked'; $words0 = Card
[void](Press 'Let it run')
$caught = Until 30 { (Card) -match 'mode=ransom' -and (Card) -match 'Sentinel paused Photo helper\.exe' }
$n = @(Get-ChildItem $work -Recurse -Filter *.k3y9).Count; Shot 'both-paused'
[void](Press 'Stop it'); $gone = Until 40 { -not (Test-Path $both) -and (Alive $both) -eq 0 }
Start-Sleep 3; $card = Card; $l = @(Lines $both)
CloseCard; Start-Sleep 5; $more = Card
Check 'asked-in-plain-words' ($words0 -match 'What Sentinel saw: This program refers to several places where passwords or wallet data are stored\.') "the question: $words0"
Check 'both-let-run' ($asked -and $n1 -le 2 -and $n0 -eq $n1 -and $caught -and $gone -and $l.Count -eq 1 -and $l[0].label -eq 'Ransomware' -and $l[0].quarantined -and $card -match 'is stopped' -and $more -notmatch 'Photo helper') "asked as it started: $asked, files changed before it was held: $n1, while it waited: $($n0 - $n1); let run, then paused: $caught after $n of 400 files; stopped $gone; lines in the Defense log $($l.Count) ($($l[0].kind), $($l[0].label)); the window: $card; after closing it: '$more'"
CloseCard

# Settings, as a person reads it: signed in to this computer's own server with an account made here.
$r = Cdp '127.0.0.1:4782' "(async () => { const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((x) => x.status); const a = { email: 'ransom-e2e@example.com', password: 'Checkup-Sentinel-2026!' }; return [await post('/api/v1/auth/signup', Object.assign({ firstName: 'Alex', ageConfirmed: true, termsAccepted: true }, a)), await post('/api/v1/auth/login', a)].join(','); })()"
Check 'signed-in' ($r.value -match ',200$') "sign-up, sign-in: $($r.value)"
[void](Cdp '127.0.0.1:4782' "(location.href = '/app/settings#ransom-guard', 1)")
[void](Until 30 { (Cdp '127.0.0.1:4782' "Boolean(document.querySelector('#ransom-guard details'))").value })
[void](Cdp '127.0.0.1:4782' "(document.querySelector('#ransom-guard details').open = true, document.querySelector('#ransom-guard').scrollIntoView({ block: 'start' }), 1)")
Start-Sleep 1
foreach ($t in 'light', 'dark') { [void](Cdp '127.0.0.1:4782' "(document.documentElement.setAttribute('data-theme', '$t'), 1)"); Start-Sleep 1; Shot "settings-$t" }
$row = (Cdp '127.0.0.1:4782' "(document.querySelector('#ransom-guard') || {}).innerText || ''").value
Check 'settings-row' ($row -match 'decoy') "Settings says: $($row -replace '\s+', ' ')"

# A program nobody knows scrambles files in the test folder.
$bad = "$env:LOCALAPPDATA\stranger\stranger.exe"
New-Item -ItemType Directory -Force (Split-Path $bad) | Out-Null
Copy-Item $tool $bad
$p = Start-Process $bad -ArgumentList 'noise-beside', "`"$mine`"", '20' -PassThru -WindowStyle Hidden
$card = Until 30 { [bool](Cdp 'guard.html' "(document.getElementById('title') || {}).textContent").value }
$words = (Cdp 'guard.html' "document.body.innerText").value
$n1 = & $scrambled; Start-Sleep 3; $n2 = & $scrambled
Check 'paused' ($card -and -not $p.HasExited -and $n1 -eq $n2 -and $n1 -lt 40) "files changed: $n1, three seconds later $n2, of 400; still there, paused: $(-not $p.HasExited)"
Check 'asked' ($words -match 'Sentinel paused stranger\.exe') "the card says: $($words -replace '\s+', ' ')"
Shot 'card-paused'
Check 'press-stop' (Press 'Stop it') 'Stop it pressed'
$gone = Until 60 { (Cdp 'guard.html' "document.getElementById('title').textContent").value -match 'is stopped' }
Shot 'card-stopped'
$p.Refresh()
Check 'stopped' ($gone -and $p.HasExited -and -not (Test-Path $bad)) "ended: $($p.HasExited); its file was quarantined: $(-not (Test-Path $bad)); the card: $((Cdp 'guard.html' "document.body.innerText").value -replace '\s+', ' ')"
$led = @((Info 'defense()').ledger | Where-Object { $_.name -eq 'stranger.exe' })
Check 'ledger' ($led.Count -eq 1 -and $led[0].quarantined) "Defense log: $(($led | ForEach-Object { "$($_.kind) $($_.label): $(($_.actions | ForEach-Object { $_.did }) -join ', ')" }) -join '; ')"
[void](Press 'What to do now')
$guide = Until 30 { (Cdp '127.0.0.1:4782' "location.pathname + location.search + '|' + document.querySelectorAll('[data-recover-plan] li').length").value -match 'recover\?happened=locked\|[1-9]' }
Start-Sleep 2; Shot 'guide'
$seen = Until 10 { (Cdp '127.0.0.1:4782' "(() => { const li = document.querySelector('.recover__steps li'); const t = li ? li.getBoundingClientRect().top : -1; return t > 0 && t < innerHeight; })()").value -eq $true }
Check 'guide-on-steps' $seen 'the first step is on screen without scrolling'
Check 'guide' $guide "the recovery guide opened with its steps: $((Cdp '127.0.0.1:4782' "[...document.querySelectorAll('.recover__steps span')].slice(0, 5).map((x) => x.textContent).join(' / ')").value)"

# Closed without an answer: still paused, and asked again at the next start.
Copy-Item $tool $bad
$p = Start-Process $bad -ArgumentList 'noise-rename', "`"$mine`"", '20' -PassThru -WindowStyle Hidden
[void](Until 30 { [bool](Cdp 'guard.html' "(document.getElementById('title') || {}).textContent").value })
Start-Sleep 2
StopSentinel
$n1 = & $scrambled; Start-Sleep 3; $n2 = & $scrambled
Check 'paused-without-sentinel' (-not $p.HasExited -and $n1 -eq $n2) "Sentinel ended, files changed $n1 then $n2"
[void](StartSentinel)
$again = Until 60 { (Cdp 'guard.html' "document.body.innerText").value -match 'Sentinel paused stranger\.exe' }
Check 'asked-again' $again 'the question is back after a restart'
[void](Press 'I am doing this myself'); Start-Sleep 1; Shot 'card-mine'
[void](Press 'Yes, let it go on')
$ran = Until 60 { $p.Refresh(); $p.HasExited }
Check 'let-go-on' ($ran -and (Test-Path $bad)) "it finished: $ran, files changed: $(& $scrambled)"
$log = AppLog
Check 'log-no-names' ($log -match 'ransomware guard: paused stranger' -and $log -notmatch 'sentinel-test-files|item \d\d\d') 'the log names the program and no file or folder'

# A new, unsigned program loose in AppData that sets itself to start with Windows. Defense's first look waits 75 s.
$odd = "$env:APPDATA\helper-tool.exe"
Start-Sleep 60
Copy-Item $tool $odd; (Get-Item $odd).CreationTime = Get-Date
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (-not (Test-Path $runKey)) { New-Item $runKey | Out-Null }
Set-ItemProperty $runKey -Name 'HelperTool' -Value "`"$odd`""
$told = Until 150 { @((Info 'defense()').ledger | Where-Object { $_.name -eq 'helper-tool.exe' -and $_.kind -eq 'suspect' }).Count -eq 1 }
$e = @((Info 'defense()').ledger | Where-Object { $_.name -eq 'helper-tool.exe' })
Check 'odd-startup' ($told -and (Test-Path $odd) -and (Get-ItemProperty $runKey).HelperTool) "pointed out, nothing touched: $(($e | ForEach-Object { "$($_.kind) $($_.label): $($_.reason)" }) -join '; ')"

# Off: decoys gone. On again, then uninstalled: gone too.
[void](Info 'setRansomGuard(false)')
$off = Until 20 { -not @($decoys | Where-Object { Test-Path -LiteralPath $_ }).Count }
[void](Info 'setRansomGuard(true)')
$on = Until 30 { @($decoys | Where-Object { Test-Path -LiteralPath $_ }).Count -eq $s.decoys }
Check 'switch' ($off -and $on) "off removes the decoys: $off; on puts them back: $on"

# The same app shipped with the guard off by default, for a person who never touched the switch: the one word that decides
# it is changed in the installed copy, same length. Nothing may run, and Settings says why.
StopSentinel
$asar = Join-Path (Split-Path $exe) 'resources\app.asar'; $latin = [Text.Encoding]::GetEncoding(28591)
$bytes = [IO.File]::ReadAllBytes($asar); $was = 'const ON_BY_DEFAULT = true;'; $at = $latin.GetString($bytes).IndexOf($was, [StringComparison]::Ordinal)
if ($at -ge 0) { [Array]::Copy($latin.GetBytes('const ON_BY_DEFAULT =false;'), 0, $bytes, $at, $was.Length); [IO.File]::WriteAllBytes($asar, $bytes) }
$set = Get-Content "$data\settings.json" -Raw | ConvertFrom-Json; $set.PSObject.Properties.Remove('ransomGuard')
[IO.File]::WriteAllText("$data\settings.json", ($set | ConvertTo-Json -Depth 20 -Compress))
$decoys | ForEach-Object { Remove-Item -LiteralPath $_ -Force -ErrorAction SilentlyContinue }
$before = (AppLog).Length
[void](StartSentinel); Start-Sleep 20
$q = (Info 'info()').ransomGuard
[void](Cdp '127.0.0.1:4782' "fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'ransom-e2e@example.com', password: 'Checkup-Sentinel-2026!' }) }).then((x) => x.status)")
[void](Cdp '127.0.0.1:4782' "(location.href = '/app/settings#ransom-guard', 1)")
[void](Until 30 { (Cdp '127.0.0.1:4782' "Boolean(document.querySelector('#ransom-guard details'))").value })
[void](Cdp '127.0.0.1:4782' "(document.querySelector('#ransom-guard').scrollIntoView({ block: 'center' }), 1)"); Start-Sleep 1; Shot 'settings-off'
$row = (Cdp '127.0.0.1:4782' "(document.querySelector('#ransom-guard') || {}).innerText || ''").value
$idle = "$env:LOCALAPPDATA\stranger\left alone.exe"; Fresh $idle
$p = Start-Process $idle -ArgumentList 'noise-beside', "`"$docs\sentinel-both-off`"", '20' -PassThru -WindowStyle Hidden
$through = Until 60 { $p.Refresh(); $p.HasExited }; Start-Sleep 4
$n = @(Get-ChildItem "$docs\sentinel-both-off" -Recurse -Filter *.k3y9).Count; $since = (AppLog).Substring($before)
$left = @($decoys | Where-Object { Test-Path -LiteralPath $_ }).Count
Check 'off-by-default' ($at -ge 0 -and $q.testing -and -not $q.enabled -and -not $q.active -and $q.decoys -eq 0 -and $left -eq 0 -and $through -and $n -ge 390 -and $since -notmatch 'ransomware guard' -and (Card) -notmatch 'mode=ransom') "status: $($q | ConvertTo-Json -Compress); decoys on disk: $left; a program changed $n of 400 files and nothing watched it: $through; the log mentions the guard: $($since -match 'ransomware guard')"
Check 'off-row' ($row -match 'Still being tested, so it is off until you switch it on\. While it is off it watches nothing and there are no decoy files\.') "Settings says: $($row -replace '\s+', ' ')"
[void](Info 'setRansomGuard(true)')
$on = Until 30 { (Info 'info()').ransomGuard.active -and @($decoys | Where-Object { Test-Path -LiteralPath $_ }).Count -eq $s.decoys }
Check 'off-then-on' $on "switched on by the person, it watches and has its decoys: $on"
Say '--- app.log'; (AppLog) -split "`n" | Where-Object { $_ -match 'ransom|defense' } | Select-Object -Last 30 | ForEach-Object { Say "  $_" }
StopSentinel
Start-Process "$(Split-Path $exe)\Uninstall Sentinel.exe" -ArgumentList '/S' -Wait
Check 'uninstall' (Until 90 { -not @($decoys | Where-Object { Test-Path -LiteralPath $_ }).Count }) 'the uninstaller removes the decoys'
Say "checks failed: $failed"
exit [int]($failed -gt 0)
