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
Source: "{#StagePath}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Trivia Tavern"; Filename: "{app}\TriviaTavern.exe"; WorkingDir: "{app}"
