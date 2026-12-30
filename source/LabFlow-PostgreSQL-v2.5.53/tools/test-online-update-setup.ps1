#requires -Version 5.1
param([Parameter(Mandatory)][string]$Executable)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'online-update-common.ps1')
$exe = (Resolve-Path -LiteralPath $Executable).Path
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('labflow-update-probe-' + [guid]::NewGuid().ToString('N'))
$root = Join-Path $fixture 'updates'
$data = Join-Path $fixture 'app-data'
$private = Join-Path $root 'online-update\private'
New-Item -ItemType Directory -Path $data,$private -Force | Out-Null
$config = Join-Path $fixture 'server-config.toml'
$text = "server_port = 57663`r`ndb_dir = '$data'`r`ndatabase_url = 'postgresql://localhost/synthetic'`r`nonline_update_source = 'local_only'`r`n[custom]`r`nvalue = 'preserve'`r`n"
[IO.File]::WriteAllText($config, $text)
if ((Assert-PlainPath $private $true) -ne $private -or (Assert-PlainPath $config $false) -ne $config) {
    throw 'Local directories and files should pass path validation in strict mode.'
}
$junction = Join-Path $fixture 'redirect'
New-Item -ItemType Junction -Path $junction -Target $root | Out-Null
try {
    $null = Assert-PlainPath (Join-Path $junction 'online-update\private') $true
    throw 'Path validation accepted a junction ancestor.'
} catch {
    if ($_.Exception.Message -notlike 'Reparse point not allowed:*') { throw }
} finally { [IO.Directory]::Delete($junction) }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (!$identity.IsSystem) {
    $program = Join-Path $fixture 'custom-program'
    New-Item -ItemType Directory -Path $program | Out-Null
    $programAcl = Get-Acl -LiteralPath $program
    $programAcl.SetOwner($identity.User)
    Set-Acl -LiteralPath $program -AclObject $programAcl
    try {
        Assert-ProtectedPath $program
        throw 'Program protection accepted a personal owner.'
    } catch {
        if ($_.Exception.Message -ne "Unsafe owner: $program") { throw }
    }
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        $file = Join-Path $program 'synthetic.exe'
        [IO.File]::WriteAllText($file, 'fixture')
        $siblingBefore = (Get-Acl -LiteralPath $data).Sddl
        Set-UpdateProgramAcl $program $true
        Set-UpdateProgramAcl $file $false
        if ((Get-Acl -LiteralPath $data).Sddl -ne $siblingBefore) { throw 'Program ACL setup modified the sibling data directory.' }
        Write-Output 'Program ACL repair and sibling isolation passed.'
    } else { Write-Output 'Program ACL repair with an elevated token: not_run.' }
    Write-Output 'An unsafe program owner is rejected.'
}
$preview = Invoke-UpdateSetup $exe $config 'install-info' $root | ConvertFrom-Json
if ($preview.root -ne $root -or $preview.port -ne 57663 -or [IO.File]::ReadAllText($config) -cne $text) { throw 'Install discovery should be read-only.' }
Invoke-UpdateSetup $exe $config 'install-enable' $root | Out-Null
$updated = [IO.File]::ReadAllText($config)
if (!$updated.EndsWith($text) -or !(Test-Path -LiteralPath (Join-Path $private 'install-scope.sha256') -PathType Leaf)) { throw 'Installation must preserve configuration and bind the update scope.' }
$other = Join-Path $fixture 'unused'
$preview = Invoke-UpdateSetup $exe $config 'install-info' $other | ConvertFrom-Json
if ($preview.root -ne $root) { throw 'Existing root should override the default.' }
Invoke-UpdateSetup $exe $config 'install-enable' $root | Out-Null
if ([IO.File]::ReadAllText($config) -cne $updated) { throw 'Re-running setup changed existing configuration.' }
Write-Output 'Online update setup: strict paths, junction rejection, discovery and repeat installation passed.'
