# Minuet: build the Windows installer
#
# Run from the repo root in a NEW PowerShell window after scripts\setup-windows.ps1:
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1            # CPU build (works everywhere)
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -Vulkan    # GPU build (needs the Vulkan SDK)
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -Dev       # run the app in dev mode instead
#
# Output: frontend\src-tauri\target\release\bundle\nsis\Minuet_0.1.0_x64-setup.exe (and an .msi under bundle\msi)

param(
    [switch]$Vulkan,
    [switch]$Dev
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$frontend = Join-Path $root 'frontend'

function Write-Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Require($name, $hint) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) { throw "$name not found. $hint" }
}

Require 'cargo' 'Run scripts\setup-windows.ps1, then open a new PowerShell window.'
Require 'pnpm' 'Run scripts\setup-windows.ps1, then open a new PowerShell window.'
if (-not $env:LIBCLANG_PATH -and (Test-Path 'C:\Program Files\LLVM\bin')) { $env:LIBCLANG_PATH = 'C:\Program Files\LLVM\bin' }

$features = @()
if ($Vulkan) {
    if (-not $env:VULKAN_SDK) { throw "VULKAN_SDK is not set. Run scripts\setup-windows.ps1 -Vulkan and open a new PowerShell window." }
    $features = @('--features', 'vulkan')
}
$buildProfile = if ($Dev) { 'debug' } else { 'release' }

Write-Step "Building the llama-helper sidecar ($buildProfile)"
Push-Location (Join-Path $root 'llama-helper')
try {
    if ($Dev) { cargo build @features } else { cargo build --release @features }
    if ($LASTEXITCODE -ne 0) { throw "llama-helper build failed" }
} finally { Pop-Location }

Write-Step "Staging the sidecar for Tauri"
$triple = ((rustc -vV) | Select-String '^host:').ToString().Split(' ')[1].Trim()
$binDir = Join-Path $frontend 'src-tauri\binaries'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
Get-ChildItem $binDir -Filter 'llama-helper*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
$src = Join-Path $root "target\$buildProfile\llama-helper.exe"
if (-not (Test-Path $src)) { throw "llama-helper.exe not found at $src" }
Copy-Item $src (Join-Path $binDir "llama-helper-$triple.exe") -Force
Write-Host "    Copied llama-helper-$triple.exe"

Write-Step "Installing frontend packages"
Push-Location $frontend
try {
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }

    if ($Dev) {
        Write-Step "Starting Minuet in dev mode"
        if ($Vulkan) { pnpm run tauri:dev:vulkan } else { pnpm run tauri:dev:cpu }
    } else {
        Write-Step "Building the Minuet installer (first build takes 15-40 minutes)"
        if ($Vulkan) { pnpm run tauri:build:vulkan } else { pnpm run tauri:build:cpu }
        if ($LASTEXITCODE -ne 0) { throw "Tauri build failed" }
        $bundle = Join-Path $frontend 'src-tauri\target\release\bundle'
        if (-not (Test-Path $bundle)) { $bundle = Join-Path $root 'target\release\bundle' }
        Write-Host ""
        Write-Host "Done. Installers:" -ForegroundColor Green
        Get-ChildItem $bundle -Recurse -Include *.exe, *.msi -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $($_.FullName)" -ForegroundColor Green }
    }
} finally { Pop-Location }
