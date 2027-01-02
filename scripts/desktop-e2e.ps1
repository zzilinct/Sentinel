# The desktop protections, end to end, on a real Windows desktop (a GitHub-hosted runner, never a person's computer):
# install Sentinel built from this commit, then prove in the installed app that chat safety reads Discord and Roblox
# and flags messages, that "Check my texts" reads a Phone Link-shaped window and judges only received texts, that "Stop pasted commands" swaps a ClickFix-shaped command on the clipboard, that the
# tech-support scam shield notices AnyDesk (and offers a way out of a full-screen flagged page), and that the parent
# lock guards switching protection off. Everything that looks dangerous here is a harmless stand-in.
# Sentinel is started with a debugging port so this script can ask its own windows what they show (scripts/e2e-cdp.js).
# Results go to $Out\results.txt; the script exits 1 when a check failed.
param([string]$Installer = '', [string]$Out = 'e2e-desktop', [int]$Repeat = 1)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
. (Join-Path $PSScriptRoot 'desktop-e2e-lib.ps1')

Say "screen: $([System.Windows.Forms.Screen]::PrimaryScreen.Bounds)"
# 1. Install, as live-e2e.ps1 does, with chat safety on.
Start-Process $Installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
$built = (Get-Item $exe).VersionInfo.ProductVersion
Say "installed -> $built"
# 1a. A start that breaks inside a require (boot.js): a copy of the installed app whose code is this commit's, as a
# folder instead of app.asar, with one module broken on purpose and its own name, so it never touches the real app's
# data. It must log why and show a message, not vanish.
$broken = Join-Path $env:RUNNER_TEMP 'sentinel-broken'
$brokenData = "$env:APPDATA\SentinelBrokenStart"
Remove-Item -Recurse -Force $broken, $brokenData -ErrorAction SilentlyContinue
Copy-Item -Recurse (Split-Path $exe) $broken
Remove-Item -Force "$broken\resources\app.asar"
Copy-Item -Recurse (Join-Path $PSScriptRoot '..\desktop\src') "$broken\resources\app\src"
[IO.File]::WriteAllText("$broken\resources\app\src\downloads.js", "throw new Error('broken on purpose by desktop-e2e');")
[IO.File]::WriteAllText("$broken\resources\app\package.json", '{"name":"sentinel-broken-start","productName":"SentinelBrokenStart","main":"src/boot.js"}')
$bp = Start-Process "$broken\Sentinel.exe" -PassThru
$logged = Until 40 { (Get-Content "$brokenData\logs\app.log" -Raw -ErrorAction SilentlyContinue) -match 'could not start: Error: broken on purpose' }
# Windows titles the box "Error"; the words inside it are read through UI Automation.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
function WindowWords($procId) {
  $A = [Windows.Automation.AutomationElement]
  $w = $A::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.PropertyCondition($A::ProcessIdProperty, $procId)))
  if (-not $w) { return '' }
  return (@($w.Current.Name) + @($w.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name })) -join ' | '
}
$told = Until 20 { (WindowWords $bp.Id) -match 'Sentinel could not start' }
Say "  the box: $(WindowWords $bp.Id)"
Check 'broken-start-logged' $logged 'a require that throws at start is in app.log'
Check 'broken-start-told' $told "the person sees 'Sentinel could not start'"
if (-not $told) { Shot 'broken-start' }
Stop-Process -Id $bp.Id -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":true,"autoScan":true,"openAtLogin":false,"chatSafety":true,"textSafety":true}')
# Chrome's first start on a fresh runner once took minutes (no window for the Discord stand-in, a blank Roblox one),
# while every later start took a second. It is paid here, while Sentinel starts, and how long it took is written down.
$warm = Get-Date
Start-Process "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" -ArgumentList '--no-first-run', '--no-default-browser-check', "--user-data-dir=$env:RUNNER_TEMP\warm-profile", 'about:blank'
$warmed = Until 180 { [bool](Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }) }
Say "Chrome's first window: $warmed after $([int]((Get-Date) - $warm).TotalSeconds) s; Defender real-time: $(try { (Get-MpComputerStatus).RealTimeProtectionEnabled } catch { '?' })"
Get-Process chrome -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
# Its log (every request, on stderr) is kept, so a stand-in whose page never came can be told apart from a page never asked for.
$pagesLog = Join-Path $Out 'pages.log'
$pages = Start-Process python -ArgumentList '-u', '-m', 'http.server', '47910', '--directory', (Join-Path $PSScriptRoot 'e2e-chat') -PassThru -NoNewWindow -RedirectStandardError $pagesLog -RedirectStandardOutput "$pagesLog.out"
function PagesDiag($page) {
  try { Say "  diag: page answers $((Invoke-WebRequest "http://127.0.0.1:47910/$page" -UseBasicParsing -TimeoutSec 5).StatusCode)" } catch { Say "  diag: page does not answer: $($_.Exception.Message)" }
  Get-Content $pagesLog -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag pages.log: $_" }
}
Start-Process $exe -ArgumentList '--hidden'
$up = WaitUp
Check 'start' $up 'the installed app started and its scanner answers'
if (-not $up) { Shot 'not-started'; Get-Process | Where-Object { $_.ProcessName -match 'Sentinel' } | ForEach-Object { Say "  process $($_.ProcessName) $($_.Id)" }; exit 1 }
Start-Sleep 15
# Pro (download protection is a Pro feature, and the AnyDesk check starts from a download), then a fresh start with
# the debugging port.
Say (node (Join-Path $PSScriptRoot 'e2e-pro.js') "$data\sentinel.db")
Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue; Start-Sleep 3
Check 'restart' (StartSentinel) 'started again with its debugging port'
Start-Sleep 10
$i = Info 'info()'
Say "chat safety: $($i.chatSafety | ConvertTo-Json -Compress -Depth 4)"
Say "command shield: $($i.commandShield), browsers running: $($i.browsers.running -join ',')"

# 1b. Pay pause, before anything scam-shaped happened on this computer: a page that sells gift cards (a harmless local
# page behind a hosts mapping, known by its address /gift-cards/) is noticed, and nothing is shown. 5e2 comes back.
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 giftshop.test`r`n127.0.0.1 coinshop.test`r`n127.0.0.1 walletapp.test"
function PauseLines($what) { return ([regex]::Matches((AppLog), "pay pause: $what")).Count }
Say "Edge in front: $(FreshEdge 'http://giftshop.test:47910/gift-cards/')"
$ok = Until 45 { [K]::Tap(0x11); (PauseLines 'a gift card page, no recent sign; nothing shown') -gt 0 }
Check 'pay-pause-no-sign' ($ok -and [string](Cdp 'guard.html' '1').error -match 'no window') "a gift card page before any sign: noticed $ok, and no window"
if (-not $ok) { Get-Content "$data\logs\watch.log" -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag watch.log: $_" } }
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 1c. Quick Assist opened while nothing scam-shaped has happened: nothing is asked. The real one when this Windows has it,
# otherwise a harmless stand-in: a copy of ping.exe under its name. 5e3 opens the same one after a "Hang up".
$quickReal = [bool](Get-AppxPackage -AllUsers '*QuickAssist*' -ErrorAction SilentlyContinue) -or (Test-Path "$env:WINDIR\System32\quickassist.exe")
$quickDir = Join-Path $env:TEMP 'quick-standin'; New-Item -ItemType Directory -Force $quickDir | Out-Null
Copy-Item "$env:WINDIR\System32\PING.EXE" "$quickDir\quickassist.exe"
function QuickOn {
  if ($quickReal) { try { Start-Process 'ms-quick-assist:' -ErrorAction Stop } catch { Say "  Quick Assist itself did not open: $_" }; if (Until 20 { [bool](Get-Process quickassist -ErrorAction SilentlyContinue) }) { return 'Quick Assist itself' } }
  Start-Process "$quickDir\quickassist.exe" -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden
  return 'a stand-in (ping.exe under its name)'
}
# Gone, and long enough for Sentinel's helper to have looked again (every 4 s with auto scanning on).
function QuickOff { Get-Process quickassist -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 12 }
function NoGuard { return [string](Cdp 'guard.html' '1').error -match 'no window' }
function QuickLines { return ([regex]::Matches((AppLog), 'tech-support scam shield: Quick Assist started after the call check said hang up')).Count }
Say "Quick Assist is part of this Windows: $quickReal"
$what = QuickOn; Start-Sleep 25
Check 'quick-no-sign' ((Get-Process quickassist -ErrorAction SilentlyContinue) -and (AppLog) -notmatch 'Quick Assist started' -and (NoGuard)) "$what running for 25 s with no sign: no line, no window"
QuickOff

# 2. Chat safety in "Discord": Chrome under the name Discord.exe, showing a page with Discord's message list.
$chromeDir = "$env:ProgramFiles\Google\Chrome\Application"
New-Item -ItemType HardLink -Path "$chromeDir\Discord.exe" -Target "$chromeDir\chrome.exe" -Force | Out-Null
New-Item -ItemType HardLink -Path "$chromeDir\RobloxPlayerBeta.exe" -Target "$chromeDir\chrome.exe" -Force | Out-Null
New-Item -ItemType HardLink -Path "$chromeDir\PhoneExperienceHost.exe" -Target "$chromeDir\chrome.exe" -Force | Out-Null
Say "Discord in front: $(Fake 'Discord' 'discord.html')"
$seen = $null
$ok = Until 40 { $script:seen = (Info 'info()').chatSafety.seen; $script:seen.discord.flagged -ge 2 }
Shot 'discord'
Check 'chat-discord-read' ($seen.discord.checked -ge 3) "messages checked in Discord: $($seen.discord.checked) (3 on screen)"
Check 'chat-discord-flagged' $ok "messages flagged in Discord: $($seen.discord.flagged) (the phone number and the secret)"
$o = (Cdp 'chat.html' "document.querySelectorAll('#cards .card').length + '|' + getComputedStyle(document.getElementById('badge')).display + '|' + document.body.className").value
Check 'chat-discord-overlay' ($o -match '^[1-9]\d*\|(?!none)') "chat overlay over Discord (warnings|badge|app): $o"
# The island in chat: the badge springs open from its mask tile, and each card opens out of its tile beside the message.
$replay = "const b = document.getElementById('badge'); b.classList.remove('is-on'); b.getAnimations({ subtree: true }).forEach((x) => { try { x.finish(); } catch (e) {} }); b.classList.add('is-on')"
$n = @(80, 180, 700 | ForEach-Object { Frame 'chat.html' $replay $_ "motion-chat-$($_)ms" -Layer })
Check 'motion-chat' (($n | Measure-Object -Minimum).Minimum -gt 0) "animations paused mid-spring in the chat overlay, per frame: $($n -join ', ')"
Get-Process Discord -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 3

# 3. Chat safety in "Roblox": in a game (its log says so), the chat box read with the text recogniser.
$rlogs = "$env:LOCALAPPDATA\Roblox\logs"; New-Item -ItemType Directory -Force $rlogs | Out-Null
Set-Content -Path "$rlogs\0.0.1_e2e_Player_last.log" -Value "2026-10-07T12:00:00.000Z,0.0,1,6 [FLog::Output] ! Joining game 'x' place 123 at 10.0.0.1" -Encoding ascii
Say "  the Roblox log, as Sentinel follows it: $((Cdp 'main' "JSON.stringify(process.mainModule.require('./chatwatch')._test.state())").value)"
Say "Roblox in front: $(Fake 'RobloxPlayerBeta' 'roblox.html')"
$ok = Until 40 { $script:seen = (Info 'info()').chatSafety.seen; $script:seen.roblox.flagged -ge 1 }
Shot 'roblox'
Check 'chat-roblox-read' ($seen.roblox.checked -ge 1) "messages checked in Roblox: $($seen.roblox.checked) (2 on screen)"
Check 'chat-roblox-flagged' $ok "messages flagged in Roblox: $($seen.roblox.flagged) (the free Robux offer)"
# The game is known from Roblox's log, followed every 2 s; the overlay changes when it is (not only at the next message).
$o = ''
[void](Until 10 { $script:o = (Cdp 'chat.html' "document.querySelectorAll('#cards .card').length + '|' + document.body.className").value; $script:o -match '^[1-9]\d*\|roblox in-game' })
Check 'chat-roblox-overlay' ($o -match '^[1-9]\d*\|roblox in-game') "chat overlay over Roblox (warnings|app): $o"
# When the overlay does not say in-game: the Roblox log as Sentinel reads it.
if (-not ($o -match '^[1-9]\d*\|roblox in-game')) {
  PagesDiag 'roblox.html'
  Shot 'diag-roblox'
  Get-ChildItem $rlogs | ForEach-Object { Say "  diag: roblox log $($_.Name) $($_.Length) bytes, written $($_.LastWriteTime.ToString('HH:mm:ss.fff'))" }
  $d = (Cdp 'main' "(() => { const fs = process.mainModule.require('fs'); const c = process.mainModule.require('./chatwatch'); const d = process.env.LOCALAPPDATA + '\\Roblox\\logs'; return JSON.stringify(fs.readdirSync(d).map((f) => [f, c._test.readLog(fs.readFileSync(d + '\\' + f, 'utf8'))])) + ' ' + JSON.stringify(c.stats().roblox) + ' ' + JSON.stringify(c._test.state()) + ' now ' + new Date().toISOString(); })()")
  Say "  diag: $($d.value)$($d.error)"
  Start-Sleep 5
  [void](Cdp 'chat.html' "document.querySelectorAll('#cards .card').length + '|' + document.body.className")
}
Get-Process RobloxPlayerBeta -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
# 3b. "Check my texts" in "Phone Link": Chrome under the name PhoneExperienceHost.exe, showing a page shaped like its
# Messages tab (scripts/e2e-chat/phonelink.html). This proves the reader and the judging; the real Phone Link's
# layout has not been checked against it.
function Texts { return (Info 'info()').textSafety.seen }
# When a check fails: what the reader itself writes for the stand-in in front (its texts are harmless stand-ins), and
# the tabs Windows describes in it.
function PlDiag {
  $diag = Join-Path $env:RUNNER_TEMP 'pl-diag.js'
  @'
const { spawn } = require('child_process');
const t = require(process.argv[2])._test;
const child = spawn('powershell.exe', t.LAUNCH, { windowsHide: true });
let out = '', err = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { err += d; });
child.stdin.write(`${Buffer.from(t.SCRIPT, 'utf8').toString('base64')}\nfront phonelink ${process.argv[3]}\n`);
setTimeout(() => { console.log(`stdout: ${out.slice(0, 4000)}\nstderr: ${err.slice(0, 2000)}`); child.kill(); process.exit(0); }, 8000);
'@ | Set-Content -Path $diag -Encoding utf8
  $p = Get-Process PhoneExperienceHost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  node $diag (Resolve-Path (Join-Path $PSScriptRoot '..\desktop\src\chatwatch.js')).Path $(if ($p) { [string]$p.MainWindowHandle } else { '0' }) | ForEach-Object { Say "  reader: $_" }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  if ($p) {
    $all = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle).FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($e in $all) {
      $c = $e.Current
      if ($c.Name -match '^(Messages|Calls)' -or $c.ControlType.ProgrammaticName -match 'Tab|List\b') { Say "  uia: $($c.ControlType.ProgrammaticName) '$($c.Name)' $($c.BoundingRectangle) patterns: $(($e.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) -join ',')" }
    }
  }
}
$t0 = Texts
Say "texts before: $($t0 | ConvertTo-Json -Compress)"
Say "Phone Link in front (a scam text): $(Fake 'PhoneExperienceHost' 'phonelink.html?c=scam')"
$ok = Until 40 { $script:ts = Texts; $script:ts.flagged -ge 1 -and $script:ts.checked -ge 2 }
Start-Sleep 6; $ts = Texts
Shot 'phonelink-scam'
Check 'texts-read' ($ts.checked -eq 2) "texts checked: $($ts.checked) (2 received on screen, 1 sent)"
Check 'texts-scam-flagged' ($ok -and $ts.flagged -eq 1) "texts flagged: $($ts.flagged) (the USPS fee; the sent message would be a second if it were judged)"
Check 'texts-links-checked' ($ts.unchecked -eq 0) "links that could not be checked: $($ts.unchecked) $($ts.why)"
$o = (Cdp 'chat.html' "document.querySelectorAll('#cards .card').length + '|' + document.body.className + '|' + document.getElementById('badgeText').textContent").value
Check 'texts-overlay' ($o -match '^1\|phonelink\|') "chat overlay over Phone Link (warnings|app|badge): $o"
if (-not ($ts.checked -eq 2 -and $ts.flagged -eq 1)) { PlDiag }
Get-Process PhoneExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 3
Say "Phone Link in front (a short code): $(Fake 'PhoneExperienceHost' 'phonelink.html?c=code')"
$ok = Until 40 { $script:ts = Texts; $script:ts.checked -ge 3 }
Start-Sleep 4; $ts = Texts
Check 'texts-shortcode-ordinary' ($ok -and $ts.checked -eq 3 -and $ts.flagged -eq 1) "after 'Reply Y to activate text alerts' from 72166: $($ts.checked) checked, $($ts.flagged) flagged (expected 3 and 1)"
Get-Process PhoneExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 3
Say "Phone Link in front (its Calls tab): $(Fake 'PhoneExperienceHost' 'phonelink.html?c=calls')"
$ok = Until 20 { (Texts).otherTab -eq $true }
Start-Sleep 4; $ts = Texts
Shot 'phonelink-calls'
Check 'texts-other-tab' ($ok -and $ts.checked -eq 3 -and $ts.flagged -eq 1) "with the Calls tab open: $($ts.checked) checked, $($ts.flagged) flagged (nothing new read)"
if (-not ($ts.checked -eq 3)) { PlDiag }
Get-Process PhoneExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 3
# A yellow link: a caution in yellow beside the one text, nothing beside the other. Seen over a light and a dark window.
Say "Phone Link in front (a link to be careful with): $(Fake 'PhoneExperienceHost' 'phonelink.html?c=careful')"
$ok = Until 40 { $script:ts = Texts; $script:ts.flagged -ge 2 -and $script:ts.checked -ge 5 }
Start-Sleep 4; $ts = Texts
Check 'texts-careful' ($ok -and $ts.checked -eq 5 -and $ts.flagged -eq 2) "with a suspicious link and a parcel firm's link: $($ts.checked) checked, $($ts.flagged) flagged (expected 5 and 2)"
$o = (Cdp 'chat.html' "[...document.querySelectorAll('#cards .card')].map((c) => c.querySelector('b').textContent + '|' + getComputedStyle(c.querySelector('b')).color).join(';')").value
Check 'texts-careful-yellow' ($o -eq 'Be careful with the link in this text|rgb(245, 197, 66)') "the card: $o"
# The card's window leaves itself out of screen copies, so its own picture is laid over the shot where it stands.
foreach ($look in @(@(0, 'dark'), @(1, 'light'))) {   # light last: the rest of this script runs in it
  SetTheme $look[0]; Start-Sleep 4; Shot "phonelink-careful-$($look[1])"
  $card = (Join-Path $env:TEMP "card-$($look[1]).png").Replace('\', '/')
  $cb = [string](Cdp 'main' "(() => { const r = process.mainModule.require; const w = r('electron').BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('chat.html')); if (!w) return ''; w.webContents.capturePage().then((i) => r('fs').writeFileSync('$card', i.toPNG())); const b = w.getBounds(); return [b.x, b.y, b.width, b.height].join(','); })()").value
  Start-Sleep 2
  Check "texts-careful-seen-$($look[1])" ($cb -and (Test-Path $card)) "the card's window: $cb"
  if ($cb -and (Test-Path $card)) {
    $b = $cb -split ',' | ForEach-Object { [int]$_ }; $png = (Get-Item $script:lastShot).FullName
    $bytes = [IO.File]::ReadAllBytes($png); $under = [System.Drawing.Bitmap]::FromStream((New-Object IO.MemoryStream (, $bytes))); $over = [System.Drawing.Bitmap]::FromFile($card)
    $g = [System.Drawing.Graphics]::FromImage($under); $g.DrawImage($over, $b[0], $b[1], $b[2], $b[3]); $g.Dispose(); $over.Dispose(); $under.Save($png); $under.Dispose()
  }
}
if (-not ($ts.checked -eq 5 -and $ts.flagged -eq 2)) { PlDiag }
Get-Process PhoneExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$log = AppLog
Check 'chat-log-private' (-not ($log -match 'parcel-tracking|Corner Shop|876-555|robux-gen|our secret|Player1|Stranger|555-0199|usps-redeliver|72166|Hi Mum')) 'app.log holds no message, name or number'
Start-Sleep 2

# 4. "Stop pasted commands": a browser in front, a ClickFix-shaped command copied (harmless: it would only print hi).
Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', 'http://127.0.0.1:47910/plain.html'
Start-Sleep 10
Say "Edge in front: $(Front 'msedge')"
$command = 'powershell -w hidden -enc ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('Write-Output hi'))
Set-Clipboard -Value $command
$clip = ''
$ok = Until 10 { $script:clip = Get-Clipboard -Raw; $script:clip -like 'Sentinel stopped a command*' }
if (-not $ok) {
  $i = Info 'info()'; Say "  command shield: $($i.commandShield), browsers running: $($i.browsers.running -join ',')"
  [void](Cdp 'main' "(() => { const m = process.mainModule; const e = m.require('electron'); const t = e.clipboard.readText(); return JSON.stringify({ main: m.filename, electron: typeof e, type: typeof t, seen: String(t).slice(0, 40), found: m.require('../shared/clickfix').classify(String(t)) }); })()")
}
Check 'clickfix-stopped' $ok "clipboard after copying the command: $clip"
Check 'clickfix-log' ((AppLog) -match 'copied command stopped') 'app.log: copied command stopped'
function ClipStatus { return (Cdp 'main' "process.mainModule.require('./clipwatch').status()").value }
# The same while another program holds the clipboard straight after the copy: for 200 ms, and for longer than one look.
Add-Type -Namespace H -Name C -MemberDefinition '[DllImport("user32.dll")] public static extern bool OpenClipboard(System.IntPtr h); [DllImport("user32.dll")] public static extern bool CloseClipboard();'
$holder = New-Object System.Windows.Forms.Form
# Its window is made before anything is copied: a machine's first one took 196 ms and more (run 53204257148), and made after
# the copy, the first round held a clipboard Sentinel had long been at, or never got it (run 53199607183: 1,967 ms).
[void]$holder.Handle
# A copy that failed is no round: it is made again, five times at most, and how many failed is said.
$copyFails = 0
function Copied($text) { for ($try = 1; $try -le 5; $try++) { try { Set-Clipboard -Value $text -ErrorAction Stop; return $true } catch { $script:copyFails++; Start-Sleep 1 } }; return $false }
# The same for a round where this script itself stood still: under 10 tries in the whole second, never held, and the command
# stopped all the same. One refused time after time is a failure: then somebody kept the clipboard.
$heldWhy = @(); $n = 0; $heldAgain = 0
$todo = [Collections.Queue]@(200, 200, 200, 700)
while ($todo.Count) {
  $ms = $todo.Dequeue(); $n++
  [void](Copied 'a shopping list'); Start-Sleep 2
  $stops = ([regex]::Matches((AppLog), 'copied command stopped')).Count
  $a = (ClipStatus).reads
  $made = Copied ($command + ' ' * $n)
  # Whoever reads a new copy first (Sentinel's own helper, Windows) has it for a moment: taken as soon as it is free.
  $w = [Diagnostics.Stopwatch]::StartNew(); $got = $false; $tries = 0
  # Windows is answered meanwhile, as a real program does: to take the command off the clipboard, Sentinel waits for the
  # program that copied it, which is this one. Silent, it never got the clipboard in 3 of 20 rounds; answering, in none (run 53175409054).
  while (-not $got -and $w.ElapsedMilliseconds -lt 1000) { $tries++; $got = [H.C]::OpenClipboard($holder.Handle); if (-not $got) { [Windows.Forms.Application]::DoEvents() } }
  $after = $w.ElapsedMilliseconds
  Start-Sleep -Milliseconds $ms
  if ($got) { [void][H.C]::CloseClipboard() }
  $ok = Until 10 { ((Get-Clipboard -Raw) + '') -like 'Sentinel stopped a command*' -and ([regex]::Matches((AppLog), 'copied command stopped')).Count -gt $stops }
  Say "  copied $made, held for $ms ms: $got, $after ms after the copy, try $tries; stopped $ok; read $((ClipStatus).reads - $a) times"
  if ($made -and -not $got -and $ok -and $tries -lt 10 -and $heldAgain -lt 5) { $heldAgain++; $todo.Enqueue($ms); continue }
  if (-not ($made -and $got -and $ok)) { $heldWhy += "$ms ms (copied $made, held $got after $tries tries, stopped $ok)" }
}
Check 'clickfix-held' (-not $heldWhy.Count) "another program held the clipboard after the copy, 4 times: the command was stopped each time$(if ($heldWhy.Count) { '; missed: ' + ($heldWhy -join ', ') }); copies that failed and were made again: $copyFails; rounds never held and made again: $heldAgain"
# Honest copies never fail because Sentinel reads them. Without Sentinel none of 1,600 failed; with one of its readers too
# early, up to 296 of 400 (run 53161046112).
$lost = HonestCopies 60 @('WPF', 'Windows Forms', 'Set-Clipboard')
$more = HonestCopies 30 @('a text box', 'Firefox button', 'Firefox Ctrl+C')
foreach ($k in $more.Keys) { $lost[$k] = $more[$k] }
Check 'clipboard-honest-copies' (-not @($lost.Values | Where-Object { $_ -ne 0 }).Count) "270 ordinary copies with a browser in front, failed: $(($lost.Keys | ForEach-Object { "$_ $($lost[$_])" }) -join ', ')"
Say "Edge in front: $(Front 'msedge')"
Set-Clipboard -Value 'eggs, milk, bread'
Start-Sleep 4
$clip = Get-Clipboard -Raw
Check 'clickfix-ordinary' ($clip.Trim() -eq 'eggs, milk, bread') "clipboard after copying ordinary text: $clip"
# A developer's snippet copied with the browser in front is left alone: a shell prompt, a "human-readable" or
# "verify the checksum" comment is not a fake check.
Say "Edge in front: $(Front 'msedge')"
$flaggedBefore = ([regex]::Matches((AppLog), 'copied command (stopped|flagged)')).Count
foreach ($snippet in @('$ df -h  # human-readable', 'curl -LO https://downloads.test/tool.tar.gz  # then verify the checksum')) {
  Set-Clipboard -Value $snippet
  Start-Sleep 4
  $clip = (Get-Clipboard -Raw) + ''
  Check 'clickfix-snippet' ($clip.Trim() -eq $snippet) "clipboard after copying a developer snippet in the browser: $clip"
}
Check 'clickfix-snippet-log' (([regex]::Matches((AppLog), 'copied command (stopped|flagged)')).Count -eq $flaggedBefore) 'app.log: no copied command stopped or flagged for the snippets'
# The clipboard is looked at every half second only while a browser is in front; with another program in front, every 1.5 s.
# It is opened only when something was copied: nothing is, in these seconds.
[void](Until 10 { (ClipStatus).every -eq 500 })
$a = ClipStatus; Start-Sleep 6; $b = ClipStatus
Check 'clickfix-fast-in-browser' ($b.every -eq 500 -and ($b.looks - $a.looks) -ge 6) "browser in front: every $($b.every) ms, $($b.looks - $a.looks) looks in 6 s"
Check 'clipboard-left-alone' ($b.hearing -and ($b.reads - $a.reads) -eq 0) "nothing copied for 6 s: the clipboard was opened $($b.reads - $a.reads) times"
Start-Process notepad
Start-Sleep 3
Say "Notepad in front: $(Front 'notepad')"
Start-Sleep 3
# Measured once Sentinel has seen the change of program (its helper looks twice a second, at low priority, and a
# copy just after a browser left still counts as the browser's for 2 s), so the 6 s are all spent in one mode.
[void](Until 10 { (ClipStatus).every -eq 1500 })
$a = ClipStatus; Start-Sleep 6; $b = ClipStatus
Check 'clickfix-slow-elsewhere' ($b.every -eq 1500 -and ($b.looks - $a.looks) -le 5) "another program in front: every $($b.every) ms, $($b.looks - $a.looks) looks in 6 s"
# The same kind of command copied in another program is the person's own: told about, never taken off the clipboard.
# -Repeat goes round this too (a different command each time, counted in the log), and a miss says what Sentinel was doing.
$toldWhy = @()
for ($round = 1; $round -le $Repeat; $round++) {
  $command2 = 'powershell -w hidden -enc ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("Write-Output there $round"))
  $told0 = ([regex]::Matches((AppLog), 'copied command flagged \(copied in a program\)')).Count
  $a = ClipStatus
  $copied = Get-Date
  Set-Clipboard -Value $command2
  $ok = Until 10 { ([regex]::Matches((AppLog), 'copied command flagged \(copied in a program\)')).Count -gt $told0 }
  $clip = (Get-Clipboard -Raw) + ''
  $b = ClipStatus
  if (-not ($ok -and $clip.Trim() -eq $command2)) {
    $toldWhy += "round ${round}: told $ok, clipboard intact $($clip.Trim() -eq $command2), $($b.reads - $a.reads) reads in $([int]((Get-Date) - $copied).TotalSeconds) s, every $($b.every) ms, browsers: $((Get-Process msedge, chrome -ErrorAction SilentlyContinue).Count) processes, log: $((((AppLog) -split "`n" | Where-Object { $_ } | Select-Object -Last 3) -join ' | '))"
  }
}
Check 'clickfix-program-told' (-not $toldWhy.Count) "copied in Notepad, $Repeat time(s): told every time, clipboard left alone$(if ($toldWhy.Count) { '; missed: ' + ($toldWhy -join ' // ') })"
Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 4a. Wallet guard: a small helper standing in for a clipboard hijacker (harmless: it only sets the clipboard) copies a
# test Bitcoin address and, straight after, with no pause and no key pressed, puts a different one in its place, as
# real hijackers do within milliseconds. Sentinel hears both changes as they happen and puts the first back.
$btcA = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'; $btcB = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'
$swapper = Join-Path $env:RUNNER_TEMP 'swapper.ps1'
$gapFile = Join-Path $env:RUNNER_TEMP 'swap-gap.txt'
# It writes the clipboard the way hijackers do, straight through Windows' own calls, the second address 10 ms after the first.
@'
Add-Type -Namespace W -Name C -MemberDefinition '[DllImport("user32.dll")] public static extern bool OpenClipboard(System.IntPtr h); [DllImport("user32.dll")] public static extern bool EmptyClipboard(); [DllImport("user32.dll")] public static extern System.IntPtr SetClipboardData(uint f, System.IntPtr d); [DllImport("user32.dll")] public static extern bool CloseClipboard();'
function Put($s) {
  $p = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($s)
  # Until Windows took it: a write refused because another program had the clipboard too is no copy, and nothing to catch.
  for ($i = 0; $i -lt 200; $i++) {
    if ([W.C]::OpenClipboard([IntPtr]::Zero)) {
      $ok = [W.C]::EmptyClipboard() -and [W.C]::SetClipboardData(13, $p) -ne [IntPtr]::Zero
      [void][W.C]::CloseClipboard()
      if ($ok) { return }
    }
    Start-Sleep -Milliseconds 1
  }
  'refused' | Set-Content '__GAP__'; exit 1
}
Put '__A__'
$t = [Diagnostics.Stopwatch]::StartNew()
while ($t.ElapsedMilliseconds -lt 10) { }
Put '__B__'
$t.ElapsedMilliseconds | Set-Content '__GAP__'
Start-Sleep 8
'@.Replace('__A__', $btcA).Replace('__B__', $btcB).Replace('__GAP__', $gapFile) | Set-Content -Path $swapper -Encoding utf8
$hearing = (ClipStatus).hearing
Check 'wallet-hearing' ($hearing -eq $true) "clipboard changes heard as they happen (not only read on a timer): $hearing"
$catches = { ([regex]::Matches((AppLog), 'wallet address swap caught')).Count }
# -Repeat (desktop-e2e.yml's dispatch input) swaps more than once, each a fresh copy after the last one's window closed.
$missed = @()
for ($round = 1; $round -le $Repeat; $round++) {
  if ($round -gt 1) { Start-Sleep 11 }
  Set-Clipboard -Value 'a shopping list'
  Start-Sleep 2
  $sw = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $swapper -WindowStyle Hidden -PassThru
  $ok = Until 20 { (& $catches) -ge $round }
  Start-Sleep 1
  $clip = (Get-Clipboard -Raw) + ''
  if ($round -eq 1) { Shot 'wallet-swap' }
  Say "  round $round`: the swap came $((Get-Content $gapFile -ErrorAction SilentlyContinue) -join '') ms after the copy; caught $ok, put back $($clip.Trim() -eq $btcA)"
  if (-not ($ok -and $clip.Trim() -eq $btcA)) { $missed += $round }
  [void]$sw.WaitForExit(15000)
}
Check 'wallet-swap-restored' ($missed.Count -eq 0) "$Repeat swap(s), each caught and the copied address put back; rounds missed: $(if ($missed.Count) { $missed -join ',' } else { 'none' })"
Check 'wallet-swap-log' ((& $catches) -eq $Repeat) "app.log: $(([regex]::Match((AppLog), 'wallet address swap caught[^\r\n]*')).Value) ($(& $catches) of $Repeat)"
# The first address copied as Firefox's Copy button and Windows Forms programs do (through OLE, in two steps), the second
# 10 ms after the first step.
Start-Sleep 11
Add-Type -TypeDefinition @'
using System; using System.Diagnostics; using System.Runtime.InteropServices; using System.Threading;
public static class Later {
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint f, IntPtr d);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  public static volatile bool Done;
  public static void Arm(int ms, string text) {
    Done = false; uint was = GetClipboardSequenceNumber();
    Thread t = new Thread(() => {
      Stopwatch w = Stopwatch.StartNew();
      while (GetClipboardSequenceNumber() == was) { if (w.ElapsedMilliseconds > 5000) return; }
      w.Restart(); while (w.ElapsedMilliseconds < ms) { }
      while (!Done && w.ElapsedMilliseconds < 1000) {
        if (OpenClipboard(IntPtr.Zero)) { Done = EmptyClipboard() && SetClipboardData(13, Marshal.StringToHGlobalUni(text)) != IntPtr.Zero; CloseClipboard(); }
        if (!Done) Thread.Sleep(0);
      }
    });
    t.IsBackground = true; t.Priority = ThreadPriority.Highest; t.Start();
  }
}
'@
# A swap that lands inside the copy breaks the copy itself, Sentinel or not: 40 of 40 without it and 40 of 40 with it, and none
# once the copy was over, which takes 0 to 6 ms (run 53207942838). On a machine that stands still, 10 ms can be inside. There
# is no first address to put back then, so it is no round: made again, but once only. Sentinel keeping the clipboard too long
# would give the same error; the same copies with no swap are in clipboard-honest-copies.
$oleWhy = @(); $oleAgain = 0
for ($round = 1; $round -le 5; $round++) {
  Set-Clipboard -Value 'a shopping list'; Start-Sleep 2
  $had = & $catches
  [Later]::Arm(10, $btcB)
  $w = [Diagnostics.Stopwatch]::StartNew()
  $copied = $true; try { [Windows.Forms.Clipboard]::SetDataObject($btcA, $true, 5, 20) } catch { $copied = $false; Say "  round $round`: the copy failed after $($w.ElapsedMilliseconds) ms, swapped $([Later]::Done): $($_.Exception.GetBaseException().Message)" }
  Start-Sleep 2
  if (-not $copied -and [Later]::Done -and $oleAgain -lt 1) { $oleAgain++; $round--; continue }
  $clip = ((Get-Clipboard -Raw) + '').Trim()
  # Both steps of such a copy can be read as the second address, so one swap may be caught, and put back, twice.
  if (-not ($copied -and [Later]::Done -and (& $catches) -gt $had -and $clip -eq $btcA)) { $oleWhy += "round ${round}: copied $copied, swapped $([Later]::Done), caught $((& $catches) - $had), put back $($clip -eq $btcA)" }
}
Check 'wallet-swap-ole' (-not $oleWhy.Count) "5 swaps 10 ms after a copy made through OLE, each caught and put back$(if ($oleWhy.Count) { '; ' + ($oleWhy -join ' // ') }); copies the swap broke and that were made again: $oleAgain"
Check 'wallet-swap-ole-named' (-not ((AppLog) -match 'swap caught[^\r\n]*written by powershell')) 'the program the address was copied in is not named as the one that swapped it'
$swaps = & $catches
# Two different addresses the person copies, less than a second apart, with Ctrl+C pressed between them: left alone.
Start-Sleep 11
Start-Process notepad
Start-Sleep 3
Say "Notepad in front: $(Front 'notepad')"
Set-Clipboard -Value $btcB
Start-Sleep -Milliseconds 800
[K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x43); [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
Set-Clipboard -Value $btcA
Start-Sleep 5
$clip = (Get-Clipboard -Raw) + ''
Check 'wallet-own-copy' ($clip.Trim() -eq $btcA -and (& $catches) -eq $swaps) "after copying two addresses with Ctrl+C between: clipboard is the second ($($clip.Trim() -eq $btcA)), swaps caught still $swaps ($(& $catches))"
Check 'wallet-log-private' (-not ((AppLog) -match '1A1zP1|1BvBMS')) 'app.log holds no wallet address'
Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
# 4a2. Address poisoning: an address copied, then, more than 10 s later (so never taken for a swap), one planted to
# start and end the same. One quiet note, the clipboard left alone. Every address here is made up: a fixed start and
# end around an invented middle. Photographed in Windows' light theme, then its dark one, with a new planted address
# each time, since each pair is told once.
$real = '0xa1b2' + ('5e' * 16) + 'c3d4'
$looks = { ([regex]::Matches((AppLog), 'wallet address look-alike copied \(evm\)')).Count }
$themeKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
$wasLight = (Get-ItemProperty $themeKey -ErrorAction SilentlyContinue).AppsUseLightTheme
# What Windows keeps of the notifications it was given (its own list, read by the runner only).
function NoteStore {
  $t = ''
  foreach ($f in Get-ChildItem "$env:LOCALAPPDATA\Microsoft\Windows\Notifications" -Filter 'wpndatabase.db*' -ErrorAction SilentlyContinue) {
    try { $h = [IO.File]::Open($f.FullName, 'Open', 'Read', 'ReadWrite'); $b = New-Object byte[] $h.Length; [void]$h.Read($b, 0, $b.Length); $h.Dispose(); $t += [Text.Encoding]::UTF8.GetString($b) + [Text.Encoding]::Unicode.GetString($b) } catch { }
  }
  return $t
}
$noteWords = { ([regex]::Matches((NoteStore), 'Compare this wallet address')).Count }
$lookalikes = @(); $listed = @()
foreach ($round in @(@(1, '07', 'light'), @(0, '9d', 'dark'))) {
  SetTheme $round[0]; Start-Sleep 3
  $before = & $looks; $noted = & $noteWords
  Set-Clipboard -Value $real; Start-Sleep 11
  $planted = '0xa1b2' + ($round[1] * 16) + 'c3d4'
  Set-Clipboard -Value $planted
  $told = Until 10 { (& $looks) -gt $before }
  Start-Sleep 2
  Shot "wallet-lookalike-$($round[2])"
  # The runner's do-not-disturb keeps the toast off the screen, but the notification centre lists it all the same: that
  # is photographed (Win+N, and again to close), so the words and the icon the person is given are seen in both themes.
  [K]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x4E); [K]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero); Start-Sleep 3
  Shot "wallet-lookalike-notification-$($round[2])"
  [K]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x4E); [K]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero); Start-Sleep 1
  if ((& $noteWords) -gt $noted) { $listed += $round[2] }
  $kept = ((Get-Clipboard -Raw) + '').Trim() -eq $planted
  Say "  look-alike ($($round[2])): told $told, clipboard left alone $kept"
  if ($told -and $kept) { $lookalikes += $round[2] }
  Start-Sleep 11
}
if ($null -ne $wasLight) { SetTheme $wasLight }
Check 'wallet-lookalike-notification' ($listed.Count -eq 2) "Windows' own notification list gained the note each time (counted before and after), in: $($listed -join ', ')"
Check 'wallet-lookalike' ($lookalikes.Count -eq 2) "a planted address with the same ends was told about once, clipboard untouched, in: $($lookalikes -join ', ')"
Set-Clipboard -Value $real; Start-Sleep 11
Check 'wallet-lookalike-once' ((& $looks) -eq 2) "copying the real one again told nothing new ($(& $looks) notes)"
$settings = Get-Content "$data\settings.json" -Raw
Check 'wallet-lookalike-private' (-not ((AppLog) -match 'a1b25e|a1b207|a1b29d') -and -not ($settings -match '5e5e5e5e5|07070707|9d9d9d9d') -and $settings -match '"walletSeen"') 'app.log and settings.json hold no copied address, only ends and codes'

