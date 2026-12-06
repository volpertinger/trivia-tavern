param(
    [ValidatePattern('^v24\.\d+\.\d+$')]
    [string]$NodeVersion = 'v24.22.3',
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\dist')
)

$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    throw 'The 64-bit .NET Framework 4 compiler is required to build the launcher.'
}

$temporary = New-Item -ItemType Directory -Path (
    Join-Path ([IO.Path]::GetTempPath()) ('trivia-tavern-' + [guid]::NewGuid().ToString('N')))
$stage = New-Item -ItemType Directory -Path (Join-Path $temporary.FullName 'TriviaTavern')
$runtime = New-Item -ItemType Directory -Path (Join-Path $stage.FullName 'runtime')
$archiveName = "node-$NodeVersion-win-x64.zip"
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
    $node = Join-Path $temporary.FullName "node-$NodeVersion-win-x64"
    Copy-Item -LiteralPath (Join-Path $node 'node.exe'), (Join-Path $node 'LICENSE') -Destination $runtime.FullName

    $launcher = Join-Path $stage.FullName 'TriviaTavern.exe'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 `
        /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/out:$launcher" `
        (Join-Path $PSScriptRoot 'Launcher.cs')
    if ($LASTEXITCODE -ne 0) { throw "Launcher compilation failed (exit $LASTEXITCODE)." }
    foreach ($item in @('core', 'games', 'server.js', 'README.md')) {
        Copy-Item -LiteralPath (Join-Path $repository $item) -Destination $stage.FullName -Recurse
    }

    $output = New-Item -ItemType Directory -Path $OutputDirectory -Force
    $zip = Join-Path $output.FullName 'TriviaTavern-Windows-x64.zip'
    Compress-Archive -LiteralPath $stage.FullName -DestinationPath $zip -CompressionLevel Optimal -Force
    Write-Output $zip
} finally {
    $resolved = (Resolve-Path -LiteralPath $temporary.FullName).Path
    if ($resolved -eq $temporary.FullName -and (Split-Path -Leaf $resolved) -match '^trivia-tavern-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
