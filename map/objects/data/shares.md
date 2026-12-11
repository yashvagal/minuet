---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: cloud/src/index.ts:105
description: "Table shares: id, account_id, meeting_id, title, date, markdown"
---

# shares

Table shares: id, account_id, meeting_id, title, date, markdown.

## Why this shape

Keyed by primary key (id); unique UNIQUE (account_id, meeting_id), so a second row with the same key is refused.

## Shape

- Columns: `id`, `account_id`, `meeting_id`, `title`, `date`, `markdown`, `created_at`, `updated_at`

Citations: `cloud/src/index.ts:105`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:12`; `frontend/src-tauri/src/integrations/logic.rs:595`; `frontend/src/lib/transcriptFind.ts:25`

## If you change this

- **Hits:** `cloud/src/index.ts:167`; readers `cloud/src/index.ts:167`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
