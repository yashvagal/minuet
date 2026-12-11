---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:101
description: "Table reports: id, created_at, version, os, email, description"
---

# reports

Table reports: id, created_at, version, os, email, description.

## Why this shape

Keyed by primary key (id), so a second row with the same key is refused.

## Shape

- Columns: `id`, `created_at`, `version`, `os`, `email`, `description`, `details`, `lines`, `ip_hash`

Citations: `cloud/src/index.ts:101`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:21`; `frontend/src-tauri/src/audio/device_monitor.rs:170`; `frontend/src-tauri/src/audio/pipeline.rs:252`; `frontend/src-tauri/src/audio/recording_commands.rs:175`; `frontend/src-tauri/src/audio/speaker_names.rs:223` and more

## If you change this

- **Hits:** `cloud/src/index.ts:548`; readers `cloud/src/index.ts:541`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
