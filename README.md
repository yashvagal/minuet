# Minuet

**Meeting notes, in step with you.** Site: https://minuet.studiko.app · Contact: yash@studiko.app

Minuet is an AI notepad for meetings. Jot a few words during a call; Minuet listens to your computer's audio and turns your shorthand into complete notes when the call ends. No bot joins the meeting.

- Desktop app: Windows first (Tauri 2, Rust, Next.js). Mac later.
- Transcription runs on your laptop (Whisper or Parakeet). Audio is not kept after transcription.
- Summaries use a local model, or your own API key (Claude, OpenAI-compatible, Ollama, Groq, OpenRouter).
- **Dictation anywhere:** hold Ctrl+Space in any app, speak, let go, and the text is typed for you. Runs on the same local model. See Settings > Dictation.
- No analytics and no auto-updates in this build.

## Repo layout

| Path | What it is |
| --- | --- |
| `frontend/` | The desktop app: Next.js UI in `src/`, Rust core in `src-tauri/` |
| `llama-helper/` | Sidecar process that runs local summary models |
| `site/` | The landing page (static HTML, deploy to Vercel) |
| `brand/` | Logo files (SVG mark, 1024px icon) |
| `scripts/setup-windows.ps1` | One-time Windows toolchain install |
| `scripts/build-windows.ps1` | Builds the Windows installer, or runs dev mode |
| `backend/` | Archived Python backend from the original project. Not used. |

## Quick start (Windows)

See [SETUP.md](SETUP.md). Short version, from the repo root in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1
# open a NEW PowerShell window, then:
powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
```

## Origin and license

Minuet is a fork of [Meetily](https://github.com/Zackriya-Solutions/meetily) by Zackriya Solutions, used under the MIT License. See [PROVENANCE.md](PROVENANCE.md) for what changed and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for licenses. Minuet is not affiliated with or endorsed by Zackriya Solutions.

A Studiko lab project.
