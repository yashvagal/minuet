---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:99
description: "Table waitlist: email, name, meetings, os, created_at, updated_at"
---

# waitlist

Table waitlist: email, name, meetings, os, created_at, updated_at.

## Why this shape

Keyed by primary key (email), so a second row with the same key is refused.

## Shape

- Columns: `email`, `name`, `meetings`, `os`, `created_at`, `updated_at`

Citations: `cloud/src/index.ts:99`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** nothing found by SQL text (0 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:464`

## If you change this

- **Hits:** `cloud/src/index.ts:469`; readers none found
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
