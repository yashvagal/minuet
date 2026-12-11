---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: frontend/src-tauri/migrations/20251223000000_add_meeting_notes.sql:2
description: "Table meeting_notes: meeting_id, notes_markdown, notes_json, created_at, updated_at"
---

# meeting_notes

Table meeting_notes: meeting_id, notes_markdown, notes_json, created_at, updated_at.

## Why this shape

Add meeting_notes table for storing user notes during meetings Keyed by primary key (meeting_id), so a second row with the same key is refused. Points at meetings, so rows there must exist first.

## Shape

- Columns: `meeting_id`, `notes_markdown`, `notes_json`, `created_at`, `updated_at`

Citations: `frontend/src-tauri/migrations/20251223000000_add_meeting_notes.sql:2`

## Connected to

- **written by:** frontend/src-tauri (2 files)
- **read by:** frontend/src-tauri (3 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20251223000000_add_meeting_notes.sql:1`; `frontend/src-tauri/src/integrations/logic.rs:157`

## If you change this

- **Hits:** `frontend/src-tauri/src/database/repositories/meeting.rs:305`; `frontend/src-tauri/src/integrations/logic.rs:823`; readers `frontend/src-tauri/src/database/repositories/meeting.rs:305`; `frontend/src-tauri/src/dictation/meeting_context.rs:102`; `frontend/src-tauri/src/integrations/logic.rs:158`
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20251223000000_add_meeting_notes.sql`
