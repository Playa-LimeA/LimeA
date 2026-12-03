<#
.SYNOPSIS
  在一次性 Windows x64 虚拟机中验收 LimeA 安装位置、旧版覆盖和卸载边界。
.DESCRIPTION
  在干净的虚拟机内使用 64 位 PowerShell。首装由操作人选择目录，其余行为由脚本核对。
  安装器可从只读映射目录读取。使用虚拟机快照回退；脚本不会递归清理测试目录。
  PreviousInstaller 可传旧的一键安装包，以验收原登记目录末级并非 LimeA 的升级。
  两个安装包版本相同时，只能验证同版本覆盖。
.EXAMPLE
  .\verify-windows-installer-path.ps1 -ExpectedGuestName TEST-VM -Installer C:\Inputs\new.exe -PreviousInstaller C:\Inputs\old.exe
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ExpectedGuestName,
    [Parameter(Mandatory)][string]$Installer,
    [string]$PreviousInstaller
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$machine = Get-CimInstance Win32_ComputerSystem
if (-not [Environment]::Is64BitProcess -or $env:COMPUTERNAME -ne $ExpectedGuestName -or
    $machine.Model -notmatch '^(Virtual Machine|VMware Virtual Platform|VirtualBox|KVM|Standard PC \(.+\))$') {
    throw "仅在明确指定的 64 位 Windows 一次性虚拟机内运行。当前机器 $env:COMPUTERNAME，型号 $($machine.Model)"
}
$setup = (Get-Item -LiteralPath $Installer).FullName
if ($PreviousInstaller) { $previous = (Get-Item -LiteralPath $PreviousInstaller).FullName }

# GUID 由 electron-builder 用 appId com.limea.desktop 推导。
$guid = 'a3427caf-4ba1-5c23-850c-dc5899ac5648'
$installKey = "Software\$guid"
$uninstallKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$dataDir = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'LimeA'
foreach ($hive in 'HKCU:', 'HKLM:') {
    foreach ($registryPath in $installKey, $uninstallKey) {
        if (Test-Path -LiteralPath "$hive\$registryPath") { throw "已有 LimeA 登记，请恢复干净快照：$hive\$registryPath" }
    }
}
if (Test-Path -LiteralPath $dataDir) { throw "已有 LimeA 用户数据，请恢复干净快照：$dataDir" }

$marker = [Guid]::NewGuid().ToString('N')
$testRoot = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "Temp\LimeA Path Test $marker"
$parent = Join-Path $testRoot 'Apps'
$target = Join-Path $parent 'LimeA'
$sibling = Join-Path $parent 'keep.txt'
$dataMarker = Join-Path $dataDir "installer-test-$marker.txt"
[void][IO.Directory]::CreateDirectory($parent)
[IO.File]::WriteAllText($sibling, $marker)

