# Provenance

Minuet started as a fork of **Meetily** (Zackriya Solutions), MIT License, cloned from https://github.com/Zackriya-Solutions/meetily at commit `07c4dfd` on Nov 2, 2026. The MIT license and copyright notice are kept in `LICENSE.md`.

| Part | Where it came from |
| --- | --- |
| Desktop app (`frontend/`), Rust core, `llama-helper/`, `backend/` | Forked from Meetily under MIT, then modified as listed below |
| `frontend/src-tauri/src/dictation/`, `frontend/public/dictation-overlay.*`, `frontend/src/components/DictationSettings.tsx` | Written for Minuet. The design follows Handy (MIT, CJ Pais, studied at commit `82dfab9`): global shortcut, clipboard paste with the previous clipboard restored, a pill overlay that never takes focus, and VAD before Whisper or Parakeet. No Handy code was copied. |
| `site/` landing page | Written for Minuet from scratch |
| `brand/` logo, app icons | Designed for Minuet |
| `scripts/setup-windows.ps1`, `scripts/build-windows.ps1` | Written for Minuet |
| README, SETUP, this file, notices, draft privacy policy | Written for Minuet |
| Third-party packages | See `frontend/package.json`, the Cargo.toml files and THIRD_PARTY_NOTICES.md |

## Changes from Meetily

