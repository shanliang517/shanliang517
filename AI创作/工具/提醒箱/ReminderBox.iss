; Reminder Box - Inno Setup installer script
; Build with ISCC.exe, or double-click 打包安装包.bat on Windows.
; This file is ASCII-only to avoid encoding issues.

#define MyAppName "Reminder Box"
#define MyAppVersion "1.1.0"
#define MyAppExeName "ReminderBox.exe"

[Setup]
; Fixed AppId lets Windows recognize upgrades and uninstalls.
AppId={{8F6E0D4B-7A3C-4E2F-9B1D-6C5A2E8F0D41}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=Reminder Box
DefaultDirName={localappdata}\Programs\ReminderBox
DefaultGroupName=Reminder Box
OutputDir=installer
OutputBaseFilename=ReminderBox-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
; Do not require elevation: config.json and data/ stay writable beside the exe.

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"

[Files]
Source: "{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Reminder Box"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\Reminder Box"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Launch Reminder Box"; Flags: nowait postinstall skipifsilent unchecked
