#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$ConfigPath,
    [switch]$StartExisting,
    [switch]$PrepareProgram,
    [switch]$FinishManagedUpdate
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
. (Join-Path $PSScriptRoot 'online-update-common.ps1')

$InstallDir = (LocalPath $InstallDir).TrimEnd('\')
$ConfigPath = LocalPath $ConfigPath
$executable = Join-Path $InstallDir 'labflow.exe'
$maintenance = Join-Path $InstallDir 'maintenance'
if ($StartExisting) {
    $server = Get-InstalledServerTask $executable $ConfigPath
    if (!$server) { exit 3 }
    if ($server.State -ne 'Running') { $server | Start-ScheduledTask }
    exit 0
}

if ($PrepareProgram) {
    if ($InstallDir.Length -le 2) { throw 'The program directory cannot be a drive root.' }
    Assert-UpdateProgramParents $InstallDir
    foreach ($name in @('maintenance', 'static', 'backup', 'pdf-runtime')) {
        $path = Join-Path $InstallDir $name
        if (Test-Path -LiteralPath $path) { $null = Assert-PlainPath $path $true }
    }
    Set-UpdateProgramAcl $InstallDir $true
    if (!(Test-Path -LiteralPath $maintenance)) { New-Item -ItemType Directory -Path $maintenance | Out-Null }
    Set-UpdateProgramAcl $maintenance $true
    exit 0
}

$null = Assert-PlainPath $InstallDir $true
if ($ConfigPath -notin @((Join-Path $env:ProgramData 'labflow\server-config.toml'), (Join-Path $env:ProgramData 'WorkloadTool\server-config.toml'))) {
    throw 'The installer only configures a registered full installation.'
}
$null = Assert-PlainPath $ConfigPath $false
$shared = Split-Path -Parent $ConfigPath
Assert-UpdateProgramParents $InstallDir
Assert-ProtectedPath $InstallDir
Assert-ProtectedPath (Assert-PlainPath $maintenance $true)
Set-UpdateProgramAcl $executable $false
foreach ($name in @('labflow-online-update.ps1', 'online-update-common.ps1', 'register-online-update-task.ps1')) {
    Set-UpdateProgramAcl (Join-Path $maintenance $name) $false
}
Assert-UpdateProgramPaths $InstallDir
if ($FinishManagedUpdate) { exit 0 }

$server = Get-InstalledServerTask $executable $ConfigPath
$script = Join-Path $maintenance 'labflow-online-update.ps1'

$preload = 'D:\gx'
$defaultRoot = if (Test-Path -LiteralPath ($preload + '\sftp\inbox') -PathType Container -ErrorAction SilentlyContinue) { $preload }
               else { Join-Path $env:ProgramData 'LabFlow-Updates' }
$info = Invoke-UpdateSetup $executable $ConfigPath 'install-info' $defaultRoot | ConvertFrom-Json
$root = (LocalPath $info.root).TrimEnd('\')
$port = [int]$info.port
if ($root.Length -le 2 -or $port -lt 1 -or $port -gt 65535 -or $root -ieq $InstallDir -or $root -ieq $shared -or
    ($root + '\').StartsWith($InstallDir + '\', [StringComparison]::OrdinalIgnoreCase) -or
    ($root + '\').StartsWith($shared + '\', [StringComparison]::OrdinalIgnoreCase) -or
    ($InstallDir + '\').StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -or
    ($shared + '\').StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid update root or port.' }

$desktop = !$server
if ($desktop) {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    if (!$session) { throw 'Desktop update setup needs an existing interactive user.' }
    $owners = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe' AND SessionId=$session" |
        ForEach-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid } | Where-Object { $_ } | Select-Object -Unique)
    if ($owners.Count -gt 1) { throw 'Cannot determine the current desktop user.' }
    $appSid = if ($owners.Count) { $owners[0] } else { [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
    if ($appSid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'Cannot register a desktop task as a system account.' }
    $serverName = 'LabFlowOnlineUpdateDesktop'
} else {
    $serverName = $server.TaskName
    $appSid = Get-UpdateTaskSid $server
}

$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
$system = '*S-1-5-18:(OI)(CI)(F)'
$admins = '*S-1-5-32-544:(OI)(CI)(F)'
$appRead = "*${appSid}:(RX)"
$appTreeRead = "*${appSid}:(OI)(CI)(RX)"
$appModify = "*${appSid}:(OI)(CI)(M)"
function Set-ManagedDirectory([string]$Path, [string[]]$Rules, [switch]$Writable) {
    if (!(Test-Path -LiteralPath $Path)) {
        $null = Assert-PlainPath (Split-Path -Parent $Path) $true
        New-Item -ItemType Directory -Path $Path | Out-Null
    }
    $null = Assert-PlainPath $Path $true
    & $icacls $Path '/inheritance:r' '/grant:r' $system $admins @Rules '/Q'
    if ($LASTEXITCODE -ne 0) { throw "Could not configure directory permissions: $Path" }
    if (!$Writable) {
        $acl = Get-Acl -LiteralPath $Path
        $adminSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -and
            $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-18') {
            $acl.SetOwner($adminSid)
            Set-Acl -LiteralPath $Path -AclObject $acl
        }
        Assert-ProtectedPath $Path
    }
}

if (Test-Path -LiteralPath $root) {
    $null = Assert-PlainPath $root $true
    Assert-ProtectedPath $root
    & $icacls $root '/grant' $appRead '/Q'
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant access to the update root.' }
} else { Set-ManagedDirectory $root @($appRead) }
$verified = Join-Path $root 'verified'
$control = Join-Path $root 'online-update'
$private = Join-Path $control 'private'
Set-ManagedDirectory $verified @($appTreeRead)
Set-ManagedDirectory $control @($appRead)
Set-ManagedDirectory $private @()
Set-ManagedDirectory (Join-Path $private 'jobs') @()
Set-ManagedDirectory (Join-Path $control 'state') @($appTreeRead)
Set-ManagedDirectory (Join-Path $control 'requests') @($appModify) -Writable

$pgBin = Assert-PlainPath (Join-Path $shared 'PostgreSQL18\runtime-v1.1.5\bin') $true
Set-ManagedDirectory $pgBin @('*S-1-5-32-545:(OI)(CI)(RX)', $appTreeRead)
Invoke-UpdateSetup $executable $ConfigPath 'install-enable' $root | Out-Null

if ($desktop) {
    $task = Get-UpdateServerTask $serverName $executable $ConfigPath -Desktop
    if ($task) {
        if ((Get-UpdateTaskSid $task) -ne $appSid) { throw 'Desktop update task belongs to a different Windows user.' }
    } else {
        if (Get-ScheduledTask -TaskName $serverName -TaskPath '\' -ErrorAction SilentlyContinue) { throw 'A different desktop task already uses the reserved name.' }
        $action = New-ScheduledTaskAction -Execute $executable -Argument "--startup --config-path `"$ConfigPath`"" -WorkingDirectory $InstallDir
        $account = [Security.Principal.SecurityIdentifier]::new($appSid).Translate([Security.Principal.NTAccount]).Value
        $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $serverName -TaskPath '\' -Action $action -Principal $principal -Settings $settings | Out-Null
    }
}

$taskName = 'LabFlowOnlineUpdateWorker'
$arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Root "{1}" -InstallDir "{2}" -ConfigPath "{3}" -ServerTask "{4}" -Port {5}' -f $script, $root, $InstallDir, $ConfigPath, $serverName, $port
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$previous = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($previous) {
    if (@($previous.Actions).Count -ne 1 -or $previous.Actions[0].Execute.Trim('"') -ine $powershell -or
        $previous.Actions[0].Arguments -notlike ('* -File "' + [WildcardPattern]::Escape($script) + '" *') -or
        (Get-UpdateTaskSid $previous) -ne 'S-1-5-18') { throw 'A different task already uses the online update task name.' }
    if ($previous.Actions[0].Arguments -eq $arguments -and $previous.State -ne 'Disabled') { exit 0 }
    if ($previous.State -eq 'Running') { throw 'The existing update worker is running; its registration was kept.' }
}
$action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(15) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
