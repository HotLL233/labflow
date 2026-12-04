#define MyAppVersion "2.5.36"
#define MyAppNumericVersion "2.5.36.0"

#if !FileExists("pdf-runtime\pdftoppm.exe") || !FileExists("pdf-runtime\pdfinfo.exe")
  #error "PDF preview runtime is incomplete."
#endif

[Setup]
AppId={{E6CF2F04-0A68-4EA2-928A-1ED1DCB2319B}
UninstallDisplayName=labflow
UninstallDisplayIcon={app}\labflow.exe
UninstallLogMode=overwrite
AppName=labflow
AppVersion={#MyAppVersion}
VersionInfoProductName=labflow
VersionInfoProductVersion={#MyAppNumericVersion}
VersionInfoVersion={#MyAppNumericVersion}
AppPublisher=HotLL
VersionInfoCompany=HotLL
AppCopyright=Copyright (C) 2026 HotLL
DefaultDirName={code:GetTargetDir}
DisableDirPage=yes
DisableProgramGroupPage=yes
Uninstallable=yes
CreateUninstallRegKey=yes
UsePreviousAppDir=no
OutputDir=installer
OutputBaseFilename=labflow-v{#MyAppVersion}-hotupdate
SetupIconFile=icon.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
RestartApplications=no
SetupLogging=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "chinesesimp"; MessagesFile: "installer-languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建 labflow 启动快捷方式"
Name: "autostart"; Description: "登录 Windows 后自动启动 labflow"

[Files]
Source: "tools\register-online-update-task.ps1"; Flags: dontcopy
Source: "tools\online-update-common.ps1"; Flags: dontcopy
Source: "target\release\labflow.exe"; DestDir: "{app}"; Flags: ignoreversion; BeforeInstall: PrepareUpgrade
Source: "backend\static\*"; DestDir: "{app}\static"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "pdf-runtime\*"; DestDir: "{app}\pdf-runtime"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "icon.ico"; DestDir: "{app}"; DestName: "labflow.ico"; Flags: ignoreversion
Source: "server-start.cmd"; DestDir: "{app}"; DestName: "labflow-server.cmd"; Flags: ignoreversion
Source: "tools\labflow-online-update.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion
Source: "tools\register-online-update-task.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion
Source: "tools\online-update-common.ps1"; DestDir: "{app}\maintenance"; Flags: ignoreversion
Source: "更新说明.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autodesktop}\labflow"; Filename: "{app}\labflow.exe"; WorkingDir: "{app}"; IconFilename: "{app}\labflow.exe"; AppUserModelID: "HotLL.labflow"; Tasks: desktopicon
Name: "{autoprograms}\labflow\labflow"; Filename: "{app}\labflow.exe"; WorkingDir: "{app}"; IconFilename: "{app}\labflow.exe"; AppUserModelID: "HotLL.labflow"

[InstallDelete]
Type: files; Name: "{autodesktop}\样品管理系统服务器版.url"
Type: files; Name: "{autodesktop}\样品管理系统服务器版.lnk"

[Code]
const
  AppUninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{E6CF2F04-0A68-4EA2-928A-1ED1DCB2319B}_is1';
  ServerTaskName = 'WorkloadToolServer';
  TrayTaskName = 'WorkloadToolServerTray';

var
  TargetInstallDir: String;
  OldExecutablePath: String;

#include "tools\installer-storage.iss"
#include "tools\installer-runtime.iss"
#include "tools\installer-online-update.iss"

function LFU_SharedRoot: String; forward;
function LFU_StopOwnedPrograms(KeepServerTask: Boolean): Boolean; forward;
function LFU_StopOwnedBackendService: Boolean; forward;

function ManagedUpdate: Boolean;
begin
  Result := ExpandConstant('{param:LABFLOWMANAGEDUPDATE|0}') = '1';
end;

function ExistingInstallDir: String;
begin
  Result := '';
  RegQueryStringValue(HKLM, AppUninstallKey, 'InstallLocation', Result);
  if Result = '' then RegQueryStringValue(HKCU, AppUninstallKey, 'InstallLocation', Result);
  if Result <> '' then Result := RemoveBackslashUnlessRoot(Result);
end;

function GetTargetDir(Param: String): String;
var
  Candidate: String;
begin
  Candidate := ExistingInstallDir;
  if (Candidate <> '') and (FileExists(AddBackslash(Candidate) + 'labflow.exe') or FileExists(AddBackslash(Candidate) + 'workload-tool.exe')) then begin
    TargetInstallDir := Candidate;
    Result := Candidate;
    exit;
  end;
  Candidate := ExpandConstant('{autopf}\labflow');
  if not FileExists(AddBackslash(Candidate) + 'labflow.exe') then begin
    if FileExists(ExpandConstant('{autopf}\样品管理系统服务器版\workload-tool.exe')) then
      Candidate := ExpandConstant('{autopf}\样品管理系统服务器版');
  end;
  TargetInstallDir := Candidate;
  Result := Candidate;
end;

function StopApplication: Boolean;
var
  ResultCode: Integer;
begin
  Result := False;
  if FileExists(ExpandConstant('{app}\labflow.exe')) then begin
    if not Exec(ExpandConstant('{app}\labflow.exe'), '--quit --config-path "' + AddBackslash(LFU_SharedRoot) + 'server-config.toml"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then exit;
  end;
  Result := LFU_StopOwnedBackendService and LFU_StopOwnedPrograms(True);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Shared, Storage: String;
  LegacyLayout: Boolean;
begin
  Result := '';
  NeedsRestart := False;
  Shared := LFS_SharedRoot;
  Storage := LFS_ReadStorageRoot(Shared, LegacyLayout);
  if LFS_StorageError <> '' then begin
    Result := LFS_StorageError + ' 热更新未修改程序或数据，请使用完整安装包修复或重装。';
    exit;
  end;
  if ManagedUpdate then begin
    if not WizardSilent or (ExistingInstallDir = '') or
      (CompareText(RemoveBackslashUnlessRoot(ExpandConstant('{app}')), ExistingInstallDir) <> 0) or
      (CompareText(ExpandConstant('{param:LABFLOWCONFIG|}'), AddBackslash(Shared) + 'server-config.toml') <> 0) or
      not FileExists(ExpandConstant('{app}\labflow.exe')) then begin
      Result := '无人值守更新只支持已注册的完整安装及其标准服务器配置；未修改文件。';
      exit;
    end;
  end;
  if not FileExists(AddBackslash(Shared) + 'server-config.toml') or
    (LFS_ConfiguredAppData(Shared) = '') or not LFS_HasCluster(Storage, LegacyLayout) then begin
    Result := '现有配置或 PostgreSQL 数据目录不完整，热更新未修改程序或数据，请使用完整安装包修复或重装。';
    exit;
  end;
  if not FileExists(ExpandConstant('{app}\labflow.exe')) and
    not FileExists(ExpandConstant('{app}\workload-tool.exe')) then begin
    Result := '未找到现有labflow程序，请先安装完整服务器版。';
    exit;
  end;
  if not LF_HasVisualCppRuntime then begin
    Result := 'Microsoft Visual C++ x64 运行库未就绪，热更新已在修改程序和数据前停止。请使用完整服务器安装包修复运行环境后再升级。';
    exit;
  end;
  OnlineProgramSetupCode := PrepareOnlineUpdateProgram(AddBackslash(Shared) + 'server-config.toml', Storage, LFS_ConfiguredAppData(Shared));
  if ManagedUpdate and (OnlineProgramSetupCode <> 0) then
    Result := '程序目录未通过在线更新权限检查，热更新未替换程序。请检查安装日志。';
end;

procedure PrepareUpgrade;
var
  BackupDir: String;
  ResultCode: Integer;
begin
  TargetInstallDir := ExpandConstant('{app}');
  OldExecutablePath := AddBackslash(TargetInstallDir) + 'labflow.exe';
  if not FileExists(OldExecutablePath) then OldExecutablePath := AddBackslash(TargetInstallDir) + 'workload-tool.exe';
  if not FileExists(OldExecutablePath) then
    RaiseException('未找到现有labflow程序，热更新已中止。请先安装完整服务器版。');
  if not ManagedUpdate then begin
    if not StopApplication then
      RaiseException('无法完全停止旧程序，热更新已在替换文件前中止。');
  end;
  BackupDir := AddBackslash(TargetInstallDir) + 'backup\before-v{#MyAppVersion}-' + GetDateTimeString('yyyymmdd-hhnnss', '-', ':');
  if not ForceDirectories(BackupDir) then RaiseException('无法创建旧程序备份目录。');
  if not CopyFile(OldExecutablePath, AddBackslash(BackupDir) + 'labflow.exe', False) then
    RaiseException('无法备份旧程序，原程序未被替换。');
  if DirExists(AddBackslash(TargetInstallDir) + 'static') then begin
    if not ForceDirectories(AddBackslash(BackupDir) + 'static') then RaiseException('无法创建旧静态资源备份目录。');
    if not Exec(ExpandConstant('{sys}\robocopy.exe'),
      '"' + AddBackslash(TargetInstallDir) + 'static" "' + AddBackslash(BackupDir) + 'static" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode > 7) then
      RaiseException('无法备份旧静态资源，原程序未被替换。');
  end;
end;

procedure InitializeWizard;
var
  Selection: String;
begin
  GetTargetDir('');
  if FileExists(AddBackslash(TargetInstallDir) + 'labflow.exe') then begin
    Selection := WizardSelectedTasks(False);
    StringChangeEx(Selection, 'autostart', '', True);
    if RegValueExists(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'labflow') then Selection := Selection + ',autostart';
    WizardSelectTasks(Selection);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode, OnlineSetupCode: Integer;
  Parameters, Configuration: String;
  Root: Integer;
  Headless: Boolean;
begin
  if CurStep = ssPostInstall then begin
    Configuration := AddBackslash(LFU_SharedRoot) + 'server-config.toml';
    if ManagedUpdate then begin
      if RunOnlineSetup(Configuration, ' -FinishManagedUpdate') <> 0 then
        RaiseException('新程序未通过在线更新权限检查。请检查更新日志。');
      if not RegWriteStringValue(HKLM, AppUninstallKey, 'DisplayVersion', '{#MyAppVersion}') then
        RaiseException('无法写入已安装版本。请检查更新日志。');
      exit;
    end;
    Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="Workload Tool Server"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="labflow"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    if not Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall add rule name="labflow" dir=in action=allow protocol=TCP program="' + ExpandConstant('{app}\labflow.exe') + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
      RaiseException('无法配置labflow防火墙规则。');
    Root := HKLM;
    if not RegKeyExists(HKLM, AppUninstallKey) then Root := HKCU;
    if RegKeyExists(Root, AppUninstallKey) then begin
      RegWriteStringValue(Root, AppUninstallKey, 'DisplayName', 'labflow');
      RegWriteStringValue(Root, AppUninstallKey, 'Publisher', 'HotLL');
      RegWriteStringValue(Root, AppUninstallKey, 'DisplayVersion', '{#MyAppVersion}');
      RegWriteStringValue(Root, AppUninstallKey, 'DisplayIcon', ExpandConstant('{app}\labflow.exe'));
    end;
    DeleteFile(ExpandConstant('{app}\workload-tool.exe'));
    OnlineSetupCode := ConfigureOnlineUpdate(Configuration);
    Headless := StartConfiguredServer(Configuration);
    if not Headless then begin
      if not Exec(ExpandConstant('{app}\labflow.exe'), '--prepare-desktop-access --config-path "' + Configuration + '"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
        RaiseException('旧云端凭据权限迁移失败，原数据已保留。');
      Parameters := '--set-autostart off';
      if WizardIsTaskSelected('autostart') then Parameters := '--set-autostart on';
      if not ExecAsOriginalUser(ExpandConstant('{app}\labflow.exe'), Parameters + ' --config-path "' + Configuration + '"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
        RaiseException('无法保存当前Windows用户的开机启动设置。');
      if not ExecAsOriginalUser(ExpandConstant('{app}\labflow.exe'), '--startup --config-path "' + Configuration + '"', ExpandConstant('{app}'), SW_HIDE, ewNoWait, ResultCode) then
        RaiseException('更新已完成，但无法自动启动labflow，请使用启动快捷方式。');
    end;
    ReportOnlineSetup(OnlineSetupCode);
  end;
end;

#include "tools\installer-uninstall.iss"


