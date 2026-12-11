---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:95
description: "Table meetings_fts: account_id, meeting_id, title, summary, notes, transcript"
---

# meetings_fts

Table meetings_fts: account_id, meeting_id, title, summary, notes, transcript.

## Why this shape

No comment or key in the schema explains this table; read its writers before changing it.

## Shape

- Columns: `account_id`, `meeting_id`, `title`, `summary`, `notes`, `transcript`, `tokenize`

Citations: `cloud/src/index.ts:95`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:95`

## If you change this

- **Hits:** `cloud/src/index.ts:164`; readers `cloud/src/index.ts:164`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
