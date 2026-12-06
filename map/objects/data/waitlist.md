---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 0f3d4c1
entity: cloud/src/index.ts:93
description: "Table waitlist: email, name, meetings, os, created_at, updated_at"
---

# waitlist

Table waitlist: email, name, meetings, os, created_at, updated_at.

## Why this shape

Keyed by primary key (email), so a second row with the same key is refused.

## Shape

- Columns: `email`, `name`, `meetings`, `os`, `created_at`, `updated_at`

Citations: `cloud/src/index.ts:93`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** nothing found by SQL text (0 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:450`

## If you change this

- **Hits:** `cloud/src/index.ts:455`; readers none found
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
