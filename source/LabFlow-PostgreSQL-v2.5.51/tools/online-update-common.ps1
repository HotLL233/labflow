function LocalPath([string]$Path) {
    if ($Path -notmatch '\A[A-Za-z]:[\\/]' -or $Path -match '["\r\n]') { throw 'Expected a local absolute Windows path.' }
    [IO.Path]::GetFullPath($Path)
}

function Assert-PlainPath([string]$Path, [bool]$Directory) {
    $full = LocalPath $Path
    $cursor = Get-Item -LiteralPath $full -Force
    if (($cursor -is [IO.DirectoryInfo]) -ne $Directory) { throw "Unexpected path type: $full" }
    while ($cursor) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point not allowed: $full" }
        $cursor = if ($cursor -is [IO.DirectoryInfo]) { $cursor.Parent } else { $cursor.Directory }
    }
    $full
}

function Assert-ProtectedPath([string]$Path, [int]$UnsafeRights = ([int][Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' -bor 0x40000000)) {
    $acl = [Security.AccessControl.RawSecurityDescriptor]::new((Get-Acl -LiteralPath $Path).GetSecurityDescriptorBinaryForm(), 0)
    $trusted = @('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    if (!$acl.Owner -or $acl.Owner.Value -notin $trusted) { throw "Unsafe owner: $Path" }
    if ($null -eq $acl.DiscretionaryAcl) { throw "Missing access restrictions: $Path" }
    foreach ($rule in $acl.DiscretionaryAcl) {
        if ($rule -is [Security.AccessControl.QualifiedAce] -and $rule.AceQualifier -eq 'AccessAllowed' -and
            !([int]$rule.AceFlags -band [int][Security.AccessControl.AceFlags]::InheritOnly) -and
            ($rule.AccessMask -band ($UnsafeRights -bor 0x10000000)) -and $rule.SecurityIdentifier.Value -notin $trusted) {
            throw "Non-administrative write access: $Path"
        }
    }
}

function Assert-UpdateProgramParents([string]$Path) {
    $null = Assert-PlainPath $Path $true
    for ($parent = [IO.DirectoryInfo]::new($Path).Parent; $parent; $parent = $parent.Parent) {
        $rights = if ($parent.Parent) { [int][Security.AccessControl.FileSystemRights]'Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' }
                  else { [int][Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' }
        Assert-ProtectedPath $parent.FullName $rights
    }
}

function Set-UpdateProgramAcl([string]$Path, [bool]$Directory) {
    $Path = Assert-PlainPath $Path $Directory
    $inherit = if ($Directory) { 'OICI' } else { '' }
    $acl = Get-Acl -LiteralPath $Path
    $acl.SetSecurityDescriptorSddlForm("O:BAD:P(A;$inherit;FA;;;SY)(A;$inherit;FA;;;BA)(A;$inherit;0x1200a9;;;AU)", 'Owner, Access')
    Set-Acl -LiteralPath $Path -AclObject $acl
    Assert-ProtectedPath $Path
}

function Assert-UpdateProgramPaths([string]$InstallDir) {
    Assert-UpdateProgramParents $InstallDir
    Assert-ProtectedPath $InstallDir
    $maintenance = Assert-PlainPath (Join-Path $InstallDir 'maintenance') $true
    Assert-ProtectedPath $maintenance
    foreach ($name in @('labflow-online-update.ps1', 'online-update-common.ps1')) {
        Assert-ProtectedPath (Assert-PlainPath (Join-Path $maintenance $name) $false)
    }
    Assert-ProtectedPath (Assert-PlainPath (Join-Path $InstallDir 'labflow.exe') $false)
    foreach ($library in Get-ChildItem -LiteralPath $InstallDir -Filter '*.dll' -File -Force) {
        Assert-ProtectedPath (Assert-PlainPath $library.FullName $false)
    }
}

function Get-UpdateTaskSid($Task) {
    $definition = [xml](Export-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath)
    $account = [string]$definition.Task.Principals.Principal.UserId
    if ($account -eq 'SYSTEM') { return 'S-1-5-18' }
    if ($account -match '\AS-1-') { return [Security.Principal.SecurityIdentifier]::new($account).Value }
    [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier]).Value
}

function Get-UpdateServerTask([string]$Name, [string]$Executable, [string]$Config, [switch]$Desktop) {
    $task = Get-ScheduledTask -TaskName $Name -TaskPath '\' -ErrorAction SilentlyContinue
    if (!$task -or @($task.Actions).Count -ne 1 -or $task.Actions[0].CimClass.CimClassName -ne 'MSFT_TaskExecAction' -or
        $task.Actions[0].Execute.Trim('"') -ine $Executable -or
        $task.State -eq 'Disabled' -or $task.Settings.RestartCount -ne 0) { return }
    if ($Desktop) {
        if ($task.Principal.LogonType -eq 'Interactive' -and $task.Principal.RunLevel -eq 'Limited' -and
            @($task.Triggers | Where-Object { $_ }).Count -eq 0 -and $task.Actions[0].Arguments -ieq "--startup --config-path `"$Config`"") { return $task }
    } elseif ($task.Principal.LogonType -in @('Password','S4U') -and $task.Actions[0].Arguments -ieq "--server --config-path `"$Config`"" -and
              @($task.Triggers | Where-Object { $_ -and $_.CimClass.CimClassName -ne 'MSFT_TaskBootTrigger' }).Count -eq 0) { return $task }
}

function Get-InstalledServerTask([string]$Executable, [string]$Config) {
    $candidates = @(Get-ScheduledTask -TaskPath '\' -ErrorAction SilentlyContinue | Where-Object {
        $_.TaskName -match '\A[A-Za-z0-9_-]{1,64}\z' -and @($_.Actions).Count -eq 1 -and
        $_.Actions[0].CimClass.CimClassName -eq 'MSFT_TaskExecAction' -and
        $_.Actions[0].Arguments -ieq "--server --config-path `"$Config`"" -and $_.Actions[0].Execute.Trim('"') -ieq $Executable
    } | ForEach-Object { Get-UpdateServerTask $_.TaskName $Executable $Config })
    if ($candidates.Count -gt 1) { throw 'More than one startup task matches this installation.' }
    if ($candidates.Count) { $candidates[0] }
}

function Invoke-UpdateSetup([string]$Executable, [string]$Config, [string]$Action, [string]$Root) {
    $start = [Diagnostics.ProcessStartInfo]::new($Executable)
    $start.Arguments = "--online-update-action $Action --online-update-value `"$Root`" --config-path `"$Config`""
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $process = [Diagnostics.Process]::Start($start)
    try {
        $text = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "Online update setup helper failed: $Action ($($process.ExitCode))." }
        $text
    } finally { $process.Dispose() }
}
