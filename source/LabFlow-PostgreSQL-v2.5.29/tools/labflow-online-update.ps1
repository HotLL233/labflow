#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$ConfigPath,
    [Parameter(Mandatory)][ValidatePattern('\A[A-Za-z0-9_-]{1,64}\z')][string]$ServerTask,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$Port
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-PlainPath([string]$Path, [bool]$Directory) {
    if ($Path -notmatch '\A[A-Za-z]:[\\/]' -or $Path -match '["\r\n]') { throw 'Expected a local absolute Windows path.' }
    $full = [IO.Path]::GetFullPath($Path)
    $cursor = Get-Item -LiteralPath $full -Force
    if ($cursor.PSIsContainer -ne $Directory) { throw "Unexpected path type: $full" }
    while ($cursor) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point not allowed: $full" }
        $cursor = if ($cursor.PSIsContainer) { $cursor.Parent } else { $cursor.Directory }
    }
    $full
}

function Assert-ProtectedDirectory([string]$Path) {
    $acl = Get-Acl -LiteralPath $Path
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $sidType = [Security.Principal.SecurityIdentifier]
    $write = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    if ($acl.GetOwner($sidType).Value -notin $trusted -and $acl.Owner -ne 'NT SERVICE\TrustedInstaller') { throw "Unsafe directory owner: $Path" }
    foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and $rule.IdentityReference.Value -notin $trusted) {
            throw "Non-administrative write access: $Path"
        }
    }
}

function Assert-ProtectedFile([string]$Path) {
    $file = Assert-PlainPath $Path $false
    $acl = Get-Acl -LiteralPath $file
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $sidType = [Security.Principal.SecurityIdentifier]
    $write = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    if ($acl.GetOwner($sidType).Value -notin $trusted -and $acl.Owner -ne 'NT SERVICE\TrustedInstaller') { throw "Unsafe file owner: $file" }
    foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and $rule.IdentityReference.Value -notin $trusted) {
            throw "Non-administrative write access: $file"
        }
    }
}

