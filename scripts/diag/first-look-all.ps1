# Every arm in turn, a fresh Edge and a fresh reader each time, order rotated so no arm always goes first.
$arms = @(@('no','BelowNormal'), @('yes','BelowNormal'), @('no','Normal'), @('yes','Normal'))
for ($i = 0; $i -lt 6; $i++) {
  for ($k = 0; $k -lt 4; $k++) {
    $a = $arms[($i + $k) % 4]
    Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep 1
    Start-Process msedge -ArgumentList '--no-first-run', '--start-maximized', '"https://duckduckgo.com/?q=paypal+login+help&ia=web"'
    Start-Sleep 10
    $out = & powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\first-look.ps1" -Warm $a[0] -Priority $a[1] 2>&1
    "ROUND $i warm=$($a[0]) $($a[1]) $out"
  }
}
