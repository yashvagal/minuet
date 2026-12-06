---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 0f3d4c1
entity: frontend/src-tauri/migrations/20250916100000_initial_schema.sql:22
description: "Table summary_processes: meeting_id, status, created_at, updated_at, error, result"
---

# summary_processes

Table summary_processes: meeting_id, status, created_at, updated_at, error, result.

## Why this shape

Create summary_processes table Keyed by primary key (meeting_id), so a second row with the same key is refused. Points at meetings, so rows there must exist first.

## Shape

- Columns: `meeting_id`, `status`, `created_at`, `updated_at`, `error`, `result`, `start_time`, `end_time`, `chunk_count`, `processing_time`, `metadata`, `result_backup (added later)`, `result_backup_timestamp (added later)`

Citations: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:22`

## Connected to

- **written by:** frontend/src-tauri (4 files)
- **read by:** frontend/src-tauri (5 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20250916100000_initial_schema.sql:21`; `frontend/src-tauri/src/summary/service.rs:173`

## If you change this

- **Hits:** `frontend/src-tauri/src/database/repositories/meeting.rs:293`; `frontend/src-tauri/src/database/repositories/summary.rs:50`; `frontend/src-tauri/src/import_meetings.rs:162`; `frontend/src-tauri/src/integrations/logic.rs:726`; readers `frontend/src-tauri/src/database/repositories/meeting.rs:293`; `frontend/src-tauri/src/database/repositories/summary.rs:15`; `frontend/src-tauri/src/dictation/meeting_context.rs:102`; `frontend/src-tauri/src/integrations/logic.rs:150`; `frontend/src-tauri/src/report.rs:162`
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20250916100000_initial_schema.sql`
