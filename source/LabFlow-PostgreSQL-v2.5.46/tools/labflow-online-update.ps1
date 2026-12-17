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
. (Join-Path $PSScriptRoot 'online-update-common.ps1')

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
    $task = Get-UpdateServerTask $ServerTask $executable $ConfigPath -Desktop:$desktop
    if (!$task) { throw 'Existing startup task does not match this installation.' }
    $task
}

function Get-ReadyVersion {
    try {
        $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique)
        if ($listeners.Count -ne 1) { return $null }
        $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0])"
        if (!$process -or $process.ExecutablePath -ine $executable -or $process.CommandLine -notmatch '\s--server(?:\s|$)' -or
            (Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -ne (Get-UpdateTaskSid (Get-ServerTask))) { return $null }
        if ($desktop) {
            $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.ParentProcessId)"
            if (!$parent -or $parent.ExecutablePath -ine $executable -or $process.CommandLine -notmatch '\s--parent-stop-event\s') { return $null }
        }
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
    if ((Get-ReadyVersion) -ceq $Version) { return }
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

$Root = (Assert-PlainPath $Root $true).TrimEnd('\')
$InstallDir = Assert-PlainPath $InstallDir $true
$ConfigPath = Assert-PlainPath $ConfigPath $false
if ($ConfigPath -notin @((Join-Path $env:ProgramData 'labflow\server-config.toml'), (Join-Path $env:ProgramData 'WorkloadTool\server-config.toml'))) {
    throw 'Only the registered full installation configuration is supported.'
}
$executable = Assert-PlainPath (Join-Path $InstallDir 'labflow.exe') $false
Assert-UpdateProgramPaths $InstallDir
$verified = Assert-PlainPath (Join-Path $Root 'verified') $true
$control = Assert-PlainPath (Join-Path $Root 'online-update') $true
$private = Assert-PlainPath (Join-Path $control 'private') $true
$jobs = Assert-PlainPath (Join-Path $private 'jobs') $true
$stateDir = Assert-PlainPath (Join-Path $Root 'online-update\state') $true
$requests = Assert-PlainPath (Join-Path $Root 'online-update\requests') $true
foreach ($path in @($verified, $control, $private, $jobs, $stateDir)) { Assert-ProtectedPath $path }
$desktop = $ServerTask -eq 'LabFlowOnlineUpdateDesktop'
$scope = Join-Path $private 'install-scope.sha256'
$boundOptions = ''
$backupOptions = ''
if (Test-Path -LiteralPath $scope) {
    Assert-ProtectedPath $Root
    Assert-ProtectedPath (Assert-PlainPath $scope $false)
    $info = Invoke-UpdateSetup $executable $ConfigPath 'install-info' $Root | ConvertFrom-Json
    if ((LocalPath $info.root).TrimEnd('\') -ine $Root -or [int]$info.port -lt 1 -or [int]$info.port -gt 65535) { throw 'Online update root or server port changed unexpectedly.' }
    $Port = [int]$info.port
    $boundOptions = " --online-update-bound-root `"$Root`""
    $pgBin = Assert-PlainPath (Join-Path (Split-Path -Parent $ConfigPath) 'PostgreSQL18\runtime-v1.1.5\bin') $true
    Assert-ProtectedPath $pgBin
    $backupOptions = " --online-update-postgres-bin `"$pgBin`""
} else {
    if ($desktop) { throw 'No installer registration for this desktop update task.' }
    Assert-ProtectedPath (Split-Path -Parent $ConfigPath)
}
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
    $state.ready = ($desktop -or $task.State -eq 'Running') -and [bool]$runningVersion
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

    if ([version]$request.version -le [version]$runningVersion) {
        $state.job = [ordered]@{ id = $request.id; version = $request.version; phase = 'succeeded'; updated_at = 0; reason = 'already_installed' }
        Set-Phase succeeded already_installed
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
        if ($age -lt 0 -or $age -gt 900 -or !$runningVersion -or (!$desktop -and $task.State -ne 'Running') -or
            ([version]$request.version -le [version]$runningVersion)) { throw 'Request expired, backend not ready, or update is not newer.' }
        $jobDir = Join-Path $jobs $request.id
        if (Test-Path -LiteralPath $jobDir) { throw 'Job directory already exists.' }
        New-Item -Path $jobDir -ItemType Directory | Out-Null
        [IO.File]::WriteAllText((Join-Path $jobDir 'request.json'), ($request | ConvertTo-Json -Compress))

        $reason = 'prepare_failed'
        Invoke-LabFlow "--online-update-action prepare --online-update-value $($request.id)$boundOptions" (Join-Path $jobDir 'prepare.log')
        $reason = 'package_invalid'
        Set-Phase verifying
        $package = Assert-PlainPath (Join-Path $verified "labflow-v$($request.version)-hotupdate.exe") $false
        $packageLock = [IO.File]::Open($package, 'Open', 'Read', 'Read')
        Invoke-LabFlow "--online-update-action verify --online-update-value $($request.version) --online-update-sha256 $($request.sha256)$boundOptions" (Join-Path $jobDir 'verify.log')

        $reason = 'preflight_failed'
        if ((!$desktop -and (Get-ServerTask).State -ne 'Running') -or (Get-ReadyVersion) -cne $runningVersion) {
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
        if ($backupOptions) {
            foreach ($binary in Get-ChildItem -LiteralPath $pgBin -File | Where-Object { $_.Extension -in @('.exe','.dll') }) {
                Assert-ProtectedPath (Assert-PlainPath $binary.FullName $false)
            }
        }
        Invoke-LabFlow "--online-update-action backup --online-update-value $($request.id)$boundOptions$backupOptions"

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
