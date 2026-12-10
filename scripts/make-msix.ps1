# Builds the Microsoft Store package (.msix) from the Windows installer the same run just made.
# The Store copy runs the same minuet.exe; it notices it's packaged (src-tauri/src/distribution.rs) and leaves
# updates to the Store. Unpacks the NSIS installer with 7-Zip (the installed files, without NSIS's own plugins),
# adds the manifest and tile images, and packs with makeappx from the Windows SDK. Unsigned on purpose: the Store
# re-signs packages after certification.
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$OutDir = "target/release/bundle/msix",
  # The graphics card notes engine. The direct installer leaves it out and downloads it on first use; the Store
  # package carries it next to minuet.exe, where the app finds it (engine_choice.rs).
  [string]$GpuHelper = ""
)
$ErrorActionPreference = "Stop"

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 0.3.6 (got $Version)" }
$parts = $Version.Split('.') | ForEach-Object { [int]$_ }
# The Store needs the first number above 0 and the fourth left at 0, so the package version is always the app
# version with 1 added to the first number (0.3.6 -> 1.3.6.0, a future 1.0.0 -> 2.0.0.0). Keeps every new
# version higher than the last.
$msixVersion = "$($parts[0] + 1).$($parts[1]).$($parts[2]).0"

$root = (Resolve-Path ".").Path
$stage = Join-Path $root "target/msix-stage"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null

& 7z x -y "-o$stage" $Installer | Out-Null
if ($LASTEXITCODE -ne 0) { throw "7-Zip could not unpack $Installer" }
Remove-Item -Recurse -Force (Join-Path $stage '$PLUGINSDIR') -ErrorAction SilentlyContinue
Get-ChildItem $stage -Filter "uninstall*.exe" | Remove-Item -Force
if (-not (Test-Path (Join-Path $stage "minuet.exe"))) { throw "minuet.exe missing from the unpacked installer" }
if ($GpuHelper) {
  if (-not (Test-Path $GpuHelper)) { throw "Graphics card engine not found: $GpuHelper" }
  Copy-Item $GpuHelper (Join-Path $stage "llama-helper-gpu.exe")
}

$assets = Join-Path $stage "Assets"
New-Item -ItemType Directory -Force $assets | Out-Null
foreach ($f in "StoreLogo.png", "Square44x44Logo.png", "Square71x71Logo.png", "Square150x150Logo.png") {
  Copy-Item (Join-Path $root "frontend/src-tauri/icons/$f") (Join-Path $assets $f)
}
(Get-Content (Join-Path $root "packaging/msix/AppxManifest.xml") -Raw).Replace("__VERSION__", $msixVersion) |
  Set-Content -Encoding utf8 (Join-Path $stage "AppxManifest.xml")

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $makeappx) { throw "makeappx.exe not found (Windows SDK)" }

New-Item -ItemType Directory -Force $OutDir | Out-Null
$out = Join-Path $OutDir "Minuet-Store-$Version.msix"
& $makeappx.FullName pack /d $stage /p $out /o
if ($LASTEXITCODE -ne 0) { throw "makeappx pack failed" }
Write-Host "Store package: $out (package version $msixVersion)"
