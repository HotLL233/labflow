#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$ConfigPath,
    [Parameter(Mandatory)][ValidatePattern('\A[A-Za-z0-9_-]{1,64}\z')][string]$ServerTask,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$Port,
    [Parameter(Mandatory)][string]$ApplicationAccount,
    [string]$TaskName = 'LabFlowOnlineUpdateWorker'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Full([string]$Path) {
    if ($Path -notmatch '\A[A-Za-z]:[\\/]' -or $Path -match '["\r\n]') { throw "路径必须是本机绝对路径: $Path" }
    [IO.Path]::GetFullPath($Path)
}

$Root = Full $Root
$InstallDir = Full $InstallDir
$ConfigPath = Full $ConfigPath
$script = Join-Path $InstallDir 'maintenance\labflow-online-update.ps1'
foreach ($path in @($InstallDir, $ConfigPath, $script)) {
    if (!(Test-Path -LiteralPath $path)) { throw "找不到部署文件: $path" }
}

$directories = @(
    $Root,
    (Join-Path $Root 'sftp\inbox'),
    (Join-Path $Root 'verified'),
    (Join-Path $Root 'online-update\private\jobs'),
    (Join-Path $Root 'online-update\state'),
    (Join-Path $Root 'online-update\requests')
)
foreach ($directory in $directories) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }

$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
function Acl([string]$Path, [string[]]$Rules) {
    & $icacls $Path '/inheritance:r' '/grant:r' @Rules '/Q'
    if ($LASTEXITCODE -ne 0) { throw "目录权限设置失败: $Path" }
}

$system = '*S-1-5-18:(OI)(CI)(F)'
$admins = '*S-1-5-32-544:(OI)(CI)(F)'
$appRead = "${ApplicationAccount}:(OI)(CI)(RX)"
$appModify = "${ApplicationAccount}:(OI)(CI)(M)"
Acl $Root @($system, $admins, $appRead)
Acl (Join-Path $Root 'verified') @($system, $admins, $appRead)
Acl (Join-Path $Root 'online-update') @($system, $admins, $appRead)
Acl (Join-Path $Root 'online-update\private') @($system, $admins)
Acl (Join-Path $Root 'online-update\private\jobs') @($system, $admins)
Acl (Join-Path $Root 'online-update\state') @($system, $admins, $appRead)
Acl (Join-Path $Root 'online-update\requests') @($system, $admins, $appModify)

$inbox = Join-Path $Root 'sftp\inbox'
Acl (Join-Path $Root 'sftp') @($system, $admins)
Acl $inbox @($system, $admins)
Write-Host "已创建在线更新目录，SFTP inbox 权限请按 Windows-SFTP 交接文档单独授予上传账号。"

$arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Root "{1}" -InstallDir "{2}" -ConfigPath "{3}" -ServerTask "{4}" -Port {5}' -f $script, $Root, $InstallDir, $ConfigPath, $ServerTask, $Port
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument $arguments -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'LabFlow 在线更新任务。按配置准备并校验网页已确认的正式热更新包。' -Force | Out-Null
Write-Host "已注册任务 $TaskName，运行身份为 SYSTEM，每分钟检查一次。"
