var
  OnlineProgramSetupCode: Integer;
  OnlineSetupExtracted: Boolean;

procedure LogOnlineSetupOutput(const S: String; const Error, FirstLine: Boolean);
begin
  Log('计划任务工具：' + S);
end;

function RunOnlineSetup(const Configuration, Options: String): Integer;
begin
  if not OnlineSetupExtracted then begin
    try
      ExtractTemporaryFile('register-online-update-task.ps1');
      ExtractTemporaryFile('online-update-common.ps1');
      OnlineSetupExtracted := True;
    except
      Log('无法提取安装包内的在线更新初始化工具：' + GetExceptionMessage);
      Result := -1;
      exit;
    end;
  end;
  if not ExecAndLogOutput(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\register-online-update-task.ps1') +
    '" -InstallDir "' + ExpandConstant('{app}') + '" -ConfigPath "' + Configuration + '"' + Options,
    ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Result, @LogOnlineSetupOutput) then begin
    Log('无法运行计划任务工具：' + SysErrorMessage(Result));
    Result := -1;
  end;
  Log('计划任务工具' + Options + ' 退出代码：' + IntToStr(Result));
end;

function UpdatePathsOverlap(const First, Second: String): Boolean;
var
  FirstRoot, SecondRoot: String;
begin
  Result := False;
  if (First = '') or (Second = '') then exit;
  FirstRoot := Lowercase(AddBackslash(ExpandFileName(First)));
  SecondRoot := Lowercase(AddBackslash(ExpandFileName(Second)));
  Result := (Pos(FirstRoot, SecondRoot) = 1) or (Pos(SecondRoot, FirstRoot) = 1);
end;

function PrepareOnlineUpdateProgram(const Configuration, StorageRoot, ApplicationData: String): Integer;
var
  InstallDirectory, SharedRoot, UpdatesRoot: String;
begin
  Result := 1;
  InstallDirectory := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  SharedRoot := ExtractFileDir(Configuration);
  UpdatesRoot := LFS_ConfiguredPath(SharedRoot, 'online_update_root');
  if UpdatesRoot = '' then begin
    UpdatesRoot := ExpandConstant('{commonappdata}\LabFlow-Updates');
    if DirExists('D:\gx\sftp\inbox') then UpdatesRoot := 'D:\gx';
  end;
  if UpdatePathsOverlap(InstallDirectory, StorageRoot) or UpdatePathsOverlap(InstallDirectory, ApplicationData) or
    UpdatePathsOverlap(InstallDirectory, SharedRoot) or UpdatePathsOverlap(InstallDirectory, UpdatesRoot) or
    UpdatePathsOverlap(InstallDirectory, ExpandConstant('{win}')) or
    (CompareText(InstallDirectory, ExpandConstant('{autopf}')) = 0) or
    (CompareText(InstallDirectory, ExpandConstant('{pf32}')) = 0) or
    (CompareText(InstallDirectory, ExpandConstant('{commonappdata}')) = 0) or
    DirExists(AddBackslash(InstallDirectory) + 'sftp\inbox') then begin
    Log('在线更新需要独立的程序目录；未修改其他目录的权限。');
    exit;
  end;
  if not ForceDirectories(InstallDirectory) then begin
    Log('无法创建在线更新程序目录：' + InstallDirectory);
    exit;
  end;
  Result := RunOnlineSetup(Configuration, ' -PrepareProgram');
end;

function ConfigureOnlineUpdate(const Configuration: String): Integer;
begin
  Result := OnlineProgramSetupCode;
  if Result = 0 then Result := RunOnlineSetup(Configuration, '');
end;

procedure ReportOnlineSetup(const ExitCode: Integer);
begin
  if ExitCode <> 0 then begin
    Log('在线更新未自动启用，退出代码 ' + IntToStr(ExitCode));
    SuppressibleMsgBox('在线更新未启用，不影响应用启动。退出代码：' + IntToStr(ExitCode) + #13#10 +
      '安装日志：' + ExpandConstant('{log}'), mbInformation, MB_OK, IDOK);
  end;
end;

function StartConfiguredServer(const Configuration: String): Boolean;
var
  ExitCode: Integer;
begin
  ExitCode := RunOnlineSetup(Configuration, ' -StartExisting');
  if (ExitCode <> 0) and (ExitCode <> 3) then
    RaiseException('无法启动已有的服务器计划任务。退出代码：' + IntToStr(ExitCode) + #13#10 +
      '安装日志：' + ExpandConstant('{log}'));
  Result := ExitCode = 0;
end;
