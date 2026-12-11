# Minuet map

Minuet: an in-house Granola-style meeting notetaker: a Tauri desktop app (Rust and React), a Cloudflare sync Worker, and a marketing site. The code stays the source of truth; cards cite it.

## Shelf

| Cluster | Covers |
|---|---|
| [data](objects/data/_index.md) | Tables and stored records: 18 |
| [site](objects/site/_index.md) | Pages and screens: 12 |
| [deploy](objects/deploy/_index.md) | Build, hosting and scheduled configs: 6 |

## Names that collide

- Minuet Sync = the cloud/ Worker; the desktop app keeps its own SQLite (frontend/src-tauri/migrations).
- Calla's Minuet feed (studiko-scheduler map) is what this app reads for calendar events.

## Before any push

cloud/ deploys through Cloudflare Workers Builds on push to main. Desktop builds come from the mac-build and windows-build workflows, held: Yash's GitHub Actions minutes for private repos ran out Dec 5, 2026; workflows are held until Jan 2, 2027. site/ deploys on Vercel when linked.

## Route

| If | Go to |
|---|---|
| learning how to read the map | [CONTEXT.md](CONTEXT.md) |
| changing a table or config | its cluster's `_index.md`, then the card |
| changing a schedule or callback | [processes/CONTEXT.md](processes/CONTEXT.md) |
| about to change anything: what moves, and what outside points in | [effects/CONTEXT.md](effects/CONTEXT.md) |
