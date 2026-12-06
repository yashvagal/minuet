---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 347f6bd
entity: frontend/src-tauri/migrations/20250916100000_initial_schema.sql:2
description: "Table meetings: id, title, created_at, updated_at"
---

# meetings

Table meetings: id, title, created_at, updated_at.

## Why this shape

Create meetings table Keyed by primary key (id), so a second row with the same key is refused.

## Shape

- Columns: `id`, `title`, `created_at`, `updated_at`, `folder_path (added later)`, `deleted_at (added later)`

Citations: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:2`

## Connected to

- **written by:** cloud/src, frontend/src-tauri, scripts (8 files)
- **read by:** cloud/src, frontend/src-tauri, scripts (10 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:8`; `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:1`; `frontend/src-tauri/migrations/20251006000000_add_audio_sync_fields.sql:3`; `frontend/src-tauri/migrations/20251223000000_add_meeting_notes.sql:1`; `frontend/src-tauri/src/analytics/analytics.rs:482` and more

## If you change this

- **Hits:** `cloud/src/index.ts:153`; `frontend/src-tauri/src/audio/import.rs:708`; `frontend/src-tauri/src/database/repositories/meeting.rs:52`; `frontend/src-tauri/src/database/repositories/summary.rs:61`; `frontend/src-tauri/src/database/repositories/transcript.rs:33` and more; readers `cloud/src/index.ts:153`; `frontend/src-tauri/src/api/api.rs:1100`; `frontend/src-tauri/src/assistant/commands.rs:201`; `frontend/src-tauri/src/database/repositories/meeting.rs:12`; `frontend/src-tauri/src/database/repositories/summary.rs:28` and more
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql`
