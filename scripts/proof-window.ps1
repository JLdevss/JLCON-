# Disposable proof window for the Deskcrew test. One button; a click writes its state to a JSON file.
# Opens nothing else, reads no personal data.
param([int]$N = 1, [string]$Out = ".", [int]$X = 40, [int]$Y = 40)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$form = New-Object System.Windows.Forms.Form
$form.Text = "JLCON Prova $N"
$form.Size = New-Object System.Drawing.Size(360, 200)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point($X, $Y)
$form.TopMost = $false

$label = New-Object System.Windows.Forms.Label
$label.Text = "Aguardando o Agente $N"
$label.AutoSize = $true
$label.Location = New-Object System.Drawing.Point(20, 20)
$form.Controls.Add($label)

$btn = New-Object System.Windows.Forms.Button
$btn.Text = "Agente $N clicar"
$btn.Size = New-Object System.Drawing.Size(200, 40)
$btn.Location = New-Object System.Drawing.Point(20, 60)
$state = Join-Path $Out "window-$N.json"
$script:clicks = 0
$btn.Add_Click({
  $script:clicks++
  $label.Text = "Clicado $($script:clicks)x as $(Get-Date -Format 'HH:mm:ss.fff')"
  $obj = [ordered]@{ window = "JLCON Prova $N"; button = $btn.Text; clicks = $script:clicks; at = (Get-Date).ToUniversalTime().ToString('o') }
  ($obj | ConvertTo-Json) | Set-Content -Path $state -Encoding UTF8
})
$form.Controls.Add($btn)

# initial state file so the harness knows the window is up
([ordered]@{ window = "JLCON Prova $N"; button = $btn.Text; clicks = 0; at = $null } | ConvertTo-Json) | Set-Content -Path $state -Encoding UTF8
[void]$form.ShowDialog()
