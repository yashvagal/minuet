---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 347f6bd
entity: frontend/src-tauri/migrations/20250916100000_initial_schema.sql:51
description: "Table settings: id, provider, model, whisperModel, groqApiKey, openaiApiKey"
---

# settings

Table settings: id, provider, model, whisperModel, groqApiKey, openaiApiKey.

## Why this shape

Create settings table Keyed by primary key (id), so a second row with the same key is refused.

## Shape

- Columns: `id`, `provider`, `model`, `whisperModel`, `groqApiKey`, `openaiApiKey`, `anthropicApiKey`, `ollamaApiKey`, `ollamaEndpoint (added later)`, `customOpenAIConfig (added later)`, `geminiApiKey (added later)`

Citations: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:51`

## Connected to

- **written by:** frontend/src-tauri (2 files)
- **read by:** frontend/src, frontend/src-tauri (5 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:50`; `frontend/src-tauri/migrations/20250920155811_add_openrouter_api_key.sql:1`; `frontend/src-tauri/migrations/20251010153942_add_ollama_endpoint.sql:1`; `frontend/src-tauri/migrations/20251229000000_add_gemini_api_key.sql:1`; `frontend/src-tauri/src/api/api.rs:511` and more

## If you change this

- **Hits:** `frontend/src-tauri/src/database/repositories/setting.rs:51`; `frontend/src-tauri/src/notifications/commands.rs:56`; readers `frontend/src-tauri/src/assistant/commands.rs:29`; `frontend/src-tauri/src/database/repositories/setting.rs:35`; `frontend/src/components/TranscriptView.tsx:138`; `frontend/src/components/workspace/AppTour.tsx:39`; `frontend/src/lib/workspace/ai.ts:13`
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql`