- **Branding:** product name, window title, tray, notifications, onboarding and About text say Minuet. The bundle id is `app.minuet.desktop` and the version is reset to 0.1.0. App data folders are now `Minuet` and `minuet-recordings`.
- **Icons and colors:** all app icons were regenerated from the Minuet mark (moss tile, honey note). The UI accent moved from blue to Minuet moss (#3D5A3A, set as the `indigo` scale in tailwind.config.js), and the theme primary is Minuet ink (#1E2A21).
- **Analytics removed:** Meetily's PostHog key is gone and every analytics command is a no-op, so Minuet sends no usage data. The analytics opt-in switch is hidden.
- **Auto-update disabled:** the updater no longer points at Meetily's GitHub releases, and the app does not check for updates on launch. SETUP.md explains how to add your own feed.
- **Model download:** Parakeet v3 now downloads from the original Hugging Face repo (istupakov/parakeet-tdt-0.6b-v3-onnx, pinned to commit 8f23f0c), not Meetily's server. Whisper and summary models were already on Hugging Face.
- **No participant notices:** Minuet records quietly. Meetily's "inform participants" popup is off by default (it can be switched on in Settings), and Minuet has no automatic chat message or video badge.
- **Audio not kept by default:** saving the recording file is now off by default, so audio is discarded after transcription. Users can turn it on in Settings > Recording. Re-transcribing a past meeting needs the saved audio.
- **Removed:** `.github/workflows` (Meetily's release pipelines and signing setup), a bundled `vs_buildtools.exe` installer, Meetily screenshots in `docs/`, an unused `lib_old_complex.rs` that held an old analytics key, and `build_backup.bat`.
- **Not included:** nothing from Meetily Pro, which is a separate, closed codebase.

## Dictation (added for Minuet)

Push-to-talk dictation into any app, in the style of Wispr Flow and Handy.

- **Models:** it reuses Minuet's transcription engine, so it runs on whichever model is picked in Settings > Transcription. Those are the same model families Handy's README lists: Whisper Small, Medium, Turbo and Large, and Parakeet V3 (Parakeet V2 is also there). Nothing new is downloaded.
- **Shortcut:** Ctrl+Space on Windows (Option+Space on a Mac), the same default as Handy, changeable in Settings > Dictation. Hold it to talk and let go to finish, or tap it once and tap again to finish.
- **Output:** the text is pasted into the focused app with Ctrl+V (Cmd+V on a Mac), then the clipboard is put back. With paste turned off, the text just stays on the clipboard.
- **Privacy:** audio for a dictation lives in memory only and is dropped once it's transcribed. The last 10 results stay in memory for the Settings page and clear when Minuet quits.
- **Guardrails:** dictation is paused while a meeting records, each clip is capped at 3 minutes, and the overlay window can't take focus or catch clicks.
- **New Rust crates:** `tauri-plugin-global-shortcut` (pinned to 2.3.x to stay on Tauri 2.11), `arboard` (clipboard) and `enigo` (paste keystroke). Cargo.lock only gained packages; nothing that was already there changed version.

## Not yet verified

The dictation module was type-checked with `cargo check` against Tauri 2.11.1 and the exact crates listed above (with the rest of Minuet's audio API stubbed to its real signatures), and its unit tests pass. The full app has still not been compiled after these changes. The edits are renames, string and config changes, a no-op analytics module and changed defaults, but run `scripts\build-windows.ps1` and test before relying on it. The Parakeet v3 files on Hugging Face match the expected sizes; if a download fails its byte check, pick a Whisper model in onboarding instead.

## Nov 24, 2026: Minuet-only branding
- Every in-app and repo mention of the original project was removed (About page, privacy link, version strings, Cargo authors, docs, update scripts). The original copyright and MIT notice stay in LICENSE.md and THIRD_PARTY_NOTICES.md, as the license requires, and the app shows them under About > Open-source licenses.
- The archived `backend/` folder and its stale submodule entry were deleted.
- ffmpeg downloads at build time now come straight from each build's publisher (Gyan's codexffmpeg release for Windows, the same file byte for byte).

## Dec 2, 2026: speaker names, meeting import, daily brief
- `frontend/src-tauri/src/audio/diarization.rs` and `speaker_names.rs`: written from scratch for Minuet. The filterbank follows the published Kaldi fbank recipe the WeSpeaker models expect; the model file (CC-BY-4.0) is downloaded at runtime and checked against its SHA-256. No voice fingerprints are stored.
- `frontend/src-tauri/src/import_meetings.rs` and `frontend/src/lib/workspace/importParse.ts`: written from scratch. They read the plain export files people save from other notetakers (Markdown, TXT, SRT, VTT); no other product's code or private format is used.
- Daily brief (`agents.ts`, `cloud/src/index.ts`): written from scratch.
- Dictation that knows your meetings (`dictation/meeting_context.rs`), the week report (`report.rs`, `app/report`) and the slide catcher (`assistant/slides.rs`, `assistant/ocr.rs`): written from scratch. Slide text is read with the operating system's own OCR (Windows.Media.Ocr through the `windows` crate, Apple's Vision framework through `objc2-vision`, MIT).
- Meeting coach scorecard (`report.rs` coach metrics, `lib/workspace/coach.ts`) and decision conflict alerts (`lib/workspace/decisions.ts`): written from scratch.

## Dec 14, 2026: ideas from Utter (word boosting, fast formatting, live pieces, learning from fixes)
Utter (https://github.com/Stroiko/utter, MIT) is an open-source Windows dictation app. Four of its features were brought over:
- Word boosting: `parakeet_engine/boost.rs` is a Rust port of transcribe.cpp's phrase-boost automaton (MIT), the method Utter uses through transcribe.cpp. The tokenizer that turns words into the model's tokens is written for Minuet (Minuet's model ships `vocab.txt` without merge scores, so each word is added under every near-shortest spelling). `vocabulary.rs` (dictionary plus the meeting's invite names) is Minuet's own.
- Fast formatting: Utter's cleanup model (Apache-2.0) runs on Minuet's own llama-helper with the exact system prompt it was trained on; `dictation/format_guard.rs` is Utter's guard, copied unchanged; `dictation/format_model.rs` (download, SHA-256 check) is Minuet's own.
- Live pieces: `dictation/pieces.rs` and the loop in `dictation/mod.rs` are written for Minuet, after Utter's approach.
- Learning from fixes: `dictation/corrections/` copies Utter's detection files (diff, session, span, sound, uia and the judge functions from watcher.rs); the watch loop (`watch.rs`) and the Add card on the meeting card window are Minuet's own.
