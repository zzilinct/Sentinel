# Does Sentinel always end when it quits? Installs a build, starts it and quits it many times at different moments after
# start and while it is scanning, and writes down how long every process took to go. One still there after 15 s is looked at
# before it is ended: which process types remain, their threads and what they wait for, and the main process's stacks
# (cdb.exe, on the runner). On a GitHub-hosted Windows desktop only, never a person's computer.
# -Replay goes through what desktop-core-qa.ps1 -Part use does up to its quit instead (warnings, the real site opened,
# downloads in Chrome), over and over: the one quit that was seen to hang (run 51674379882) came there.
#   $Out\rounds.csv has a line per round, $Out\results.txt the verdict; exits 1 when a process outlived a quit by 15 s.
param([string]$Installer = '', [string]$Out = 'quit-loop', [int]$Minutes = 40, [int]$Shard = 1, [switch]$Replay)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
. (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
$dl = Join-Path $env:USERPROFILE 'Downloads'; New-Item -ItemType Directory -Force $dl | Out-Null
Say "shard $Shard; cdb: $cdb"
$end = (Get-Date).AddMinutes($Minutes)

function Eval($part, $expr) { return "$(node (Join-Path $PSScriptRoot 'e2e-cdp.js') $(if ($part -eq 'main') { 9334 } else { 9333 }) $part $expr)" }

if ($Replay) {
  $n = 0; $bad = 0; $asked = 0
  $before = @(Get-Process node, python, powershell -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  $hosts = "$env:WINDIR\System32\drivers\etc\hosts"; $hostsWas = [IO.File]::ReadAllText($hosts)
  while ((Get-Date) -lt $end) {
    $n++; $dir = Join-Path $Out "replay-$n"
    # Only the script itself is waited for: the page servers it starts live on, and hold on to its output.
    $run = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$(Join-Path $PSScriptRoot 'desktop-core-qa.ps1')`"", '-Part', 'quit', '-Installer', "`"$Installer`"", '-Out', "`"$dir`"" -PassThru -NoNewWindow -RedirectStandardOutput (Join-Path $env:RUNNER_TEMP "replay-$n.out") -RedirectStandardError (Join-Path $env:RUNNER_TEMP "replay-$n.err")
    if (-not $run.WaitForExit(25 * 60000)) { Say "replay ${n}: not done in 25 minutes"; $run.Kill() }
    Copy-Item (Join-Path $env:RUNNER_TEMP "replay-$n.err") $dir -ErrorAction SilentlyContinue
    $line = [string](Get-Content "$dir\results.txt" -ErrorAction SilentlyContinue | Select-String '(PASS|FAIL) quit-ends' | Select-Object -Last 1)
    if ($line) { $asked++ }; if ($line -match '^FAIL') { $bad++ } else { Get-ChildItem $dir -Include *.png -Recurse | Remove-Item -ErrorAction SilentlyContinue }
    Say "replay ${n}: $line"
    Get-Process Sentinel, msedge, chrome -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-Process node, python, powershell -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | Stop-Process -Force -ErrorAction SilentlyContinue
    [IO.File]::WriteAllText($hosts, $hostsWas); Start-Sleep 3
    Get-ChildItem $dl -File | Remove-Item -Force -ErrorAction SilentlyContinue
    Remove-Item $data -Recurse -Force -ErrorAction SilentlyContinue
  }
  # One look at a copy that is simply running, so that the capture is known to work when a hang needs it.
  if ($Shard -eq 1) { Start-Process $exe; Start-Sleep 15; Examine 'sample'; Say "the capture names the main thread's wait: $([bool](Select-String -Path "$Out\stuck-sample\stacks.txt" -Pattern 'Sentinel!wWinMain' -Quiet))"; StopSentinel }
  $line = "$asked quits after a replay, $bad still there after 30 s, $($n - $asked) replays did not get that far"
  $line | Set-Content "$Out\results.txt"; Say $line
  if ($bad -or -not $asked) { exit 1 } else { exit 0 }
}

Start-Process $Installer -ArgumentList '/S' -Wait
Say "installed $((Get-Item $exe).VersionInfo.ProductVersion)"
Get-Process Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 3

$rows = New-Object Collections.Generic.List[object]
$stuck = 0; $signed = $false
if ($Shard % 2 -eq 0) { [void](FreshEdge @('https://en.wikipedia.org/wiki/Phishing')) }
for ($round = 1; (Get-Date) -lt $end; $round++) {
  # Asked through the main process's inspector, as desktop-core-qa.ps1 does; every third time the inspector is closed
  # first, as on a person's computer, so that a debugger is not what holds the app.
  $inspect = $round % 3 -ne 0
  $wait = (Get-Random -Maximum 12000) / 1000
  $doing = if ((Get-Random -Maximum 8) -eq 0) { 'before ready' } else { (@('files', 'startup entry', 'page', 'browser') | Where-Object { Get-Random -Maximum 2 }) -join ', ' }
  $from = (AppLog).Length
  Start-Process $exe -ArgumentList '--remote-debugging-port=9333', '--inspect=9334'
  if ($doing -eq 'before ready') { Start-Sleep -Milliseconds (Get-Random -Minimum 400 -Maximum 5000) }
  else {
    $limit = (Get-Date).AddSeconds(90); $up = $false
    while (-not $up -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 300; $up = (Eval '127.0.0.1:4782' '1') -match '"value":1' }
    if (-not $up) { Say "round ${round}: no window in 90 s"; Alive | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2; continue }
    if (-not $signed) {
      $r = Eval '127.0.0.1:4782' "(async () => { const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((x) => x.status); const a = { email: 'quit-loop-$(Get-Random)@example.com', password: 'Willow-harbour-83Pn' }; return [await post('/api/v1/auth/signup', Object.assign({ firstName: 'Kim', ageConfirmed: true, termsAccepted: true }, a)), await post('/api/v1/auth/login', a)]; })()"
      Say "signed in: $r"; $signed = $true
      [void](Eval '127.0.0.1:4782' "(location.href = '/app', 1)"); Start-Sleep 5
    }
    Start-Sleep -Milliseconds ([int]($wait * 1000))
  }
  $roles = @{}
  Get-CimInstance Win32_Process -Filter "Name='Sentinel.exe'" | ForEach-Object { $roles[[int]$_.ProcessId] = Role $_.CommandLine }
  if ($doing -match 'files') { 1..12 | ForEach-Object { [IO.File]::WriteAllText("$dl\Note $round-$_.txt", "Notes $round $_"); [IO.File]::WriteAllText("$dl\Greeting $round-$_.ps1", "'Hello $round $_'") } }
  if ($doing -match 'startup entry') { New-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'QuitLoopNotepad' -Value "$env:WINDIR\System32\notepad.exe /$round" -Force | Out-Null }
  if ($doing -match 'browser') { if (Get-Process msedge -ErrorAction SilentlyContinue) { Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } else { Start-Process msedge -ArgumentList '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', 'https://en.wikipedia.org/wiki/Phishing' } }
  if ($doing -match 'page') { [void](Eval '127.0.0.1:4782' "(location.href = '/app/protection', 1)") }
  Start-Sleep -Milliseconds (Get-Random -Maximum 2000)
  $a = Eval 'main' $(if ($inspect) { "(process.mainModule.require('electron').app.quit(), 1)" } else { "(setTimeout(() => { process.mainModule.require('inspector').close(); process.mainModule.require('electron').app.quit(); }, 500), 1)" })
  $t = [Diagnostics.Stopwatch]::StartNew(); $mainGone = $null
  while ($t.Elapsed.TotalSeconds -lt 15) {
    $left = Alive
    if ($null -eq $mainGone -and -not @($left | Where-Object { $roles[$_.Id] -eq 'main' }).Count) { $mainGone = [math]::Round($t.Elapsed.TotalSeconds, 1) }
    if (-not $left.Count) { break }
    Start-Sleep -Milliseconds 100
  }
  $took = [math]::Round($t.Elapsed.TotalSeconds, 1)
  $left = Alive
  $log = AppLog; $new = if ($log.Length -ge $from) { $log.Substring($from) } else { $log }
  $verdict = 'ended'
  if ($left.Count) {
    $names = ($left | ForEach-Object { $roles[$_.Id] }) -join ' + '
    if (-not $a -or $a -notmatch '"value":1|went away') { $verdict = "quit not asked: $a" }
    else {
      $verdict = "STUCK: $names"; $stuck++
      Say "round ${round}: after 15 s still there: $names"
      Examine $round
      $more = 0; while ($more -lt 60 -and (Alive).Count) { Start-Sleep 5; $more += 5 }
      Say "round ${round}: $(if ((Alive).Count) { 'still there' } else { 'gone' }) $more s after that"
    }
    Alive | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3
    if ((Alive).Count) { Say "round ${round}: Stop-Process -Force did not end: $((Alive | ForEach-Object { $roles[$_.Id] }) -join ' + ')" }
  }
  $row = [pscustomobject]@{ round = $round; via = $(if ($inspect) { 'inspector' } else { 'inspector closed' }); wait = $wait; doing = $doing; main = $mainGone; all = $took; epipe = $new -match 'EPIPE'; verdict = $verdict }
  $rows.Add($row); $row | Export-Csv "$Out\rounds.csv" -Append -NoTypeInformation
  Say "round ${round}: $($row.via), $wait s, '${doing}': main gone $mainGone s, all $took s, EPIPE $($row.epipe), $verdict"
  if ($round % 20 -eq 0) { Get-ChildItem $dl -File | Remove-Item -Force -ErrorAction SilentlyContinue }
}
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'QuitLoopNotepad' -ErrorAction SilentlyContinue

$epipe = @($rows | Where-Object epipe).Count
$slow = ($rows | Measure-Object all -Maximum).Maximum
$line = "$($rows.Count) quits, $stuck still there after 15 s, $epipe with EPIPE, $(@($rows | Where-Object { $_.verdict -like 'quit not asked*' }).Count) not asked, slowest $slow s"
$line | Set-Content "$Out\results.txt"; Say $line
Copy-Item "$data\logs\*" $Out -ErrorAction SilentlyContinue
if ($stuck -or -not $rows.Count) { exit 1 }
