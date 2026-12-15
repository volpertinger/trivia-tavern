[Setup]
AppId=TriviaTavern
AppName=Trivia Tavern
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\Trivia Tavern
DefaultGroupName=Trivia Tavern
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed={#Architecture}
ArchitecturesInstallIn64BitMode={#Architecture}
MinVersion=10.0.0
OutputBaseFilename={#OutputName}
Compression=lzma2
SolidCompression=yes

[Files]
Source: "{#StagePath}\*"; DestDir: "{app}"; Excludes: "settings.json"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StagePath}\settings.json"; DestDir: "{app}"; Flags: onlyifdoesntexist

[Icons]
Name: "{autoprograms}\Trivia Tavern"; Filename: "{app}\TriviaTavern.exe"; WorkingDir: "{app}"
Name: "{autoprograms}\Trivia Tavern — Банк вопросов"; Filename: "{app}\TriviaTavern.exe"; Parameters: "--studio"; WorkingDir: "{app}"
