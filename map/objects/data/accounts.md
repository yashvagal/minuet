---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:90
description: "Table accounts: id, key_hash, created_at, last_used_at"
---

# accounts

Table accounts: id, key_hash, created_at, last_used_at.

## Why this shape

Keyed by primary key (id); unique (key_hash), so a second row with the same key is refused.

## Shape

- Columns: `id`, `key_hash`, `created_at`, `last_used_at`

Citations: `cloud/src/index.ts:90`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:6`; `frontend/src-tauri/src/integrations/logic.rs:537`; `frontend/src-tauri/src/problem_report.rs:101`; `frontend/src-tauri/src/summary/minuet_cloud.rs:99`; `frontend/src-tauri/src/summary/summary_engine/client.rs:348`

## If you change this

- **Hits:** `cloud/src/index.ts:126`; readers `cloud/src/index.ts:123`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