# 4b. The live-scanning corner as an island, over Edge: the mask springs open into a card with the words, a new
# message morphs the card, and it closes back into the mask. Photographed mid-spring (bottom right of each frame).
Say "Edge in front: $(Front 'msedge')"
Start-Sleep 7   # past the corner's own timers (its words leave at 4.2 s, the mask rests at 5 s)
$isl = "const c = document.getElementById('corner'); c.classList.add('is-on'); c.classList.remove('is-rested', 'is-quiet', 'is-shy'); const I = window.sentinelIsland; const settle = () => document.getAnimations().forEach((x) => { try { x.finish(); } catch (e) {} })"
$scan = "I.say('<b>Sentinel is scanning</b> this browser.', '#e2c47f', true)"
$n = @()
$n += @(70, 160, 320, 800 | ForEach-Object { Frame 'overlay.html' "$isl; I.hush(); settle(); $scan" $_ "motion-island-open-$($_)ms" })
$n += Frame 'overlay.html' "$isl; $scan; settle(); I.say('<b>Phishing.</b> Do not enter anything here.', '#e5484d', true)" 160 'motion-island-morph-160ms'
$n += Frame 'overlay.html' "$isl; $scan; settle(); I.hush()" 140 'motion-island-close-140ms'
Check 'motion-island' (($n | Measure-Object -Minimum).Minimum -gt 0) "animations paused mid-spring in the corner island, per frame: $($n -join ', ')"
$n = @(70, 160, 320, 800 | ForEach-Object { Frame 'overlay.html' "$isl; I.close(); I.hush(); settle(); I.open()" $_ "motion-island-panel-$($_)ms" })
Check 'motion-island-panel' (($n | Measure-Object -Minimum).Minimum -gt 0) "animations paused mid-spring as the panel opens, per frame: $($n -join ', ')"

