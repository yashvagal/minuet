---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-06 @ 347f6bd
entity: cloud/src/index.ts:92
description: "Table briefs: account_id, day, text, updated_at"
---

# briefs

Table briefs: account_id, day, text, updated_at.

## Why this shape

Keyed by primary key PRIMARY KEY (account_id, day), so a second row with the same key is refused.

## Shape

- Columns: `account_id`, `day`, `text`, `updated_at`

Citations: `cloud/src/index.ts:92`

## Connected to

- **written by:** cloud/src (1 files)
- **read by:** cloud/src (1 files)
- **other mentions** (database functions, names in code): `cloud/src/index.ts:231`; `frontend/src-tauri/src/assistant/mod.rs:2`; `frontend/src-tauri/src/integrations/logic.rs:554`; `frontend/src/app/people/page.tsx:39`; `frontend/src/components/About.tsx:107` and more

## If you change this

- **Hits:** `cloud/src/index.ts:154`; readers `cloud/src/index.ts:154`
- **Does not hit:** tables not named in those queries.

## See

- Source: `cloud/src/index.ts`
