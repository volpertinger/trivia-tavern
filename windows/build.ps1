param(
    [ValidatePattern('^v24\.\d+\.\d+$')]
    [string]$NodeVersion,
    [ValidateSet('x64', 'arm64')]
    [string]$Architecture = 'x64',
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version = '0.0.0',
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\dist'),
    [switch]$Installer
)

$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
if (-not $NodeVersion) {
    $NodeVersion = 'v' + (Get-Content -LiteralPath (Join-Path $repository '.node-version') -Raw).Trim()
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    throw 'The 64-bit .NET Framework 4 compiler is required to build the launcher.'
}

$temporary = New-Item -ItemType Directory -Path (
    Join-Path ([IO.Path]::GetTempPath()) ('trivia-tavern-' + [guid]::NewGuid().ToString('N')))
$stage = New-Item -ItemType Directory -Path (Join-Path $temporary.FullName 'TriviaTavern')
$runtime = New-Item -ItemType Directory -Path (Join-Path $stage.FullName 'runtime')
$archiveName = "node-$NodeVersion-win-$Architecture.zip"
$archive = Join-Path $temporary.FullName $archiveName
$checksums = Join-Path $temporary.FullName 'SHASUMS256.txt'
$distribution = "https://nodejs.org/dist/$NodeVersion"

try {
    Invoke-WebRequest -UseBasicParsing -Uri "$distribution/$archiveName" -OutFile $archive
    Invoke-WebRequest -UseBasicParsing -Uri "$distribution/SHASUMS256.txt" -OutFile $checksums
    $entry = Get-Content -LiteralPath $checksums | Where-Object {
        ($_ -split '\s+', 2)[1] -eq $archiveName
    } | Select-Object -First 1
    $digest = ($entry -split '\s+', 2)[0]
    if (-not $digest -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $digest) {
        throw "The Node.js archive does not match the official SHA-256 checksum."
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $temporary.FullName
    $node = Join-Path $temporary.FullName "node-$NodeVersion-win-$Architecture"
    Copy-Item -LiteralPath (Join-Path $node 'node.exe'), (Join-Path $node 'LICENSE') -Destination $runtime.FullName

    $launcher = Join-Path $stage.FullName 'TriviaTavern.exe'
    $assemblyInfo = Join-Path $temporary.FullName 'AssemblyInfo.cs'
    @"
using System.Reflection;
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("$Version")]
"@ | Set-Content -LiteralPath $assemblyInfo -Encoding UTF8
    & $compiler /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 `
        /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/out:$launcher" `
        (Join-Path $PSScriptRoot 'Launcher.cs') $assemblyInfo
    if ($LASTEXITCODE -ne 0) { throw "Launcher compilation failed (exit $LASTEXITCODE)." }
    foreach ($item in @('core', 'games', 'question-bank', 'studio', 'server.js', 'settings.json', 'README.md')) {
        Copy-Item -LiteralPath (Join-Path $repository $item) -Destination $stage.FullName -Recurse
    }

    Set-Content -LiteralPath (Join-Path $stage.FullName 'VERSION') -Value $Version -Encoding ascii

    $output = New-Item -ItemType Directory -Path $OutputDirectory -Force
    $artifact = "TriviaTavern-Windows-$Architecture"
    $zip = Join-Path $output.FullName "$artifact.zip"
    Compress-Archive -LiteralPath $stage.FullName -DestinationPath $zip -CompressionLevel Optimal -Force
    Write-Output $zip
    if ($Installer) {
        $inno = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
        if (-not (Test-Path -LiteralPath $inno)) { throw 'Inno Setup 6 is required to build the installer.' }
        $supportedArchitecture = if ($Architecture -eq 'arm64') { 'arm64' } else { 'x64os' }
        & $inno "/O$($output.FullName)" "/DStagePath=$($stage.FullName)" "/DVersion=$Version" `
            "/DArchitecture=$supportedArchitecture" "/DOutputName=$artifact-Setup" (Join-Path $PSScriptRoot 'installer.iss')
        if ($LASTEXITCODE -ne 0) { throw "Installer compilation failed (exit $LASTEXITCODE)." }
        Get-Item -LiteralPath (Join-Path $output.FullName "$artifact-Setup.exe")
    }
} finally {
    $resolved = (Resolve-Path -LiteralPath $temporary.FullName).Path
    if ($resolved -eq $temporary.FullName -and (Split-Path -Leaf $resolved) -match '^trivia-tavern-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