# 4b2. The island as a person meets it: real pointer, real keyboard, real window. At rest every click goes through to
# the page; a resting pointer opens the panel, and only then and only on it does the window take the pointer.
$ovState = "(() => { const c = document.getElementById('corner'); return [c.classList.contains('is-open'), document.hasFocus(), (document.activeElement || {}).id, document.getElementById('cornerLabel').innerText.trim()].join('|'); })()"
[void](Cdp 'overlay.html' "window.sentinelIsland.close(); window.sentinelIsland.hush(); 1")
Start-Sleep 2
Shot 'island-rest'
$pw = (Cdp 'main' "JSON.stringify(process.mainModule.require('./watch').status().window)").value | ConvertFrom-Json
$ov = [long](Cdp 'main' "process.mainModule.require('./overlay').handle()").value
$ax = [int]($pw.x + $pw.w - 18 - 17); $ay = [int]($pw.y + $pw.h - 88 - 17)
# SetCursorPos alone does not reach the hook Electron forwards the pointer from; a relative move does.
function Nudge($x, $y) { [void][K]::SetCursorPos($x, $y); [K]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [K]::mouse_event(1, -1, 0, 0, [UIntPtr]::Zero) }
[void][K]::SetCursorPos(400, 400); Start-Sleep -Milliseconds 300
Say "island at rest: $((Cdp 'overlay.html' $ovState).value)"
Check 'island-rest-click-through' ([K]::At($ax, $ay) -ne $ov) "at rest, the window under the island's mask is the browser, not the overlay ($([K]::At($ax, $ay)), overlay $ov)"
$overlayPid = [int](Cdp 'main' "process.mainModule.require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay.html')).webContents.getOSProcessId()").value
$c0 = (Get-Process -Id $overlayPid).CPU; Start-Sleep 30; $c1 = (Get-Process -Id $overlayPid).CPU
$anim = (Cdp 'overlay.html' "document.getAnimations().length").value
Check 'island-idle' ($anim -eq 0 -and ($c1 - $c0) -lt 0.6) "over Edge, shown, 30 s: overlay page used $([math]::Round($c1 - $c0, 2)) s of processor time ($([math]::Round(($c1 - $c0) / 30 * 100, 2))% of one core), animations running $anim"
Nudge $ax $ay
$opened = Until 4 { ((Cdp 'overlay.html' $ovState).value -split '\|')[0] -eq 'true' }
Nudge $ax $ay
Start-Sleep -Milliseconds 700
Shot 'island-panel-hover'
$panelText = (Cdp 'overlay.html' "document.getElementById('panel').innerText").value
Check 'island-hover-opens' $opened "the panel after the pointer rested on the island: $($panelText -replace '\s+', ' ')"
# A real click on the panel's button lands there, and the browser under it gets nothing.
[void](Cdp 'overlay.html' "window.__clicks = 0; document.getElementById('panelOpen').onmouseup = () => { window.__clicks++; }; 1")
$br = ((Cdp 'overlay.html' "(() => { const r = document.getElementById('panelOpen').getBoundingClientRect(); return Math.round(r.left + r.width / 2) + '|' + Math.round(r.top + r.height / 2); })()").value) -split '\|'
Nudge ([int]$pw.x + [int]$br[0]) ([int]$pw.y + [int]$br[1])
Start-Sleep -Milliseconds 300
Say "panel under the pointer: page says it takes the pointer $((Cdp 'overlay.html' 'window.sentinelIsland.takesPointer()').value), window style $([K]::ExStyle($ov)), window at the button $([K]::At(([int]$pw.x + [int]$br[0]), ([int]$pw.y + [int]$br[1]))), overlay $ov"
[K]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [K]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
$got = Until 3 { (Cdp 'overlay.html' "window.__clicks").value -eq 1 }
Check 'island-takes-pointer' $got "a real click on the panel's button reached it: $((Cdp 'overlay.html' "window.__clicks").value) click(s)"
Nudge 400 400
Start-Sleep -Milliseconds 100
Check 'island-gives-pointer-back' ([K]::At($ax, $ay) -ne $ov) "the pointer off the panel: the window at the island is the browser again"
$closed = Until 4 { ((Cdp 'overlay.html' $ovState).value -split '\|')[0] -eq 'false' }
Check 'island-closes-itself' $closed "the panel closed by itself; island: $((Cdp 'overlay.html' $ovState).value)"
# The keyboard: Win+Alt+I brings it into the panel, the reader keeps watching the browser, Escape gives it back.
Start-Sleep 1
[K]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x49); [K]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); [K]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero)
$kb = Until 5 { $s = (Cdp 'overlay.html' $ovState).value -split '\|'; $s[0] -eq 'true' -and $s[1] -eq 'true' -and $s[2] -like 'panel*' }
Start-Sleep 2
Shot 'island-panel-keyboard'
$still = (Cdp 'main' "Boolean(process.mainModule.require('./watch').status().window)").value
Check 'island-keyboard' ($kb -and $still -eq $true) "Win+Alt+I: focus in the panel ($kb): $((Cdp 'overlay.html' $ovState).value); the browser still watched: $still"
$before = ((Cdp 'overlay.html' $ovState).value -split '\|')[2]
[K]::Tap(0x09); Start-Sleep -Milliseconds 400
$after = ((Cdp 'overlay.html' $ovState).value -split '\|')[2]
Check 'island-tab-stays' ($after -eq 'panelOpen' -and ((Cdp 'overlay.html' $ovState).value -split '\|')[1] -eq 'true') "Tab in the panel: $before then $after, and the panel keeps the keyboard"
[K]::Tap(0x1B)
$back = Until 4 { ((Cdp 'overlay.html' $ovState).value -split '\|')[0] -eq 'false' }
Start-Sleep 1
$fg = 0; [void][K]::GetWindowThreadProcessId([K]::GetForegroundWindow(), [ref]$fg)
$front = (Get-Process -Id $fg -ErrorAction SilentlyContinue).ProcessName
Check 'island-keyboard-back' ($back -and $front -eq 'msedge') "Escape: closed ($back), in front now: $front"
# No pause on a flagged page: the local test page is flagged (a bare IP address).
[void](Cdp 'overlay.html' "window.sentinelIsland.open(); 1")
Start-Sleep 1
$hiddenThere = (Cdp 'overlay.html' "document.getElementById('panelPause').hidden").value
Check 'island-no-pause-when-flagged' ($hiddenThere -eq $true) "pause on the flagged test page hidden: $hiddenThere"
[void](Cdp 'overlay.html' "window.sentinelIsland.close(); 1")
# Pause for this site, and back: through the app, on the panel's own button, on a site the scanner finds clean.
# A local page behind a hosts mapping, not a site on the internet: run 43543354092 opened www.wikipedia.org, the
# runner's connection never answered in 48 s, the tab stayed on its blank first page (watch.log: "no page address"),
# and no pause could be offered.
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 harbourcu.test"
Start-Process msedge -ArgumentList '--no-first-run', 'http://harbourcu.test:47910/plain.html'
Start-Sleep 8
Say "Edge in front: $(Front 'msedge')"
[void](Until 30 { (Cdp 'overlay.html' $ovState).value -notmatch '\|(Checking|Watching)' })
Start-Sleep 2
Nudge $ax $ay
[void](Until 4 { ((Cdp 'overlay.html' $ovState).value -split '\|')[0] -eq 'true' })
Start-Sleep 1
$canPause = (Cdp 'overlay.html' "!document.getElementById('panelPause').hidden").value
if ($canPause -eq $true) {
  # A real press of the real button, on the page under it nothing happens.
  $pb = ((Cdp 'overlay.html' "(() => { const r = document.getElementById('panelPause').getBoundingClientRect(); return Math.round(r.left + r.width / 2) + '|' + Math.round(r.top + r.height / 2); })()").value) -split '\|'
  Nudge ([int]$pw.x + [int]$pb[0]) ([int]$pw.y + [int]$pb[1])
  Start-Sleep -Milliseconds 300
  [K]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [K]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  $paused = Until 5 { (Cdp 'overlay.html' $ovState).value -match 'Paused here' -or (Cdp 'overlay.html' "document.getElementById('panelVerdict').textContent").value -eq 'Paused here' }
  Shot 'island-paused'
  [void](Cdp 'overlay.html' "document.getElementById('panelPause').click(); 1")
  $resumed = Until 8 { (Cdp 'overlay.html' "document.getElementById('panelVerdict').textContent").value -notmatch 'Paused|Checking' }
  Check 'island-pause' ($paused -and $resumed) "paused ($paused), checked again ($resumed): $((Cdp 'overlay.html' "document.getElementById('panelVerdict').textContent").value)"
} else {
  Shot 'island-no-pause'
  Get-Content "$data\logs\watch.log" -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag watch.log: $_" }
  Check 'island-pause' $false "no pause on offer on this page: $((Cdp 'overlay.html' "document.getElementById('panel').innerText").value -replace '\s+', ' ')"
}
[void](Cdp 'overlay.html' "window.sentinelIsland.close(); 1")

