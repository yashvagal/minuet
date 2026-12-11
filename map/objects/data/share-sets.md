---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:108
description: "Table share_sets: id, account_id, set_key, title, share_ids, created_at"
---

# share_sets

Table share_sets: id, account_id, set_key, title, share_ids, created_at.

## Why this shape

Keyed by primary key (id); unique UNIQUE (account_id, set_key), so a second row with the same key is refused.

## Shape

- Columns: `id`, `account_id`, `set_key`, `title`, `share_ids`, `created_at`, `updated_at`

Citations: `cloud/src/index.ts:108`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): none

## If you change this

- **Hits:** `cloud/src/index.ts:168`; readers `cloud/src/index.ts:168`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