function Run-Setup([string]$File, [string]$Arguments = '') {
    $options = @{ FilePath = $File; Wait = $true; PassThru = $true }
    if ($Arguments) { $options.ArgumentList = $Arguments }
    $result = Start-Process @options
    return $result.ExitCode
}
function Assert-Installed([string]$Directory, [string]$SetupFile) {
    $appExe = Join-Path $Directory 'LimeA.exe'
    $uninstaller = Join-Path $Directory 'Uninstall LimeA.exe'
    $record = Get-ItemProperty -LiteralPath "HKCU:\$uninstallKey"
    $location = (Get-ItemProperty -LiteralPath "HKCU:\$installKey").InstallLocation
    if ($location -ne $Directory -or $record.UninstallString -ne ('"' + $uninstaller + '" /currentuser')) {
        throw "登记路径不匹配。预期 $Directory，实际 $location，卸载命令 $($record.UninstallString)"
    }
    foreach ($file in $appExe, $uninstaller, (Join-Path $Directory 'resources\app.asar')) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少文件：$file" }
    }
    if ((Test-Path -LiteralPath "HKLM:\$installKey") -or (Test-Path -LiteralPath "HKLM:\$uninstallKey")) {
        throw '出现了非预期的所有用户安装登记'
    }
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($SetupFile)
    $expectedVersion = "$($version.ProductMajorPart).$($version.ProductMinorPart).$($version.ProductBuildPart)"
    if ($record.DisplayVersion -ne $expectedVersion) { throw "登记版本 $($record.DisplayVersion)，预期 $expectedVersion" }
    $appVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($appExe)
    $actualVersion = "$($appVersion.ProductMajorPart).$($appVersion.ProductMinorPart).$($appVersion.ProductBuildPart)"
    if ($actualVersion -ne $expectedVersion) { throw "程序文件版本 $actualVersion，预期 $expectedVersion" }
    if ((Test-Path -LiteralPath (Join-Path $Directory 'LimeA\LimeA.exe'))) { throw '检测到重复的 LimeA 子目录' }
    Write-Host "已验证 $expectedVersion → $Directory"
}
function Assert-Markers {
    foreach ($file in $sibling, $dataMarker) {
        if (-not [IO.File]::Exists($file) -or [IO.File]::ReadAllText($file) -ne $marker) {
            throw "测试标记丢失或被替换：$file"
        }
    }
}
function Uninstall-TestCopy([string]$Directory, [string]$SetupFile) {
    Assert-Installed $Directory $SetupFile
    $uninstaller = Join-Path $Directory 'Uninstall LimeA.exe'
    if ((Run-Setup $uninstaller '/currentuser /S') -ne 0) { throw '卸载器返回失败' }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $present = (Test-Path -LiteralPath $Directory) -or (Test-Path -LiteralPath "HKCU:\$installKey") -or
                   (Test-Path -LiteralPath "HKCU:\$uninstallKey")
        if (-not $present) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($present) { throw '卸载未在预期时间内清理应用目录及登记' }
    Assert-Markers
}

Write-Host "首次安装时，在目录页选择以下父目录，并检查显示的目标为 $target"
Write-Host $parent
Write-Host '手动安装时取消勾选启动 LimeA；若应用已打开，请从托盘完全退出。'
if ((Run-Setup $setup) -ne 0) { throw '首次安装失败' }
Assert-Installed $target $setup
[void][IO.Directory]::CreateDirectory($dataDir)
[IO.File]::WriteAllText($dataMarker, $marker)

Write-Host "再次运行安装器，请确认其识别并沿用 $target，不要手工输入该路径。"
if ((Run-Setup $setup) -ne 0) { throw '原目录覆盖失败' }
Assert-Installed $target $setup
Assert-Markers
$conflictingTarget = Join-Path $testRoot 'Different target'
if ((Run-Setup $setup ("/S /currentuser /D=" + $conflictingTarget)) -eq 0) {
    throw '已登记安装仍接受了指向其他目录的覆盖参数'
}
if (Test-Path -LiteralPath $conflictingTarget) { throw '冲突的覆盖安装创建了新目录' }
Assert-Installed $target $setup
Uninstall-TestCopy $target $setup

if ($PreviousInstaller) {
    $legacy = Join-Path $testRoot 'Legacy application'
    $legacyMarker = Join-Path $testRoot 'legacy-parent.keep'
    [IO.File]::WriteAllText($legacyMarker, $marker)
    if ((Run-Setup $previous ("/S /currentuser /D=" + $legacy)) -ne 0) { throw '旧版安装失败' }
    Assert-Installed $legacy $previous
    Write-Host "安装新版。请确认它识别已有目录 $legacy，不要手工输入路径。"
    if ((Run-Setup $setup) -ne 0) { throw '覆盖旧版失败' }
    Assert-Installed $legacy $setup
    Assert-Markers
    Uninstall-TestCopy $legacy $setup
    if ([IO.File]::ReadAllText($legacyMarker) -ne $marker) { throw '旧版安装的父目录被改动' }
}
Write-Host "验收通过。标记保留在 $testRoot 和 $dataDir。完成后可恢复虚拟机快照。"
