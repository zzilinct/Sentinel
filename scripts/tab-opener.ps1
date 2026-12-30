# The other program of scripts/live-glue.ps1 -Mode tab, on the test desktop only: a small window in the corner with one button.
# A click on it opens the link in the file it was given ("program|arguments"), as a mail program or a chat opens one.
param([string]$File)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'; $form.TopMost = $true; $form.StartPosition = 'Manual'; $form.ShowInTaskbar = $false
$form.Size = New-Object System.Drawing.Size(120, 60); $form.Location = New-Object System.Drawing.Point(($area.Right - 120), ($area.Bottom - 60))
$button = New-Object System.Windows.Forms.Button
$button.Dock = 'Fill'; $button.Text = 'Open'
$button.Add_Click({ $exe, $rest = (Get-Content -Raw $File).Trim() -split '\|', 2; Add-Content "$File.log" "$(Get-Date -Format HH:mm:ss.fff) $rest"; Start-Process $exe -ArgumentList $rest })
$form.Controls.Add($button)
[System.Windows.Forms.Application]::Run($form)
