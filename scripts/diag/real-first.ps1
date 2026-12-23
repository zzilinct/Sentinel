# The installed app's first look at Edge, with what the whole computer did each second. Temporary.
$Out = "$PWD\out"; New-Item -ItemType Directory -Force $Out | Out-Null
$setup = (Get-ChildItem dist -Filter *.exe | Where-Object { $_.Name -notmatch 'blockmap|portable' } | Select-Object -First 1).FullName
Start-Process $setup -ArgumentList '/S' -Wait
$data = "$env:APPDATA\Sentinel"; New-Item -ItemType Directory -Force $data | Out-Null
[IO.File]::WriteAllText("$data\settings.json", '{"liveScanning":true,"autoScan":true,"openAtLogin":false}')
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"
$counters = Start-Process typeperf -ArgumentList '"\Processor(_Total)\% Processor Time" "\PhysicalDisk(_Total)\Avg. Disk Queue Length" "\Memory\Pages Input/sec" "\Memory\Available MBytes" -si 1' -RedirectStandardOutput "$Out\counters.txt" -PassThru -WindowStyle Hidden
Start-Process $exe -ArgumentList '--hidden'; Start-Sleep 40
$top = Start-Job { $was = @{}; for ($i = 0; $i -lt 45; $i++) { $now = Get-Process; $l = $now | ForEach-Object { $d = $_.CPU - $was[$_.Id]; $was[$_.Id] = $_.CPU; [pscustomobject]@{ n = $_.ProcessName; d = $d } } | Sort-Object d -Descending | Select-Object -First 5; "$([DateTime]::UtcNow.ToString('HH:mm:ss.f')) " + (($l | ForEach-Object { "$($_.n) $([math]::Round($_.d, 2))" }) -join ', '); Start-Sleep -Milliseconds 700 } }
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class K { [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }'
Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '"https://duckduckgo.com/?q=paypal+login+help&ia=web"'
Start-Sleep 12
$p = Get-Process msedge | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) { [K]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }
[K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
Start-Sleep 20
Get-ChildItem $data -Recurse -Filter watch.log | Select-Object -First 1 | ForEach-Object { Get-Content $_.FullName -TotalCount 14 | ForEach-Object { "WATCH $_" } }
Receive-Job $top | ForEach-Object { "TOP $_" }
$counters | Stop-Process -Force
Get-Content "$Out\counters.txt" | Select-Object -Last 36 | ForEach-Object { "PERF $_" }
