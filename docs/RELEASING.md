# Releasing Minuet

## Each release
1. Bump the version in `frontend/src-tauri/tauri.conf.json`, `frontend/src-tauri/Cargo.toml` and `frontend/package.json`. Installed apps only update to a higher version.
2. Run the `windows-build` and `mac-build` workflows on `main`. Each uploads its files to `https://downloads.studiko.app/minuet/<version>/` through the upload gate (`cloud/release-upload`, uploads.studiko.app), which only accepts GitHub's sign-in token from this repo's `main` branch. No key is stored anywhere.
3. Check the installers, then publish `minuet/latest.json` to the R2 bucket `studiko-downloads` (version, notes, pub_date, and for `windows-x86_64` and `darwin-aarch64` the url and the contents of the matching `.sig`). Installed apps check it on start, every hour and when Minuet comes back to the front, download it quietly and show a large update card (Later hides it for 3 hours).
   - Habit: publish every release as a normal update first. If nothing breaks in a day, publish latest.json again with `"minimum_version"` set to that version, so anyone still on an older one gets the update-required screen. A bad build is then never forced on anyone.
   - Required updates: add `"required": true`, or `"minimum_version": "0.3.9"` (anything older must update), and older apps show a full-window "Update Minuet to keep going" screen right away. Without either, the screen appears once an update has been ready and ignored for 2 days. Never during a recording; after a failed install the user gets the website download link and can keep working for an hour.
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
Nothing is locked during the beta. Polar is set up (Dec 4, 2026): organization StudiUp LLC (slug studiup, ID c8c09d26-5a40-4eff-b566-af85a0922a6d, login accounts@studiup.app), products Minuet Monthly ($10/month) and Minuet Yearly ($96/year), both with the "Minuet license key" benefit (prefix MINUET, 3 computers, customers can free a computer themselves), checkout link https://buy.polar.sh/polar_cl_qABttIz86yHclX7kNiJCwOmAKJRnw230eYtXZ2XE7HU. The org ID and checkout link are built into `license.rs`; repo variables `MINUET_POLAR_ORG_ID` and `MINUET_CHECKOUT_URL` override them.
- `MINUET_PAID_PLAN`: set to `1` only when the beta ends; builds then ask for a key (`frontend/src-tauri/src/license.rs`).
- Payouts need Polar's account review and Stripe payout setup with StudiUp LLC's bank details (Yash).
Keys are checked with Polar's public customer-portal endpoints (no secret in the app) and stay valid offline for 14 days.
