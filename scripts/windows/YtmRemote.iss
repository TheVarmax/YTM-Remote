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
MinVersion=10.0.18362
SetupIconFile=..\..\desktop\YtmRemote.Shell\app.ico
UninstallDisplayIcon={app}\YTM Remote.exe
OutputDir=..\..\release
OutputBaseFilename=YTM-Remote-{#AppVersion}-Setup-x64
Compression=lzma2
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
WizardStyle=modern
#ifdef SignedBuild
SignTool=ytmrelease
#endif

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked
Name: "companion"; Description: "Install YouTube Music Desktop if missing (download ~153 MB)"; Check: CompanionMissing
Name: "privatelan"; Description: "Allow phone access on private Wi-Fi (Windows will ask for permission)"

[Files]
Source: "..\..\release\YTMRemote\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\YTM Remote"; Filename: "{app}\YTM Remote.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\YTM Remote"; Filename: "{app}\YTM Remote.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{localappdata}\youtube_music_desktop_app\Update.exe"; Parameters: "--processStart youtube-music-desktop-app.exe"; Flags: nowait skipifsilent; Check: InstalledCompanion
Filename: "{app}\YTM Remote.exe"; Parameters: "{code:LaunchParameters}"; Description: "Launch YTM Remote"; Flags: nowait postinstall skipifsilent

[Code]
const
  WebViewKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  DotNetKey = 'Software\Microsoft\NET Framework Setup\NDP\v4\Full';
  AutorunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';
  CompanionKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\youtube_music_desktop_app';
  CompanionSetup = 'YouTube.Music.Desktop.App-2.1.0.Setup.exe';
  CompanionUrl = 'https://github.com/ytmdesktop/ytmdesktop/releases/download/v2.1.0/' + CompanionSetup;
  CompanionHash = '98c31b86946f89fda70c5a86e7ec1a7b4fe0a54f1f048e5d2cd072eec59b765d';
  WebViewSetup = 'MicrosoftEdgeWebview2Setup.exe';
  WebViewUrl = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';

var
  DownloadPage: TDownloadWizardPage;
  CompanionInstalledBySetup: Boolean;

function HasWebView(Root: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, WebViewKey, 'pv', Version) and
    (Version <> '') and (Version <> '0.0.0.0');
end;

function WebViewInstalled: Boolean;
begin
  Result := HasWebView(HKLM32) or HasWebView(HKLM64) or HasWebView(HKCU32) or HasWebView(HKCU64);
end;

function CompanionMissing: Boolean;
var
  Dir: String;
begin
  Result := not FileExists(ExpandConstant('{localappdata}\youtube_music_desktop_app\Update.exe'));
  if Result and RegQueryStringValue(HKCU, CompanionKey, 'InstallLocation', Dir) then
    Result := not FileExists(AddBackslash(Dir) + 'Update.exe');
end;

function InstalledCompanion: Boolean;
begin
  Result := CompanionInstalledBySetup and
    FileExists(ExpandConstant('{localappdata}\youtube_music_desktop_app\Update.exe'));
end;

function LaunchParameters(Param: String): String;
begin
  Result := '';
  if WizardIsTaskSelected('privatelan') then Result := '--setup-private-lan';
end;

procedure InitializeWizard;
begin
  DownloadPage := CreateDownloadPage('Downloading prerequisites',
    'Setup downloads missing components from their official publishers.', nil);
  DownloadPage.ShowBaseNameInsteadOfUrl := True;
end;

function RunPrerequisite(const Name, Args: String): Boolean;
var Code: Integer;
begin
  Result := Exec(ExpandConstant('{tmp}\') + Name, Args, ExpandConstant('{tmp}'),
    SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  if not Result then Log(Format('%s did not complete successfully (code %d).', [Name, Code]));
end;

function VerifyWebViewBootstrapper: Boolean;
var
  Code: Integer;
  Command: String;
begin
  Command := '$s = Get-AuthenticodeSignature -LiteralPath ''.\' + WebViewSetup + '''' +
    '; if ($s.Status -ne ''Valid'' -or $s.SignerCertificate.Subject -notmatch ''(?:^|,\s*)O=Microsoft Corporation(?:,|$)'') { exit 1 }';
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -Command ' + AddQuotes(Command),
    ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

function InstallPrerequisites: String;
var NeedWebView, NeedCompanion: Boolean;
begin
  Result := '';
  NeedWebView := not WebViewInstalled;
  NeedCompanion := CompanionMissing and WizardIsTaskSelected('companion');
  if not (NeedWebView or NeedCompanion) then Exit;

  DownloadPage.Clear;
  if NeedWebView then DownloadPage.Add(WebViewUrl, WebViewSetup, '');
  if NeedCompanion then DownloadPage.Add(CompanionUrl, CompanionSetup, CompanionHash);
  if not WizardSilent then DownloadPage.Show;
  try
    try
      DownloadPage.Download;
    except
      Log(GetExceptionMessage);
      Result := 'Could not download or verify a required component. Check your internet connection and try again.';
      Exit;
    end;
  finally
    if not WizardSilent then DownloadPage.Hide;
  end;
  if NeedWebView then begin
    if not VerifyWebViewBootstrapper then begin
      Result := 'Could not verify the Microsoft signature of the WebView2 installer.';
      Exit;
    end;
    if not RunPrerequisite(WebViewSetup, '/silent /install') or not WebViewInstalled then begin
      Result := 'Microsoft Edge WebView2 Runtime could not be installed. Try again after checking Windows Update.';
      Exit;
    end;
  end;
  if NeedCompanion then begin
    if not RunPrerequisite(CompanionSetup, '--silent') or CompanionMissing then
      Result := 'YouTube Music Desktop could not be installed. Close any running copy and try again.'
    else
      CompanionInstalledBySetup := True;
  end;
end;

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
  Framework: Cardinal;
  PreviousDir: String;
begin
  Result := '';
  if not (RegQueryDWordValue(HKLM64, DotNetKey, 'Release', Framework) and (Framework >= 528040)) then begin
    Result := 'This Windows installation is missing its .NET Framework 4.8 component. Repair Windows and try again.';
    Exit;
  end;
  Result := InstallPrerequisites;
  if Result <> '' then Exit;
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

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  Autorun: String;
begin
  if (Step = usUninstall) and RegQueryStringValue(HKCU, AutorunKey, 'YTM Remote', Autorun) and
    (CompareText(Autorun, '"' + ExpandConstant('{app}\YTM Remote.exe') + '" --autostart') = 0) then
    RegDeleteValue(HKCU, AutorunKey, 'YTM Remote');
end;
