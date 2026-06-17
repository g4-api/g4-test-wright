$ErrorActionPreference = "Stop"

$Root = Resolve-Path "$PSScriptRoot\.."
$ElectronDist = Join-Path $Root "node_modules\electron\dist"
$OutRoot = Join-Path $Root "out"
$OutApp = Join-Path $OutRoot "g4-test-wright-win"
$ResourcesApp = Join-Path $OutApp "resources\app"

if (!(Test-Path $ElectronDist)) {
    throw "Electron runtime not found. Run: npm install"
}

if (Test-Path $OutApp) {
    Remove-Item $OutApp -Recurse -Force
}

New-Item -ItemType Directory -Force -Path $OutApp | Out-Null
New-Item -ItemType Directory -Force -Path $ResourcesApp | Out-Null

# Copy Electron runtime.
Copy-Item "$ElectronDist\*" $OutApp -Recurse -Force

# Copy app files.
Copy-Item "$Root\package.json" $ResourcesApp -Force
Copy-Item "$Root\src" $ResourcesApp -Recurse -Force

# Rename executable.
$ElectronExe = Join-Path $OutApp "electron.exe"
$AppExe = Join-Path $OutApp "G4 Test Wright.exe"

if (Test-Path $ElectronExe) {
    Rename-Item $ElectronExe "G4 Test Wright.exe"
}

Write-Host ""
Write-Host "Portable build created:"
Write-Host $OutApp
Write-Host ""
Write-Host "Run:"
Write-Host $AppExe