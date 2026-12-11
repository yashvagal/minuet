---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: frontend/src-tauri/migrations/20261124010000_add_activity_log_copy.sql:3
description: "Table activity_log: seq, at, event, detail, prev, hash"
---

# activity_log

Table activity_log: seq, at, event, detail, prev, hash.

## Why this shape

Second copy of the activity log inside the encrypted database. Rows can only be added: the triggers refuse any change or removal, so the log file can be checked and rebuilt from here. Keyed by primary key (seq); unique (hash), so a second row with the same key is refused.

## Shape

- Columns: `seq`, `at`, `event`, `detail`, `prev`, `hash`

Citations: `frontend/src-tauri/migrations/20261124010000_add_activity_log_copy.sql:3`

## Connected to

- **written by:** frontend/src-tauri (1 files)
- **read by:** frontend/src-tauri (1 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20261124010000_add_activity_log_copy.sql:13`; `frontend/src-tauri/src/assistant/audit.rs:6`

## If you change this

- **Hits:** `frontend/src-tauri/src/assistant/audit.rs:126`; readers `frontend/src-tauri/src/assistant/audit.rs:120`
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20261124010000_add_activity_log_copy.sql`
