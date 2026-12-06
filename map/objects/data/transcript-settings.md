---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 0f3d4c1
entity: frontend/src-tauri/migrations/20250916100000_initial_schema.sql:63
description: "Table transcript_settings: id, provider, model, whisperApiKey, deepgramApiKey, elevenLabsApiKey"
---

# transcript_settings

Table transcript_settings: id, provider, model, whisperApiKey, deepgramApiKey, elevenLabsApiKey.

## Why this shape

Create transcript_settings table Keyed by primary key (id), so a second row with the same key is refused.

## Shape

- Columns: `id`, `provider`, `model`, `whisperApiKey`, `deepgramApiKey`, `elevenLabsApiKey`, `groqApiKey`, `openaiApiKey`

Citations: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:63`

## Connected to

- **written by:** frontend/src-tauri (1 files)
- **read by:** frontend/src-tauri (3 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:62`; `frontend/src-tauri/src/audio/retranscription.rs:591`

## If you change this

- **Hits:** `frontend/src-tauri/src/database/repositories/setting.rs:160`; readers `frontend/src-tauri/src/audio/import.rs:850`; `frontend/src-tauri/src/audio/retranscription.rs:595`; `frontend/src-tauri/src/database/repositories/setting.rs:146`
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql`
