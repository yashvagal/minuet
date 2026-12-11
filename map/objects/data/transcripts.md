---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: frontend/src-tauri/migrations/20250916100000_initial_schema.sql:10
description: "Table transcripts: id, meeting_id, transcript, timestamp, summary, action_items"
---

# transcripts

Table transcripts: id, meeting_id, transcript, timestamp, summary, action_items.

## Why this shape

Create transcripts table Keyed by primary key (id), so a second row with the same key is refused. Points at meetings, so rows there must exist first.

## Shape

- Columns: `id`, `meeting_id`, `transcript`, `timestamp`, `summary`, `action_items`, `key_points`, `audio_start_time (added later)`, `audio_end_time (added later)`, `duration (added later)`, `speaker (added later)`

Citations: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:10`

## Connected to

- **written by:** frontend/src-tauri, scripts (10 files)
- **read by:** frontend/src, frontend/src-tauri, scripts (9 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:296`; `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:9`; `frontend/src-tauri/migrations/20251006000000_add_audio_sync_fields.sql:4`; `frontend/src-tauri/migrations/20251110000001_add_speaker_field.sql:2`; `frontend/src-tauri/src/api/api.rs:125` and more

## If you change this

- **Hits:** `frontend/src-tauri/src/assistant/commands.rs:201`; `frontend/src-tauri/src/audio/import.rs:723`; `frontend/src-tauri/src/audio/retranscription.rs:437`; `frontend/src-tauri/src/audio/speaker_names.rs:149`; `frontend/src-tauri/src/database/repositories/meeting.rs:299` and more; readers `frontend/src-tauri/src/assistant/commands.rs:201`; `frontend/src-tauri/src/audio/retranscription.rs:437`; `frontend/src-tauri/src/database/repositories/meeting.rs:115`; `frontend/src-tauri/src/database/repositories/transcript.rs:149`; `frontend/src-tauri/src/integrations/logic.rs:172` and more
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql`
