---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: frontend/src-tauri/migrations/20250916100000_initial_schema.sql:38
description: "Table transcript_chunks: meeting_id, meeting_name, transcript_text, model, model_name, chunk_size"
---

# transcript_chunks

Table transcript_chunks: meeting_id, meeting_name, transcript_text, model, model_name, chunk_size.

## Why this shape

Create transcript_chunks table Keyed by primary key (meeting_id), so a second row with the same key is refused. Points at meetings, so rows there must exist first.

## Shape

- Columns: `meeting_id`, `meeting_name`, `transcript_text`, `model`, `model_name`, `chunk_size`, `overlap`, `created_at`

Citations: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:38`

## Connected to

- **written by:** frontend/src-tauri (3 files)
- **read by:** frontend/src-tauri (3 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:37`; `frontend/src-tauri/src/database/repositories/transcript_chunk.rs:1`; `frontend/src-tauri/src/summary/processor.rs:286`

## If you change this

- **Hits:** `frontend/src-tauri/src/assistant/commands.rs:207`; `frontend/src-tauri/src/database/repositories/meeting.rs:259`; `frontend/src-tauri/src/database/repositories/transcript_chunk.rs:26`; readers `frontend/src-tauri/src/assistant/commands.rs:207`; `frontend/src-tauri/src/database/repositories/meeting.rs:287`; `frontend/src-tauri/src/database/repositories/summary.rs:81`
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql`