# 4c. Hover a link: Edge in front on a forum-shaped page. The pointer rests on a link to a listed scam, then on an
# honest one, then on nothing; live scanning puts one mark beside the link it rests on, and takes it away after.
Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', 'http://127.0.0.1:47910/hover.html'
Start-Sleep 8
Say "Edge in front: $(Front 'msedge')"
Start-Sleep 3
# Where a link is on screen, as Windows describes it to screen readers (the same way the app finds it).
function LinkAt($name) {
  $A = [Windows.Automation.AutomationElement]
  $l = $A::FromHandle([K]::GetForegroundWindow()).FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.AndCondition(
    (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Hyperlink)),
    (New-Object Windows.Automation.PropertyCondition($A::NameProperty, $name)))))
  if (-not $l) { return $null }
  $b = $l.Current.BoundingRectangle
  return @([int]($b.X + $b.Width / 2), [int]($b.Y + $b.Height / 2))
}
function HoverMarks { return [string](Cdp 'overlay.html' "[...document.querySelectorAll('#marks .mark')].map((n) => n.dataset.state || 'pending').join(',')").value }
function HoverLog($badge) { return ([regex]::Matches((Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) + '', "link under the pointer: $badge")).Count }
$scamAt = LinkAt 'PayPal account review'; $safeAt = LinkAt 'Wikipedia'
Say "links on screen: scam at $($scamAt -join ','), safe at $($safeAt -join ',')"
if ($scamAt -and $safeAt) {
  [void][K]::SetCursorPos($scamAt[0] - 300, $scamAt[1] + 200); Start-Sleep 1
  $before = HoverLog 'red'
  [void][K]::SetCursorPos($scamAt[0], $scamAt[1])
  $marks = ''
  $ok = Until 20 { $script:marks = HoverMarks; (HoverLog 'red') -gt $before -and $script:marks -eq 'red:scam' }
  Shot 'hover-scam'
  Check 'hover-scam' $ok "resting on a link to a listed scam: overlay marks '$marks', watch.log says red: $((HoverLog 'red') -gt $before)"
  $before = HoverLog 'clean'
  [void][K]::SetCursorPos($safeAt[0], $safeAt[1])
  $ok = Until 20 { $script:marks = HoverMarks; (HoverLog 'clean') -gt $before -and $script:marks -eq 'clear' }
  Shot 'hover-safe'
  Check 'hover-safe' $ok "resting on a link to an honest site: overlay marks '$marks' (one quiet mark)"
  # Marks beside links set to Serious only in Settings: the safe link's tick goes at once, the scam keeps its mark.
  $lv = Info "setMarksLevel('danger')"
  $ok = Until 10 { $script:marks = HoverMarks; $script:marks -eq '' }
  Shot 'marks-serious-safe'
  Check 'marks-serious-safe' ($lv -eq 'danger' -and $ok) "serious only, resting on the honest link: overlay marks '$marks', level $lv"
  [void][K]::SetCursorPos($scamAt[0], $scamAt[1])
  $ok = Until 20 { $script:marks = HoverMarks; $script:marks -eq 'red:scam' }
  Shot 'marks-serious-scam'
  Check 'marks-serious-scam' $ok "serious only, resting on the scam link: overlay marks '$marks'"
  $lv = Info "setMarksLevel('all')"
  [void][K]::SetCursorPos($safeAt[0], $safeAt[1])
  $ok = Until 20 { $script:marks = HoverMarks; $script:marks -eq 'clear' }
  Check 'marks-every-link' ($lv -eq 'all' -and $ok) "every link again, on the honest link: overlay marks '$marks'"
  [void][K]::SetCursorPos($safeAt[0], $safeAt[1] + 150)
  $ok = Until 10 { $script:marks = HoverMarks; $script:marks -eq '' }
  Check 'hover-gone' $ok "pointer moved off the link: overlay marks '$marks'"
} else { Check 'hover-scam' $false 'the test page''s links were not found on screen'; Shot 'hover-no-links' }
Check 'hover-log-private' (-not ((Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) -match 'link under the pointer: \S*\s*https?:')) 'watch.log says whether a hovered link was flagged, never its address'

# 4d. Where a download came from: two harmless copies of whoami.exe, each with the Zone.Identifier stream a browser
# writes, made beside Downloads and moved in whole. "ZoomInstaller.exe" from a look-alike site is flagged before it
# is run, naming zoom.us; "ZoomInstallerFull.exe" from Zoom's own download server is left alone.
$dl = Join-Path $env:USERPROFILE 'Downloads'; New-Item -ItemType Directory -Force $dl | Out-Null
$stage = Join-Path $env:TEMP 'dl-source'; New-Item -ItemType Directory -Force $stage | Out-Null
function Arrive($name, $hostUrl, $referrer) {
  $f = Join-Path $stage $name
  Copy-Item "$env:WINDIR\System32\whoami.exe" $f -Force
  Set-Content -LiteralPath $f -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3`r`nReferrerUrl=$referrer`r`nHostUrl=$hostUrl"
  Move-Item $f (Join-Path $dl $name) -Force
  Say "  $name in Downloads, its stream: $((Get-Content -LiteralPath (Join-Path $dl $name) -Stream Zone.Identifier) -join ' | ')"
}
function Recent($name) { return (Cdp 'main' "JSON.stringify(process.mainModule.require('./downloads').recent().find((d) => d.name === '$name') || null)").value | ConvertFrom-Json }
Arrive 'ZoomInstallerFull.exe' 'https://cdn.zoom.us/prod/6.2.5.48557/ZoomInstallerFull.exe' 'https://zoom.us/download'
Arrive 'ZoomInstaller.exe' 'https://zoom-download-free.site/files/ZoomInstaller.exe' 'https://zoom-download-free.site/'
$ok = Until 90 { (AppLog) -match 'download source: ZoomInstallerFull\.exe from Zoom.s own site' }
$r = Recent 'ZoomInstallerFull.exe'
Check 'download-source-genuine' ($ok -and $r -and -not $r.badge) "from cdn.zoom.us: logged as Zoom's own ($ok), listed as '$($r.label)' with badge '$($r.badge)'"
$ok = Until 90 { (AppLog) -match 'download source: ZoomInstaller\.exe not from Zoom.s own site' }
$r = Recent 'ZoomInstaller.exe'
Check 'download-source-fake' ($ok -and $r.label -eq 'Possible fake installer' -and $r.reason -eq 'This says it is Zoom, but it came from zoom-download-free.site, not zoom.us. Get Zoom from zoom.us.') "from the look-alike: '$($r.label)' ($($r.badge)): $($r.reason)"
# The site itself, by the fast check on this computer: any program from a site Sentinel flags is flagged with it.
Arrive 'FreeVideoConverter.exe' 'https://paypa1-secure-login.com/download/FreeVideoConverter.exe' 'https://paypa1-secure-login.com/'
$ok = Until 90 { (AppLog) -match 'download source: FreeVideoConverter\.exe[^\r\n]*its site is flagged' }
$r = Recent 'FreeVideoConverter.exe'
Check 'download-source-site' ($ok -and $r.label -eq 'From a dangerous site' -and $r.badge -in @('orange', 'red') -and $r.reason -match '^This came from paypa1-secure-login\.com, which Sentinel flags: ') "from a listed scam site: '$($r.label)' ($($r.badge)): $($r.reason)"
Check 'download-source-private' (-not ((AppLog) -match 'download source:[^\r\n]*(https?:|zoom-download-free|cdn\.zoom|paypa1)')) 'app.log names the file, never where it came from'

# 5. Tech-support scam shield: the real AnyDesk, downloaded and started.
$dl = Join-Path $env:USERPROFILE 'Downloads'; New-Item -ItemType Directory -Force $dl | Out-Null
$anydesk = Join-Path $dl 'AnyDesk.exe'
try { Invoke-WebRequest 'https://download.anydesk.com/AnyDesk.exe' -OutFile $anydesk -UseBasicParsing -TimeoutSec 120; Say "AnyDesk downloaded: $((Get-Item $anydesk).Length) bytes" } catch { Say "AnyDesk could not be downloaded: $_" }
if (Test-Path $anydesk) {
  Check 'remote-download-scanned' (Until 90 { (AppLog) -match 'download scanned: AnyDesk\.exe' }) 'app.log: download scanned: AnyDesk.exe'
  Start-Process $anydesk
  $ok = Until 60 { (AppLog) -match 'tech-support scam shield: AnyDesk started' }
  Start-Sleep 3; Shot 'anydesk'
  Check 'remote-noticed' $ok "app.log: $(([regex]::Match((AppLog), 'tech-support scam shield: AnyDesk started[^\r\n]*')).Value)"
  # The window opens a moment after the log line: asked until it is there (run 43758331695 asked a second early).
  $g = $null; [void](Until 20 { $script:g = (Cdp 'guard.html' 'location.search + document.body.innerText.slice(0, 160)').value; $script:g -match 'mode=remote' })
  Check 'remote-question' ($g -match 'mode=remote') "the shield's window: $g"
  # The neutral way out comes before "End the connection"; trusting is a quiet link, and only a second step.
  $b = (Cdp 'guard.html' "[...document.querySelectorAll('#row button')].map((x) => x.textContent).join('|')").value
  Check 'remote-buttons' ($b -eq 'I use AnyDesk myself|Not now|End the connection') "buttons, left to right: $b"
  # The shield's window opens softly: the mask springs in and the words settle after it.
  $n = @(90, 220, 900 | ForEach-Object { Frame 'guard.html' '1' $_ "motion-guard-$($_)ms" })
  Check 'motion-guard' (($n | Measure-Object -Minimum).Minimum -gt 0) "animations paused mid-spring in the shield's window, per frame: $($n -join ', ')"
  # Under a parent lock, "I use it myself" needs the PIN.
  [void](Info "lockSet('2468')")
  [void](Press 'I use AnyDesk myself'); Start-Sleep 1
  $t = (Cdp 'guard.html' "document.getElementById('lead').textContent").value
  Check 'remote-trust-second-step' ($t -match '^Only if nobody asked you to install it') "the second step: $t"
  [void](Press 'Yes, stop asking'); Start-Sleep 2
  $t = (Cdp 'guard.html' "document.getElementById('title').textContent").value
  $trusted = @((Info 'info()').remoteGuard.trusted).Count
  Check 'remote-trust-locked' ($t -eq 'Parent lock is on' -and $trusted -eq 0) "with the lock on: '$t', programs trusted: $trusted"
  [void](Info "lockUnlock('2468')"); [void](Info 'lockRemove()')
  [void](Press 'Back'); Start-Sleep 1
  # "End the connection", checked afterwards against what is really running, then the recovery guide.
  [void](Press 'End the connection')
  $ok = Until 30 { (Cdp 'guard.html' "document.getElementById('title').textContent").value -eq 'What to do now' }
  Check 'remote-ended' ($ok -and -not (Get-Process AnyDesk -ErrorAction SilentlyContinue) -and (AppLog) -match 'ending AnyDesk at the person.s request worked') "AnyDesk ended: $((Get-Process AnyDesk -ErrorAction SilentlyContinue | Measure-Object).Count) left"
  Shot 'anydesk-ended'
  [void](Press 'Open the recovery guide')
  $u = ''
  # Signed in, the guide inside the app; signed out (as on this runner), the website's, which needs no account.
  $ok = Until 30 { $script:u = (Cdp '127.0.0.1:4782' 'location.pathname + location.search').value; $script:u -match '^(/app)?/recover\?happened=remote$' }
  Check 'remote-recovery-guide' $ok "the app shows: $u"
  Get-Process AnyDesk -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
} else { Check 'remote-noticed' $false 'AnyDesk could not be downloaded on this runner' }

