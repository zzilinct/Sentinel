# The Windows app and the browser add-on in one browser, on a GitHub-hosted desktop only (never a person's computer):
# installs the app built from this commit, switches live scanning on, gives the test computer Pro, and hands over to
# scripts/live-both.js, which drives a real Chrome with the add-on. -Hands: what that script cannot do itself (the
# screen as a person sees it, the wheel, which window is in front), one command a line on standard input.
param([string]$Installer = '', [string]$Out = 'e2e', [switch]$Hands)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class H {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
}
"@
[H]::SetProcessDPIAware() | Out-Null
$data = "$env:APPDATA\Sentinel"
$exe = "$env:LOCALAPPDATA\Programs\Sentinel\Sentinel.exe"

function StartApp([bool]$live) {
  New-Item -ItemType Directory -Force $data | Out-Null
  $file = "$data\settings.json"
  $s = if (Test-Path $file) { Get-Content $file -Raw | ConvertFrom-Json } else { New-Object PSObject }
  foreach ($p in @{ liveScanning = $live; autoScan = $live; openAtLogin = $false }.GetEnumerator()) { $s | Add-Member -NotePropertyName $p.Key -NotePropertyValue $p.Value -Force }
  [IO.File]::WriteAllText($file, ($s | ConvertTo-Json -Depth 12))
  Start-Process $exe -ArgumentList '--hidden'
  for ($i = 0; $i -lt 90; $i++) { Start-Sleep 2; try { if ((Invoke-WebRequest 'http://127.0.0.1:47821/api/v1/auth/config' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { return $true } } catch { } }
  return $false
}

if ($Hands) {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $w = $line.Split(' ', 2); $answer = 'ok'
    try {
      switch ($w[0]) {
        'shot' {
          $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
          $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
          $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
          $bmp.Save($w[1], [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
        }
        'point' { $p = $w[1].Split(' '); [H]::SetCursorPos([int]$p[0], [int]$p[1]) | Out-Null; [H]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero) }
        'wheel' { for ($i = 0; $i -lt [int]$w[1]; $i++) { [H]::mouse_event(0x0800, 0, 0, -120, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60 } }
        'front' {
          # A tap of Alt first: Windows only lets a program that just had input bring a window forward.
          $h = (Get-Process -Id ([int]$w[1])).MainWindowHandle
          [H]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [H]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
          [H]::ShowWindow($h, 3) | Out-Null; [H]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 400
          $now = [uint32]0; [H]::GetWindowThreadProcessId([H]::GetForegroundWindow(), [ref]$now) | Out-Null
          $answer = "front $now"
        }
        'quit' { Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue }
        'start' { $answer = "started $(StartApp ($w[1] -eq 'live'))" }
      }
    } catch { $answer = "failed $($_.Exception.Message)" }
    [Console]::Out.WriteLine($answer.Replace("`r", ' ').Replace("`n", ' '))
  }
  exit 0
}

New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
Start-Process $Installer -ArgumentList '/S' -Wait
$env:SENTINEL_LINK_DUMP = "$Out\links.jsonl"
$env:SENTINEL_OVERLAY_TRACE = "$Out\frames.txt"
Write-Output "app: $((Get-Item $exe).VersionInfo.ProductVersion), up: $(StartApp $true)"
Start-Sleep 20
Write-Output (node (Join-Path $PSScriptRoot 'e2e-pro.js') "$data\sentinel.db")
Stop-Process -Name Sentinel -Force -ErrorAction SilentlyContinue; Start-Sleep 3
Write-Output "up again: $(StartApp $true)"
# A fresh install's threat lists take a while to import, and verdicts come late meanwhile.
for ($i = 0; $i -lt 40; $i++) { if (Select-String -Path "$data\logs\server.log" -Pattern 'name index ready' -Quiet -ErrorAction SilentlyContinue) { break }; Start-Sleep 5 }
$env:SENTINEL_HEADED = '1'
node (Join-Path $PSScriptRoot 'live-both.js') --out $Out
exit $LASTEXITCODE
