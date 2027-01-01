# Other programs' startup entries, end to end, on a GitHub-hosted Windows desktop: Discord, Teams, Slack, Spotify,
# GitHub Desktop and VS Code start at login the way they really do (a Squirrel Update.exe or their own program in
# %LOCALAPPDATA%, with arguments, from the Run key, the Startup folder and a scheduled task). Sentinel, installed from
# this commit with Defense on, must look at them, leave every one exactly as it was, and say nothing alarming about
# them. Last, a start while another program holds Sentinel's settings. Never runs on a person's computer.
param([string]$Installer = '', [string]$Out = 'e2e-startup')
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
function Say($s) { $l = "$(Get-Date -Format HH:mm:ss) $s"; Add-Content "$Out\run.txt" $l; Write-Host $l }
$failed = 0
function Check($name, $ok, $detail) {
  $line = "$(if ($ok) { 'PASS' } else { 'FAIL' }) ${name}: $detail"
  if (-not $ok) { $script:failed++ }
  Say $line; Add-Content "$Out\results.txt" $line
}
function Until($seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { if (& $test) { return $true }; Start-Sleep 2 }; return [bool](& $test) }

# A small program signed by its maker stands in for each app's own (Git for Windows' git.exe, signed and on every
# runner): what Sentinel judges is a signed program in %LOCALAPPDATA% started with arguments, as the real ones are.
$signed = "$env:ProgramFiles\Git\cmd\git.exe"
Say "stand-in: $signed, signature $((Get-AuthenticodeSignature $signed).Status) by $((Get-AuthenticodeSignature $signed).SignerCertificate.Subject)"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
# A fresh runner has no Run key yet (the first run's entries were never written): made, never overwritten.
if (-not (Test-Path $run)) { New-Item -Path $run | Out-Null }
$startup = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup"
New-Item -ItemType Directory -Force $startup | Out-Null
$apps = @(
  @{ Name = 'Discord'; Exe = "$env:LOCALAPPDATA\Discord\Update.exe"; Args = '--processStart Discord.exe' },
  @{ Name = 'com.squirrel.Teams.Teams'; Exe = "$env:LOCALAPPDATA\Microsoft\Teams\Update.exe"; Args = '--processStart "Teams.exe" --process-start-args "--system-initiated"' },
  @{ Name = 'Spotify'; Exe = "$env:LOCALAPPDATA\Spotify\Spotify.exe"; Args = '--autostart --minimized' },
  @{ Name = 'Visual Studio Code'; Exe = "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe"; Args = '--startup' }
)
# Added after Sentinel is watching, so the change itself is what it hears.
$late = @{ Name = 'com.squirrel.slack.slack'; Exe = "$env:LOCALAPPDATA\slack\Update.exe"; Args = '--processStart "slack.exe" --process-start-args "--startup"' }
$lnkExe = "$env:LOCALAPPDATA\GitHubDesktop\Update.exe"
# A small script started by Windows' script host, named without quotes though its folder has a space, and one a shortcut
# hands to the same host: Defense reads the scripts, not only wscript.exe.
$notes = "$env:APPDATA\My notes\start.vbs"; $notes2 = "$env:APPDATA\My notes\second.vbs"
New-Item -ItemType Directory -Force (Split-Path $notes) | Out-Null
Set-Content $notes "' Nothing to do yet." -Encoding ascii; Set-Content $notes2 "' Nothing to do here either." -Encoding ascii
function Place($app) {
  New-Item -ItemType Directory -Force (Split-Path $app.Exe) | Out-Null
  Copy-Item $signed $app.Exe -Force
  Set-ItemProperty -Path $run -Name $app.Name -Value "`"$($app.Exe)`" $($app.Args)"
}
function Shortcut($path, $target, $arguments) {
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path); $s.TargetPath = $target; $s.Arguments = $arguments; $s.Save()
}
foreach ($a in $apps) { Place $a }
Set-ItemProperty -Path $run -Name 'Notes' -Value "$env:SystemRoot\System32\wscript.exe $notes //B"
$set = @($apps | Where-Object { (Get-ItemProperty $run -ErrorAction SilentlyContinue).($_.Name) })
Check 'entries-set' ($set.Count -eq $apps.Count) "Run values written before Sentinel is installed: $($set.Count) of $($apps.Count)"
New-Item -ItemType Directory -Force (Split-Path $lnkExe) | Out-Null
Copy-Item $signed $lnkExe -Force
Shortcut "$startup\GitHub Desktop.lnk" $lnkExe '--processStart GitHubDesktop.exe'
# For every account: the Run key 32-bit programs get, and the Startup folder all users share.
$every = "$env:PUBLIC\Every\tray.exe"; $every2 = "$env:PUBLIC\Every\tray2.exe"
New-Item -ItemType Directory -Force (Split-Path $every) | Out-Null
Copy-Item $signed $every -Force; Copy-Item $signed $every2 -Force
$run32 = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'
if (-not (Test-Path $run32)) { New-Item -Path $run32 | Out-Null }
Set-ItemProperty -Path $run32 -Name 'Every tray' -Value "`"$every`" -silent"
Shortcut "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp\Every tray 2.lnk" $every2 '-silent'
Shortcut "$startup\Notes.lnk" "$env:SystemRoot\System32\wscript.exe" "`"$notes2`" //B"
Register-ScheduledTask -TaskName 'Discord Update Check' -Action (New-ScheduledTaskAction -Execute "$env:LOCALAPPDATA\Discord\Update.exe" -Argument '--checkForUpdate') -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Force | Out-Null

# A task of its own for a program nothing else starts: Defense reads what tasks run.
$tasked = "$env:LOCALAPPDATA\Tasked\updater.exe"
New-Item -ItemType Directory -Force (Split-Path $tasked) | Out-Null
Copy-Item $signed $tasked -Force
Register-ScheduledTask -TaskName 'Tasked Update' -Action (New-ScheduledTaskAction -Execute $tasked -Argument '--check') -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Force | Out-Null

# Ordinary tasks and commands of the kinds that look a little like something else: a quiet script of one's own, a backup,
# a command a management tool packed, one that fetches in plain sight, one that opens the company's page. All must stay
# silent. None ever runs: nobody signs in again on this machine. The words are put together here, so that no file has a
# line that looks like an attack.
$psh = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$hush = '-Window' + 'Style Hidden'
$pack = { param($code) ('-Encoded' + 'Command ') + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code)) }
$fetch = 'Invoke-' + 'WebRequest https://notes.example/list.txt'
$mount = "$env:APPDATA\My notes\mount drives.ps1"
Set-Content $mount '# Nothing to do yet.' -Encoding ascii
$commands = [ordered]@{
  'Quiet script' = "`"$psh`" $hush -ExecutionPolicy Bypass -File `"$mount`""
  'Start page' = "`"$psh`" $hush -Command `"Start-Process 'https://intranet.example/start'`""
  'Packed text' = "`"$psh`" -NoProfile $(& $pack 'Write-Output "a text with quotes in it"')"
  'My address' = 'cmd.exe /c curl -s https://ip.example/now -o "%TEMP%\ip.txt"'
}
foreach ($c in $commands.Keys) { Set-ItemProperty -Path $run -Name $c -Value $commands[$c] }
$tasks = [Collections.ArrayList]@('Discord Update Check', 'Tasked Update')
function Task($name, $program, $arguments) {
  Register-ScheduledTask -TaskName $name -Action (New-ScheduledTaskAction -Execute $program -Argument $arguments) -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Force | Out-Null
  [void]$tasks.Add($name)
}
Task 'Nightly backup' 'cmd.exe' "/c robocopy `"$env:USERPROFILE\Documents`" D:\backup /MIR /E"
Task 'Mount drives' $psh "$hush -File `"$mount`""
Task 'Package updates' $psh "$hush -Command `"winget upgrade --all --silent`""
Task 'Inventory' $psh (& $pack 'Get-CimInstance Win32_ComputerSystem | Out-Null')
Task 'Printer toolbox' 'rundll32.exe' 'printui.dll,PrintUIEntry /ge'
Task 'Weekly report' 'wscript.exe' "`"$notes`" //B"
# The two that are told about: a startup command and a task that fetch out of sight.
Set-ItemProperty -Path $run -Name 'Notes sync' -Value "`"$psh`" $(& $pack $fetch)"
Task 'Notes task' $psh "$hush -Command `"$fetch`""
# An unsigned hardware tool with warning signs and no proof (the unit tests' inert sample), and a harmless program that
# is called known bad below, once Sentinel has its list: only tasks run them.
$tool = "$env:LOCALAPPDATA\Fan control\fantool.exe"; $listed = "$env:LOCALAPPDATA\Listed\listed.exe"
New-Item -ItemType Directory -Force (Split-Path $tool), (Split-Path $listed) | Out-Null
node -e "require('fs').writeFileSync(process.argv[1], Buffer.concat([require(process.argv[2]).fakeStealerExe(), Buffer.from('fan')]))" $tool (Join-Path $PSScriptRoot '..\tests\fixtures.js')
[IO.File]::WriteAllBytes($listed, [Text.Encoding]::ASCII.GetBytes('MZ a harmless stand-in for a listed program'))
Task 'Fan control' $tool '/quiet'
Task 'Listed update' $listed '/check'

# What asking Windows for all its tasks costs: Defense does it once in half an hour.
$ask = Start-Process schtasks -ArgumentList '/query', '/xml', 'ONE' -RedirectStandardOutput "$Out\tasks.xml" -PassThru -Wait -WindowStyle Hidden
$xml = Get-Content "$Out\tasks.xml" -Raw
Say "cost: schtasks $([int]$ask.TotalProcessorTime.TotalMilliseconds) ms of processor time, $([int]($ask.ExitTime - $ask.StartTime).TotalMilliseconds) ms in all, exit $($ask.ExitCode), $([regex]::Matches($xml, '<Task ').Count) tasks, $([int]($xml.Length / 1KB)) KB"

# What everything is before Sentinel: compared at the end.
function Snapshot {
  $s = [ordered]@{}
  $values = @((Get-ItemProperty $run).PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' -and $_.Name -notmatch 'Sentinel' })
  foreach ($p in $values) { $s["run:$($p.Name)"] = [string]$p.Value }
  foreach ($f in Get-ChildItem $startup -File) { $s["startup:$($f.Name)"] = (Get-FileHash $f.FullName).Hash }
  foreach ($e in @($apps + $late) | ForEach-Object { $_.Exe }) { if (Test-Path $e) { $s["file:$e"] = (Get-FileHash $e).Hash } }
  $s["file:$lnkExe"] = (Get-FileHash $lnkExe).Hash
  foreach ($e in $tool, $listed, $mount) { $s["file:$e"] = if (Test-Path $e) { (Get-FileHash $e).Hash } else { 'gone' } }
  foreach ($n in $tasks) {
    $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
    $s["task:$n"] = if ($t) { "$($t.State) $($t.Actions[0].Execute) $($t.Actions[0].Arguments)" } else { 'gone' }
  }
  return $s
}

Start-Process $Installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
Say "installed -> $((Get-Item $exe).VersionInfo.ProductVersion)"
$data = "$env:APPDATA\Sentinel"
New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":false,"openAtLogin":false}')
Start-Process $exe -ArgumentList '--hidden'
$up = Until 180 { try { (Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false } }
Check 'start' $up 'the installed app started and its scanner answers'
Say "known bad: $(node (Join-Path $PSScriptRoot 'e2e-fingerprint.js') "$data\sentinel.db" $listed)"
# Sentinel's own login entry is its own; everything else is snapshotted now, with Sentinel running.
$before = Snapshot
Say "before: $($before | ConvertTo-Json -Compress)"

# Defense's first look at startup entries waits 75 s after it starts (not while the computer is still starting up).
$log = "$data\logs\app.log"
$first = Until 150 { Test-Path "$data\defense-vetted.json" }
Say "first look written: $first"
# Then a new entry and a new shortcut while it watches: Slack added to the Run key, a Teams shortcut in the Startup folder.
Place $late
Shortcut "$startup\Microsoft Teams.lnk" "$env:LOCALAPPDATA\Microsoft\Teams\Update.exe" '--processStart "Teams.exe"'
# And an unsigned helper some program puts in the Startup folder, whose contents look bad to the on-device scan (the
# inert sample the unit tests use): warning signs, no proof. Sentinel may tell the person; it must not move it.
$helper = "$startup\MacroHelper.exe"
node -e "require('fs').writeFileSync(process.argv[1], require(process.argv[2]).fakeStealerExe())" $helper (Join-Path $PSScriptRoot '..\tests\fixtures.js')
$before["run:$($late.Name)"] = [string](Get-ItemProperty $run).($late.Name)
$before["file:$($late.Exe)"] = (Get-FileHash $late.Exe).Hash
$before['startup:Microsoft Teams.lnk'] = (Get-FileHash "$startup\Microsoft Teams.lnk").Hash
$heard = Until 120 { (Get-Content $log -Raw -ErrorAction SilentlyContinue) -match 'startup entry HKCU Run\\com\.squirrel\.slack\.slack, looked at' }
$read = Until 120 { (Get-Content "$data\defense.json" -Raw -ErrorAction SilentlyContinue) -match 'Notes task' }
Say "tasks read: $read"
Start-Sleep 20

$vetted = Get-Content "$data\defense-vetted.json" -Raw -ErrorAction SilentlyContinue
$all = @(@($apps + $late) | ForEach-Object { $_.Exe }) + $lnkExe + $notes + $notes2 + $every + $every2 + $tasked + $mount
$looked = @($all | Where-Object { $vetted -and $vetted.ToLower().Contains($_.ToLower().Replace('\', '\\')) })
Check 'looked-at' ($looked.Count -eq $all.Count) "files Defense read and found clean, two scripts and a shortcut's target among them: $($looked.Count) of $($all.Count) ($($looked -join ', '))"
Check 'heard-new-entry' $heard 'the Slack entry added while Sentinel ran was noticed'

$after = Snapshot
$changed = @($before.Keys | Where-Object { $before[$_] -ne $after[$_] } | ForEach-Object { "$_ was '$($before[$_])' now '$($after[$_])'" })
Check 'untouched' ($changed.Count -eq 0) "every Run value, Startup shortcut, program and scheduled task as they were: $(if ($changed.Count) { $changed -join '; ' } else { "$($before.Count) compared" })"

# What was told, in Windows' own list of the notifications it was given, and what was only written down.
function NoteStore {
  $t = ''
  foreach ($f in Get-ChildItem "$env:LOCALAPPDATA\Microsoft\Windows\Notifications" -Filter 'wpndatabase.db*' -ErrorAction SilentlyContinue) {
    try { $h = [IO.File]::Open($f.FullName, 'Open', 'Read', 'ReadWrite'); $b = New-Object byte[] $h.Length; [void]$h.Read($b, 0, $b.Length); $h.Dispose(); $t += [Text.Encoding]::UTF8.GetString($b) + [Text.Encoding]::Unicode.GetString($b) } catch { }
  }
  return $t
}
$ledger = @()
# Taken out of its variable, or Windows PowerShell gives the whole list as one thing and no check below sees a line of it.
try { $read = Get-Content "$data\defense.json" -Raw | ConvertFrom-Json; $ledger = @($read | ForEach-Object { $_ }) } catch { }
# Known, and only a line in the log: a shortcut that hands a script to Windows' script host has "a few warning signs".
$known = @($ledger | Where-Object { $_.name -eq 'Notes.lnk' -and $_.kind -eq 'noted' -and $_.badge -eq 'yellow' })
Say "log lines about the script shortcut: $($known.Count)"
$alarms = @($ledger | Where-Object { $_.kind -in 'threat', 'suspect', 'noted' -and $_.name -notin 'Notes.lnk', 'MacroHelper.exe', 'fantool.exe', 'listed.exe', 'Notes sync', 'Notes task' })
Check 'nothing-alarming' ($ledger.Count -gt 3 -and $alarms.Count -eq 0 -and -not (NoteStore).Contains('Notes.lnk')) "Defense entries about the apps, the scripts, the ordinary commands and tasks, and every task Windows came with: $($alarms.Count) $(($alarms | ForEach-Object { "$($_.kind) $($_.name): $($_.label)" }) -join '; ')"
$notes3 = NoteStore
function Lines($name) { return @($ledger | Where-Object { $_.name -eq $name }) }
function Told($name) { return $notes3.Contains($name) }
$l = @(Lines 'listed.exe')
Check 'task-proof-told' ($l.Count -eq 1 -and $l[0].kind -eq 'suspect' -and $l[0].badge -eq 'red' -and (Told 'program in a scheduled task is dangerous') -and (Test-Path $listed)) "a known bad program only a task runs: $(($l | ForEach-Object { "$($_.kind) $($_.badge), $($_.how), $(($_.actions | ForEach-Object { $_.did }) -join ', ')" }) -join '; '); told $(Told 'program in a scheduled task is dangerous'); still there $(Test-Path $listed)"
$l = @(Lines 'fantool.exe')
Check 'task-doubt-quiet' ($l.Count -eq 1 -and $l[0].kind -eq 'suspect' -and -not (Told 'fantool.exe')) "an unsigned tool with warning signs only a task runs: $(($l | ForEach-Object { "$($_.kind) $($_.badge) $($_.label)" }) -join '; '); told $(Told 'fantool.exe')"
$a = @(Lines 'Notes sync'); $b = @(Lines 'Notes task')
Check 'hidden-command' ($a.Count -eq 1 -and $a[0].kind -eq 'noted' -and (Told 'Notes sync') -and $b.Count -eq 1 -and $b[0].kind -eq 'noted' -and -not (Told 'Notes task')) "a startup command that fetches out of sight: $(($a | ForEach-Object { "$($_.kind), $($_.reason)" }) -join '; '), told $(Told 'Notes sync'); a task's: $(($b | ForEach-Object { "$($_.kind), $($_.reason)" }) -join '; '), told $(Told 'Notes task')"
$h = @($ledger | Where-Object { $_.name -eq 'MacroHelper.exe' })
Check 'startup-arrival-left' ((Test-Path $helper) -and -not ($h | Where-Object { $_.quarantined -or $_.kind -eq 'threat' })) "the helper that appeared in the Startup folder is still there: $(Test-Path $helper); Defense said: $(($h | ForEach-Object { "$($_.kind) $($_.label): $(($_.actions | ForEach-Object { $_.did }) -join ', ')" }) -join '; ')"
$text = Get-Content $log -Raw -ErrorAction SilentlyContinue
$bad = @(($text -split "`n") | Where-Object { $_ -match 'Discord|Teams|slack|Spotify|Code\.exe|GitHub ?Desktop|Update\.exe' -and $_ -match 'threat|suspect|quarantin|removed|ended|flagged' })
Check 'log-calm' ($bad.Count -eq 0) "app.log lines about a Defense response: $($bad.Count) $($bad -join ' | ')"

# The start with the settings held by another program (desktop/src/store.js): a PIN and two switches turned off, in a
# file nobody else can open until this lets go. Started once without the hold first, in the tray: before 1.25.3 that took
# 15 to 26 ms to the scanner being started, and waiting for the file even once would take half a second.
function Cdp($part, $expr) { $j = "$(node (Join-Path $PSScriptRoot 'e2e-cdp.js') $(if ($part -eq 'main') { 9334 } else { 9333 }) $part $expr)"; if (-not $j) { return [pscustomobject]@{ error = 'no answer' } }; return ($j | ConvertFrom-Json) }
function Ask($call) { $r = Cdp '127.0.0.1:4782' "(async () => { try { await window.sentinelDesktop.$call; return 'done'; } catch (e) { return String(e.message); } })()"; return "$($r.value)$($r.error)" }
function Answers { try { return (Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { return $false } }
function NewLines($from) { return @(Get-Content $log | Select-Object -Skip $from) }
# Milliseconds from the first line of a start to the scanner being started, and to its answer.
function StartTimes($lines) {
  $at = @{}
  foreach ($l in $lines) { foreach ($k in 'starting Sentinel', 'boot: starting', 'boot: scanner ready') { if (-not $at[$k] -and $l.Contains($k) -and $l -match '^\[([^\]]+)\]') { $at[$k] = [DateTimeOffset]::Parse($Matches[1]) } } }
  if ($at.Count -lt 3) { return @(-1, -1) }
  return @([int]($at['boot: starting'] - $at['starting Sentinel']).TotalMilliseconds, [int]($at['boot: scanner ready'] - $at['starting Sentinel']).TotalMilliseconds)
}
function EndApp { Get-Process Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; [void](Until 20 { -not (Get-Process Sentinel -ErrorAction SilentlyContinue) }); Start-Sleep 2 }
$file = "$data\settings.json"
$menuKey = 'HKCU:\Software\Classes\*\shell\SentinelScan'
function Kept { $s = Get-Content $file -Raw | ConvertFrom-Json; return "PIN $($s.parentLock.hash.Length):$($s.parentLock.hash), start with the computer $($s.openAtLogin), right-click menu $($s.scanMenu), secret $(([string]$s.'secret:serverSecret').GetHashCode())" }
EndApp
node -e "const fs = require('fs'), f = process.argv[1]; const s = JSON.parse(fs.readFileSync(f, 'utf8')); require(process.argv[2]).create({ get: (k, d) => (k in s ? s[k] : d), set: (k, v) => { s[k] = v; } }).set('1357'); s.openAtLogin = false; s.scanMenu = false; fs.writeFileSync(f, JSON.stringify(s));" $file (Join-Path $PSScriptRoot '..\desktop\src\parentlock.js')
$flags = '--remote-debugging-port=9333', '--inspect=9334'
$from = @(Get-Content $log).Count
Start-Process $exe -ArgumentList '--hidden'
[void](Until 120 { Answers }); Start-Sleep 8
$free = StartTimes (NewLines $from)
$was = Kept
Say "before the hold: $($was -replace 'PIN (\d+):\w+', 'PIN set ($1)'); menu there: $(Test-Path -LiteralPath $menuKey)"
Check 'held-none' ($free[0] -ge 0 -and $free[0] -lt 400) "started without a hold: the scanner was started after $($free[0]) ms and ready after $($free[1]) ms"
EndApp

$holder = Join-Path $env:RUNNER_TEMP 'holder.ps1'; $held = Join-Path $env:RUNNER_TEMP 'held'; $letGo = Join-Path $env:RUNNER_TEMP 'let-go'
Remove-Item $held, $letGo -ErrorAction SilentlyContinue
@'
param($file, $held, $letGo)
$h = [IO.File]::Open($file, 'Open', 'ReadWrite', 'None')
Set-Content $held 1
$end = (Get-Date).AddSeconds(150)
while (-not (Test-Path $letGo) -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 200 }
$h.Dispose()
'@ | Set-Content $holder -Encoding ascii
$h = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $holder, $file, $held, $letGo -WindowStyle Hidden -PassThru
$isHeld = Until 20 { Test-Path $held }
$from = @(Get-Content $log).Count
$t0 = Get-Date
Start-Process $exe -ArgumentList $flags
# What the person is told, counted from the first seconds on.
$hook = "(() => { const N = process.mainModule.require('electron').Notification; if (!global.qaNotes) { global.qaNotes = []; const s = N.prototype.show; N.prototype.show = function () { global.qaNotes.push(this.title); global.qaNote = this.title === 'Please restart Sentinel' ? this : global.qaNote; return s.apply(this, arguments); }; } return 1; })()"
$hooked = Until 9 { (Cdp 'main' $hook).value -eq 1 }
# Opened again while it waits.
Start-Process $exe
$early = @(NewLines $from | Where-Object { $_ -match 'boot: starting' }).Count
Say "held: $isHeld; counting messages: $hooked; $([int]((Get-Date) - $t0).TotalSeconds) s after the start the scanner had been started $early time(s)"
$page = Until 90 { (Cdp '127.0.0.1:4782' "location.pathname && document.readyState === 'complete' && Boolean(window.sentinelDesktop) ? 1 : 0").value -eq 1 }
$no = Ask 'setWalletGuard(false)'; $noPin = Ask "lockSet('2468')"
Check 'held-refused' ($page -and $no -match 'keeping your settings busy' -and $noPin -match 'keeping your settings busy') "a switch: '$no'; a new PIN: '$noPin'"
[void](Until 60 { ((Get-Date) - $t0).TotalSeconds -ge 15 })
$heldFor = [int]((Get-Date) - $t0).TotalSeconds
Set-Content $letGo 1; [void]$h.WaitForExit(10000)
$read = Until 40 { @(NewLines $from | Where-Object { $_ -match 'settings\.json could be read now' }).Count -eq 1 }
Start-Sleep 8
$now = Kept
Check 'held-unchanged' ($isHeld -and $read -and $now -eq $was -and -not (Test-Path -LiteralPath $menuKey)) "held for $heldFor s, read afterwards: $read; the PIN, both switches and the secret as before: $($now -eq $was); right-click menu added: $(Test-Path -LiteralPath $menuKey); beside it: $((Get-ChildItem $data -Filter 'settings.json.*' | ForEach-Object { $_.Name }) -join ', ')"
$locked = Ask 'setWalletGuard(false)'; $open = Ask "lockUnlock('1357')"; $yes = Ask 'setWalletGuard(false)'
$saved = (Get-Content $file -Raw | ConvertFrom-Json).walletGuard
Check 'held-works-after' ($locked -match 'Locked by a parent' -and $open -eq 'done' -and $yes -eq 'done' -and $saved -eq $false) "a switch without the PIN: '$locked'; the PIN: '$open'; the switch then: '$yes', saved as $saved"
$notes = @(([string](Cdp 'main' "(global.qaNotes || []).join('|')").value) -split '\|')
$busy = @($notes | Where-Object { $_ -eq 'Your settings are busy' }).Count; $again = @($notes | Where-Object { $_ -eq 'Please restart Sentinel' }).Count
Check 'held-told-once' ($hooked -and $busy -eq 1 -and $again -eq 1) "messages: $($notes -join ' / ')"
$lines = NewLines $from
$boots = @($lines | Where-Object { $_ -match 'boot: starting' }).Count; $ready = @($lines | Where-Object { $_ -match 'boot: scanner ready' }).Count
$wins = (Cdp 'main' "process.mainModule.require('electron').BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('127.0.0.1:4782')).length").value
$times = StartTimes $lines
Check 'held-started-once' ($early -eq 0 -and $boots -eq 1 -and $ready -eq 1 -and $wins -eq 1) "opened twice while it waited: the scanner was started $boots time(s), ready $ready time(s), $wins window(s); started after $($times[0]) ms"
# The notice is clicked: Sentinel restarts by itself, with everything in the file, the PIN locked again and nothing held.
$from = @(Get-Content $log).Count
[void](Cdp 'main' "(setTimeout(() => global.qaNote.emit('click'), 200), 1)")
$again = Until 90 { @(NewLines $from | Where-Object { $_ -match 'boot: scanner ready' }).Count -eq 1 -and (Cdp '127.0.0.1:4782' "Boolean(window.sentinelDesktop) && document.readyState === 'complete' ? 1 : 0").value -eq 1 }
$locked = Ask 'setChatSafety(false)'
Check 'held-restart' ($again -and $locked -match 'Locked by a parent' -and (Kept) -eq $was -and -not (Test-Path -LiteralPath $menuKey)) "restarted from the notice: $again; a switch without the PIN: '$locked'; the PIN, both switches and the secret as before: $((Kept) -eq $was)"

Say '--- app.log'; Get-Content $log -ErrorAction SilentlyContinue | Select-Object -Last 40 | ForEach-Object { Say "  $_" }
Get-Process Sentinel -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Say "checks failed: $failed"
exit [int]($failed -gt 0)
