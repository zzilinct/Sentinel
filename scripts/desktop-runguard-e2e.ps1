# Run guard, end to end, on a GitHub-hosted Windows desktop, never on a person's computer: programs are checked as they
# start (desktop/src/runguard.js). Everything here is harmless and built on the runner: a program that only writes the
# time to a file, called "known bad" by its fingerprint in this installation's own list (scripts/e2e-fingerprint.js).
#   1. noticing on its own: latency, cost at rest, the time limit, letting go when the helper dies (runguard-bench.js),
#      beside the other ways Windows offers, and with an ordinary person's rights
#   2. a known bad program from Temp, a mounted virtual drive, an unpacked archive, a folder nobody watches, started by
#      another program, with programs of its own, as a script, and before its download scan is done
#   3. a suspicious one: the question, both answers
#   4. at least twenty ordinary programs and an installer: the same output, nothing moved, nothing said, and how much
#      later each one's first start ends than the first start of another fresh copy with the guard switched off
#   5. known bad programs that are over at once: how many were caught, and what the person is told
param([string]$Installer = '', [string]$Out = 'e2e-runguard')
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
. (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')
$work = Join-Path $env:LOCALAPPDATA 'Temp\rg'; New-Item -ItemType Directory -Force $work | Out-Null
$downloads = Join-Path $env:USERPROFILE 'Downloads'; New-Item -ItemType Directory -Force $downloads | Out-Null
$logs = 'C:\rg-logs'; New-Item -ItemType Directory -Force $logs | Out-Null

# The stand-in: writes when it was started and then the time every 20 ms, in ms; starts what it is told to.
$src = Join-Path $logs 'beat.cs'
@'
using System; using System.Diagnostics; using System.IO; using System.Threading;
static class Beat {
  static double Ms(DateTime t) { return (t.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
  static void Main(string[] a) {
    using (StreamWriter w = new StreamWriter(new FileStream(a[0], FileMode.Create, FileAccess.Write, FileShare.ReadWrite))) {
      w.AutoFlush = true; w.Write(Ms(Process.GetCurrentProcess().StartTime).ToString("F0") + "\n");
      for (int i = 2; i < a.Length; i++) { int at = a[i].IndexOf('|'); ProcessStartInfo s = new ProcessStartInfo(a[i].Substring(0, at), a[i].Substring(at + 1)); s.UseShellExecute = false; s.CreateNoWindow = true; Process.Start(s); }
      DateTime end = DateTime.UtcNow.AddSeconds(int.Parse(a[1]));
      while (DateTime.UtcNow < end) { w.Write(Ms(DateTime.UtcNow).ToString("F0") + "\n"); Thread.Sleep(20); }
    }
  }
}
'@ | Set-Content $src -Encoding ascii
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$beat = Join-Path $logs 'beat.exe'
Say "build: $(& $csc -nologo -target:winexe "-out:$beat" $src)"
function Variant($path, [string]$tag) { New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null; [IO.File]::WriteAllBytes($path, [IO.File]::ReadAllBytes($beat) + [Text.Encoding]::ASCII.GetBytes("#$tag-$(Get-Random)")) }
function Beats($log) { return @(Get-Content $log -ErrorAction SilentlyContinue | Where-Object { $_ } | ForEach-Object { [double]$_ }) }

# 1. The guard on its own.
Set-MpPreference -DisableRealtimeMonitoring $true -ErrorAction SilentlyContinue; Start-Sleep 5
$node = (Get-Command node).Source
& $node (Join-Path $PSScriptRoot 'runguard-bench.js') $beat (Join-Path $work 'bench') "$Out\bench.txt" 2>&1 | ForEach-Object { Say "  bench: $_" }
Get-Content "$Out\bench.txt" -ErrorAction SilentlyContinue | ForEach-Object { if ($_ -match '^(PASS|FAIL) ([\w-]+): (.*)$') { Check "bench-$($Matches[2])" ($Matches[1] -eq 'PASS') $Matches[3] } else { Say "bench: $_" } }
if (-not (Test-Path "$Out\bench.txt")) { Check 'bench' $false 'nothing was measured' }

# With an ordinary person's rights (Windows' "basic user" token), beside the ways that need more.
$asUser = Join-Path $logs 'as-user.ps1'
$refuses = Join-Path $work 'as-admin.exe'; Variant $refuses 'admin'
$admin = Start-Process $refuses -ArgumentList "$refuses.log", 400 -PassThru
# On this machine a program with ordinary rights may end an administrator's all the same, so this one is made to refuse:
# nobody may end it, everything else stays allowed.
Add-Type -Namespace RG -Name Deny -MemberDefinition @'
[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string s, int revision, out IntPtr sd, IntPtr size);
[DllImport("advapi32.dll", SetLastError = true)] public static extern bool SetKernelObjectSecurity(IntPtr h, int what, IntPtr sd);
'@
$sd = [IntPtr]::Zero
$made = [RG.Deny]::ConvertStringSecurityDescriptorToSecurityDescriptorW('D:(D;;0x1;;;WD)(A;;0x1fffff;;;WD)', 1, [ref]$sd, [IntPtr]::Zero) -and [RG.Deny]::SetKernelObjectSecurity($admin.Handle, 4, $sd)
Say "a program nobody may end: $made"
@"
`$id = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
"administrator: `$(`$id.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
try { Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier t -ErrorAction Stop; 'Win32_ProcessStartTrace: allowed' } catch { "Win32_ProcessStartTrace: `$(`$_.Exception.Message)" }
"event tracing: `$((logman start rgtest -p Microsoft-Windows-Kernel-Process -ets -o $logs\t.etl 2>&1) -join ' ')"
& '$node' '$(Join-Path $PSScriptRoot 'runguard-bench.js')' '$beat' '$work\bench-user' '$logs\bench-user.txt' --on-ci '--refuses=$refuses'
'finished'
"@ | Set-Content $asUser -Encoding utf8
$wrap = Join-Path $logs 'as-user.cmd'
"@powershell -NoProfile -ExecutionPolicy Bypass -File $asUser > $logs\as-user.txt 2>&1" | Set-Content $wrap -Encoding ascii
Say "runas: $((runas /trustlevel:0x20000 $wrap 2>&1) -join ' ')"
$u = Until 330 { (Get-Content "$logs\as-user.txt" -Raw -ErrorAction SilentlyContinue) -match 'finished' }
Get-Content "$logs\as-user.txt" -ErrorAction SilentlyContinue | ForEach-Object { Say "  ordinary rights: $_" }
Get-Content "$logs\bench-user.txt" -ErrorAction SilentlyContinue | ForEach-Object { Say "  ordinary rights: $_" }
Stop-Process -Id $admin.Id -Force -ErrorAction SilentlyContinue
$userBench = [string](Get-Content "$logs\bench-user.txt" -Raw -ErrorAction SilentlyContinue)
$userSaid = [string](Get-Content "$logs\as-user.txt" -Raw -ErrorAction SilentlyContinue)
Check 'ordinary-rights' ($u -and $userSaid -match 'administrator: False' -and $userBench -match 'PASS noticed-all' -and $userBench -match 'PASS refusal-said' -and $userBench -notmatch 'FAIL') "the same measurements without administrator rights: $(([regex]::Matches($userBench, '(PASS|FAIL) [\w-]+') | ForEach-Object { $_.Value }) -join ', ')"

# What a WMI query for new processes costs and how late it is, for the record.
function WmiCpu { $t = 0.0; Get-Process WmiPrvSE -ErrorAction SilentlyContinue | ForEach-Object { $t += $_.CPU }; return $t }
Register-CimIndicationEvent -Query "SELECT * FROM __InstanceCreationEvent WITHIN 1 WHERE TargetInstance ISA 'Win32_Process'" -SourceIdentifier rgwmi
Start-Sleep 5; $a = WmiCpu; Start-Sleep 60; $b = WmiCpu
Get-Event -SourceIdentifier rgwmi -ErrorAction SilentlyContinue | Remove-Event
$late = @()
for ($i = 0; $i -lt 8; $i++) {
  $p = Start-Process $beat -ArgumentList "$logs\w.log", '3' -PassThru; $t0 = $p.StartTime
  for ($k = 0; $k -lt 60; $k++) { $e = Wait-Event -SourceIdentifier rgwmi -Timeout 1; if ($e) { $hit = $e.SourceEventArgs.NewEvent.TargetInstance.ProcessId -eq $p.Id; $when = $e.TimeGenerated; Remove-Event -EventIdentifier $e.EventIdentifier; if ($hit) { $late += ($when - $t0).TotalMilliseconds; break } } }
  Start-Sleep -Milliseconds 730
}
Unregister-Event rgwmi
Say "WMI, asked every second: $([math]::Round(($b - $a) / 60 * 100, 2))% of one core at rest in WmiPrvSE; new programs heard after $(($late | ForEach-Object { [int]$_ }) -join ', ') ms"

# 2. The installed app.
# A virtual drive mounted before a person opens it, as a downloaded disk image is.
$vhd = 'C:\rg-logs\stick.vhd'
"create vdisk file=$vhd maximum=64 type=expandable`nselect vdisk file=$vhd`nattach vdisk`ncreate partition primary`nformat fs=ntfs quick label=STICK`nassign letter=V`ndetach vdisk" | Set-Content "$logs\vd1.txt" -Encoding ascii
"select vdisk file=$vhd`nattach vdisk" | Set-Content "$logs\vd2.txt" -Encoding ascii
"select vdisk file=$vhd`ndetach vdisk" | Set-Content "$logs\vd3.txt" -Encoding ascii
diskpart /s "$logs\vd1.txt" | Select-Object -Last 4 | ForEach-Object { Say "  diskpart: $_" }

Start-Process $Installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
Say "installed -> $((Get-Item $exe).VersionInfo.ProductVersion)"
New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":false,"openAtLogin":false}')
if (-not (StartSentinel)) { Check 'start' $false 'the installed app did not start'; Shot 'not-started'; exit 1 }
$on = Until 60 { (Info 'info()').runGuard.active }
Check 'on-by-default' $on "run guard: $((Info 'info()').runGuard | ConvertTo-Json -Compress)"
Start-Sleep 15
function Bad($path) { $said = [string](& $node (Join-Path $PSScriptRoot 'e2e-fingerprint.js') "$data\sentinel.db" $path); if ($said -notmatch 'written: 1') { Check 'fingerprint' $false "not written for $path" } }
# Windows PowerShell hands a JSON list over as one object: it is taken apart here, or every filter would match all of it.
function Ledger { try { $list = Get-Content "$data\defense.json" -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json; $list | ForEach-Object { $_ } } catch { } }
function Alive($path) { return @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $path }).Count }
function CloseCard { [void](Cdp 'guard.html' "window.sentinelDesktop.guardAction('dismiss'), 1"); Start-Sleep 1 }
$times = @()
# Judged after the program was started: stopped, its file in quarantine, and how long it really ran by its own beats.
function Stopped($name, $path, $log, $limit) {
  $gone = Until 20 { -not (Test-Path $path) -and (Alive $path) -eq 0 }
  [void](Until 15 { $script:e = Ledger | Where-Object { $_.path -eq $path -and $_.kind -eq 'threat' } | Select-Object -First 1; $script:e -and $script:e.quarantined })
  $e = $script:e; $b = Beats $log
  $ran = $(if ($b.Count) { $b[-1] - $b[0] } else { 0 })
  $did = ($e.actions | ForEach-Object { $_.did }) -join ', '
  $script:times += [pscustomobject]@{ Case = $name; EndedAfterMs = $e.stopped.ageMs; RanMs = $e.stopped.ranMs; LastBeatMs = [int]$ran; Beats = [math]::Max(0, $b.Count - 1) }
  Check $name ($gone -and $e.quarantined -and (Test-Path -LiteralPath $e.quarantined) -and $e.stopped.ageMs -lt $limit) "ended $($e.stopped.ageMs) ms after it started, of which it ran $($e.stopped.ranMs) ms (its own beats: $($b.Count - 1), the last at $([int]$ran) ms); $did"
  return $e
}

$p = Join-Path $work 'fromtemp\setup-helper.exe'; Variant $p 'temp'; Bad $p
Start-Process $p -ArgumentList "$logs\temp.log", '60'
[void](Stopped 'from-temp' $p "$logs\temp.log" 3000)
[void](Until 20 { [string](Cdp 'guard.html' 'location.search').value -match 'mode=ran' }); Start-Sleep 2
$f = Fit 'guard.html' 'stopped'
$words = [string](Cdp 'guard.html' "document.body.innerText.replace(/\s+/g, ' ')").value
Shot 'stopped-window'
Check 'told-once' ($f.ok -and $words -match 'Sentinel stopped a dangerous program' -and $words -match 'setup-helper') "the window: $words"
CloseCard

diskpart /s "$logs\vd2.txt" | Out-Null
[void](Until 20 { Test-Path 'V:\' })
$p = 'V:\Photos\View photos.exe'; Variant $p 'drive'; Bad $p
Start-Process $p -ArgumentList "$logs\drive.log", '60'
[void](Stopped 'from-mounted-drive' $p "$logs\drive.log" 3000); CloseCard

$z = Join-Path $logs 'z\Invoice viewer.exe'; Variant $z 'zip'; Bad $z
Compress-Archive -Path $z -DestinationPath "$logs\Invoice.zip" -Force
$to = Join-Path $env:USERPROFILE 'Documents\Unpacked'; Expand-Archive "$logs\Invoice.zip" $to -Force
$p = Join-Path $to 'Invoice viewer.exe'
Start-Process $p -ArgumentList "$logs\zip.log", '60'
[void](Stopped 'from-unpacked-archive' $p "$logs\zip.log" 3000); CloseCard

$p = "$env:APPDATA\ChatApp\files\cat pictures.exe"; Variant $p 'roaming'; Bad $p
Start-Process $p -ArgumentList "$logs\roaming.log", '60'
[void](Stopped 'from-chat-folder' $p "$logs\roaming.log" 3000); CloseCard

$p = Join-Path (Split-Path $exe) 'tools\helper.exe'; Variant $p 'program'; Bad $p
Start-Process $p -ArgumentList "$logs\program.log", '60'
[void](Stopped 'from-program-folder' $p "$logs\program.log" 3000); CloseCard

# Started by another program, which is fine and stays.
$ok = "$env:APPDATA\Launcher\launcher.exe"; Variant $ok 'launcher'
$p = Join-Path $work 'child\payload.exe'; Variant $p 'child'; Bad $p
Start-Process $ok -ArgumentList "$logs\launcher.log", '40', "`"$p|$logs\child.log 60`""
[void](Stopped 'started-by-another-program' $p "$logs\child.log" 3000)
Check 'the-other-program-stays' ((Alive $ok) -eq 1 -and (Test-Path $ok)) "the launcher still runs: $((Alive $ok) -eq 1)"
CloseCard

$kid = "$env:APPDATA\Kid\kid.exe"; Variant $kid 'kid'

# As a script, run by Windows' command prompt.
$p = Join-Path $downloads 'Fix my PC.bat'
"@echo off`r`n:a`r`necho %time%>>`"$logs\bat.log`"`r`nping -n 2 127.0.0.1 >nul`r`ngoto a`r`nrem $(Get-Random)" | Set-Content $p -Encoding ascii; Bad $p
Start-Process $p
$gone = Until 20 { -not (Test-Path $p) -and -not (Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -match 'Fix my PC' }) }
$e = Ledger | Where-Object { $_.path -eq $p } | Select-Object -First 1
Check 'script' ($gone -and $e.quarantined) "ended $($e.stopped.ageMs) ms after it started: $(($e.actions | ForEach-Object { "$($_.did) $($_.detail)" }) -join '; ')"
$times += [pscustomobject]@{ Case = 'script'; EndedAfterMs = $e.stopped.ageMs; RanMs = $e.stopped.ranMs; LastBeatMs = 0; Beats = 0 }
CloseCard

# Opened the moment it is saved, before the download scan has begun (that waits until a file stops growing).
$src2 = Join-Path $logs 'early.exe'; Variant $src2 'early'; Bad $src2
$p = Join-Path $downloads 'Free game.exe'
Copy-Item $src2 $p; Start-Process $p -ArgumentList "$logs\early.log", '60'
[void](Stopped 'before-its-download-scan' $p "$logs\early.log" 3000)
Start-Sleep 6
$n = @(Ledger | Where-Object { $_.path -eq $p }).Count
Check 'one-response' ($n -eq 1) "lines in the Defense log for it, with the download scan running too: $n"
CloseCard

# 3. Warning signs without proof: the same harmless program carrying the unit tests' inert words.
function Suspicious($path) { Variant $path 'sus'; & $node -e "const fs=require('fs');fs.appendFileSync(process.argv[1], require(process.argv[2]).fakeStealerExe())" $path (Join-Path $PSScriptRoot '..\tests\fixtures.js') }
$p = Join-Path $work 'ask\Macro tool.exe'; Suspicious $p
Start-Process $p -ArgumentList "$logs\ask.log", '90'
$asked = Until 30 { [string](Cdp 'guard.html' 'location.search').value -match 'mode=ran-ask' }
Start-Sleep 2; $f = Fit 'guard.html' 'ask'; Shot 'question-window'
$b1 = (Beats "$logs\ask.log").Count
Start-Sleep 2; $b2 = (Beats "$logs\ask.log").Count
Check 'asked' ($asked -and $f.ok -and $b2 -eq $b1) "asked: $asked; it stands still meanwhile: beats $b1 then $b2; $(([string](Cdp 'guard.html' "document.body.innerText.replace(/\s+/g, ' ')").value))"
[void](Press 'Let it run'); Start-Sleep 3
$b3 = (Beats "$logs\ask.log").Count
Check 'let-it-run' ($b3 -gt $b2 + 50 -and (Test-Path $p) -and (Alive $p) -eq 1) "after 'Let it run' it goes on: beats $b3, its file untouched"
Get-Process 'Macro tool' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1
Start-Process $p -ArgumentList "$logs\ask2.log", '30'; Start-Sleep 6
Check 'not-asked-again' ((Beats "$logs\ask2.log").Count -gt 100 -and [string](Cdp 'guard.html' 'location.search').value -notmatch 'ran-ask') "started again: beats $((Beats "$logs\ask2.log").Count), no question"
Get-Process 'Macro tool' -ErrorAction SilentlyContinue | Stop-Process -Force

# With programs of its own: an unsigned one and a command prompt end with it, the Windows program it opened stays.
$p = Join-Path $work 'tree\Trainer.exe'; Suspicious $p
$t = Start-Process $p -ArgumentList "$logs\tree.log", '120', "`"$kid|$logs\kid.log 120`"", "`"$env:WINDIR\System32\cmd.exe|/c ping -n 120 127.0.0.1`"", "`"$env:WINDIR\System32\notepad.exe|`"" -PassThru
[void](Until 30 { [string](Cdp 'guard.html' 'location.search').value -match 'mode=ran-ask' })
# No answer: let go after the question's time, and still nothing done to it.
$free = Until 70 { (Beats "$logs\tree.log").Count -gt 100 }
Check 'no-answer-lets-it-run' ($free -and (Alive $p) -eq 1 -and (Test-Path $p)) "with nobody answering it went on: beats $((Beats "$logs\tree.log").Count)"
Start-Sleep 2
$note = Get-CimInstance Win32_Process -Filter "Name='notepad.exe' AND ParentProcessId=$($t.Id)" | Select-Object -First 1
$cmd = Get-CimInstance Win32_Process -Filter "Name='cmd.exe' AND ParentProcessId=$($t.Id)" | Select-Object -First 1
$id = (Ledger | Where-Object { $_.path -eq $p } | Select-Object -First 1).id
Say "  its programs: kid $(Alive $kid), cmd $($cmd.ProcessId), notepad $($note.ProcessId); stopped from the Defense log ($id)"
[void](Info "quarantineSuspect('$id')")
[void](Until 30 { -not (Test-Path $p) })
$cmdGone = -not (Get-Process -Id $cmd.ProcessId -ErrorAction SilentlyContinue); $noteStays = [bool](Get-Process -Id $note.ProcessId -ErrorAction SilentlyContinue)
Check 'ends-what-it-started' ($cmd -and $note -and (Alive $p) -eq 0 -and (Alive $kid) -eq 0 -and $cmdGone -and $noteStays -and (Test-Path $kid)) "program $(Alive $p), its unsigned program $(Alive $kid) (file kept: $(Test-Path $kid)), its command prompt ended $cmdGone, the Notepad it opened left $noteStays"
if ($note) { Stop-Process -Id $note.ProcessId -Force -ErrorAction SilentlyContinue }
CloseCard

# Put back from the log and opened again: the person's word stands.
$e = Ledger | Where-Object { $_.path -match 'setup-helper' } | Select-Object -First 1
[void](Info "restoreQuarantined('$($e.id)')"); [void](Until 10 { Test-Path $e.path })
Start-Process $e.path -ArgumentList "$logs\back.log", '20'; Start-Sleep 6
Check 'put-back-runs' ((Beats "$logs\back.log").Count -gt 100 -and (Test-Path $e.path)) "a file the person put back runs: beats $((Beats "$logs\back.log").Count)"

# 4. Ordinary programs, most of them not signed, copied where downloads go and run there: the same answer as outside.
$before = @(Ledger | Where-Object { $_.kind -in 'threat', 'suspect', 'noted' }).Count
$names = 'jq', 'yq', 'ninja', 'kubectl', 'helm', 'kind', 'minikube', 'gh', 'packer', 'pulumi', 'nuget', 'bazel', 'bazelisk', 'azcopy', 'docker-compose', 'aws-sam', 'gcc', 'g++', 'mingw32-make', 'swig', 'zstd', 'cmake', 'ccache', 'go', 'gofmt', 'node', '7z', 'rg', 'fd', 'stack', 'cabal', 'ghcup', 'vcpkg', 'openssl', 'curl', 'where', 'whoami', 'tar', 'hostname', 'rustup', 'cargo-clippy', 'sqlcmd', 'psql', 'mysql', 'mongosh', 'geckodriver', 'chromedriver', 'msedgedriver', 'gradle', 'perl', 'ruby', 'php', 'deno', 'bun', 'pwsh', 'git-lfs', 'nano', 'wget', 'sed', 'gawk', 'vswhere', 'wix', 'innosetup', 'iscc', 'ImageMagick', 'magick', 'ffmpeg', 'ffprobe', 'terraform'
$apps = Join-Path $downloads 'tools'; $ran = 0; $unsigned = 0; $wrong = @(); $slow = @()
function RunIt($file, $a) {
  $o = Join-Path $logs 'o.txt'; $sw = [Diagnostics.Stopwatch]::StartNew()
  $q = Start-Process $file -ArgumentList $a -RedirectStandardOutput $o -RedirectStandardError "$o.err" -PassThru -WindowStyle Hidden; $h = $q.Handle
  if (-not $q.WaitForExit(30000)) { $q.Kill(); return @{ ok = $false } }
  return @{ ok = $true; code = $q.ExitCode; out = [string](Get-Content $o -Raw); ms = $sw.ElapsedMilliseconds }
}
$cand = @(Get-Command $names -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Source -like '*.exe' } | Group-Object { [IO.Path]::GetFileName($_.Source).ToLower() } | ForEach-Object { $_.Group[0].Source })
function CopyOf($file, $root) {
  $dir = Join-Path $root ([IO.Path]::GetFileNameWithoutExtension($file)); New-Item -ItemType Directory -Force $dir | Out-Null
  $to = Join-Path $dir (Split-Path $file -Leaf); Copy-Item $file $to
  Get-ChildItem (Split-Path $file) -Filter *.dll -ErrorAction SilentlyContinue | Select-Object -First 60 | Copy-Item -Destination $dir -ErrorAction SilentlyContinue
  return $to
}
$cand = @($cand | Where-Object { (Get-Item $_).Length -le 200MB }); $arg = '--version'
# The measure of delay: the first start of a fresh copy with the guard off. The original runs once before, so that what
# it reads from the disk is as warm for this one as for the next.
[void](Info 'setRunGuard(false)'); $plain = @{}
foreach ($file in $cand) { [void](RunIt $file $arg); $c = CopyOf $file (Join-Path $downloads 'plain'); Start-Sleep -Milliseconds 1500; $plain[$file] = (RunIt $c $arg).ms }
[void](Info 'setRunGuard(true)'); [void](Until 20 { (Info 'info()').runGuard.active }); Start-Sleep 3
foreach ($file in $cand) {
  $n = [IO.Path]::GetFileNameWithoutExtension($file); $to = CopyOf $file $apps; Start-Sleep -Milliseconds 1500
  # The first run is the new program, checked as it starts; the second is known. A program that does not work away from
  # its own folder (it fails both times the same way) proves nothing and is left out.
  $one = RunIt $to $arg; Start-Sleep -Milliseconds 1500; $two = RunIt $to $arg
  if (-not $two.ok -or $two.code -ne 0) { if ($one.ok -and $one.code -eq $two.code) { Say "  skipped $n (exit $($two.code) away from its folder)"; continue } }
  $ran++
  $sig = (Get-AuthenticodeSignature $to).Status -eq 'Valid'; if (-not $sig) { $unsigned++ }
  if (-not $one.ok -or $one.code -ne $two.code -or $one.out -ne $two.out -or -not (Test-Path $to)) { $wrong += "$n ($($one.code)/$($two.code))" }
  $slow += [pscustomobject]@{ Name = $n; Signed = $sig; FirstMs = $one.ms; NextMs = $two.ms; PlainMs = $plain[$file] }
}
$slow | Sort-Object FirstMs -Descending | ForEach-Object { Say "  $($_.Name): signed $($_.Signed), first start $($_.FirstMs) ms (guard off $($_.PlainMs) ms), next $($_.NextMs) ms" }
foreach ($g in @(@('all', $slow), @('not signed', @($slow | Where-Object { -not $_.Signed })), @('signed', @($slow | Where-Object { $_.Signed })))) {
  $extra = @($g[1] | Where-Object { $null -ne $_.PlainMs } | ForEach-Object { $_.FirstMs - $_.PlainMs } | Sort-Object)
  if ($extra.Count) { Say "delay, first start with the guard on against off ($($g[0]), $($extra.Count)): median $($extra[[int][math]::Floor($extra.Count / 2)]) ms, least $($extra[0]) ms, most $($extra[-1]) ms" }
}
Check 'ordinary-programs' ($ran -ge 20 -and $wrong.Count -eq 0) "$ran programs run from Downloads ($unsigned not signed), the same answer both times; different: $($wrong -join ', ')"

# An installer nobody signed (7-Zip's own), from Downloads.
$setup = Join-Path $downloads '7z-setup.exe'; Invoke-WebRequest 'https://www.7-zip.org/a/7z2409-x64.exe' -OutFile $setup -UseBasicParsing
$sw = [Diagnostics.Stopwatch]::StartNew(); $q = Start-Process $setup -ArgumentList '/S', '/D=C:\rg-7zip' -PassThru -Wait
Check 'installer' ($q.ExitCode -eq 0 -and (Test-Path 'C:\rg-7zip\7z.exe') -and (Test-Path $setup)) "an installer signed $((Get-AuthenticodeSignature $setup).Status): exit $($q.ExitCode) after $($sw.ElapsedMilliseconds) ms, installed $(Test-Path 'C:\rg-7zip\7z.exe')"
Start-Sleep 10
$now = @(Ledger | Where-Object { $_.kind -in 'threat', 'suspect', 'noted' })
Check 'nothing-said' ($now.Count -eq $before) "Defense entries about them: $($now.Count - $before) $(($now | Select-Object -First ([math]::Max(0, $now.Count - $before)) | ForEach-Object { "$($_.kind) $($_.name) $($_.label) $($_.reason)" }) -join '; ')"

# Off means off, and on again.
[void](Info 'setRunGuard(false)')
$p = Join-Path $work 'off\off.exe'; Variant $p 'off'; Bad $p
$q = Start-Process $p -ArgumentList "$logs\off.log", '6' -PassThru; Start-Sleep 5
Check 'switched-off' ((Test-Path $p) -and (Beats "$logs\off.log").Count -gt 100) "with the switch off it is not looked at: beats $((Beats "$logs\off.log").Count)"
[void](Info 'setRunGuard(true)'); $again = Until 20 { (Info 'info()').runGuard.active }
Start-Sleep 3
Start-Process $p -ArgumentList "$logs\on.log", '60'
[void](Stopped 'switched-on-again' $p "$logs\on.log" 3000); CloseCard

# Over at once: twenty known bad programs that write one line and end by themselves. Some end before they are noticed.
$quick = 1..20 | ForEach-Object { $q = Join-Path $work "quick\q$_.exe"; Variant $q "quick$_"; Bad $q; $q }
foreach ($q in $quick) { Start-Process $q -ArgumentList "$logs\$([IO.Path]::GetFileNameWithoutExtension($q)).log", '0'; Start-Sleep -Milliseconds 700 }
Start-Sleep 15
$l = @(Ledger); $cut = 0; $after = 0; $missed = 0; $half = @()
foreach ($q in $quick) {
  $e = $l | Where-Object { $_.path -eq $q } | Select-Object -First 1
  if (-not $e) { $missed++ } elseif (-not $e.quarantined -or (Test-Path $q)) { $half += Split-Path $q -Leaf } elseif ($e.stopped.ranMs -lt 0) { $after++ } else { $cut++ }
}
Check 'over-at-once' ($half.Count -eq 0 -and $cut + $after -gt 0) "of 20 that end by themselves at once: $cut stopped first, $after had finished and their file is in quarantine, $missed never noticed; left half done: $($half -join ', ')"
# The windows about those come one at a time: closed until no more follow.
$empty = 0; for ($i = 0; $i -lt 60 -and $empty -lt 4; $i++) { Start-Sleep 2; if ([string](Cdp 'guard.html' 'location.search').value -match 'mode=ran') { CloseCard; $empty = 0 } else { $empty++ } }
# What the person is told when it was over first: it ends during the question, and the answer is "Stop it".
$p = Join-Path $work 'over\Long gone.exe'; Suspicious $p
Start-Process $p -ArgumentList "$logs\over.log", '60'
$asked = Until 30 { [string](Cdp 'guard.html' 'location.search').value -match 'mode=ran-ask' }; Start-Sleep 2
Get-Process 'Long gone' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1
[void](Press 'Stop it')
$told = Until 30 { [string](Cdp 'guard.html' 'location.search').value -match 'finished=1' }; Start-Sleep 2
$f = Fit 'guard.html' 'finished'; Shot 'finished-window'
$words = [string](Cdp 'guard.html' "document.body.innerText.replace(/\s+/g, ' ')").value
Check 'finished-is-said' ($told -and $f.ok -and -not (Test-Path $p) -and $words -match 'Long gone.exe had already finished' -and $words -notmatch 'nothing you need to do') "asked $asked; its file moved $(-not (Test-Path $p)); the window: $words"
CloseCard

# The same for a person signed in on the Free plan (everything above ran with nobody signed in): an account made here,
# signed in and paired the way the app's own pages do it.
$who = [string](Cdp '127.0.0.1:4782' "(async () => { const post = async (p, b) => { const r = await fetch('/api/v1/auth/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return r.json(); }; const email = 'runner' + Date.now() + '@example.com', password = 'Kiln-' + crypto.randomUUID(); await post('signup', { email, password, firstName: 'Runner', ageConfirmed: true, termsAccepted: true }); await post('login', { email, password, staySignedIn: true }); const t = await post('client-token', { client: 'desktop' }); await window.sentinelDesktop.setToken(t.token, t.user.id); const i = await window.sentinelDesktop.info(); const list = await fetch('/api/v1/live/file-hash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sha256: 'a'.repeat(64) }) }); return t.user.plan + ' ' + (i.pairedUserId === t.user.id) + ' ' + list.status; })()").value
Check 'signed-in-on-free' ($who -eq 'free true 200') "plan, paired, answer of the lookup for new files: $who"
# A new file that nobody opens: Defense compares it with the list on Free too, and moves a known one to quarantine.
$made = Join-Path $work 'free\made.exe'; Variant $made 'free-file'; Bad $made
$p = Join-Path $downloads 'Free new file.exe'; Copy-Item $made $p
$moved = Until 60 { @(Ledger | Where-Object { $_.path -eq $p -and $_.quarantined }).Count -gt 0 }
$e = Ledger | Where-Object { $_.path -eq $p } | Select-Object -First 1
Check 'new-file-on-free' ($moved -and -not (Test-Path $p) -and $e.how -eq 'arrived' -and $e.badge -eq 'red') "moved to quarantine: $moved; how '$($e.how)', $($e.label), $($e.reason)"
$q = Join-Path $downloads 'Free harmless file.exe'; Variant $q 'free-harmless'; Start-Sleep 20
Check 'harmless-new-file-on-free' (Test-Path $q) "a new file that is not on the list was left where it is: $(Test-Path $q)"
# The Downloads watch on Free: a listed file of a kind Defense does not look at is told and listed; a harmless one is not.
$w = [string](Cdp 'main' "JSON.stringify(process.mainModule.require('./downloads').status())").value
Check 'free-watch-compares' ($w -match '"active":true' -and $w -match '"compareOnly":true' -and $w -match '"noList":false') "the watch on Free: $w"
$made = Join-Path $work 'free\made.bin'; Variant $made 'free-bin'; Bad $made
$b = Join-Path $downloads 'Free listed.bin'; Copy-Item $made $b
$names = "JSON.stringify(process.mainModule.require('./downloads').recent().map((d) => d.name + '|' + d.badge))"
$told = Until 60 { [string](Cdp 'main' $names).value -match 'Free listed\.bin\|red' }
$all = [string](Cdp 'main' $names).value
Check 'free-watch-match' ($told -and $all -notmatch 'Free harmless file') "in the list of recent downloads: $all"
$p = Join-Path $work 'free\free-plan.exe'; Variant $p 'free'; Bad $p
Start-Process $p -ArgumentList "$logs\free.log", '60'
[void](Stopped 'on-free-plan' $p "$logs\free.log" 3000); CloseCard
# Pro, with no restart: the next file is looked inside.
Say (node (Join-Path $PSScriptRoot 'e2e-pro.js') "$data\sentinel.db")
Set-Content (Join-Path $downloads 'Pro notes.txt') 'Milk and eggs'
Check 'plan-change-counts' (Until 60 { [string](Cdp 'main' $names).value -match 'Pro notes\.txt' }) "after the plan changed to Pro: $([string](Cdp 'main' $names).value)"

Say ('stop times: ' + (($times | ForEach-Object { "$($_.Case) $($_.EndedAfterMs) ms (ran $($_.RanMs))" }) -join '; '))
$times | Format-Table -AutoSize | Out-String | Set-Content "$Out\times.txt"
$text = AppLog
# Download protection writes the name of a scanned download in this log; the guard and Defense write none.
$ours = @(($text -split "`n") | Where-Object { $_ -match '\] (run guard|defense):' })
Check 'log-private' ($ours.Count -gt 0 -and "$ours" -notmatch 'setup-helper|Free game|Invoice viewer|cat pictures|Macro tool|Trainer') "the guard's and Defense's $($ours.Count) lines in app.log name none of the programs"
Say '--- app.log'; ($text -split "`n") | Select-Object -Last 60 | ForEach-Object { Say "  $_" }
diskpart /s "$logs\vd3.txt" | Out-Null
StopSentinel
Copy-Item "$data\defense.json" $Out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$Out\beats" | Out-Null; Copy-Item "$logs\*.log" "$Out\beats" -ErrorAction SilentlyContinue
Say "checks failed: $failed"
exit [int]($failed -gt 0)
