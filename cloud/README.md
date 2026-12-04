# Minuet Sync

A small Cloudflare Worker that stores the meeting notes a user chooses to sync from the Minuet desktop app, and serves them to Claude (or any MCP client) so they can be searched from any device.

- **What is stored:** title, date, length, the AI summary, the user's own notes, action items, and the transcript text if the user leaves "Include the transcript" on. Never audio.
- **Accounts:** no email or password. The app asks for a key (`mk_` + 48 hex characters) once; the server keeps only its SHA-256 hash. Anyone with the key can read that account's meetings, so the app tells the user to keep it private and offers "Delete synced copy and key", which removes every meeting and the account.
- **Limits:** 5,000 meetings per account, 1 MB of transcript per meeting (longer ones are cut), 5 new accounts per network per hour and 500 a day.
- **Cost:** $0 on Cloudflare's free plan (Workers 100k requests a day, D1 5 GB).

## Endpoints

| Method | Path | Auth | What |
|---|---|---|---|
| GET | `/` | none | what this is |
| POST | `/v1/accounts` | none | new account, returns `{ "key": "mk_..." }` once |
| DELETE | `/v1/accounts` | key | delete the account and all its meetings |
| PUT | `/v1/meetings/:id` | key | add or replace a meeting |
| DELETE | `/v1/meetings/:id` | key | remove a meeting |
| GET | `/v1/meetings` | key | recent meetings |
| POST | `/mcp` | key | MCP (Streamable HTTP, stateless JSON) |

Auth is `Authorization: Bearer mk_...`.

MCP tools: `search_meetings`, `list_meetings`, `get_meeting`, `get_transcript` (paged), `list_action_items`. All read-only.

## Connect it to Claude

In Claude: Settings, Connectors, add a custom connector.

- Name: Minuet
- Address: `https://minuet-sync.studiko.app/mcp`
- Sign-in method: API key. Paste the sync key (`mk_...`, from Minuet: Settings, Connections, "Copy sync key") and keep Send as on Authorization: Bearer. Don't paste "Bearer " yourself; Claude adds it.

Claude Code: `claude mcp add --transport http minuet https://minuet-sync.studiko.app/mcp --header "Authorization: Bearer mk_..."`

## Develop and deploy

```bash
cd cloud
npm install
npm test        # builds, then runs end-to-end tests on a local SQLite stand-in for D1
npm run deploy  # wrangler deploy (needs Cloudflare credentials)
```

- D1 database `minuet-sync` (`02c2f26b-7750-466f-8c9a-28e29ba2a716`) was created Nov 21, 2026. Tables are created by the Worker on first request.
- `wrangler.jsonc` serves it at `minuet-sync.studiko.app` (studiko.app is a Cloudflare zone) with workers.dev and preview URLs off.
