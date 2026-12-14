$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$nodeExe = (Get-Command node.exe).Source
$task = 'AGICO-Global-Customer-Workbench'
$start = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32/wscript.exe') -Argument ('"'+(Join-Path $root 'global-engine/service.vbs')+'" "'+$nodeExe+'"') -WorkingDirectory $root
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 6 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -User $user -RunLevel Limited -Settings $settings -Action $start -Trigger $trigger -Force | Out-Null
Start-ScheduledTask -TaskName $task
$ready = $false
for ($i=0; $i -lt 40; $i++) {
  try {
    $response = Invoke-RestMethod 'http://127.0.0.1:3116/api/health' -TimeoutSec 2
    if ($response.engine -eq 'global-customer-explore') { $ready=$true; break }
  } catch {}
  Start-Sleep -Milliseconds 500
}
if (!$ready) { throw '新工作台未就绪，桌面入口尚未切换。' }
$desktop = [Environment]::GetFolderPath('Desktop')
$link = Join-Path $desktop 'AGICO 客户挖掘工作台.lnk'
$backup = Join-Path $root 'data/global-workbench/previous-desktop.lnk'
if ((Test-Path -LiteralPath $link) -and !(Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $link -Destination $backup }
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath = Join-Path $env:WINDIR 'System32/wscript.exe'
$shortcut.Arguments = '"'+(Join-Path $root 'global-engine/start.vbs')+'"'
$shortcut.WorkingDirectory = $root
$shortcut.Description = 'AGICO 客户研究工作台'
$shortcut.Save()
Write-Output '本机网站已就绪，桌面入口已切换。'
