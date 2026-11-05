# Minuet: one-time Windows setup
#
# Installs everything needed to build the Minuet desktop app on Windows 10/11 (x64):
#   Git, Rust (MSVC toolchain), Node.js LTS, pnpm 9.15.9, Visual Studio 2022 Build Tools (C++),
#   LLVM (libclang, needed by whisper-rs), CMake, and optionally the Vulkan SDK for GPU builds.
#
# Run from the repo root in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1 -Vulkan   # also install the Vulkan SDK
#
# Windows will show admin (UAC) prompts for some installers. Approve them.
# Safe to run again: anything already installed is skipped.

param(
    [switch]$Vulkan
)

$ErrorActionPreference = 'Stop'

function Write-Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Test-Command($name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user"
}

function Install-WingetPackage($id, $extraArgs = @()) {
    $installed = winget list --id $id --exact --accept-source-agreements 2>$null | Select-String -SimpleMatch $id
    if ($installed) {
        Write-Host "    $id already installed" -ForegroundColor DarkGray
        return
    }
    Write-Host "    Installing $id ..."
    $wingetArgs = @('install', '--id', $id, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements') + $extraArgs
    & winget @wingetArgs
    if ($LASTEXITCODE -ne 0) {
        throw "winget could not install $id (exit code $LASTEXITCODE)"
    }
}

Write-Host "Minuet Windows setup" -ForegroundColor Blue

Write-Step "Checking winget"
if (-not (Test-Command 'winget')) {
    throw "winget is missing. Install 'App Installer' from the Microsoft Store, then run this script again."
}

Write-Step "Git"
Install-WingetPackage 'Git.Git'

Write-Step "Visual Studio 2022 Build Tools with the C++ workload (large download, 10-30 minutes)"
Install-WingetPackage 'Microsoft.VisualStudio.2022.BuildTools' @('--override', '--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended')

Write-Step "Rust (rustup, MSVC toolchain)"
Install-WingetPackage 'Rustlang.Rustup'
Update-SessionPath
if (Test-Command 'rustup') {
    rustup default stable-msvc
} else {
    Write-Host "    rustup is installed but not on PATH yet. Close and reopen PowerShell, then run: rustup default stable-msvc" -ForegroundColor Yellow
}

Write-Step "Node.js LTS"
Install-WingetPackage 'OpenJS.NodeJS.LTS'
Update-SessionPath

Write-Step "pnpm 9.15.9"
if (Test-Command 'npm') {
    npm install -g pnpm@9.15.9
} else {
    Write-Host "    npm is not on PATH yet. Reopen PowerShell, then run: npm install -g pnpm@9.15.9" -ForegroundColor Yellow
}

Write-Step "LLVM (libclang for whisper-rs bindings)"
Install-WingetPackage 'LLVM.LLVM'
$llvmBin = 'C:\Program Files\LLVM\bin'
if (Test-Path $llvmBin) {
    [Environment]::SetEnvironmentVariable('LIBCLANG_PATH', $llvmBin, 'User')
    $env:LIBCLANG_PATH = $llvmBin
    Write-Host "    LIBCLANG_PATH set to $llvmBin"
}

Write-Step "CMake"
Install-WingetPackage 'Kitware.CMake'

if ($Vulkan) {
    Write-Step "Vulkan SDK (GPU acceleration for AMD and Intel graphics)"
    Install-WingetPackage 'KhronosGroup.VulkanSDK'
} else {
    Write-Host ""
    Write-Host "Skipping the Vulkan SDK. Minuet will build CPU-only, which works on every PC." -ForegroundColor DarkGray
    Write-Host "For GPU acceleration later, run this script again with -Vulkan." -ForegroundColor DarkGray
}

Update-SessionPath

Write-Step "Versions found"
foreach ($cmd in @('git', 'rustc', 'cargo', 'node', 'pnpm', 'cmake', 'clang')) {
    if (Test-Command $cmd) {
        $v = (& $cmd --version 2>$null | Select-Object -First 1)
        Write-Host ("    {0,-6} {1}" -f $cmd, $v)
    } else {
        Write-Host ("    {0,-6} not on PATH yet (reopen PowerShell)" -f $cmd) -ForegroundColor Yellow
    }
}

Write-Host ""
Write-Host "Setup done. Close this window, open a NEW PowerShell in the repo root, and run:" -ForegroundColor Green
Write-Host "    powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1" -ForegroundColor Green
