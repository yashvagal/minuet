# Releasing Minuet

## Each release
1. Bump the version in `frontend/src-tauri/tauri.conf.json`, `frontend/src-tauri/Cargo.toml` and `frontend/package.json`. Installed apps only update to a higher version.
2. Run the `windows-build` and `mac-build` workflows on `main`. Each uploads its files to `https://downloads.studiko.app/minuet/<version>/` through the upload gate (`cloud/release-upload`, uploads.studiko.app), which only accepts GitHub's sign-in token from this repo's `main` branch. No key is stored anywhere.
3. Check the installers, then publish `minuet/latest.json` to the R2 bucket `studiko-downloads` (version, notes, pub_date, and for `windows-x86_64` and `darwin-aarch64` the url and the contents of the matching `.sig`). Installed apps check it on start and every 6 hours.
4. Point `site/vercel.json` `/download/windows` and `/download/mac` at the new version and add it to `site/releases.html`.

Files per version: `Minuet-Setup-Windows.exe` (+ `.sig`), `Minuet-Mac-AppleSilicon.dmg`, `Minuet-Mac-AppleSilicon.app.tar.gz` (+ `.sig`).

## Mac signing and notarization (StudiUp LLC Apple Developer account)
Once the account is approved, add these repo secrets (Settings > Secrets and variables > Actions); the next Mac build signs and notarizes by itself:
- `APPLE_CERTIFICATE`: the "Developer ID Application" certificate exported as .p12, base64-encoded.
- `APPLE_CERTIFICATE_PASSWORD`: the .p12 export password.
- `APPLE_SIGNING_IDENTITY`: e.g. `Developer ID Application: StudiUp LLC (TEAMID)`.
- `APPLE_API_ISSUER`, `APPLE_API_KEY` (key ID) and `APPLE_API_PRIVATE_KEY` (the .p8 file's text): an App Store Connect Team API key with the Developer role, used for notarization.
A stable Developer ID signature also stops macOS asking for Keychain access after each update.

## Windows signing (optional, paid)
Azure Artifact Signing for StudiUp LLC (about $10/month). Add `AZURE_CODESIGN_ENDPOINT`, `AZURE_CODESIGN_ACCOUNT`, `AZURE_CODESIGN_PROFILE`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`; `scripts/sign-windows.ps1` signs from then on. Unsigned until then.

## Paid plan (Polar, merchant of record for StudiUp LLC)
Nothing is locked during the beta. When Polar is set up (organization for StudiUp LLC, a Minuet product at $10/month and $96/year with a License Keys benefit, activation limit e.g. 3 computers), add these repo **variables** (Settings > Secrets and variables > Actions > Variables; none of them are secret):
- `MINUET_POLAR_ORG_ID`: the Polar organization ID. Turns on "Have a license key?" in Settings > General.
- `MINUET_CHECKOUT_URL`: the Polar checkout link for Minuet.
- `MINUET_PAID_PLAN`: set to `1` only when the beta ends; builds then ask for a key (`frontend/src-tauri/src/license.rs`).
Keys are checked with Polar's public customer-portal endpoints (no secret in the app) and stay valid offline for 14 days.
