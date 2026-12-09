# Project Tartarus — PyInstaller Sidecar Build Script (Windows)
# Compiles main.py into src-tauri/binaries/tartarus-backend-x86_64-pc-windows-msvc.exe
# as expected by Tauri v2 bundle.externalBin ("binaries/tartarus-backend").

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

$EntryScript = if (Test-Path "$RepoRoot\main.py") { "$RepoRoot\main.py" } else { "$RepoRoot\backend\main.py" }
$TargetDir = "$RepoRoot\src-tauri\binaries"

if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
}

Write-Host "[Project Tartarus] Compiling FastAPI + Gemini sidecar from $EntryScript..." -ForegroundColor Cyan

pyinstaller --onefile --noconsole --clean `
  --hidden-import=uvicorn.logging `
  --hidden-import=uvicorn.loops.auto `
  --hidden-import=uvicorn.protocols.http.auto `
  --hidden-import=uvicorn.protocols.websockets.auto `
  --hidden-import=uvicorn.lifespan.on `
  --hidden-import=google.generativeai `
  --hidden-import=dotenv `
  --distpath $TargetDir `
  --name tartarus-backend-x86_64-pc-windows-msvc `
  $EntryScript

Write-Host "[Project Tartarus] Sidecar compiled to $TargetDir\tartarus-backend-x86_64-pc-windows-msvc.exe" -ForegroundColor Green
