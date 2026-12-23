# One first look at a browser by a fresh reader process, each step timed. Temporary: see wip/r1230-firstread.
param([string]$Warm = 'no', [string]$Priority = 'BelowNormal')
$ErrorActionPreference = 'Stop'
(Get-Process -Id $PID).PriorityClass = $Priority
$t = [Diagnostics.Stopwatch]::StartNew(); $s = [ordered]@{}
function Mark($n) { $s[$n] = [int]$t.ElapsedMilliseconds; $t.Restart() }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$A = [System.Windows.Automation.AutomationElement]; $VP = [System.Windows.Automation.ValuePattern]
$D = [System.Windows.Automation.TreeScope]::Descendants
$omni = New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'OmniboxViewViews')
$docCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
Mark 'load'
Add-Type -Namespace X -Name W -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string n);'
Mark 'compile'
if ($Warm -eq 'yes') { $tray = [X.W]::FindWindow('Shell_TrayWnd', $null); [void]$A::FromHandle($tray).FindFirst($D, $omni) }
Mark 'warm'
$h = (Get-Process msedge | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1).MainWindowHandle
Mark 'window'
$root = $A::FromHandle($h); Mark 'fromHandle'
$o = $root.FindFirst($D, $omni); Mark 'omnibox'; $s['omniboxFound'] = [bool]$o
$n = 0
do {
  $n++; $url = $null
  foreach ($d in $root.FindAll($D, $docCond)) { try { if (-not $d.Current.IsOffscreen) { $url = $d.GetCurrentPattern($VP::Pattern).Current.Value } } catch { } }
  if ($n -eq 1) { Mark 'docs1' }
  if (-not $url) { Start-Sleep -Milliseconds 300 }
} while (-not $url -and $n -lt 40)
Mark 'docsRest'; $s['tries'] = $n
$s | ConvertTo-Json -Compress
