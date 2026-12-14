; Electron installer. Keeps the same AppId for in-place upgrades.
[Setup]
AppId={{90507647-2380-4F28-9F87-31908806EA58}
AppName=YTM Remote
AppVersion={#AppVersion}
AppPublisher=Varmax
VersionInfoVersion={#AppVersion}.0
VersionInfoDescription=YTM Remote Setup
DefaultDirName={localappdata}\Programs\YTM Remote
DefaultGroupName=YTM Remote
DisableDirPage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
SetupIconFile=..\..\build\app.ico
UninstallDisplayIcon={app}\YTM Remote.exe
OutputDir=..\..\release
OutputBaseFilename=YTM-Remote-{#AppVersion}-Setup-x64
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
WizardStyle=modern
#ifdef SignedBuild
SignTool=ytmrelease
#endif

[Tasks]
Name: "firewall"; Description: "Allow phones on the local subnet of private networks (requires administrator approval)"
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[InstallDelete]
; Remove old Windows shell files and replace the packaged runtime folders.
Type: files; Name: "{app}\Microsoft.Web.WebView2.*.dll"
Type: files; Name: "{app}\WebView2Loader.dll"
Type: files; Name: "{app}\YTM Remote.exe.config"
Type: filesandordirs; Name: "{app}\runtimes"
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\web"
Type: filesandordirs; Name: "{app}\licenses"
Type: filesandordirs; Name: "{app}\locales"
Type: filesandordirs; Name: "{app}\resources"

[Files]
Source: "..\..\release\YTMRemote\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\YTM Remote"; Filename: "{app}\YTM Remote.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\YTM Remote"; Filename: "{app}\YTM Remote.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\YTM Remote.exe"; Description: "Launch YTM Remote"; Flags: nowait postinstall skipifsilent

[Code]
const
  AutorunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

{ Ask the installed instance to exit before its files are replaced. }
function StopApp(const AppDir: String): Boolean;
var
  Exe: String;
  Code: Integer;
begin
  Exe := AddBackslash(AppDir) + 'YTM Remote.exe';
  Result := not FileExists(Exe);
  if not Result then
    Result := Exec(Exe, '--shutdown', AppDir, SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  PreviousDir: String;
begin
  Result := '';
  PreviousDir := GetPreviousData('InstallDir', '');
  if (PreviousDir <> '') and not StopApp(PreviousDir) then
    Result := 'Exit the installed YTM Remote using its tray menu and try again.';
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'InstallDir', ExpandConstant('{app}'));
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopApp(ExpandConstant('{app}'));
  if not Result then
    SuppressibleMsgBox('Exit YTM Remote using its tray menu and retry uninstallation.', mbError, MB_OK, IDOK);
end;

procedure ConfigureFirewall(Installing: Boolean);
var
  Args, Failure, Dir: String;
  Code: Integer;
begin
  Dir := ExpandConstant('{app}');
  if Installing then begin
    Args := '--setup-firewall';
    Failure := 'Windows firewall setup did not finish. Use Repair firewall in Control centre.';
  end else begin
    Args := '--remove-firewall';
    Failure := 'Could not remove the YTM Remote private LAN rule. Check Windows Defender Firewall.';
  end;
  if not Exec(AddBackslash(Dir) + 'YTM Remote.exe', Args, Dir, SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
    SuppressibleMsgBox(Failure, mbInformation, MB_OK, IDOK);
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  if (Step = ssPostInstall) and WizardIsTaskSelected('firewall') and not WizardSilent then
    ConfigureFirewall(True);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  Autorun: String;
begin
  { Remove "Start with Windows" only when it points at this installation. }
  if (Step = usUninstall) and not UninstallSilent then
    ConfigureFirewall(False);
  if (Step = usUninstall) and RegQueryStringValue(HKCU, AutorunKey, 'YTM Remote', Autorun) and
    (Pos(Lowercase(ExpandConstant('{app}\YTM Remote.exe')), Lowercase(Autorun)) > 0) then
    RegDeleteValue(HKCU, AutorunKey, 'YTM Remote');
end;
