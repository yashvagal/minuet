# Minuet setup

## 1. Put it on GitHub

```powershell
cd minuet
git init
git add .
git commit -m "Minuet 0.1.0: fork of Meetily, rebranded"
git branch -M main
git remote add origin https://github.com/YOUR_GITHUB_USER/minuet.git
git push -u origin main
```

Then replace `YOUR_GITHUB_USER` in `frontend/src-tauri/Cargo.toml` and `frontend/src/components/BluetoothPlaybackWarning.tsx`.

## 2. Build the Windows app

From the repo root in PowerShell:

```powershell
# One time: installs Git, VS 2022 Build Tools (C++), Rust, Node LTS, pnpm, LLVM, CMake.
# Approve the admin prompts. The Visual Studio part takes 10-30 minutes.
powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1

# Close PowerShell, open a NEW one in the repo root, then build the installer:
powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
```

The first build takes 15-40 minutes. The installer lands in `target\release\bundle\nsis\` (or `frontend\src-tauri\target\release\bundle\nsis\`), named `Minuet_0.1.0_x64-setup.exe`. The script prints the exact path.

Options:

- `scripts\build-windows.ps1 -Dev` runs the app in dev mode with hot reload.
- `scripts\setup-windows.ps1 -Vulkan`, then `scripts\build-windows.ps1 -Vulkan`, builds with GPU acceleration for AMD and Intel graphics. The default CPU build works on every PC.

Windows SmartScreen will warn that the installer is from an unknown publisher, because it isn't code-signed. Click "More info", then "Run anyway". Signing needs a code-signing certificate; `frontend/src-tauri/scripts/sign-windows.ps1` skips signing unless one is configured.

### First run

1. The onboarding downloads a transcription model (Parakeet, about 670 MB, or a Whisper model) from Hugging Face.
2. Allow microphone access when Windows asks.
3. Start a recording. Like Granola, Minuet records quietly; telling participants is up to you. A reminder popup can be switched on in Settings > Recording.
4. Try dictation: click into any text box (Notepad, Slack, a browser), hold **Ctrl+Space**, say a sentence and let go. A small pill at the bottom of the screen shows "Listening", then the text appears. Tap Ctrl+Space instead of holding it to talk hands-free, and tap again to finish. If another app already uses Ctrl+Space (some keyboard language switchers do), pick another shortcut in Settings > Dictation.

## 3. Deploy the landing page (Vercel)

1. In Vercel, import the GitHub repo.
2. Set **Root Directory** to `site`. Framework preset: **Other**. No build command is needed.
3. Under Settings > Domains, add **minuet.studiko.app**.
4. studiko.app's DNS is on Namecheap. In Namecheap, open studiko.app > Advanced DNS and add a record: Type **CNAME**, Host **minuet**, Value = the target Vercel shows for the domain (it looks like `cname.vercel-dns.com` or a longer `...vercel-dns-0xx.com`), TTL Automatic. Vercel turns the domain green and adds HTTPS within a few minutes.
5. On the Studiko site, point the Minuet lab card at https://minuet.studiko.app so it moves up with the other live projects.

### Make the invite forms collect emails

Until a form endpoint is set, submitting an invite form opens the visitor's email app with a request addressed to yash@studiko.app, so requests reach you but each visitor has to press Send. To collect them silently instead:

1. Create a free form at formspree.io (or any service that accepts a JSON POST), with yash@studiko.app as the notification address.
2. In `site/index.html`, set `var FORM_ENDPOINT = 'https://formspree.io/f/your-id';`

The footer and the app's About page already list yash@studiko.app as the contact.

## 4. Before inviting outside users

- Have a lawyer check the name against the existing MINUET software trademark (Inteum), and review recording consent.
- Replace the draft in `PRIVACY_POLICY.md` with a reviewed policy and link it from the site.
- Optional: auto-updates. Generate a key with `pnpm tauri signer generate`, put the public key in `frontend/src-tauri/tauri.conf.json` under `plugins.updater.pubkey`, add your release URL to `plugins.updater.endpoints`, set `bundle.createUpdaterArtifacts` to `true`, and set `checkOnMount: true` in `frontend/src/components/UpdateCheckProvider.tsx`.
