---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:96
description: "Table signups: ip_hash, at"
---

# signups

Table signups: ip_hash, at.

## Why this shape

No comment or key in the schema explains this table; read its writers before changing it.

## Shape

- Columns: `ip_hash`, `at`

Citations: `cloud/src/index.ts:96`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): none

## If you change this

- **Hits:** `cloud/src/index.ts:156`; readers `cloud/src/index.ts:149`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
