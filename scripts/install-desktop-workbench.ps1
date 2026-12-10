$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$directory = Join-Path $root 'data/desktop-workbench'
$launcher = Join-Path $directory 'AgicoWorkbench.exe'
$source = Join-Path $PSScriptRoot 'desktop-workbench.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (!(Test-Path -LiteralPath $compiler)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
}
if (!(Test-Path -LiteralPath $compiler)) {
    throw '未找到 Windows .NET Framework C# 编译器。'
}
New-Item -ItemType Directory -Path $directory -Force | Out-Null
& $compiler /nologo /target:winexe /codepage:65001 /optimize+ /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/out:$launcher" $source
if ($LASTEXITCODE -ne 0) { throw '工作台桌面入口编译失败。' }

$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
if (!(Test-Path -LiteralPath $desktop -PathType Container)) { throw '找不到当前用户的 Windows 桌面。' }
$shortcutPath = Join-Path $desktop 'AGICO 客户挖掘工作台.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $launcher
$shortcut.WorkingDirectory = $root
$shortcut.Description = '启动 AGICO 本机 Codex 调查工作台'
$shortcut.Save()
$shortcutPath
