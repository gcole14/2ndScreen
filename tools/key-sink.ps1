# Stand-in for a game: a small window that logs every key it receives to a
# file, so we can check the deck's keystrokes arrive while this stays focused.
param([string]$Log = "$PSScriptRoot\key-sink.log")
Add-Type -AssemblyName System.Windows.Forms
Set-Content $Log '' -Encoding utf8
$f = New-Object Windows.Forms.Form
$f.Text = 'Key sink (pretend game)'; $f.Width = 520; $f.Height = 220; $f.TopMost = $true; $f.KeyPreview = $true
$box = New-Object Windows.Forms.TextBox; $box.Dock = 'Fill'; $box.Multiline = $true; $box.Font = New-Object Drawing.Font 'Consolas', 14
$f.Controls.Add($box)
$f.Add_KeyDown({ param($s, $e) Add-Content $Log ("down {0} (mods {1})" -f $e.KeyCode, $e.Modifiers) })
$f.Add_KeyPress({ param($s, $e) Add-Content $Log ("char '{0}'" -f $e.KeyChar) })
$f.Add_Shown({ $f.Activate(); $box.Focus() })
[void]$f.ShowDialog()
