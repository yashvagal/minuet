# Third-party notices

## Meetily

Minuet is a modified version of Meetily.

```
MIT License

Copyright (c) 2024 Zackriya Solutions

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Meetily itself credits code from whisper.cpp, Screenpipe and transcribe-rs (see their repositories for license terms).

## Handy (design reference for dictation)

Minuet's dictation feature was written for Minuet, modeled on how Handy works. No Handy source code is included, but credit is given here:

```
MIT License

Copyright (c) 2025 CJ Pais
```

Handy: https://github.com/cjpais/Handy

## Utter (dictation formatting guard and correction watch)

Files in `frontend/src-tauri/src/dictation/format_guard.rs` and `frontend/src-tauri/src/dictation/corrections/` (diff, edges, judge, session, sound, span, uia) are copied from Utter at commit e745298 (https://github.com/Stroiko/utter), each marked in its header. The live dictation pieces (`dictation/pieces.rs`) follow Utter's approach but are written for Minuet.

```
MIT License

Copyright (c) 2026 Stroiko

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## transcribe.cpp (word boosting)

`frontend/src-tauri/src/parakeet_engine/boost.rs` ports the phrase-boosting automaton from transcribe.cpp's `src/transcribe-phrase-boost.cpp` (https://github.com/handy-computer/transcribe.cpp) to Rust.

```
MIT License

Copyright (c) 2026 The transcribe.cpp authors
```

(Full MIT terms as in the Utter notice above.)

## AI models downloaded at runtime

Models are not bundled. Minuet downloads the one the user picks, and each keeps its own license:

| Model | Source | License |
| --- | --- | --- |
| Whisper (ggml) | huggingface.co/ggerganov/whisper.cpp | MIT |
| Parakeet TDT 0.6B v2/v3 (ONNX) | huggingface.co/istupakov, converted from NVIDIA | CC-BY-4.0 (attribute NVIDIA) |
| Qwen 3.5 2B/4B (GGUF) | huggingface.co/unsloth | See the model card |
| Gemma 3 1B/4B (GGUF) | huggingface.co/bartowski | Gemma Terms of Use |
| Utter cleanup model v2 (Qwen3-0.6B fine-tune, GGUF), for fast dictation formatting, downloaded only when the user clicks Download | github.com/Stroiko/utter releases (cleanup-model-v2), checked against its SHA-256 | Apache-2.0 (base model Qwen3-0.6B by the Qwen team; fine-tune by Stroiko) |
| WeSpeaker ResNet34 speaker model, VoxCeleb (ONNX), for telling speakers apart | github.com/k2-fsa/sherpa-onnx releases, from github.com/wenet-e2e/wespeaker | CC-BY-4.0 (attribute the WeSpeaker authors) |

## Packages

Rust crates and npm packages are listed in the Cargo.toml files and `frontend/package.json`, with exact versions in `Cargo.lock` and `frontend/pnpm-lock.yaml`. Their licenses ship with each package.

## Fonts

Bricolage Grotesque (Copyright 2022 The Bricolage Grotesque Project Authors) and IBM Plex Sans and IBM Plex Mono (Copyright 2017 IBM Corp.) are used under the SIL Open Font License 1.1 (https://openfontlicense.org). The app bundles them from `frontend/src/app/fonts/` (Fontsource builds of the same fonts) through next/font/local; latin subsets are also kept in `frontend/public/fonts/` for the meeting card window.
