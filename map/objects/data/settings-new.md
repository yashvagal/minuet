---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 0f3d4c1
entity: frontend/src-tauri/migrations/20250920155811_add_openrouter_api_key.sql:5
description: "Table settings_new: id, provider, model, whisperModel, groqApiKey, openaiApiKey"
---

# settings_new

Table settings_new: id, provider, model, whisperModel, groqApiKey, openaiApiKey.

## Why this shape

Add openRouterApiKey column to settings table if it doesn't exist Create a new table with the new column Keyed by primary key (id), so a second row with the same key is refused.

## Shape

- Columns: `id`, `provider`, `model`, `whisperModel`, `groqApiKey`, `openaiApiKey`, `anthropicApiKey`, `ollamaApiKey`, `openRouterApiKey`

Citations: `frontend/src-tauri/migrations/20250920155811_add_openrouter_api_key.sql:5`

## Connected to

- **written by:** nothing found by SQL text (0 files)
- **read by:** nothing found by SQL text (0 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20250920155811_add_openrouter_api_key.sql:18`

## If you change this

- **Hits:** no writers found; readers none found
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250920155811_add_openrouter_api_key.sql`
