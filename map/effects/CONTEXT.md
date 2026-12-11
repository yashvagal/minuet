# Effects: what to open before a change

## By code area

| If you change | Open first |
|---|---|
| `cloud/src/` | [accounts](../objects/data/accounts.md), [briefs](../objects/data/briefs.md), [meetings](../objects/data/meetings.md), [meetings_fts](../objects/data/meetings-fts.md), [reports](../objects/data/reports.md), [share_sets](../objects/data/share-sets.md), [shares](../objects/data/shares.md), [signups](../objects/data/signups.md) and more |
| `frontend/src/` | [settings](../objects/data/settings.md), [transcripts](../objects/data/transcripts.md) |
| `frontend/src-tauri/` | [activity_log](../objects/data/activity-log.md), [meeting_notes](../objects/data/meeting-notes.md), [meetings](../objects/data/meetings.md), [settings](../objects/data/settings.md), [summary_processes](../objects/data/summary-processes.md), [transcript_chunks](../objects/data/transcript-chunks.md), [transcript_settings](../objects/data/transcript-settings.md), [transcripts](../objects/data/transcripts.md) |
| `scripts/` | [meetings](../objects/data/meetings.md), [transcripts](../objects/data/transcripts.md) |
| `.github/workflows/mac-build.yml` | [mac-build.yml](../objects/deploy/github-workflows-mac-build-yml.md) |
| `.github/workflows/store-package.yml` | [store-package.yml](../objects/deploy/github-workflows-store-package-yml.md) |
| `.github/workflows/windows-build.yml` | [windows-build.yml](../objects/deploy/github-workflows-windows-build-yml.md) |
| `cloud/wrangler.jsonc` | [wrangler.jsonc](../objects/deploy/cloud-wrangler-jsonc.md) |
| `frontend/src-tauri/tauri.conf.json` | [tauri.conf.json](../objects/deploy/frontend-src-tauri-tauri-conf-json.md) |
| `site/vercel.json` | [vercel.json](../objects/deploy/site-vercel-json.md) |

## Outside consumers (what points into this repo)

| Outside | Points at |
|---|---|
| Cloudflare Workers Builds | Minuet Sync Worker on push |
| Calla | Minuet calendar feed and connect flow (one API key) |
| Minuet MCP connector | Claude reads meetings, transcripts and briefs |
| GitHub Releases / updater | desktop app updates |
| Vercel | the site |
