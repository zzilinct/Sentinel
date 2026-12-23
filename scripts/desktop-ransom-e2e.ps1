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
Add-Type -Path (Join-Path $PSScriptRoot 'ransom-bench.cs') -OutputAssembly $tool -OutputType ConsoleApplication -ReferencedAssemblies System.Drawing, System.IO.Compression, System.IO.Compression.FileSystem
if (-not (Test-Path $tool)) { Say 'the test program did not build'; exit 1 }

# The source the helper compiles, compiled here first: an error in it is said in full.
try { Add-Type -Path (Join-Path $PSScriptRoot '..\desktop\src\ransomguard.cs'); Say 'ransomguard.cs compiles' } catch { Say "ransomguard.cs does not compile: $($_.Exception.Message)"; $Error | Select-Object -First 20 | ForEach-Object { Say "  $_" }; exit 1 }

if ($Part -ne 'app') {
  node (Join-Path $PSScriptRoot 'ransom-bench.js') $tool 'C:\sentinel-ransom-bench' $Out
  if ($LASTEXITCODE) { $script:failed++ }
}
if ($Part -eq 'bench') { Say "checks failed: $failed"; exit [int]($failed -gt 0) }

$docs = [Environment]::GetFolderPath('MyDocuments')
$mine = "$docs\sentinel-test-files"
& $tool seed $mine 400
$decoy = '!Sentinel decoy, safe to ignore.rtf'
$decoys = @('MyDocuments', 'MyPictures', 'DesktopDirectory') | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) $decoy }
$scrambled = { @(Get-ChildItem $mine -Recurse -Filter *.k3y9).Count }

Start-Process $Installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
Say "installed -> $((Get-Item $exe).VersionInfo.ProductVersion)"
New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":false,"openAtLogin":false}')
if (-not (StartSentinel)) { Check 'start' $false 'the installed app did not start'; Shot 'not-started'; exit 1 }
[void](Until 60 { (Info 'info()').ransomGuard.active })
$s = (Info 'info()').ransomGuard
Check 'guard-on' ($s.active -and $s.enabled) "status: $($s | ConvertTo-Json -Compress)"
$there = @($decoys | Where-Object { (Test-Path -LiteralPath $_) -and ((Get-Item -LiteralPath $_ -Force).Attributes -band [IO.FileAttributes]::Hidden) })
Check 'decoys-placed' ($there.Count -eq $s.decoys -and $there.Count -gt 0) "hidden decoys: $($there.Count), $((Get-Item -LiteralPath $there[0] -Force).Length) bytes each; the app says $($s.decoys)"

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
Say '--- app.log'; (AppLog) -split "`n" | Where-Object { $_ -match 'ransom|defense' } | Select-Object -Last 30 | ForEach-Object { Say "  $_" }
StopSentinel
Start-Process "$(Split-Path $exe)\Uninstall Sentinel.exe" -ArgumentList '/S' -Wait
Check 'uninstall' (Until 90 { -not @($decoys | Where-Object { Test-Path -LiteralPath $_ }).Count }) 'the uninstaller removes the decoys'
Say "checks failed: $failed"
exit [int]($failed -gt 0)
