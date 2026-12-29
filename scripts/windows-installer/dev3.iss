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

[Files]
; First, so Setup reaches it before the archive is unpacked.
Source: "close-dev3.ps1"; DestDir: "{#Base}\uninstall"; Flags: ignoreversion
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\{#DisplayName}"; Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Check: NeedsStartEntry
Name: "{userdesktop}\{#DisplayName}"; Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Check: NeedsDesktopIcon

[Run]
Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Flags: nowait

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
  if Dev3Processes(SetupScript, 'check') <> DEV3_RUNS then OpenDev3;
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
