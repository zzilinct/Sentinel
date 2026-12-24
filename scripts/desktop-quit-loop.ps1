# Does Sentinel always end when it quits? Installs a build, starts it and quits it many times at different moments after
# start and while it is scanning, and writes down how long every process took to go. One still there after 15 s is looked at
# before it is ended: which process types remain, their threads and what they wait for, and the main process's stacks
# (cdb.exe, on the runner). On a GitHub-hosted Windows desktop only, never a person's computer.
#   $Out\rounds.csv has a line per round, $Out\results.txt the verdict; exits 1 when a process outlived a quit by 15 s.
param([string]$Installer = '', [string]$Out = 'quit-loop', [int]$Minutes = 40, [int]$Shard = 1)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
. (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
$dl = Join-Path $env:USERPROFILE 'Downloads'; New-Item -ItemType Directory -Force $dl | Out-Null
$cdb = @(Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\Debuggers\x64\cdb.exe' -ErrorAction SilentlyContinue)[0].FullName
Say "shard $Shard; cdb: $cdb"
$symbols = Join-Path $env:RUNNER_TEMP 'symbols'
$end = (Get-Date).AddMinutes($Minutes)

function Role($c) { if (-not $c) { 'unknown' } elseif ($c -match '--type=(\S+)') { $t = $Matches[1]; if ($c -match '--utility-sub-type=(\S+)') { "$t $($Matches[1])" } else { $t } } else { 'main' } }
function Eval($part, $expr) { return "$(node (Join-Path $PSScriptRoot 'e2e-cdp.js') $(if ($part -eq 'main') { 9334 } else { 9333 }) $part $expr)" }
function Alive { return @(Get-Process Sentinel -ErrorAction SilentlyContinue) }

# Everything that can be learned about what is still there, before it is ended.
function Examine($round, $roles) {
  $dir = Join-Path $Out "stuck-$round"; New-Item -ItemType Directory -Force $dir | Out-Null
  $lines = foreach ($p in (Alive)) {
    "$($p.Id) $($roles[$p.Id]): handles $($p.HandleCount), cpu $($p.CPU) s, HasExited $($p.HasExited)"
    foreach ($t in $p.Threads) { "   thread $($t.Id) $($t.ThreadState) $($t.WaitReason) start $('{0:x}' -f [long]$t.StartAddress) cpu $($t.TotalProcessorTime.TotalMilliseconds) ms" }
    "   children: $((Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id)" | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')"
  }
  $lines | Set-Content "$dir\processes.txt"; $lines | ForEach-Object { Say "  $_" }
  netstat -ano | Select-String ':(9333|9334|47821) ' | Set-Content "$dir\ports.txt"
  Copy-Item "$data\logs\*" $dir -ErrorAction SilentlyContinue
  $main = Alive | Where-Object { $roles[$_.Id] -eq 'main' } | Select-Object -First 1
  if ($main -and $cdb) {
    $dump = Join-Path $env:RUNNER_TEMP "stuck-$round.dmp"
    & $cdb -pv -p $main.Id -c ".dump /ma $dump; ~*kc 60; q" *> "$dir\attach.txt"
    Say "  dump: $((Get-Item $dump -ErrorAction SilentlyContinue).Length) bytes"
  }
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
      Examine $round $roles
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

# The stacks with names: Windows' and Electron's own symbol servers. After the rounds, for the download is large.
if ($cdb) {
  foreach ($d in (Get-ChildItem $env:RUNNER_TEMP -Filter 'stuck-*.dmp' | Select-Object -First 4)) {
    $txt = Join-Path $Out "$($d.BaseName)-stacks.txt"
    $c = Start-Process $cdb -ArgumentList '-z', $d.FullName, '-y', "srv*$symbols*https://msdl.microsoft.com/download/symbols;srv*$symbols*https://symbols.electronjs.org", '-c', '"!locks; ~*kc 80; q"' -PassThru -NoNewWindow -RedirectStandardOutput $txt
    if (-not $c.WaitForExit(600000)) { $c.Kill(); Say "stacks of $($d.Name): not done in 10 min" }
  }
}
$epipe = @($rows | Where-Object epipe).Count
$slow = ($rows | Measure-Object all -Maximum).Maximum
$line = "$($rows.Count) quits, $stuck still there after 15 s, $epipe with EPIPE, $(@($rows | Where-Object { $_.verdict -like 'quit not asked*' }).Count) not asked, slowest $slow s"
$line | Set-Content "$Out\results.txt"; Say $line
Copy-Item "$data\logs\*" $Out -ErrorAction SilentlyContinue
if ($stuck -or -not $rows.Count) { exit 1 }
