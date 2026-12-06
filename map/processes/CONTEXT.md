# Processes

Things that run on a schedule, and outside callbacks.

## Schedules

None found in the repo.

## Webhooks and callbacks

None found.

## Key flows (Minuet Sync, cloud/)

| Flow | Code |
|---|---|
| Router | `cloud/src/index.ts:567` |
| MCP endpoint (Minuet connector in Claude) | `cloud/src/index.ts:583` |
| Accounts and meetings sync | `cloud/src/index.ts:587`, `cloud/src/index.ts:591` |
| Waitlist and crash reports | `cloud/src/index.ts:574`, `cloud/src/index.ts:582` |

The desktop app's own SQLite schema is in `frontend/src-tauri/migrations/`.