function Read-SmallJson([string]$Path) {
    $file = Assert-PlainPath $Path $false
    $stream = [IO.File]::Open($file, 'Open', 'Read', 'Read')
    try {
        if ($stream.Length -gt 4096) { throw 'Update state or request is too large.' }
        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8)
        try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Write-State {
    $state.heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $temporary = Join-Path $stateDir ('.' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, ($state | ConvertTo-Json -Depth 4 -Compress), [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($statusFile)) {
            [IO.File]::Replace($temporary, $statusFile, [NullString]::Value)
        } else { [IO.File]::Move($temporary, $statusFile) }
    } finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}

function Set-Phase([string]$Phase, [string]$Reason = '') {
    $state.job.phase = $Phase
    $state.job.reason = if ($Reason) { $Reason } else { $null }
    $state.job.updated_at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Write-State
}

function Get-ServerTask {
    $task = Get-ScheduledTask -TaskName $ServerTask -TaskPath '\'
    if (@($task.Actions).Count -ne 1 -or $task.Actions[0].Execute.Trim('"') -ine $executable -or
        $task.Actions[0].Arguments -ine "--server --config-path `"$ConfigPath`"" -or
        $task.Principal.LogonType -notin @('Password','S4U') -or
        $task.State -eq 'Disabled' -or $task.Settings.RestartCount -ne 0 -or
        @($task.Triggers | Where-Object { $_ -and $_.CimClass.CimClassName -ne 'MSFT_TaskBootTrigger' }).Count -ne 0) {
        throw 'Existing startup task does not match the dedicated headless installation.'
    }
    $task
}

function Get-ReadyVersion {
    try {
        $processes = @(Get-CimInstance Win32_Process -Filter "Name='labflow.exe'" | Where-Object { $_.ExecutablePath -ieq $executable })
        $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
        if ($processes.Count -ne 1 -or $listeners.Count -eq 0 -or
            @($listeners | Where-Object { $_.OwningProcess -ne $processes[0].ProcessId }).Count -ne 0) { return $null }
        $http = [Net.WebRequest]::CreateHttp("http://127.0.0.1:$Port/api/readiness")
        $http.Proxy = $null
        $http.AllowAutoRedirect = $false
        $http.Timeout = 3000
        $http.ReadWriteTimeout = 3000
        $response = $http.GetResponse()
        try {
            $reader = [IO.StreamReader]::new($response.GetResponseStream())
            try {
                $data = $reader.ReadToEnd() | ConvertFrom-Json
                if ($data.ready -eq $true -and $data.version -cmatch '\A[0-9]+\.[0-9]+\.[0-9]+\z') { return [string]$data.version }
            } finally { $reader.Dispose() }
        } finally { $response.Dispose() }
    } catch { return $null }
    return $null
}

function Start-ServerAndWait([string]$Version) {
    $task = Get-ServerTask
    if ($task.State -ne 'Running') { $task | Start-ScheduledTask }
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        if ((Get-ReadyVersion) -ceq $Version) { return }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Version $Version did not become ready."
}

function Invoke-LabFlow([string]$Arguments, [string]$ErrorLog = '') {
    $output = @{}
    if ($ErrorLog) { $output.RedirectStandardError = $ErrorLog }
    $child = Start-Process -FilePath $executable -ArgumentList "$Arguments --config-path `"$ConfigPath`"" -WorkingDirectory $InstallDir -WindowStyle Hidden -Wait -PassThru @output
    try { if ($child.ExitCode -ne 0) { throw "Local LabFlow helper failed ($($child.ExitCode))." } } finally { $child.Dispose() }
}

$Root = Assert-PlainPath $Root $true
$InstallDir = Assert-PlainPath $InstallDir $true
$ConfigPath = Assert-PlainPath $ConfigPath $false
if ($ConfigPath -notin @((Join-Path $env:ProgramData 'labflow\server-config.toml'), (Join-Path $env:ProgramData 'WorkloadTool\server-config.toml'))) {
    throw 'Only the registered full installation configuration is supported.'
}
$executable = Assert-PlainPath (Join-Path $InstallDir 'labflow.exe') $false
Assert-ProtectedDirectory $InstallDir
Assert-ProtectedDirectory (Split-Path -Parent $ConfigPath)
Assert-ProtectedFile $executable
$verified = Assert-PlainPath (Join-Path $Root 'verified') $true
$private = Assert-PlainPath (Join-Path $Root 'online-update\private') $true
$jobs = Assert-PlainPath (Join-Path $private 'jobs') $true
$stateDir = Assert-PlainPath (Join-Path $Root 'online-update\state') $true
$requests = Assert-PlainPath (Join-Path $Root 'online-update\requests') $true
foreach ($path in @($verified, $private, $jobs, $stateDir)) { Assert-ProtectedDirectory $path }
$statusFile = Join-Path $stateDir 'status.json'
$requestFile = Join-Path $requests 'request.json'
$lock = [IO.File]::Open((Join-Path $private 'worker.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $previousJob = if (Test-Path -LiteralPath $statusFile) { (Read-SmallJson $statusFile).job } else { $null }
    $state = [ordered]@{ heartbeat_at = 0; ready = $false; install_dir = $InstallDir; config_path = $ConfigPath; server_port = $Port; job = $previousJob }
    if ($previousJob -and $previousJob.phase -notin @('succeeded','failed','needs_attention')) {
        Set-Phase needs_attention worker_interrupted
        return
    }
    if ($previousJob -and $previousJob.phase -eq 'needs_attention') { Write-State; return }

    $task = Get-ServerTask
    $runningVersion = Get-ReadyVersion
    $state.ready = $task.State -eq 'Running' -and [bool]$runningVersion
    Write-State
    if (!(Test-Path -LiteralPath $requestFile)) { return }

    $request = Read-SmallJson $requestFile
    if (!$request -or $request.id -cnotmatch '\A[a-f0-9]{32}\z' -or
        $request.version -cnotmatch '\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z' -or
        $request.sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $request.user_id -le 0) { throw 'Invalid update request.' }
    if ($previousJob -and $previousJob.id -ceq $request.id) {
        Remove-Item -LiteralPath $requestFile -Force
        return
    }

    $state.ready = $false
    $state.job = [ordered]@{ id = $request.id; version = $request.version; phase = 'preparing'; updated_at = 0; reason = $null }
    Set-Phase preparing
    $reason = 'preflight_failed'
    $stopAttempted = $false
    $installAttempted = $false
    $packageLock = $null
    $jobDir = $null
    try {
        $age = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - [long]$request.requested_at
        if ($age -lt 0 -or $age -gt 900 -or !$runningVersion -or $task.State -ne 'Running' -or
            ([version]$request.version -le [version]$runningVersion)) { throw 'Request expired, backend not ready, or update is not newer.' }
        $jobDir = Join-Path $jobs $request.id
        if (Test-Path -LiteralPath $jobDir) { throw 'Job directory already exists.' }
        New-Item -Path $jobDir -ItemType Directory | Out-Null
        [IO.File]::WriteAllText((Join-Path $jobDir 'request.json'), ($request | ConvertTo-Json -Compress))

        $reason = 'prepare_failed'
        Invoke-LabFlow "--online-update-action prepare --online-update-value $($request.id)" (Join-Path $jobDir 'prepare.log')
        $reason = 'package_invalid'
        Set-Phase verifying
        $package = Assert-PlainPath (Join-Path $verified "labflow-v$($request.version)-hotupdate.exe") $false
        $packageLock = [IO.File]::Open($package, 'Open', 'Read', 'Read')
        Invoke-LabFlow "--online-update-action verify --online-update-value $($request.version) --online-update-sha256 $($request.sha256)" (Join-Path $jobDir 'verify.log')

        $reason = 'preflight_failed'
        if ((Get-ServerTask).State -ne 'Running' -or (Get-ReadyVersion) -cne $runningVersion) {
            throw 'Server task or running version changed while preparing the package.'
        }

        $reason = 'stop_failed'
        Set-Phase stopping
        $stopAttempted = $true
        Invoke-LabFlow '--quit'
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        while ((Get-ServerTask).State -eq 'Running' -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 500 }
        if ((Get-ServerTask).State -eq 'Running' -or (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
            throw 'Server is still running or port is occupied.'
        }

        $reason = 'backup_failed'
        Set-Phase backing_up
        Invoke-LabFlow "--online-update-action backup --online-update-value $($request.id)"

        $reason = 'install_failed'
        Set-Phase installing
        $arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /TASKS="" /LABFLOWMANAGEDUPDATE=1 /LABFLOWCONFIG="{0}" /DIR="{1}" /LOG="{2}"' -f $ConfigPath, $InstallDir, (Join-Path $jobDir 'installer.log')
        $installAttempted = $true
        $installer = Start-Process -FilePath $package -ArgumentList $arguments -WorkingDirectory $InstallDir -WindowStyle Hidden -Wait -PassThru
        try { if ($installer.ExitCode -ne 0) { throw "Installer exit code $($installer.ExitCode)." } } finally { $installer.Dispose() }

        $reason = 'readiness_failed'
        Set-Phase restarting
        Start-ServerAndWait $request.version
        $state.ready = $true
        Set-Phase succeeded
    } catch {
        if ($jobDir -and [IO.Directory]::Exists($jobDir)) {
            [IO.File]::WriteAllText((Join-Path $jobDir 'error.txt'), $_.Exception.Message)
        }
        if ($stopAttempted -and !$installAttempted) {
            try { Start-ServerAndWait $runningVersion } catch { $installAttempted = $true; $reason = 'old_server_restart_failed' }
        }
        if ($installAttempted) { Set-Phase needs_attention $reason; return }
        $state.ready = (Get-ReadyVersion) -ceq $runningVersion -and [bool]$runningVersion
        Set-Phase failed $reason
    } finally { if ($packageLock) { $packageLock.Dispose() } }
    Remove-Item -LiteralPath $requestFile -Force
} finally { $lock.Dispose() }