# 5a. A connection in a remote-control program that was already running (as an installed one always is). Stand-ins:
# copies of ping.exe named like TeamViewer's and AnyDesk's programs, and a line added to AnyDesk's connection log.
$ping = "$env:WINDIR\System32\PING.EXE"
$standin = Join-Path $env:TEMP 'remote-standins'; New-Item -ItemType Directory -Force $standin | Out-Null
Copy-Item $ping (Join-Path $dl 'TeamViewer.exe')
[void](Until 90 { (AppLog) -match 'download scanned: TeamViewer\.exe' })
$tv = Start-Process (Join-Path $dl 'TeamViewer.exe') -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden -PassThru
$ok = Until 60 { (AppLog) -match 'tech-support scam shield: TeamViewer started' }
Check 'session-start-first' $ok 'TeamViewer (a stand-in) started: asked about the start'
[void](Press 'Not now'); Start-Sleep 5
Copy-Item $ping (Join-Path $standin 'TeamViewer_Desktop.exe')
$tvd = Start-Process (Join-Path $standin 'TeamViewer_Desktop.exe') -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden -PassThru
$ok = Until 60 { (AppLog) -match 'tech-support scam shield: someone connected to TeamViewer' }
# The shield's window changes its question a moment after the log line.
$t = ''
[void](Until 15 { $script:t = (Cdp 'guard.html' "document.getElementById('title').textContent").value; $script:t -match 'ask to connect to this computer' })
Check 'session-process' ($ok -and $t -match 'ask to connect to this computer') "TeamViewer's connection program appeared while it ran: logged ($ok), the shield asks: '$t'"
[void](Press 'Not now')
foreach ($p in @($tv, $tvd)) { if ($p) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
Copy-Item $ping (Join-Path $standin 'AnyDesk.exe')
$ad = Start-Process (Join-Path $standin 'AnyDesk.exe') -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden -PassThru
[void](Until 60 { ([regex]::Matches((AppLog), 'tech-support scam shield: AnyDesk started')).Count -ge 2 })
[void](Press 'Not now'); Start-Sleep 20
New-Item -ItemType Directory -Force "$env:APPDATA\AnyDesk" | Out-Null
Add-Content "$env:APPDATA\AnyDesk\connection_trace.txt" 'Incoming    2026-10-07, 12:00    User    123456789    123456789'
$ok = Until 60 { (AppLog) -match 'tech-support scam shield: someone connected to AnyDesk' }
Check 'session-trace' $ok 'AnyDesk (a stand-in) kept running and its connection log changed: the shield asks'
[void](Press 'Not now')
if ($ad) { Stop-Process -Id $ad.Id -Force -ErrorAction SilentlyContinue }

# The others have no sign of their own: one more program of theirs, or one more connection that stays. Both stand-ins run
# quietly for a while first, which must not be asked about. Their names were downloaded just now: a reason to ask.
function Said($what) { return ([regex]::Matches((AppLog), "tech-support scam shield: $what")).Count }
Copy-Item $ping (Join-Path $dl 'RustDesk.exe'); Copy-Item $ping (Join-Path $dl 'UltraViewer_Desktop.exe')
[void](Until 90 { (AppLog) -match 'download scanned: RustDesk\.exe' -and (AppLog) -match 'download scanned: UltraViewer_Desktop\.exe' })
$holder = Join-Path $standin 'UltraViewer_Desktop.exe'; Copy-Item (Get-Command node).Source $holder
$js = Join-Path $standin 'hold.js'
"const fs = require('fs'), net = require('net'); let s; setInterval(() => { if (!s && fs.existsSync(__dirname + '/go')) s = net.connect(443, 'github.com').on('error', () => {}).on('close', () => { s = null; }).setKeepAlive(true, 5000); }, 500);" | Set-Content $js -Encoding ascii
$rd = @(Start-Process (Join-Path $dl 'RustDesk.exe') -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden -PassThru)
[void](Until 60 { (Said 'RustDesk started') -ge 1 })
$uv = Start-Process $holder -ArgumentList "`"$js`"" -WindowStyle Hidden -PassThru
[void](Until 60 { (Said 'UltraViewer started') -ge 1 })
Start-Sleep 90
Check 'session-quiet' ((Said 'RustDesk started') -ge 1 -and (Said 'UltraViewer started') -ge 1 -and (Said 'someone may have connected to (RustDesk|UltraViewer)') -eq 0) 'RustDesk and UltraViewer (stand-ins) only ran in the background: not asked about'
[void](Press 'Not now')
$rd += Start-Process (Join-Path $dl 'RustDesk.exe') -ArgumentList '-n', '900', '127.0.0.1' -WindowStyle Hidden -PassThru
Set-Content (Join-Path $standin 'go') '1'
Check 'session-program' (Until 75 { (Said 'someone may have connected to RustDesk') -ge 1 }) 'one more RustDesk program for a connection: the shield asks'
[void](Until 15 { $script:t = (Cdp 'guard.html' 'document.body.innerText').value; $script:t -match 'Someone may have connected to this computer through RustDesk' })
Check 'session-words' ($t -match 'Someone may have connected to this computer through RustDesk') "the shield's window: $(([string]$t) -replace '\s+', ' ')"
Check 'session-connection' (Until 150 { (Said 'someone may have connected to UltraViewer') -ge 1 }) 'one more UltraViewer connection that stays: the shield asks'
[void](Press 'Not now')
foreach ($p in @($rd) + $uv) { if ($p) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }

# 5b. A page shaped like a fake virus alert, full screen in Edge, on an address that reads like one.
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 defender-virusalert-helpline.test"
Say "Edge in front: $(FreshEdge 'http://defender-virusalert-helpline.test:47910/alert.html')"
[K]::Tap(0x7A)   # F11: full screen
$ok = Until 45 { [K]::Tap(0x11); (AppLog) -match 'flagged page took the whole screen' }
Shot 'escape'
$verdict = (Get-Content "$data\logs\watch.log" -ErrorAction SilentlyContinue | Select-String 'defender-virusalert' | Select-Object -Last 1)
Say "live scanning's verdict: $verdict"
Check 'escape-offered' $ok 'app.log: a flagged page took the whole screen; offered a way out'
# When no way out is offered: what Sentinel knows of the page and its windows.
if (-not $ok) {
  $d = (Cdp 'main' "(() => { const m = process.mainModule; const e = m.require('electron'); const o = m.require('./overlay'); const s = m.require('./watch').status(); const ws = e.BrowserWindow.getAllWindows().map((w) => w.webContents.getURL().split('/').pop().split('?')[0] + ' ' + JSON.stringify(w.getBounds()) + ' ' + w.isVisible()); return JSON.stringify({ full: o.isFullscreen(), window: s.window, current: s.current && { badge: s.current.badge, support: s.current.support }, display: e.screen.getPrimaryDisplay().bounds, ws }); })()")
  Say "  diag: $($d.value)$($d.error)"
  Get-Content "$data\logs\watch.log" -Tail 8 -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag watch.log: $_" }
}
$g = (Cdp 'guard.html' "location.search + '|' + document.hasFocus() + '|' + document.body.getAttribute('role') + '|' + document.getElementById('title').textContent").value
Check 'escape-window' ($g -match 'mode=escape') "the shield's window: $g"
Check 'escape-words' ($g -match 'support=1' -and $g -match 'trying to scare you') 'a fake virus alert gets the scare-page words'
# The page holds the keyboard; the way out takes it, so Tab and Escape reach it. Escape is "Not now".
Check 'escape-focus' ($g -match '\|true\|alertdialog\|') 'the way out has the keyboard, as an alert dialog'
# Which window has the keyboard, and what the shield's page heard.
$fg = 0; [void][K]::GetWindowThreadProcessId([K]::GetForegroundWindow(), [ref]$fg)
Say "in front before Escape: $((Get-Process -Id $fg -ErrorAction SilentlyContinue).ProcessName)"
[void](Cdp 'guard.html' "(() => { window.heard = []; document.addEventListener('keydown', (e) => window.heard.push(e.key), true); return 1; })()")
[K]::Tap(0x1B)
Start-Sleep 1
[void](Cdp 'guard.html' 'String(window.heard)')
Check 'escape-key' (Until 10 { [string](Cdp 'guard.html' '1').error -match 'no window' }) 'Escape closed it without doing anything'
[K]::Tap(0x7A)
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 5c. Any other flagged page in full screen (a video, say) gets plain words, not "fake virus alert".
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 paypal-account-verify-login.test"
Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', 'http://paypal-account-verify-login.test:47910/plain.html')"
[K]::Tap(0x7A)
$ok = Until 45 { [K]::Tap(0x11); ([regex]::Matches((AppLog), 'flagged page took the whole screen')).Count -ge 2 }
Shot 'escape-neutral'
$g = (Cdp 'guard.html' "location.search + '|' + document.body.innerText").value
Check 'escape-neutral' ($ok -and $g -match 'mode=escape' -and $g -notmatch 'support=1' -and $g -match 'A flagged page fills the screen' -and $g -notmatch 'virus alert|no real company') "the shield's window: $(([string]$g).Substring(0, [Math]::Min(200, ([string]$g).Length)))"
[K]::Tap(0x1B); Start-Sleep 1
[K]::Tap(0x7A)
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 5c2. "Did you type anything?": 5c's look-alike again, now a sign-in page with a password box (scripts/e2e-chat/signin.html,
# a harmless stand-in), then Edge closed. One calm question asks whether a password was typed there; Yes opens the
# recovery guide with the password ticked. Asked once per site, and the logs never say which.
function BoxLines { return ([regex]::Matches((Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) + '', 'typed check: the flagged page has a password box')).Count }
function AskLines { return ([regex]::Matches((AppLog), 'typed check: a flagged page with a password box was closed; asking once')).Count }
function CloseEdge { Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() } }
$boxes = BoxLines; $asks = AskLines
Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', 'http://paypal-account-verify-login.test:47910/signin.html')"
$ok = Until 60 { [K]::Tap(0x11); (BoxLines) -gt $boxes }
Say "live scanning's verdict: $(Get-Content "$data\logs\watch.log" -ErrorAction SilentlyContinue | Select-String 'paypal-account-verify-login\.test:47910/signin' | Select-Object -Last 1)"
Check 'typed-box-seen' $ok 'watch.log: the flagged page has a password box'
if (-not $ok) { Get-Content "$data\logs\watch.log" -Tail 8 -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag watch.log: $_" } }
# The warning on this PayPal look-alike leads to the real paypal.com (brands.js), not to anything made from the page.
$pb = ''
[void](Until 20 { $script:pb = [string](Cdp 'warn.html' "document.getElementById('real').textContent").value; $script:pb -ne '' })
Check 'real-site-brand' ($pb -eq 'Go to the real paypal.com') "the warning on a PayPal look-alike offers: '$pb'"
[void](Cdp 'warn.html' 'window.close(), 1')
CloseEdge
$asked = Until 30 { (AskLines) -gt $asks }
$q = ''
$shown = $asked -and (Until 20 { $script:q = [string](Cdp 'guard.html' "location.search + '|' + document.getElementById('title').textContent + '|' + document.body.innerText").value; $script:q -match 'mode=typed' })
Shot 'typed-question'
Check 'typed-asked' ($asked -and $shown -and $q -match 'happened=password' -and $q -match '\|Did you type a password on that page\?\|') "Edge closed on the flagged sign-in page: $(([string]$q).Substring(0, [Math]::Min(300, ([string]$q).Length)) -replace '\s+', ' ')"
Check 'typed-calm-words' ($q -match 'Sentinel never sees what you type' -and $q -notmatch [char]0x2014) 'it says nothing typed is seen, in plain words'
$pressed = $shown -and (Press 'Yes, I did')
$guide = ''
$opened = $pressed -and (Until 30 { $script:guide = [string](Cdp '127.0.0.1:4782' "location.pathname + location.search + '|' + Boolean((document.querySelector('[data-recover-picks] input[value=password]') || {}).checked)").value; $script:guide -match 'recover\?happened=password\|true$' })
Shot 'typed-recover'
Check 'typed-yes-recover' $opened "Yes opened the recovery guide with the password ticked: $guide"
Check 'typed-question-gone' (Until 10 { [string](Cdp 'guard.html' '1').error -match 'no window' }) 'the question closed after Yes'
# The same site again, closed again: not asked twice. Pop-up warnings set to Never in Settings meanwhile: no card and
# no notification for the flagged page, while the corner island still says it is flagged.
$boxes = BoxLines; $asks = AskLines
$quiet = Info "setWarningsLevel('quiet')"
Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', 'http://paypal-account-verify-login.test:47910/signin.html')"
$seenAgain = Until 60 { [K]::Tap(0x11); (BoxLines) -gt $boxes }
$flaggedHere = Until 20 { [string](Cdp 'overlay.html' "document.getElementById('corner').classList.contains('is-flagged')").value -eq 'True' }
Start-Sleep 5
Shot 'warnings-never'
Check 'warnings-never' ($quiet -eq 'quiet' -and $seenAgain -and $flaggedHere -and [string](Cdp 'warn.html' '1').error -match 'no window') "level $quiet; the island says flagged: $flaggedHere; no warning card: $([string](Cdp 'warn.html' '1').error -match 'no window')"
Check 'warnings-back' ((Info "setWarningsLevel('all')") -eq 'all' -and (Info 'info()').warningsLevel -eq 'all') 'Always again, read back from the app'
[void](Cdp 'warn.html' 'window.close(), 1')
CloseEdge
Start-Sleep 20
Check 'typed-once' ($seenAgain -and (AskLines) -eq $asks -and [string](Cdp 'guard.html' '1').error -match 'no window') "the box seen again: $seenAgain; asked again: $((AskLines) -ne $asks)"
Check 'typed-log-private' (-not ((AppLog) + (Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) -match 'typed check:[^\r\n]*(\.test|https?:)')) 'the logs say a box was seen and a question asked, never where'
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 5d. Your sites: a small credit union's site added (the call Live protection's form makes), then in Edge the real site
# and an address made to look like it, both mapped to a harmless local page. The real one is left alone, the copy is
# called what it is.
$r = Info "addMySite('harbourcu.test')"
Check 'my-sites-add' ((@($r) | ForEach-Object { $_.host }) -contains 'harbourcu.test') "the list: $($r | ConvertTo-Json -Compress)"
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 harbourcu.test`r`n127.0.0.1 harbourcu-secure-login.test"
function WatchLine($pattern) { return [string](Get-Content "$data\logs\watch.log" -ErrorAction SilentlyContinue | Select-String $pattern | Select-Object -Last 1) }
Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', 'http://harbourcu.test:47910/plain.html')"
$ok = Until 45 { [bool](WatchLine 'msedge \S+ .* http://harbourcu\.test:47910/') }
$real = WatchLine 'msedge \S+ .* http://harbourcu\.test:47910/'
Check 'my-sites-real-site' ($ok -and $real -notmatch ' (orange|red) ') "the real site: $real"
# A fresh Edge, as in 5c: a tab added to a window already open is not always reported as a new page.
Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', 'http://harbourcu-secure-login.test:47910/plain.html')"
$ok = Until 45 { [bool](WatchLine 'msedge (orange|red) .* http://harbourcu-secure-login\.test:47910/') }
Say "the copy: $(WatchLine 'harbourcu-secure-login\.test:47910/')"
$w = ''
$ok = $ok -and (Until 30 { $script:w = [string](Cdp 'warn.html' "document.body.innerText").value; $script:w -match 'This is not harbourcu\.test\. You usually go to harbourcu\.test' })
Shot 'my-sites-warning'
Check 'my-sites-lookalike' $ok "the warning: $($w.Substring(0, [Math]::Min(300, $w.Length)) -replace '\s+', ' ')"
# The warning is one card: no title bar, as tall as its words with nothing scrolling inside, on screen, sprung out of
# the corner island (its bottom right corner on the island's, 18 px in from the page's), and the browser keeps the
# keyboard. One gold button, and a dialog to a screen reader.
$fg = 0; [void][K]::GetWindowThreadProcessId([K]::GetForegroundWindow(), [ref]$fg)
$front = (Get-Process -Id $fg -ErrorAction SilentlyContinue).ProcessName
Check 'warning-keeps-browser-in-front' ($front -eq 'msedge') "in front while the warning shows: $front"
$f = Fit 'warn.html' 'my-sites-warning'
Check 'warning-card' $f.ok "frameless $($f.frameless), cut off or scrolling '$($f.cut)', inside $($f.view), words $($f.words) px, out of view '$($f.outOfView)', window $($f.bounds) in $($f.work)"
# Outside the card's own edge the window is clear: the page shows through its margin, no pale square around it. A
# pixel in the margin (4 px in from the window's left edge) is the page's own colour just left of the window.
$wb = [string](Cdp 'main' "(() => { const w = process.mainModule.require('electron').BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('warn.html')); if (!w) return ''; const b = w.getBounds(); return [b.x, b.y, b.width, b.height].join(','); })()").value
$clear = 'no window'
if ($wb) {
  $b = $wb -split ',' | ForEach-Object { [int]$_ }
  $png = New-Object System.Drawing.Bitmap (Get-Item $script:lastShot).FullName
  $yy = $b[1] + [int]($b[3] / 2)
  $pin = $png.GetPixel($b[0] + 4, $yy); $pout = $png.GetPixel([Math]::Max(0, $b[0] - 6), $yy)
  $png.Dispose()
  $clear = "margin $($pin.R),$($pin.G),$($pin.B) page $($pout.R),$($pout.G),$($pout.B)"
}
Check 'warning-no-square' ($wb -and [Math]::Abs($pin.R - $pout.R) + [Math]::Abs($pin.G - $pout.G) + [Math]::Abs($pin.B - $pout.B) -le 12) "the card window's margin against the page beside it: $clear"
$isl = [string](Cdp 'main' "(() => { const m = process.mainModule; const e = m.require('electron'); const p = m.require('./watch').status().window; const w = e.BrowserWindow.getAllWindows().find((x) => x.isVisible() && x.webContents.getURL().includes('warn.html')); if (!p || !w) return 'no page or no warning'; const d = e.screen.screenToDipRect(null, { x: p.x, y: p.y, width: p.w, height: p.h }); const b = w.getBounds(); const a = e.screen.getDisplayMatching(b).workArea; return [Math.round(b.x + b.width - 14 - (d.x + d.width - 18)), Math.round(b.y + b.height - 14 - (d.y + d.height - 88)), b.y + b.height >= a.y + a.height - 1 ? 'at the bottom of the screen' : 'free'].join('|'); })()").value
$d = $isl -split '\|'
Check 'warning-on-island' ($d.Count -eq 3 -and [math]::Abs([int]$d[0]) -le 2 -and ([math]::Abs([int]$d[1]) -le 2 -or $d[2] -ne 'free')) "the card's corner from the island's (x|y px, kept on screen): $isl"
$a11y = [string](Cdp 'warn.html' "document.body.getAttribute('role') + '|' + [...document.querySelectorAll('button.primary')].filter((x) => x.offsetParent).length").value
Check 'warning-dialog' ($a11y -eq 'alertdialog|1') "role and visible gold buttons: $a11y"
# The spring out of the island, photographed at fixed times in.
$n = @(70, 160, 320, 800 | ForEach-Object { Frame 'warn.html' '1' $_ "motion-warn-$('{0:D4}' -f $_)ms" })
Check 'motion-warn' (($n | Measure-Object -Minimum).Minimum -gt 0) "animations at each frame: $($n -join ', ')"
# Simple view, switched on in the app's Settings, reaches the open card: the answer and its main reason (in the
# heading) in bigger type, the other reasons and the side note left out. Then back off.
[void](Cdp '127.0.0.1:4782' "(window.SentinelSimple.set(true), 1)")
$sv = ''
$ok = Until 15 { $script:sv = [string](Cdp 'warn.html' "[document.documentElement.dataset.simple === '' ? 'simple' : 'full', getComputedStyle(document.getElementById('reasons')).display, getComputedStyle(document.getElementById('browser')).display, document.getElementById('why').textContent ? 'reason in the heading' : 'no reason'].join('|')").value; $script:sv -eq 'simple|none|none|reason in the heading' }
Shot 'warning-simple'
[void](Cdp '127.0.0.1:4782' "(window.SentinelSimple.set(false), 1)")
Check 'warning-simple' $ok "Simple view on the warning card: $sv"
# The same card in the dark look, painted in place as card.js does on load (the card window refuses navigation, so
# its query cannot be changed), photographed for review.
[void](Cdp 'warn.html' "(() => { const L = SentinelLook, q = new URLSearchParams(location.search), r = document.documentElement; q.set('theme', 'dark'); const look = L.paint(r, L.fromQuery('?' + q)); r.dataset.theme = L.scheme(look.mode); r.style.setProperty('--c', L.STATUS[r.dataset.theme][q.get('badge') || 'orange']); return r.dataset.theme; })()")
$dk = ''
$ok = Until 15 { $script:dk = [string](Cdp 'warn.html' "document.documentElement.dataset.theme + '|' + (document.getElementById('why').textContent ? 'reason in the heading' : 'no reason')").value; $script:dk -eq 'dark|reason in the heading' }
Start-Sleep 1; Shot 'warning-dark'
Check 'warning-dark' $ok "the warning card in the dark look: $dk"
# Warnings that lead to the real site: the warning offers the person's own site, and pressing it opens exactly that
# address, kept by the app when the warning was made. The browser's opening is stood in for in the main process, so
# nothing else comes to the front; the log says that it was opened, never which.
$rb = [string](Cdp 'warn.html' "(document.getElementById('realRow').hidden ? 'hidden' : 'shown') + '|' + document.getElementById('real').textContent").value
Check 'real-site-offered' ($rb -eq 'shown|Go to the real harbourcu.test') "the warning's button: $rb"
$stub = (Cdp 'main' "(() => { const s = process.mainModule.require('electron').shell; global.e2eOpened = []; global.e2eOpen = s.openExternal; s.openExternal = (u) => { global.e2eOpened.push(String(u)); return Promise.resolve(); }; return s.openExternal !== global.e2eOpen; })()").value
[void](Cdp 'warn.html' "document.getElementById('real').click(), 1")
$opened = ''
[void](Until 15 { $script:opened = [string](Cdp 'main' 'JSON.stringify(global.e2eOpened)').value; $script:opened -ne '[]' })
[void](Cdp 'main' "(() => { if (global.e2eOpen) process.mainModule.require('electron').shell.openExternal = global.e2eOpen; return 1; })()")
Check 'real-site-opens' ($stub -and $opened -eq '["https://harbourcu.test/"]' -and (AppLog) -match 'warning: opened the real site' -and (AppLog) -notmatch 'opened the real site[^\r\n]*harbourcu') "stood in: $stub; opened: $opened"
Check 'real-site-closes' (Until 10 { [string](Cdp 'warn.html' '1').error -match 'no window' }) 'the warning closed after the button'
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 5e. Before you pay: a shop's checkout. A young shop (registered 3 weeks ago) gets a calm card beside the page, found
# by its address (/checkout/) and, at another young shop, by its title alone; the next page of the first shop's checkout
# gets no second card within the hour, and a shop registered years ago gets nothing. The
# shops are harmless local pages behind a hosts mapping. Their ages are put where an earlier lookup would have left
# them (scripts/e2e-pay.js): live scanning here is fast, and fast looks nothing up.
Say (node (Join-Path $PSScriptRoot 'e2e-pay.js') "$data\sentinel.db")
# 5d's warning is still open: out of the way, so the photographs show the card.
[void](Cdp 'warn.html' 'window.close(), 1')
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 youngshop.test`r`n127.0.0.1 newshop.test`r`n127.0.0.1 oldshop.test"
function PayCard { return [string](Cdp 'overlay.html' "(document.getElementById('pay').classList.contains('is-on') ? 'on|' : 'off|') + document.getElementById('payText').textContent").value }
function PayLog { return ([regex]::Matches((Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) + '', 'before you pay: shown')).Count }
function Shop($url) {
  Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', $url)"
  [void][K]::SetCursorPos(400, 500)
}
$c = ''
$before = PayLog
Shop 'http://youngshop.test:47910/checkout/'
$ok = Until 45 { [K]::Tap(0x11); $script:c = PayCard; $script:c -match '^on\|This shop.s address was registered 3 weeks ago\. Pay with a credit card or PayPal, not a bank transfer, gift card or crypto' }
Shot 'pay-young-shop'
Check 'pay-young-checkout' ($ok -and (PayLog) -gt $before) "a young shop's /checkout/: the card '$c', watch.log says shown: $((PayLog) -gt $before)"
if (-not $ok) { Say "  diag: $(WatchLine 'youngshop\.test')"; Get-Content "$data\logs\watch.log" -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { Say "  diag watch.log: $_" } }
$before = PayLog
Shop 'http://youngshop.test:47910/order.html'
$ok = Until 45 { [bool](WatchLine 'msedge \S+ .* http://youngshop\.test:47910/order\.html') }
Start-Sleep 5
$c = PayCard
Check 'pay-young-once' ($ok -and $c -match '^off\|' -and (PayLog) -eq $before) "the next page of the same shop's checkout: checked $ok, the card '$c', shown again: $((PayLog) -ne $before)"
$before = PayLog
Shop 'http://newshop.test:47910/order.html'
$ok = Until 45 { [K]::Tap(0x11); $script:c = PayCard; $script:c -match '^on\|This shop.s address was registered 3 weeks ago' }
Check 'pay-young-by-title' ($ok -and (PayLog) -gt $before) "a young shop's page titled Secure Checkout (an address that says nothing): the card '$c'"
$before = PayLog
Shop 'http://oldshop.test:47910/checkout/'
$ok = Until 45 { [bool](WatchLine 'msedge \S+ .* http://oldshop\.test:47910/checkout/') }
Start-Sleep 5
$c = PayCard
Shot 'pay-old-shop'
Check 'pay-old-shop-nothing' ($ok -and $c -match '^off\|' -and (PayLog) -eq $before) "a shop registered 9 years ago: checked $ok, the card '$c', shown again: $((PayLog) -ne $before)"
Check 'pay-log-private' (-not ((Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) -match 'before you pay:[^\r\n]*(\.test|https?:)')) 'watch.log says the card was shown, never where'
# 5e2. Pay pause: 1b's gift card page again, now that Sentinel warned about pages and chat messages in the last hour.
# The shield's window says the one thing, without taking the keyboard from the browser; "I am buying this for myself"
# closes it, and the same site does not get it twice. Then a crypto ATM locator on another site, just after the call
# check said "Hang up" (the call the app's call page makes through its bridge): the pause names that sign.
$before = PauseLines 'a gift card page, after'
Say "Edge in front: $(FreshEdge 'http://giftshop.test:47910/gift-cards/')"
$ok = Until 45 { [K]::Tap(0x11); (PauseLines 'a gift card page, after') -gt $before }
$q = ''
$shown = $ok -and (Until 20 { $script:q = [string](Cdp 'guard.html' "location.search + '|' + document.body.innerText").value; $script:q -match 'mode=pause' })
Start-Sleep 1
Shot 'pay-pause-gift'
Say "  app.log: $(([regex]::Matches((AppLog), 'pay pause: [^\r\n]*') | ForEach-Object { $_.Value }) -join ' / ')"
Check 'pay-pause-shown' ($shown -and $q -match 'No real company, government office or bank asks to be paid in gift cards or crypto\.' -and $q -match 'Buying gift cards' -and $q -match 'call your bank on the number on the back of your card' -and $q -match 'in the last hour' -and $q -notmatch [char]0x2014) "the shield's window: $(([string]$q).Substring(0, [Math]::Min(500, ([string]$q).Length)) -replace '\s+', ' ')"
$b = (Cdp 'guard.html' "[...document.querySelectorAll('#row button')].map((x) => x.textContent).join('|')").value
Check 'pay-pause-one-button' ($b -eq 'I am buying this for myself') "buttons: $b"
$fg = 0; [void][K]::GetWindowThreadProcessId([K]::GetForegroundWindow(), [ref]$fg)
$front = (Get-Process -Id $fg -ErrorAction SilentlyContinue).ProcessName
Check 'pay-pause-no-block' ($front -eq 'msedge') "in front while the pause shows: $front"
[void](Press 'I am buying this for myself')
Check 'pay-pause-closed' (Until 10 { [string](Cdp 'guard.html' '1').error -match 'no window' }) '"I am buying this for myself" closed it'
$again = PauseLines 'a gift card page, already shown for this site'
Say "Edge in front: $(FreshEdge 'http://giftshop.test:47910/gift-cards/')"
$ok = Until 45 { [K]::Tap(0x11); (PauseLines 'a gift card page, already shown for this site') -gt $again }
Start-Sleep 3
Check 'pay-pause-once' ($ok -and [string](Cdp 'guard.html' '1').error -match 'no window') "the same site again: noticed $ok, and no window"
# The bank question (5e3) is for the call check alone: with a flagged page as the latest sign, a bank's page gets nothing.
Add-Content "$env:WINDIR\System32\drivers\etc\hosts" "`r`n127.0.0.1 riverside-bank.test`r`n127.0.0.1 hillside-bank.test`r`n127.0.0.1 meadow-bank.test`r`n127.0.0.1 giftstore.test"
function BankSeen($name) { return ([regex]::Matches((Get-Content "$data\logs\watch.log" -Raw -ErrorAction SilentlyContinue) + '', "msedge \S+ .* http://$name\.test:47910/")).Count }
function BankLines { return ([regex]::Matches((AppLog), 'pay pause: a bank page, after the call check said hang up; asked')).Count }
Say "Edge in front: $(FreshEdge 'http://riverside-bank.test:47910/plain.html')"
$ok = Until 45 { [K]::Tap(0x11); (BankSeen 'riverside-bank') -gt 0 }
Start-Sleep 3
Check 'bank-other-sign' ($ok -and (BankLines) -eq 0 -and (NoGuard)) "a bank's page after flagged pages only: checked $ok, and no window"
# The first sign of a call in this run, set as a person sets it: the call check's page in the app, one box ticked.
[void](Cdp '127.0.0.1:4782' "setTimeout(() => { location.href = '/call'; }, 50), 1")
$tick = "(() => { const b = document.querySelector('input[name=ask][value=safeaccount]'); if (!b) return 'no box'; const a = document.querySelector('[data-call-answer]'); const was = a.dataset.verdict; if (!b.checked) b.click(); return was + '>' + a.dataset.verdict; })()"
$v = ''; [void](Until 30 { $script:v = [string](Cdp '127.0.0.1:4782' $tick).value; $script:v -match '>hangup$' })
Check 'bank-call-check' ($v -match '^(hold|callback)>hangup$') "the call check in the app, Move money to safety ticked: $v"
$before = PauseLines 'a crypto page, after the call check said hang up; shown'
Say "Edge in front: $(FreshEdge 'http://coinshop.test:47910/bitcoin-atm/')"
$ok = Until 45 { [K]::Tap(0x11); (PauseLines 'a crypto page, after the call check said hang up; shown') -gt $before }
$q = ''
$shown = $ok -and (Until 20 { $script:q = [string](Cdp 'guard.html' "location.search + '|' + document.body.innerText").value; $script:q -match 'mode=pause' })
Start-Sleep 1
Shot 'pay-pause-crypto'
Check 'pay-pause-crypto-call' ($shown -and $q -match 'Sending crypto' -and $q -match 'the call check said to hang up in the last hour') "a crypto ATM locator after Hang up: $(([string]$q).Substring(0, [Math]::Min(500, ([string]$q).Length)) -replace '\s+', ' ')"
[void](Press 'I am buying this for myself')
[void](Until 10 { [string](Cdp 'guard.html' '1').error -match 'no window' })
# A wallet whose address says nothing (/home.html) and whose title says "Send Bitcoin": known by the window's title.
$before = PauseLines 'a crypto page, after the call check said hang up; shown'
Say "Edge in front: $(FreshEdge 'http://walletapp.test:47910/home.html')"
$ok = Until 45 { [K]::Tap(0x11); (PauseLines 'a crypto page, after the call check said hang up; shown') -gt $before }
$q = ''
$shown = $ok -and (Until 20 { $script:q = [string](Cdp 'guard.html' "location.search + '|' + document.body.innerText").value; $script:q -match 'mode=pause' })
Start-Sleep 1
Shot 'pay-pause-by-title'
Check 'pay-pause-by-title' ($shown -and $q -match 'Sending crypto') "a page titled Send Bitcoin at /home.html: noticed $ok, $(([string]$q).Substring(0, [Math]::Min(300, ([string]$q).Length)) -replace '\s+', ' ')"
[void](Press 'I am buying this for myself')
Check 'pay-pause-log-private' (-not ((AppLog) -match 'pay pause:[^\r\n]*(\.test|https?:)')) 'app.log says which kind of page and sign, never where'
# 5e3. The question at a bank, and Quick Assist, after the call check said "Hang up": each in the light and the dark look on
# a 1024x768 screen. The banks are a harmless local page behind hosts mappings, known as banks by their names.
[void](Until 10 { NoGuard })
$screenWas = @([Qa]::GetSystemMetrics(0), [Qa]::GetSystemMetrics(1))
if ($screenWas[0] -ne 1024 -or $screenWas[1] -ne 768) { Say "screen to 1024x768: $([Qa]::Resolution(1024, 768)) (0 is done)"; Start-Sleep 4 }
function Look($mode) { [void](Info "setLook({ mode: '$mode', at: { mode: Date.now() } })"); Start-Sleep 1 }
function GuardSays($match) {
  $script:q = ''
  $ok = Until 40 { [K]::Tap(0x11); $script:q = [string](Cdp 'guard.html' "location.search + '|' + document.documentElement.dataset.theme + '|' + [...document.querySelectorAll('#row button')].map((x) => x.textContent).join('/') + '|' + document.body.innerText").value -replace '\s+', ' '; $script:q -match $match }
  Start-Sleep 1
  return $ok
}
function InFront { $id = 0; [void][K]::GetWindowThreadProcessId([K]::GetForegroundWindow(), [ref]$id); return (Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName }
# The light round still stands on the box ticked in 5e2.
Look 'light'
foreach ($round in @('light', 'riverside-bank'), @('dark', 'hillside-bank')) {
  $mode = $round[0]; $site = $round[1]
  if ($mode -eq 'dark') { Look 'dark'; [void](Info 'callHangUp()') }
  $before = BankLines
  Say "Edge in front: $(FreshEdge "http://$site.test:47910/plain.html")"
  $ok = GuardSays 'mode=money'
  Shot "bank-question-$mode"
  $front = InFront
  Check "bank-question-$mode" ($ok -and (BankLines) -eq $before + 1 -and $q -match "\|$mode\|No/Yes\|" -and $q -match 'Did someone on the phone tell you to move money\?' -and $front -eq 'msedge') "in front: $front; the window: $q"
  $f = Fit 'guard.html' "bank-question-$mode"; Check "bank-question-fits-$mode" $f.ok "window $($f.bounds) in $($f.work)"
  [void](Press 'Yes')
  $ok = GuardSays 'Hang up\. Do not move any money\.'
  Shot "bank-yes-$mode"
  Check "bank-yes-$mode" ($ok -and $q -match '\|Got it\|' -and $q -match 'Your bank never asks you to move money to keep it safe\. It never asks you to lie to its staff\.' -and $q -match 'the number on your card') "after Yes: $q"
  $f = Fit 'guard.html' "bank-yes-$mode"; Check "bank-yes-fits-$mode" $f.ok "window $($f.bounds) in $($f.work)"
  if ($mode -eq 'light') {
    $seen = BankSeen $site
    # A page that sells gift cards, on a site that has not had the pay pause: it waits until this is closed, uncounted.
    Say "Edge in front: $(FreshEdge 'http://giftstore.test:47910/gift-cards/')"
    $ok = Until 45 { [K]::Tap(0x11); (BankSeen 'giftstore') -gt 0 }; Start-Sleep 4
    Check 'bank-yes-stays' ($ok -and [string](Cdp 'guard.html' 'document.body.innerText').value -match 'Do not move any money') "a gift card page in front: checked $ok, and what to do stays until it is closed"
  }
  [void](Press 'Got it')
  # In the light round the gift card page is still in front, and the pay pause that waited comes instead (below).
  if ($mode -eq 'dark') { Check "bank-closed-$mode" (Until 10 { NoGuard }) '"Got it" closed it' }
  if ($mode -eq 'light') {
    Check 'bank-then-pay-pause' (GuardSays 'mode=pause&kind=gift') "still on the gift card page, not opened again: $q"
    [void](Press 'I am buying this for myself'); [void](Until 10 { NoGuard })
    Say "Edge in front: $(FreshEdge "http://$site.test:47910/plain.html")"
    $ok = Until 45 { [K]::Tap(0x11); (BankSeen $site) -gt $seen }; Start-Sleep 3
    Check 'bank-once' ($ok -and (BankLines) -eq $before + 1 -and (NoGuard)) "the same bank again: checked $ok, and no window"
  }
}
foreach ($mode in 'light', 'dark') {
  Look $mode; [void](Info 'callHangUp()')
  $before = QuickLines
  $what = QuickOn
  $ok = GuardSays 'reason=call'
  Shot "quick-question-$mode"
  Check "quick-question-$mode" ($ok -and (QuickLines) -eq $before + 1 -and $q -match "\|$mode\|I use Quick Assist myself/Not now/End the connection\|" -and $q -match 'If someone you know is helping you, that is fine' -and $q -match 'Microsoft and your bank never call and ask for this') "${what}: $q"
  $f = Fit 'guard.html' "quick-question-$mode"; Check "quick-question-fits-$mode" $f.ok "window $($f.bounds) in $($f.work)"
  if ($mode -eq 'light') {
    # The bank while it runs: the bank warning alone. The program gone: the question.
    $lines = BankLines
    Say "Edge in front: $(FreshEdge 'http://meadow-bank.test:47910/plain.html')"
    $ok = GuardSays 'mode=bank'
    Shot 'bank-warning-with-quick-assist'
    Check 'bank-one-window' ($ok -and (BankLines) -eq $lines) "a bank's page while it runs: the warning, and the question not asked: $q"
    [void](Press 'End the connection')
    Check 'quick-ended' ((Until 30 { $script:q = [string](Cdp 'guard.html' "document.getElementById('title').textContent").value; $script:q -eq 'What to do now' }) -and -not (Get-Process quickassist -ErrorAction SilentlyContinue)) "ended at the person's request: '$q'"
    [void](Press 'Got it'); [void](Until 10 { NoGuard }); QuickOff
    Say "Edge in front: $(FreshEdge 'http://meadow-bank.test:47910/plain.html')"
    $ok = GuardSays 'mode=money'
    [void](Press 'No')
    Check 'bank-after-program' ($ok -and (BankLines) -eq $lines + 1 -and (Until 10 { NoGuard })) 'the program gone: the question comes, and "No" closes it'
    $what = QuickOn; Start-Sleep 20
    Check 'quick-once' ((QuickLines) -eq $before + 1 -and (NoGuard)) 'opened again after the same "Hang up": not asked twice'
    QuickOff
  } else {
    [void](Press 'I use Quick Assist myself'); Start-Sleep 1
    Shot 'quick-trust-dark'
    [void](Press 'Yes, stop asking'); [void](Until 10 { NoGuard }); QuickOff
    [void](Info 'callHangUp()'); $what = QuickOn; Start-Sleep 20
    Check 'quick-trusted' (@((Info 'info()').remoteGuard.trusted) -contains 'Quick Assist' -and (QuickLines) -eq $before + 1 -and (NoGuard)) '"I use Quick Assist myself": a new "Hang up" and a new start, and nothing is asked'
    QuickOff
  }
}
Check 'bank-log-private' (-not ((AppLog) -match 'pay pause:[^\r\n]*(\.test|-bank|https?:)')) 'app.log says a bank page was asked about, never which'
[void](Info 'forgetTrustedRemote()'); Look 'auto'
if ($screenWas[0] -ne 1024 -or $screenWas[1] -ne 768) { [void][Qa]::Resolution($screenWas[0], $screenWas[1]); Start-Sleep 4 }

# 5f. Your week: what sections 2 to 5e did reaches the week, as numbers only. The app counts chat messages, the stopped
# command, the wallet swap and AnyDesk's download on this computer and hands them over (week() hands them over at once);
# live scanning's pages and the look-alike of 5d are counted by the scanner. Asked before section 6 ends the app.
$cs = (Info 'info()')
$seenChat = $cs.chatSafety.seen.discord.checked + $cs.chatSafety.seen.roblox.checked + $cs.textSafety.seen.checked
$w = Info 'week()'
$c = $w.weeks[-1].counts
Say "  your week: $($c | ConvertTo-Json -Compress) caught $($w.weeks[-1].caught): $($w.weeks[-1].headline) / $($w.weeks[-1].biggest)"
Check 'week-app-counts' ($c.commands_stopped -ge 1 -and $c.wallet_swaps -ge 1 -and $c.files_checked -ge 1 -and $c.chat_checked -ge $seenChat -and $c.chat_flagged -ge 3) "stopped $($c.commands_stopped), wallet swaps $($c.wallet_swaps), files checked $($c.files_checked), chat checked $($c.chat_checked) (the app saw $seenChat) and flagged $($c.chat_flagged)"
Check 'week-live-counts' ($c.live_links -ge 3 -and $c.live_flagged -ge 2 -and $c.lookalikes -ge 1) "live links $($c.live_links), flagged $($c.live_flagged), look-alikes $($c.lookalikes)"
Check 'week-biggest' ($w.weeks[-1].biggest -match 'wallet address') "biggest catch: $($w.weeks[-1].biggest)"
Check 'week-numbers-only' (-not (($w | ConvertTo-Json -Depth 6) -match 'AnyDesk|1A1zP1|harbourcu|powershell|https?:')) 'the week holds no file, address, command or link'
# 5g. Check something on screen: the shortcut (Windows key + Alt + S) over Edge showing a scam text with a link and a
# callback number, and a QR code to a listed scam (made here with another encoder, as verify-web's codes are). A box
# is drawn over them with the mouse, and the verdict card names all three. Then the shortcut again, and Escape.
python -m pip install --quiet --disable-pip-version-check qrcode pillow 2>&1 | Out-Null
python -c "import qrcode, sys; qrcode.make(sys.argv[1], box_size=6, border=4).save(sys.argv[2])" 'https://paypa1-secure-login.com/account' (Join-Path $PSScriptRoot 'e2e-chat\snip-qr.png')
Say "QR code made: $(Test-Path (Join-Path $PSScriptRoot 'e2e-chat\snip-qr.png'))"
function SnipKey { [K]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [K]::Tap(0x53); [K]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); [K]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero) }
function SnipGone { return [string](Cdp 'snip.html' '1').error -match 'no window' }
function SnipLines { return ([regex]::Matches((AppLog), 'check on screen: ')).Count }
$s = (Info 'info()').snip
Check 'snip-shortcut' ($s.enabled -and $s.registered -and $s.key -eq 'Super+Alt+S') "on by default, its shortcut registered: $($s | ConvertTo-Json -Compress -Depth 3)"
# Nothing else over the page: 5d's warning is put away, and a fresh Edge profile offers no "Restore pages".
[void](Cdp 'warn.html' "window.sentinelDesktop.warnAction('close'), 1")
# 5e's shop is still open in another Edge, and Front would pick it: FreshEdge closes it first.
Say "Edge in front: $(FreshEdge '--no-first-run', '--no-default-browser-check', '--start-maximized', "--user-data-dir=$env:RUNNER_TEMP\snip-profile", 'http://127.0.0.1:47910/snip.html')"
Start-Sleep 2
# Where the page is on screen, as Windows describes it to screen readers.
$A = [Windows.Automation.AutomationElement]
$doc = $A::FromHandle([K]::GetForegroundWindow()).FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Document)))
$at = $(if ($doc) { $doc.Current.BoundingRectangle } else { $null })
Say "the page on screen: $at"
SnipKey
$open = Until 20 { (Cdp 'snip.html' 'document.readyState').value -eq 'complete' }
Start-Sleep 1
Shot 'snip-sheet'
Check 'snip-opens' $open 'the shortcut opened the sheet over the screen'
if (-not $open) { (AppLog) -split "`n" | Select-String 'check on screen' | Select-Object -Last 5 | ForEach-Object { Say "  diag app.log: $_" } }
if ($open -and $at) {
  $x1 = [int]$at.X + 8; $y1 = [int]$at.Y + 8
  $x2 = [int]([Math]::Min($at.X + 740, $at.X + $at.Width - 10)); $y2 = [int]([Math]::Min($at.Y + 300, $at.Y + $at.Height - 10))
  [void][K]::SetCursorPos($x1, $y1); Start-Sleep -Milliseconds 300
  [K]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  for ($i = 1; $i -le 12; $i++) { [void][K]::SetCursorPos([int]($x1 + ($x2 - $x1) * $i / 12), [int]($y1 + ($y2 - $y1) * $i / 12)); Start-Sleep -Milliseconds 40 }
  [K]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Say "box drawn from $x1,$y1 to $x2,$y2"
  $card = ''
  $ok = Until 60 { $script:card = [string](Cdp 'snip.html' "(() => { const c = document.getElementById('card'); return c.dataset.level + '|' + c.dataset.pending + '|' + c.innerText.replace(/\s+/g, ' '); })()").value; $script:card -match '^danger\|\|' }
  Start-Sleep 1
  Shot 'snip-verdict'
  Check 'snip-verdict' $ok "the card: $($card.Substring(0, [Math]::Min(600, $card.Length)))"
  Check 'snip-finds-message' ($card -match 'This message (looks like|may be) a scam') 'the text itself is judged a scam'
  Check 'snip-finds-qr' ($card -match 'The QR code leads to a dangerous site: paypa1-secure-login\.com') 'the QR code was read and its link checked'
  Check 'snip-finds-phone' ($card -match 'A number to call back: [^|]*876') 'the callback number is named'
  # Only the screen check's own lines: 5d's download from the same look-alike site is logged by name, as it should be.
  $snipLog = ((AppLog) -split "`n" | Select-String 'check on screen') -join ' / '
  Check 'snip-log-private' ($snipLog -and $snipLog -notmatch 'redeliver|paypa1|555-0142') "app.log says only that a check happened: $snipLog"
  [K]::Tap(0x1B)
  Check 'snip-escape-card' (Until 10 { SnipGone }) 'Escape put the verdict away'
} else { Check 'snip-verdict' $false 'no sheet, or the page was not found on screen' }
# Escape before a box is drawn: nothing is read.
$lines = SnipLines
SnipKey
$open = Until 20 { (Cdp 'snip.html' 'document.readyState').value -eq 'complete' }
Start-Sleep 1
[K]::Tap(0x1B)
Check 'snip-escape' ($open -and (Until 10 { SnipGone }) -and (SnipLines) -eq $lines) "opened: $open; Escape closed it and nothing was read"
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 6. Parent lock, through the app's own window (the same calls its Parent lock panel makes).
$r = Info "lockSet('2468')"
Check 'lock-set' ($r.set -and $r.locked) "set with a PIN: $($r | ConvertTo-Json -Compress)"
$r = Cdp '127.0.0.1:4782' 'window.sentinelDesktop.setChatSafety(false)'
Check 'lock-refuses' ($r.error -match 'Locked by a parent') "chat safety off without the PIN: $($r.error)"
Check 'lock-kept-on' ((Info 'info()').chatSafety.enabled -eq $true) 'chat safety is still on'
$r = Cdp '127.0.0.1:4782' 'window.sentinelDesktop.setWalletGuard(false)'
Check 'lock-wallet-guard' ($r.error -match 'Locked by a parent' -and (Info 'info()').walletGuard -eq $true) "wallet guard off without the PIN: $($r.error)"
$r = Cdp '127.0.0.1:4782' "window.sentinelDesktop.lockUnlock('1357')"
Check 'lock-wrong-pin' ($r.error -match 'Wrong PIN') "a wrong PIN: $($r.error)"
$r = Info "lockUnlock('2468')"
Check 'lock-unlock' ($r.set -and -not $r.locked) 'the right PIN opens it'
Check 'lock-record' (($r.record | ForEach-Object { $_.text }) -contains 'Tried to switch chat safety off without the PIN') "record: $(($r.record | ForEach-Object { $_.text }) -join '; ')"
$r = Info 'setChatSafety(false)'
Check 'lock-open-switch' ($r.enabled -eq $false) 'chat safety off with the lock open'
[void](Info 'setChatSafety(true)')
[void](Info 'lockRelock()')
# Ended from Task Manager while locked: the parent's record says so at the next start.
Start-Sleep 2
Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue; Start-Sleep 3
[void](StartSentinel); Start-Sleep 10
$r = Info "lockUnlock('2468')"
Check 'lock-stopped-without-pin' (($r.record | ForEach-Object { $_.text }) -match 'stopped without the PIN') "record after being ended: $(($r.record | ForEach-Object { $_.text }) -join '; ')"
# The parent lock from section 6 comes off first: pairing another account would need its PIN.
[void](Info "lockUnlock('2468')"); [void](Info 'lockRemove()')

# 7. The browser checkup and "Check my texts", as the app's own pages show them, signed in to this computer's
# account. A Vivaldi profile laid out as Vivaldi keeps it: three add-ons from the store, and one loaded from a folder
# that can read every site and its cookies. The flagged one is listed; the three clean ones fold behind one line.
$viv = "$env:LOCALAPPDATA\Vivaldi\User Data\Default"
New-Item -ItemType Directory -Force $viv | Out-Null
[IO.File]::WriteAllText("$viv\Preferences", '{"profile":{"name":"Checkup e2e"}}')
$crx = 'https://clients2.google.com/service/update2/crx'
$addons = @{
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = @{ location = 1; manifest = @{ name = 'Dark Reader E2E'; version = '1'; update_url = $crx; permissions = @('storage') } }
  bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb = @{ location = 1; manifest = @{ name = 'Tab Notes E2E'; version = '1'; update_url = $crx; permissions = @('storage') } }
  cccccccccccccccccccccccccccccccc = @{ location = 1; manifest = @{ name = 'Word Count E2E'; version = '1'; update_url = $crx; permissions = @('storage') } }
  dddddddddddddddddddddddddddddddd = @{ location = 4; path = "$env:RUNNER_TEMP\coupon-e2e"; manifest = @{ name = 'Coupon Helper E2E'; version = '1'; permissions = @('cookies'); host_permissions = @('<all_urls>') } }
}
[IO.File]::WriteAllText("$viv\Secure Preferences", (@{ extensions = @{ settings = $addons } } | ConvertTo-Json -Depth 8 -Compress))
$r = Cdp '127.0.0.1:4782' "(async () => { const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((x) => x.status); const a = { email: 'checkup-e2e@example.com', password: 'Checkup-Sentinel-2026!' }; return [await post('/api/v1/auth/signup', Object.assign({ firstName: 'Alex', ageConfirmed: true, termsAccepted: true }, a)), await post('/api/v1/auth/login', a)].join(','); })()"
Check 'app-signed-in' ($r.value -match ',200$') "sign-up, sign-in: $($r.value)"
[void](Cdp '127.0.0.1:4782' "(location.href = '/app/checkup', 1)")
$ok = Until 30 { (Cdp '127.0.0.1:4782' "(() => { const b = document.querySelector('[data-run-checkup]'); if (b) b.click(); return Boolean(b); })()").value -eq $true }
$c = ''
$ok = $ok -and (Until 90 { $script:c = (Cdp '127.0.0.1:4782' "(() => { const p = [...document.querySelectorAll('[data-checkup-out] .panel')].find((x) => (x.querySelector('h2') || {}).textContent === 'Vivaldi'); if (!p) return ''; const d = p.querySelector('details[data-clean-addons]'); const names = (els) => [...els].map((b) => b.textContent).sort().join('/'); return [d ? d.querySelector('summary').textContent.trim() : 'no fold', d && d.open ? 'open' : 'closed', names([...p.querySelectorAll('ul.list b')].filter((b) => !b.closest('details'))), d ? names(d.querySelectorAll('b')) : '', /and you can add it back/.test(document.querySelector('[data-checkup-out]').textContent)].join('|'); })()").value; [bool]$script:c })
Shot 'checkup'
Check 'checkup-folds-clean-addons' ($ok -and $c -eq '3 more add-ons, nothing to look at|closed|Coupon Helper E2E|Dark Reader E2E/Tab Notes E2E/Word Count E2E|true') "Vivaldi: $c"
[void](Cdp '127.0.0.1:4782' "(location.href = '/app/settings', 1)")
$t = ''
$ok = Until 30 { $script:t = (Cdp '127.0.0.1:4782' "(document.getElementById('text-safety') || {}).textContent || ''").value; $script:t -match 'left-to-right' }
Check 'texts-english-only' ($ok -and $t -match 'English scam texts' -and $t -match 'English texts for now' -and $t -match 'left-to-right') "Check my texts panel: $(([string]$t).Substring(0, [Math]::Min(200, ([string]$t).Length)))"

# 4c, seen in the app (signed in since 7; the restart before it emptied the list): a Discord installer someone
# uploaded to a Discord chat arrives, and Recent downloads lists it as a fake, with the real site named.
# The account signed in for the checkup (above) is new, so download protection is off for it (a Pro feature): it is
# given Pro too, and download protection started again.
Say (node (Join-Path $PSScriptRoot 'e2e-pro.js') "$data\sentinel.db")
[void](Cdp 'main' "(process.mainModule.require('./downloads').restart(), 1)")
$ok = Until 30 { (Cdp 'main' "process.mainModule.require('./downloads').status().active").value -eq $true }
Say "download protection for the new account: $((Cdp 'main' "JSON.stringify(process.mainModule.require('./downloads').status())").value)"
Arrive 'DiscordSetup.exe' 'https://cdn.discordapp.com/attachments/1180000000000000000/1190000000000000000/DiscordSetup.exe' 'https://discord.com/channels/@me'
[void](Until 90 { (AppLog) -match 'download source: DiscordSetup\.exe not from Discord.s own site' })
[void](Cdp '127.0.0.1:4782' "(location.href = '/app/protection#downloads', 1)")
if (-not (Until 60 { (Cdp '127.0.0.1:4782' "(document.getElementById('downloads') || {}).textContent || ''").value -match 'Possible fake installer' })) {
  Say "  the app shows: $((Cdp '127.0.0.1:4782' "location.href + ' | ' + document.body.innerText.slice(0, 300)").value)"
}
[void](Cdp '127.0.0.1:4782' "(document.getElementById('downloads').scrollIntoView(), 1)"); Start-Sleep 1
Shot 'download-source'
$t = [string](Cdp '127.0.0.1:4782' "(document.getElementById('downloads') || {}).innerText || ''").value
Check 'download-source-listed' ($t -match 'Possible fake installer' -and $t -match 'This says it is Discord, but it came from cdn\.discordapp\.com, not discord\.com\. Get Discord from discord\.com\.') "Recent downloads: $(($t.Substring(0, [Math]::Min(300, $t.Length))) -replace '\s+', ' ')"

# 7b. Your sites, in Settings: a site added with the form is listed as added by you (5d proves the warning).
[void](Cdp '127.0.0.1:4782' "(location.href = '/app/settings#my-sites', 1)")
$ok = Until 30 { (Cdp '127.0.0.1:4782' "Boolean(document.querySelector('[data-my-sites-add]'))").value -eq $true }
[void](Cdp '127.0.0.1:4782' "(() => { const f = document.querySelector('[data-my-sites-add]'); f.elements.host.value = 'harbourcu.test'; f.requestSubmit(); return 1; })()")
$s = ''
$ok = $ok -and (Until 30 { $script:s = [string](Cdp '127.0.0.1:4782' "(document.getElementById('my-sites') || {}).innerText || ''").value; $script:s -match 'harbourcu\.test\s+Added by you' })
[void](Cdp '127.0.0.1:4782' "(document.getElementById('my-sites').scrollIntoView(), 1)"); Start-Sleep 1
Shot 'my-sites'
Check 'my-sites-added' $ok "Your sites panel: $($s.Substring(0, [Math]::Min(300, $s.Length)) -replace '\s+', ' ')"

# 7c. "Scan with Sentinel" in the right-click menu for files: registered for this Windows user by the installed app,
# and its own command line, run as Explorer runs it on a harmless file, opens the file scan with the verdict.
$menuKey = 'HKCU:\Software\Classes\*\shell\SentinelScan'
$menuLabel = [string](Get-ItemProperty -LiteralPath $menuKey -ErrorAction SilentlyContinue).'(default)'
$menuCmd = [string](Get-ItemProperty -LiteralPath "$menuKey\command" -ErrorAction SilentlyContinue).'(default)'
Check 'menu-registered' ($menuLabel -eq 'Scan with Sentinel' -and $menuCmd -eq "`"$exe`" `"--scan-file=%1`"") "label '$menuLabel', command '$menuCmd'"
$menuFile = Join-Path $env:RUNNER_TEMP 'right click e2e\Shopping list.txt'
New-Item -ItemType Directory -Force (Split-Path $menuFile) | Out-Null
[IO.File]::WriteAllText($menuFile, "Milk`r`nBread`r`nApples`r`n")
if ($menuCmd -match '^"([^"]+)"\s+(.+)$') { Start-Process -FilePath $Matches[1] -ArgumentList $Matches[2].Replace('%1', $menuFile) }
$v = ''
$ok = Until 60 { $script:v = [string](Cdp '127.0.0.1:4782' "location.pathname + '|' + ((document.querySelector('[data-out] [data-result]') || {}).innerText || '').replace(/\s+/g, ' ')").value; $script:v -match '^/app/check\|.*Shopping list\.txt' }
Shot 'right-click-verdict'
Check 'menu-scan-verdict' $ok "the app shows: $($v.Substring(0, [Math]::Min(300, $v.Length)))"
Check 'menu-log-private' ((AppLog) -match 'right-click menu: a file was handed over' -and (AppLog) -notmatch 'Shopping list') 'app.log says a file was handed over, not which'
$r = Info 'setScanMenu(false)'
$off = -not (Test-Path -LiteralPath $menuKey)
$r = Info 'setScanMenu(true)'
Check 'menu-switch' ($off -and (Test-Path -LiteralPath "$menuKey\command") -and $r.enabled) "off took it out of the menu: $off; on put it back: $(Test-Path -LiteralPath "$menuKey\command")"

# 8. Signing out: it ends the session (and the window the checks drive), so it comes last.
[void](Info "lockSet('2468')"); [void](Info "lockUnlock('2468')")
$em = "e2e-lock-$(Get-Random)@example.com"
$r = Cdp '127.0.0.1:4782' "(async () => { const post = (u, b) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((x) => x.status); return (await post('/api/v1/auth/signup', { email: '$em', password: 'Quiet-river-lock-7Kq2', firstName: 'Ada', ageConfirmed: true, termsAccepted: true })) + ' ' + (await post('/api/v1/auth/login', { email: '$em', password: 'Quiet-river-lock-7Kq2' })); })()"
[void](Cdp '127.0.0.1:4782' "location.href = '/app'; 1")
$paired = Until 40 { [bool](Info 'info()').pairedUserId }
Check 'signout-paired' $paired "signed in to the web app and paired (signup and sign-in: $($r.value))"
[void](Info 'lockRelock()')
# The button answers only once the app has finished starting (a restarted scanner took 18 s once): it is pressed
# until it asks to be pressed again, then pressed again, and the answer is waited for.
$click = "(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let b = null; for (let i = 0; i < 30; i++) { b = document.querySelector('[data-signout]'); if (b) { b.click(); await wait(300); if (b.getAttribute('aria-label') === 'Press again to sign out') break; } await wait(500); } b.click(); for (let i = 0; i < 20 && location.pathname.startsWith('/app') && !document.querySelector('.toast'); i++) await wait(500); return location.pathname + '|' + [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' / '); })()"
$r = (Cdp '127.0.0.1:4782' $click).value
$me = (Cdp '127.0.0.1:4782' "fetch('/api/v1/auth/me').then((x) => x.status)").value
Check 'signout-locked' ($r -match '^/app[^|]*\|.*Still signed in\. Locked by a parent' -and $me -eq 200 -and [bool](Info 'info()').pairedUserId) "locked: '$r', web app session $me"
[void](Info "lockUnlock('2468')")
[void](Cdp '127.0.0.1:4782' $click)
Check 'signout-open' (Until 20 { -not (Info 'info()').pairedUserId }) 'with the lock open, signing out goes through'
[void](Info 'lockRemove()')

# 8b. "Scan with Sentinel" signed out (7c was signed in): the same command on a harmless file is checked on this
# computer and its verdict shown in a small window of its own within seconds, nothing handed to the account's scan,
# and the log names neither the file nor its folder.
$handed = ([regex]::Matches((AppLog), 'right-click menu: a file was handed over')).Count
# The list of known harmful files, as on a computer that has downloaded it: with none, the answer is "Partly checked".
$standIn = Join-Path $env:TEMP 'listed stand-in.txt'; [IO.File]::WriteAllText($standIn, 'harmless')
Say (node (Join-Path $PSScriptRoot 'e2e-fingerprint.js') "$data\sentinel.db" $standIn)
$outFile = Join-Path $env:RUNNER_TEMP 'signed out e2e\Packing list.txt'
New-Item -ItemType Directory -Force (Split-Path $outFile) | Out-Null
[IO.File]::WriteAllText($outFile, "Socks`r`nToothbrush`r`nCharger`r`n")
$signedOut = -not (Info 'info()').pairedUserId
$asked = Get-Date
if ($menuCmd -match '^"([^"]+)"\s+(.+)$') { Start-Process -FilePath $Matches[1] -ArgumentList $Matches[2].Replace('%1', $outFile) }
$v = ''
$ok = Until 20 { $script:v = [string](Cdp 'filescan.html' "[document.getElementById('label').textContent, document.getElementById('name').textContent, document.getElementById('lead').textContent, document.getElementById('where').textContent].join('|')").value; $script:v -match '^No threats found\|Packing list\.txt' }
$took = [int]((Get-Date) - $asked).TotalSeconds
Start-Sleep 1
Shot 'right-click-signed-out'
Check 'menu-offline-verdict' ($signedOut -and $ok -and $v -match 'found nothing harmful' -and $v -match 'The file stayed on this computer. Only its fingerprint was compared') "signed out: $signedOut; after $took s the window shows: $v"
# The workflow turns Defender's real-time protection off for this job: no antimalware provider answers, and the
# answer says so. (The qa job turns it on and proves the Windows check answers.)
$rtp = try { (Get-MpComputerStatus).RealTimeProtectionEnabled } catch { $null }
Check 'menu-offline-windows-off' ($rtp -eq $false -and $v -match "Windows' own virus check was not available, so only Sentinel's checks ran\.") "Defender real-time: $rtp (must be off); the window shows: $v"
$log = AppLog
Check 'menu-offline-log-private' ($log -match 'right-click menu: a file was checked on this computer \(signed out\)' -and $log -match 'right-click menu: No threats found' -and $log -notmatch 'Packing list' -and $log -notmatch 'signed out e2e' -and ([regex]::Matches($log, 'right-click menu: a file was handed over')).Count -eq $handed) "app.log says a file was checked here and the answer, not which file; handed to the account scan again: $(([regex]::Matches($log, 'right-click menu: a file was handed over')).Count - $handed)"
[void](Cdp 'filescan.html' "(document.getElementById('close').click(), 1)")
Check 'menu-offline-done' (Until 10 { [bool](Cdp 'filescan.html' '1').error }) 'Done closes the result window'

if ($pages) { Stop-Process -Id $pages.Id -Force -ErrorAction SilentlyContinue }
# The app under test is still this commit's build: a release published during the run is not installed over it
# (SENTINEL_NO_UPDATE, set by desktop-e2e.yml). Without it, every release failed every branch's run part way.
$up = (Info 'info()').update
$now = (Get-Item $exe).VersionInfo.ProductVersion
Check 'no-self-update' ($up.status -eq 'current' -and [version]$now -eq [version]$built) "built $built, installed now $now, updater: $($up.status) $($up.version)"
Say '--- app.log'; Get-Content "$data\logs\app.log" -ErrorAction SilentlyContinue | Select-Object -Last 60 | ForEach-Object { Say "  $_" }
# 9. Uninstalling takes "Scan with Sentinel" out of the right-click menu. The uninstaller hands itself to a copy in
# the temp folder, so its end is waited for by the key going.
Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue; Start-Sleep 3
Start-Process (Join-Path (Split-Path $exe) 'Uninstall Sentinel.exe') -ArgumentList '/S' -Wait
Check 'menu-uninstall' (Until 60 { -not (Test-Path -LiteralPath $menuKey) }) "the key after uninstall: $(Test-Path -LiteralPath $menuKey); Sentinel.exe left: $(Test-Path $exe)"
Say "checks failed: $failed"
exit [int]($failed -gt 0)
