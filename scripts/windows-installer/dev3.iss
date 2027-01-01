; The one-file Windows installer. Built by build.ts, which passes every define.
; It installs into the folder the in-app updater replaces, so an update never leaves a second copy behind.
; Why it works this way: decisions/2026/12/29/windows-one-file-installer.md

#define Base "{localappdata}\" + Identifier + "\" + Channel

[Setup]
AppId={#Identifier}.{#Channel}
AppName={#DisplayName}
; No AppVersion: an in-app update would leave the old number in Windows' list of apps.
AppVerName={#DisplayName}
AppPublisher=dev3
AppPublisherURL=https://dev3.h0x91b.com
VersionInfoVersion={#Version}
VersionInfoDescription={#DisplayName} Setup
VersionInfoProductName={#DisplayName}
DefaultDirName={#Base}\app
UninstallFilesDir={#Base}\uninstall
UninstallDisplayIcon={app}\bin\launcher.exe
SetupIconFile={#Icon}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableFinishedPage=yes
UsePreviousAppDir=no
UsePreviousLanguage=no
ShowLanguageDialog=no
CloseApplications=no
SetupMutex={#Identifier}.{#Channel}.setup
WizardStyle=modern
Compression=lzma2/max
LZMANumBlockThreads=4
SolidCompression=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "pt"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Messages]
en.ConfirmUninstall=Remove %1 from this computer?%n%nIf it is running, it will be closed. Your projects, tasks and settings in the .dev3.0 folder stay.
ru.ConfirmUninstall=Удалить %1 с этого компьютера?%n%nЕсли программа запущена, она закроется. Ваши проекты, задачи и настройки в папке .dev3.0 останутся.
es.ConfirmUninstall=¿Quitar %1 de este equipo?%n%nSi está abierto, se cerrará. Tus proyectos, tareas y ajustes de la carpeta .dev3.0 se conservan.
pt.ConfirmUninstall=Remover %1 deste computador?%n%nSe estiver aberto, será fechado. Seus projetos, tarefas e configurações na pasta .dev3.0 continuam lá.

[CustomMessages]
en.CloseRunning=%1 is running. Setup will close it now and open it again when it is done.%n%nYour projects, tasks and chats are kept. If an agent is working, you may want to let it finish first.
ru.CloseRunning=%1 сейчас запущен. Установщик закроет его и откроет снова, когда закончит.%n%nВаши проекты, задачи и чаты сохранятся. Если агент ещё работает, лучше сначала дать ему закончить.
es.CloseRunning=%1 está abierto. El instalador lo cerrará ahora y lo volverá a abrir al terminar.%n%nTus proyectos, tareas y chats se conservan. Si un agente está trabajando, quizá prefieras dejar que termine.
pt.CloseRunning=%1 está aberto. O instalador vai fechá-lo agora e abri-lo de novo ao terminar.%n%nSeus projetos, tarefas e chats são mantidos. Se um agente estiver trabalhando, talvez seja melhor deixá-lo terminar antes.
en.CloseRefused=%1 is still running and nothing was changed.
ru.CloseRefused=%1 всё ещё запущен, ничего не изменилось.
es.CloseRefused=%1 sigue abierto y no se ha cambiado nada.
pt.CloseRefused=%1 continua aberto e nada foi alterado.
en.FolderInUse=Another program is using a file of the installed %1, so nothing was changed. Close terminals and windows opened in this folder, or restart the computer, then run Setup again:%n%n%2
ru.FolderInUse=Другая программа использует файл установленного %1, поэтому ничего не изменилось. Закройте терминалы и окна, открытые в этой папке, или перезагрузите компьютер и запустите установщик ещё раз:%n%n%2
es.FolderInUse=Otro programa está usando un archivo del %1 instalado, así que no se ha cambiado nada. Cierra los terminales y ventanas abiertos en esta carpeta, o reinicia el equipo, y vuelve a ejecutar el instalador:%n%n%2
pt.FolderInUse=Outro programa está usando um arquivo do %1 instalado, então nada foi alterado. Feche os terminais e janelas abertos nesta pasta, ou reinicie o computador, e execute o instalador de novo:%n%n%2
en.NewerInstalled=%1 is already installed in a newer version (%2, this installer has %3). Setup will open it and change nothing.
ru.NewerInstalled=%1 уже установлен, и версия новее (%2, а в установщике %3). Установщик просто откроет его и ничего не изменит.
es.NewerInstalled=%1 ya está instalado en una versión más nueva (%2; este instalador tiene la %3). El instalador lo abrirá sin cambiar nada.
pt.NewerInstalled=%1 já está instalado em uma versão mais nova (%2; este instalador tem a %3). O instalador vai abri-lo sem alterar nada.
en.WebView2Offer=%1 needs Microsoft Edge WebView2 Runtime to show its window. It is missing or broken on this computer.%n%nDownload it from Microsoft and install it now? This needs an internet connection.
ru.WebView2Offer=Чтобы показать окно, %1 нужна среда Microsoft Edge WebView2 Runtime. На этом компьютере её нет или она повреждена.%n%nСкачать её с сайта Microsoft и установить сейчас? Нужен интернет.
es.WebView2Offer=%1 necesita Microsoft Edge WebView2 Runtime para mostrar su ventana. En este equipo falta o está dañado.%n%n¿Descargarlo de Microsoft e instalarlo ahora? Se necesita conexión a internet.
pt.WebView2Offer=O %1 precisa do Microsoft Edge WebView2 Runtime para mostrar a janela. Neste computador ele está ausente ou danificado.%n%nBaixar da Microsoft e instalar agora? É preciso ter conexão com a internet.
en.WebView2Manual=WebView2 Runtime is still not ready, so the %1 window may not open.%n%nTo install it yourself, get the "Evergreen Standalone Installer" (x64, or ARM64 on an ARM computer) from:%nhttps://developer.microsoft.com/microsoft-edge/webview2/%n%nWithout internet, download it on another computer and copy it here. Run it, then open %1.%n%nIf Windows Settings > Apps already lists it, choose Modify there to repair it.%n%nPress Ctrl+C to copy this text.
ru.WebView2Manual=WebView2 Runtime всё ещё не готова, поэтому окно %1 может не открыться.%n%nЧтобы установить её самостоятельно, скачайте "Evergreen Standalone Installer" (x64, а для компьютера на ARM — ARM64) отсюда:%nhttps://developer.microsoft.com/microsoft-edge/webview2/%n%nБез интернета скачайте файл на другом компьютере и перенесите сюда. Запустите его, затем откройте %1.%n%nЕсли среда уже есть в «Параметры Windows > Приложения», выберите там «Изменить», чтобы восстановить её.%n%nCtrl+C копирует этот текст.
es.WebView2Manual=WebView2 Runtime sigue sin estar listo, así que puede que la ventana de %1 no se abra.%n%nPara instalarlo tú mismo, descarga "Evergreen Standalone Installer" (x64, o ARM64 en un equipo ARM) desde:%nhttps://developer.microsoft.com/microsoft-edge/webview2/%n%nSin internet, descárgalo en otro equipo y cópialo aquí. Ejecútalo y después abre %1.%n%nSi ya aparece en Configuración de Windows > Aplicaciones, elige Modificar para repararlo.%n%nPulsa Ctrl+C para copiar este texto.
pt.WebView2Manual=O WebView2 Runtime ainda não está pronto, então a janela do %1 pode não abrir.%n%nPara instalar você mesmo, baixe o "Evergreen Standalone Installer" (x64, ou ARM64 em um computador ARM) em:%nhttps://developer.microsoft.com/microsoft-edge/webview2/%n%nSem internet, baixe em outro computador e copie para este. Execute-o e depois abra o %1.%n%nSe ele já aparece em Configurações do Windows > Aplicativos, escolha Modificar para repará-lo.%n%nPressione Ctrl+C para copiar este texto.

[Files]
; First, so Setup reaches it before the archive is unpacked.
Source: "close-dev3.ps1"; DestDir: "{#Base}\uninstall"; Flags: ignoreversion
Source: "verify-microsoft-signature.ps1"; Flags: dontcopy
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\{#DisplayName}"; Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Check: NeedsStartEntry
Name: "{userdesktop}\{#DisplayName}"; Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Check: NeedsDesktopIcon

[Run]
Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Flags: nowait; Check: WebView2Ready

[UninstallDelete]
; The updater replaces the whole folder, so its files are not the ones Setup wrote.
; The webview's own folder stays: it holds view settings.
Type: filesandordirs; Name: "{app}"
Type: filesandordirs; Name: "{#Base}\self-extraction"
Type: files; Name: "{#Base}\dev3-update.cmd"
Type: files; Name: "{#Base}\dev3-update.log"
Type: dirifempty; Name: "{#Base}"
Type: dirifempty; Name: "{localappdata}\{#Identifier}"

[Code]
const
  DEV3_RUNS = 10;
  SIGNED_BY_MICROSOFT = 20;
  WEBVIEW2_CLIENT = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  { Microsoft's permanent link to the Evergreen Bootstrapper. }
  WEBVIEW2_URL = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';
  WEBVIEW2_SETUP = 'MicrosoftEdgeWebview2Setup.exe';

type
  TUserObjectFlags = record
    Inherit, Reserved: BOOL;
    Flags: DWORD;
  end;

var
  HadApp, Closed, Moved, Finished: Boolean;

function AppDir: String;
begin
  Result := ExpandConstant('{#Base}\app');
end;

{ The installed copy waits here until the new one is complete. }
function PreviousDir: String;
begin
  Result := ExpandConstant('{#Base}\app-previous');
end;

function Dev3Processes(Script, Mode: String): Integer;
var
  Code: Integer;
begin
  Result := -1;
  if Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + Script + '" -App "' + AppDir +
    '" -Identifier "{#Identifier}" -Channel "{#Channel}" -Mode ' + Mode,
    '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Result := Code;
  Log('dev3 processes, ' + Mode + ': ' + IntToStr(Result));
end;

function SetupScript: String;
begin
  Result := ExpandConstant('{tmp}\close-dev3.ps1');
  if not FileExists(Result) then ExtractTemporaryFile('close-dev3.ps1');
end;

procedure OpenDev3;
var
  Code: Integer;
begin
  Exec(AppDir + '\bin\launcher.exe', '', AppDir + '\bin', SW_SHOWNORMAL, ewNoWait, Code);
end;

function InstalledVersion: String;
var
  Json: AnsiString;
  Text: String;
  At: Integer;
begin
  Result := '';
  if not LoadStringFromFile(AppDir + '\Resources\version.json', Json) then exit;
  Text := String(Json);
  At := Pos('"version":"', Text);
  if At = 0 then exit;
  Delete(Text, 1, At + 10);
  Result := Copy(Text, 1, Pos('"', Text) - 1);
end;

function GetProcessWindowStation: THandle;
  external 'GetProcessWindowStation@user32.dll stdcall';
function GetUserObjectInformation(Obj: THandle; Index: Integer; var Info: TUserObjectFlags; Size: DWORD; var Needed: DWORD): Integer;
  external 'GetUserObjectInformationW@user32.dll stdcall';

function EnvOn(Name: String): Boolean;
var
  Value: String;
begin
  Value := Lowercase(GetEnv(Name));
  Result := (Value <> '') and (Value <> '0') and (Value <> 'false');
end;

{ Nobody to answer: a silent run, a CI job, or a service without a visible desktop. }
function Unattended: Boolean;
var
  Info: TUserObjectFlags;
  Needed: DWORD;
begin
  Result := WizardSilent or EnvOn('CI') or EnvOn('GITHUB_ACTIONS') or EnvOn('TF_BUILD') or EnvOn('DEV3_HEADLESS') or EnvOn('SSH_CONNECTION');
  { 1 is UOI_FLAGS, and its first bit WSF_VISIBLE. }
  if Result then exit;
  Result := True;
  if GetUserObjectInformation(GetProcessWindowStation, 1, Info, 12, Needed) = 0 then exit;
  Result := (Info.Flags and 1) = 0;
end;

{ Registered with a version, and that version's browser is really on disk: a registry entry can outlive the files. }
function WebView2At(RootKey: Integer; DefaultFolder: String): Boolean;
var
  Version, Folder, Browser: String;
  MajorMinor, BuildRevision: Cardinal;
begin
  Result := False;
  if not RegQueryStringValue(RootKey, WEBVIEW2_CLIENT, 'pv', Version) then exit;
  if (Version = '') or (Version = '0.0.0.0') then exit;
  if not RegQueryStringValue(RootKey, WEBVIEW2_CLIENT, 'location', Folder) or (Folder = '') then Folder := DefaultFolder;
  Browser := AddBackslash(Folder) + Version + '\msedgewebview2.exe';
  Result := GetVersionNumbers(Browser, MajorMinor, BuildRevision);
end;

{ For all users (the 32-bit view of HKLM), or for this one. }
function WebView2Ready: Boolean;
begin
#ifdef WebView2TestMissing
  Result := False;
#else
  Result := WebView2At(HKLM32, ExpandConstant('{commonpf32}\Microsoft\EdgeWebView\Application'))
    or WebView2At(HKCU, ExpandConstant('{localappdata}\Microsoft\EdgeWebView\Application'));
#endif
  if Result then Log('WebView2: ready') else Log('WebView2: missing or broken');
end;

function SignedByMicrosoft(Path: String): Boolean;
var
  Code: Integer;
begin
  ExtractTemporaryFile('verify-microsoft-signature.ps1');
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\verify-microsoft-signature.ps1') +
    '" -Path "' + Path + '"', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = SIGNED_BY_MICROSOFT);
end;

procedure InstallWebView2;
var
  Path: String;
  Code: Integer;
begin
  try
    DownloadTemporaryFile(WEBVIEW2_URL, WEBVIEW2_SETUP, '', nil);
    Path := ExpandConstant('{tmp}\') + WEBVIEW2_SETUP;
    if not SignedByMicrosoft(Path) then
      Log('WebView2: the download has no valid Microsoft signature, so it was not run')
    { Without /silent, so Microsoft's own window shows the progress. }
    else if Exec(Path, '/install', '', SW_SHOWNORMAL, ewWaitUntilTerminated, Code) then
      Log('WebView2: the bootstrapper ended with ' + IntToStr(Code))
    else
      Log('WebView2: the bootstrapper did not start: ' + SysErrorMessage(Code));
  except
    Log('WebView2: the download failed: ' + GetExceptionMessage);
  end;
end;

{ dev3 is installed either way: the answer No, or a failure, only leads to the instructions. }
procedure OfferWebView2;
begin
  if WebView2Ready then exit;
  if Unattended then begin
    Log('WebView2: nothing offered, Setup is unattended');
    exit;
  end;
  if SuppressibleMsgBox(FmtMessage(CustomMessage('WebView2Offer'), ['{#DisplayName}']), mbConfirmation, MB_YESNO or MB_DEFBUTTON1, IDNO) = IDYES then
    InstallWebView2;
  if not WebView2Ready then
    SuppressibleMsgBox(FmtMessage(CustomMessage('WebView2Manual'), ['{#DisplayName}']), mbInformation, MB_OK, IDOK);
end;

function InitializeSetup: Boolean;
var
  Installed, Ours: Int64;
begin
  Result := True;
  HadApp := FileExists(AppDir + '\bin\launcher.exe');
  if not HadApp then exit;
  if not StrToVersion(InstalledVersion, Installed) or not StrToVersion('{#Version}', Ours) then exit;
  if ComparePackedVersion(Installed, Ours) <= 0 then exit;
  Result := False;
  SuppressibleMsgBox(FmtMessage(CustomMessage('NewerInstalled'), ['{#DisplayName}', InstalledVersion, '{#Version}']), mbInformation, MB_OK, IDOK);
  OfferWebView2;
  if WebView2Ready and (Dev3Processes(SetupScript, 'check') <> DEV3_RUNS) then OpenDev3;
end;

function SetAside: Boolean;
var
  Attempt: Integer;
begin
  Result := not DirExists(AppDir);
  if Result then exit;
  DelTree(PreviousDir, True, True, True);
  for Attempt := 1 to 20 do begin
    Result := RenameFile(AppDir, PreviousDir);
    Moved := Result;
    if Result then exit;
    Sleep(500);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  { Before anything is closed or moved. }
  OfferWebView2;
  if Dev3Processes(SetupScript, 'check') = DEV3_RUNS then begin
    if SuppressibleMsgBox(FmtMessage(CustomMessage('CloseRunning'), ['{#DisplayName}']), mbConfirmation, MB_OKCANCEL, IDOK) <> IDOK then begin
      Result := FmtMessage(CustomMessage('CloseRefused'), ['{#DisplayName}']);
      exit;
    end;
    Closed := True;
    Dev3Processes(SetupScript, 'stop');
  end;
  if not SetAside then
    Result := FmtMessage(CustomMessage('FolderInUse'), ['{#DisplayName}', AppDir]);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep <> ssPostInstall then exit;
  Finished := True;
  DelTree(PreviousDir, True, True, True);
end;

{ Cancelled or failed: the copy that was installed before comes back, and opens again if we closed it. }
procedure DeinitializeSetup;
begin
  if Finished then exit;
  if Moved then begin
    DelTree(AppDir, True, True, True);
    RenameFile(PreviousDir, AppDir);
  end;
  if Closed and FileExists(AppDir + '\bin\launcher.exe') then OpenDev3;
end;

{ An older dev3 left its own shortcut under another name. dev3 renames it at its next start, so a second one
  would only be in the way. An existing entry is left alone: a failed Setup removes the ones it wrote. }
function NeedsStartEntry: Boolean;
begin
  Result := not FileExists(ExpandConstant('{userprograms}\{#FormerName}.lnk')) and not FileExists(ExpandConstant('{userprograms}\{#DisplayName}.lnk'));
end;

{ Only the first time: who removed the icon does not want it back with every new version. }
function NeedsDesktopIcon: Boolean;
begin
  Result := not HadApp and not FileExists(ExpandConstant('{userdesktop}\{#FormerName}.lnk')) and not FileExists(ExpandConstant('{userdesktop}\{#DisplayName}.lnk'));
end;

procedure SHChangeNotify(EventId: Integer; Flags: Cardinal; Item1: String; Item2: Cardinal);
  external 'SHChangeNotify@shell32.dll stdcall';

{ dev3 writes shortcuts of its own, which Setup's log does not know. }
procedure RemoveOurShortcut(Path: String);
var
  Shell, Link: Variant;
  Target: String;
begin
  if not FileExists(Path) then exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(Path);
    Target := Link.TargetPath;
    if Pos(Lowercase(AppDir) + '\', Lowercase(Target)) = 1 then begin
      DeleteFile(Path);
      { SHCNE_DELETE with SHCNF_PATHW and SHCNF_FLUSH, or Explorer goes on drawing the icon. }
      SHChangeNotify(4, $1005, Path, 0);
    end;
  except
    Log('Could not read ' + Path + ': ' + GetExceptionMessage);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    Dev3Processes(ExpandConstant('{#Base}\uninstall\close-dev3.ps1'), 'stop');
  if CurUninstallStep = usPostUninstall then begin
    RemoveOurShortcut(ExpandConstant('{userprograms}\{#DisplayName}.lnk'));
    RemoveOurShortcut(ExpandConstant('{userdesktop}\{#DisplayName}.lnk'));
    RemoveOurShortcut(ExpandConstant('{userprograms}\{#FormerName}.lnk'));
    RemoveOurShortcut(ExpandConstant('{userdesktop}\{#FormerName}.lnk'));
  end;
end;
