#!/usr/bin/env bash
# Uploads one platform's installer and update files to downloads.studiko.app/minuet/<version>/.
# Runs in GitHub Actions only: it asks GitHub for a short-lived sign-in token (OIDC) that the upload gate
# (cloud/release-upload, uploads.studiko.app) checks. Usage: upload-release.sh windows|mac
set -euo pipefail
platform="$1"
ver=$(node -p "require('./frontend/src-tauri/tauri.conf.json').version")
bundle=target/release/bundle

token() {
  curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
    "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=studiko-downloads" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).value))'
}

up() { # local file, published name, content type
  [ -f "$1" ] || { echo "missing $1"; exit 1; }
  echo "Uploading $2 ($(wc -c <"$1") bytes)"
  curl -fsS --retry 3 --retry-all-errors -X PUT \
    -H "Authorization: Bearer $(token)" -H "Content-Type: $3" \
    --data-binary @"$1" "https://uploads.studiko.app/upload/minuet/$ver/$2"
  echo
}

first() { ls $1 2>/dev/null | head -1; }

case "$platform" in
  windows)
    exe=$(first "$bundle/nsis/*-setup.exe")
    up "$exe" Minuet-Setup-Windows.exe application/vnd.microsoft.portable-executable
    if [ -f "$exe.sig" ]; then up "$exe.sig" Minuet-Setup-Windows.exe.sig text/plain; fi
    # The graphics card notes engine, fetched by the app on first use (gpu_download.rs).
    up target/gpu-helper/llama-helper-gpu-windows.exe.gz llama-helper-gpu-windows.exe.gz application/gzip
    ;;
  mac)
    up "$(first "$bundle/dmg/*.dmg")" Minuet-Mac-AppleSilicon.dmg application/x-apple-diskimage
    tgz=$(first "$bundle/macos/*.app.tar.gz")
    if [ -n "$tgz" ]; then
      up "$tgz" Minuet-Mac-AppleSilicon.app.tar.gz application/gzip
      up "$tgz.sig" Minuet-Mac-AppleSilicon.app.tar.gz.sig text/plain
    fi
    ;;
  *) echo "unknown platform $platform"; exit 1 ;;
esac
echo "Done: https://downloads.studiko.app/minuet/$ver/"
