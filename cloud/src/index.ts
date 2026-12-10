// Minuet Sync: stores meeting notes that a user chooses to sync from the Minuet desktop app, and serves them to
// Claude (or any MCP client) over MCP. No audio is ever sent here. The key is the account: no email, no password.
//
// Routes
//   GET  /                      what this is
//   POST /v1/accounts           make an account; returns { key: "mk_..." } (shown once)
//   DELETE /v1/accounts         delete the account and every meeting in it
//   PUT  /v1/meetings/:id       add or replace one meeting
//   DELETE /v1/meetings/:id     remove one meeting
//   GET  /v1/meetings           list recent meetings (id, title, date)
//   POST /mcp                   MCP over Streamable HTTP (stateless, JSON responses), Authorization: Bearer mk_...
//   PUT  /v1/shares/:meetingId  publish (or update) a read-only web page of one meeting's notes; returns { url }
//   DELETE /v1/shares/:meetingId  take that page down
//   GET  /s/:shareId            the shared notes page (notes only: never the transcript)
//   PUT  /v1/share-sets/:key    publish a page listing several shared meetings (a folder); returns { url }
//   DELETE /v1/share-sets/:key  take that list down (the meetings' own pages stay until unshared)
//   GET  /c/:setId              the list page: titles and dates, each linking to its /s/ page

export interface Env {
  DB: D1Database;
  /** Postie's database: problem reports also land in its support queue, where the support agent picks them up. */
  POSTIE_DB?: D1Database;
}

const KEY_RE = /^mk_[0-9a-f]{48}$/;
const MAX_BODY_BYTES = 3_000_000;
const MAX_TRANSCRIPT_BYTES = 1_000_000;
const MAX_TEXT_BYTES = 200_000;
const MAX_MEETINGS = 5_000;
const SIGNUPS_PER_IP_PER_HOUR = 5;
const SIGNUPS_PER_DAY = 500;
const enc = new TextEncoder();

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- helpers ----------

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
  });

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newKey(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return "mk_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Cuts a string to at most `max` UTF-8 bytes without splitting a character. */
export function cutBytes(s: string, max: number): string {
  if (enc.encode(s).length <= max) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (enc.encode(s.slice(0, mid)).length <= max) lo = mid;
    else hi = mid - 1;
  }
  let out = s.slice(0, lo);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return out;
}

/** Turns free text into a safe FTS5 query: every word must appear, as a prefix. */
export function ftsQuery(q: string): string | null {
  const terms = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 12);
  return terms.length ? terms.map((t) => `"${t}"*`).join(" ") : null;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? cutBytes(v, max) : null);

let schemaReady: Promise<void> | null = null;
export function ensureSchema(db: D1Database): Promise<void> {
  if (!schemaReady) {
    schemaReady = db
      .batch([
        db.prepare("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used_at INTEGER)"),
        db.prepare(
          "CREATE TABLE IF NOT EXISTS meetings (account_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, started_at TEXT, date TEXT, duration_minutes REAL, summary TEXT, notes TEXT, action_items TEXT NOT NULL DEFAULT '[]', transcript TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (account_id, id))",
        ),
        db.prepare("CREATE INDEX IF NOT EXISTS meetings_by_start ON meetings (account_id, started_at DESC)"),
        db.prepare("CREATE VIRTUAL TABLE IF NOT EXISTS meetings_fts USING fts5 (account_id UNINDEXED, meeting_id UNINDEXED, title, summary, notes, transcript, tokenize = 'unicode61')"),
        db.prepare("CREATE TABLE IF NOT EXISTS signups (ip_hash TEXT NOT NULL, at INTEGER NOT NULL)"),
        db.prepare("CREATE INDEX IF NOT EXISTS signups_by_ip ON signups (ip_hash, at)"),
        db.prepare("CREATE TABLE IF NOT EXISTS briefs (account_id TEXT NOT NULL, day TEXT NOT NULL, text TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (account_id, day))"),
        db.prepare("CREATE TABLE IF NOT EXISTS waitlist (email TEXT PRIMARY KEY, name TEXT, meetings TEXT, os TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
        db.prepare(
          "CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, version TEXT, os TEXT, email TEXT, description TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}', lines TEXT NOT NULL DEFAULT '[]', ip_hash TEXT NOT NULL)",
        ),
        db.prepare("CREATE INDEX IF NOT EXISTS reports_by_ip ON reports (ip_hash, created_at)"),
        db.prepare(
          "CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, meeting_id TEXT NOT NULL, title TEXT NOT NULL, date TEXT, markdown TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (account_id, meeting_id))",
        ),
        db.prepare(
          "CREATE TABLE IF NOT EXISTS share_sets (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, set_key TEXT NOT NULL, title TEXT NOT NULL, share_ids TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (account_id, set_key))",
        ),
      ])
      .then(() => undefined)
      .catch((e) => {
        schemaReady = null;
        throw e;
      });
  }
  return schemaReady;
}

async function auth(db: D1Database, req: Request): Promise<string> {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get("authorization") || "");
  if (!m || !KEY_RE.test(m[1])) throw new HttpError(401, "Send your Minuet Sync key as: Authorization: Bearer mk_...");
  const row = await db.prepare("SELECT id, last_used_at FROM accounts WHERE key_hash = ?").bind(await sha256Hex(m[1])).first<{ id: string; last_used_at: number | null }>();
  if (!row) throw new HttpError(401, "This Minuet Sync key is not valid or was deleted.");
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 3_600_000) await db.prepare("UPDATE accounts SET last_used_at = ? WHERE id = ?").bind(now, row.id).run();
  return row.id;
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BODY_BYTES) throw new HttpError(413, "That meeting is too large to sync.");
  const text = await req.text();
  if (enc.encode(text).length > MAX_BODY_BYTES) throw new HttpError(413, "That meeting is too large to sync.");
  try {
    const b = JSON.parse(text);
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new HttpError(400, "Send a JSON object.");
}

// ---------- accounts ----------

async function createAccount(db: D1Database, req: Request): Promise<Response> {
  const now = Date.now();
  const ipHash = await sha256Hex("minuet-sync:" + (req.headers.get("cf-connecting-ip") || "unknown"));
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM signups WHERE ip_hash = ? AND at > ?").bind(ipHash, now - 3_600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= SIGNUPS_PER_IP_PER_HOUR) throw new HttpError(429, "Too many new accounts from this network. Try again in an hour.");
  const today = await db.prepare("SELECT COUNT(*) AS n FROM signups WHERE at > ?").bind(now - 86_400_000).first<{ n: number }>();
  if ((today?.n ?? 0) >= SIGNUPS_PER_DAY) throw new HttpError(429, "Minuet Sync is busy. Try again tomorrow.");
  const key = newKey();
  await db.batch([
    db.prepare("INSERT INTO accounts (id, key_hash, created_at) VALUES (?, ?, ?)").bind(crypto.randomUUID(), await sha256Hex(key), now),
    db.prepare("INSERT INTO signups (ip_hash, at) VALUES (?, ?)").bind(ipHash, now),
    db.prepare("DELETE FROM signups WHERE at < ?").bind(now - 2 * 86_400_000),
  ]);
  return json({ key }, 201);
}

async function deleteAccount(db: D1Database, account: string): Promise<Response> {
  await db.batch([
    db.prepare("DELETE FROM meetings_fts WHERE account_id = ?").bind(account),
    db.prepare("DELETE FROM meetings WHERE account_id = ?").bind(account),
    db.prepare("DELETE FROM briefs WHERE account_id = ?").bind(account),
    db.prepare("DELETE FROM shares WHERE account_id = ?").bind(account),
    db.prepare("DELETE FROM share_sets WHERE account_id = ?").bind(account),
    db.prepare("DELETE FROM accounts WHERE id = ?").bind(account),
  ]);
  return json({ deleted: true });
}

// ---------- meetings ----------

export interface MeetingIn {
  title: string;
  started_at: string | null;
  date: string | null;
  duration_minutes: number | null;
  summary: string | null;
  notes: string | null;
  action_items: string[];
  transcript: string | null;
}

export function parseMeeting(b: Record<string, unknown>): MeetingIn {
  const title = str(b.title, 1_000) ?? "Untitled meeting";
  const started = typeof b.started_at === "string" && !Number.isNaN(Date.parse(b.started_at)) ? new Date(b.started_at).toISOString() : null;
  const date = typeof b.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : started ? started.slice(0, 10) : null;
  const dur = typeof b.duration_minutes === "number" && Number.isFinite(b.duration_minutes) && b.duration_minutes >= 0 ? Math.min(b.duration_minutes, 100_000) : null;
  const items = Array.isArray(b.action_items) ? b.action_items.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 200).map((x) => cutBytes(x.trim(), 2_000)) : [];
  return {
    title,
    started_at: started,
    date,
    duration_minutes: dur,
    summary: str(b.summary, MAX_TEXT_BYTES),
    notes: str(b.notes, MAX_TEXT_BYTES),
    action_items: items,
    transcript: str(b.transcript, MAX_TRANSCRIPT_BYTES),
  };
}

function checkId(id: string): string {
  let d: string;
  try {
    d = decodeURIComponent(id);
  } catch {
    throw new HttpError(400, "Bad meeting id.");
  }
  if (!d || d.length > 200 || /[\u0000-\u001f]/.test(d)) throw new HttpError(400, "Bad meeting id.");
  return d;
}

async function putMeeting(db: D1Database, account: string, id: string, b: Record<string, unknown>): Promise<Response> {
  const m = parseMeeting(b);
  const exists = await db.prepare("SELECT 1 AS x FROM meetings WHERE account_id = ? AND id = ?").bind(account, id).first();
  if (!exists) {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM meetings WHERE account_id = ?").bind(account).first<{ n: number }>();
    if ((n?.n ?? 0) >= MAX_MEETINGS) throw new HttpError(409, `Minuet Sync holds up to ${MAX_MEETINGS} meetings. Delete old ones to sync more.`);
  }
  await db.batch([
    db
      .prepare(
        "INSERT INTO meetings (account_id, id, title, started_at, date, duration_minutes, summary, notes, action_items, transcript, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, id) DO UPDATE SET title = excluded.title, started_at = excluded.started_at, date = excluded.date, duration_minutes = excluded.duration_minutes, summary = excluded.summary, notes = excluded.notes, action_items = excluded.action_items, transcript = excluded.transcript, updated_at = excluded.updated_at",
      )
      .bind(account, id, m.title, m.started_at, m.date, m.duration_minutes, m.summary, m.notes, JSON.stringify(m.action_items), m.transcript, Date.now()),
    db.prepare("DELETE FROM meetings_fts WHERE account_id = ? AND meeting_id = ?").bind(account, id),
    db
      .prepare("INSERT INTO meetings_fts (account_id, meeting_id, title, summary, notes, transcript) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(account, id, m.title, [m.summary, m.action_items.join("\n")].filter(Boolean).join("\n"), m.notes ?? "", m.transcript ?? ""),
  ]);
  return json({ id, saved: true });
}

async function deleteMeeting(db: D1Database, account: string, id: string): Promise<Response> {
  await db.batch([
    db.prepare("DELETE FROM meetings_fts WHERE account_id = ? AND meeting_id = ?").bind(account, id),
    db.prepare("DELETE FROM meetings WHERE account_id = ? AND id = ?").bind(account, id),
  ]);
  return json({ id, deleted: true });
}

// ---------- daily briefs ----------

const BRIEF_MAX_BYTES = 60_000;
const BRIEF_KEEP_DAYS = 30;

/** The app writes one brief a day (what happened yesterday, what you owe, today's calendar); older ones expire. */
async function putBrief(db: D1Database, account: string, day: string, b: Record<string, unknown>): Promise<Response> {
  const text = typeof b.text === "string" ? cutBytes(b.text.trim(), BRIEF_MAX_BYTES) : "";
  if (!text) throw new HttpError(400, "A brief needs text.");
  const cutoff = new Date(Date.now() - BRIEF_KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  await db.batch([
    db
      .prepare("INSERT INTO briefs (account_id, day, text, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id, day) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at")
      .bind(account, day, text, Date.now()),
    db.prepare("DELETE FROM briefs WHERE account_id = ? AND day < ?").bind(account, cutoff),
  ]);
  return json({ saved: true, day });
}

// ---------- the tools Claude uses ----------

interface Row {
  id: string;
  title: string;
  started_at: string | null;
  date: string | null;
  duration_minutes: number | null;
  summary: string | null;
  notes: string | null;
  action_items: string;
  transcript: string | null;
}

const items = (r: { action_items: string }): string[] => {
  try {
    const v = JSON.parse(r.action_items);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const clampInt = (v: unknown, def: number, min: number, max: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export const TOOLS = [
  {
    name: "search_meetings",
    title: "Search meetings",
    description: "Full-text search across the user's synced Minuet meetings (titles, summaries, notes, action items, transcripts). Returns matching meetings with a snippet. Use get_meeting for the full notes.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number", description: "1-25, default 10" } }, required: ["query"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_meetings",
    title: "List meetings",
    description: "Most recent synced meetings first. Optional after/before dates (YYYY-MM-DD) narrow the range.",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "1-50, default 20" }, after: { type: "string" }, before: { type: "string" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_meeting",
    title: "Get a meeting",
    description: "One meeting's summary, the user's own notes and its action items. Use get_transcript for what was said word for word.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_transcript",
    title: "Get a transcript",
    description: "A meeting's transcript in pages. 'Me' is the user's microphone, 'Them' is everyone else. Pass next_offset from the last call to read on.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, offset: { type: "number" }, max_chars: { type: "number", description: "1,000-50,000, default 20,000" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_action_items",
    title: "List action items",
    description: "Action items from meetings in the last N days, grouped by meeting, newest first.",
    inputSchema: { type: "object", properties: { days: { type: "number", description: "1-365, default 14" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_daily_brief",
    title: "Get the daily brief",
    description: "The user's daily brief written by Minuet each morning: yesterday's meetings, what the user owes and is owed, and today's calendar. Read it first for background on the user's work. Optional day (YYYY-MM-DD); defaults to the latest.",
    inputSchema: { type: "object", properties: { day: { type: "string" } } },
    annotations: { readOnlyHint: true },
  },
] as const;

export async function callTool(db: D1Database, account: string, name: string, a: Record<string, unknown>): Promise<unknown> {
  const brief = (r: Pick<Row, "id" | "title" | "date" | "duration_minutes">) => ({ id: r.id, title: r.title, date: r.date, duration_minutes: r.duration_minutes });
  switch (name) {
    case "search_meetings": {
      const q = ftsQuery(String(a.query ?? ""));
      const limit = clampInt(a.limit, 10, 1, 25);
      if (!q) return callTool(db, account, "list_meetings", { limit });
      const r = await db
        .prepare(
          "SELECT m.id, m.title, m.date, m.duration_minutes, snippet(meetings_fts, -1, '[', ']', ' … ', 16) AS snippet FROM meetings_fts f JOIN meetings m ON m.account_id = f.account_id AND m.id = f.meeting_id WHERE meetings_fts MATCH ? AND f.account_id = ? ORDER BY rank LIMIT ?",
        )
        .bind(q, account, limit)
        .all<Row & { snippet: string }>();
      return { results: r.results.map((x) => ({ ...brief(x), snippet: x.snippet })) };
    }
    case "list_meetings": {
      const limit = clampInt(a.limit, 20, 1, 50);
      const where = ["account_id = ?"];
      const binds: unknown[] = [account];
      if (isDate(a.after)) {
        where.push("date >= ?");
        binds.push(a.after);
      }
      if (isDate(a.before)) {
        where.push("date <= ?");
        binds.push(a.before);
      }
      const r = await db
        .prepare(`SELECT id, title, date, duration_minutes, action_items FROM meetings WHERE ${where.join(" AND ")} ORDER BY COALESCE(started_at, '') DESC, updated_at DESC LIMIT ?`)
        .bind(...binds, limit)
        .all<Row>();
      return { meetings: r.results.map((x) => ({ ...brief(x), action_item_count: items(x).length })) };
    }
    case "get_meeting": {
      const r = await db.prepare("SELECT * FROM meetings WHERE account_id = ? AND id = ?").bind(account, String(a.id ?? "")).first<Row>();
      if (!r) throw new HttpError(404, "No synced meeting with that id. Use search_meetings or list_meetings to find one.");
      return { ...brief(r), started_at: r.started_at, summary: r.summary, notes: r.notes, action_items: items(r), transcript_chars: r.transcript?.length ?? 0 };
    }
    case "get_transcript": {
      const r = await db.prepare("SELECT id, title, transcript FROM meetings WHERE account_id = ? AND id = ?").bind(account, String(a.id ?? "")).first<Row>();
      if (!r) throw new HttpError(404, "No synced meeting with that id.");
      const t = r.transcript ?? "";
      if (!t) return { id: r.id, title: r.title, text: "", note: "This meeting was synced without its transcript." };
      const offset = clampInt(a.offset, 0, 0, t.length);
      const max = clampInt(a.max_chars, 20_000, 1_000, 50_000);
      const text = t.slice(offset, offset + max);
      const next = offset + text.length;
      return { id: r.id, title: r.title, total_chars: t.length, offset, text, next_offset: next < t.length ? next : null };
    }
    case "list_action_items": {
      const days = clampInt(a.days, 14, 1, 365);
      const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      const r = await db
        .prepare("SELECT id, title, date, duration_minutes, action_items FROM meetings WHERE account_id = ? AND date >= ? AND action_items != '[]' ORDER BY date DESC LIMIT 200")
        .bind(account, since)
        .all<Row>();
      return { since, meetings: r.results.map((x) => ({ ...brief(x), action_items: items(x) })) };
    }
    case "get_daily_brief": {
      const r = isDate(a.day)
        ? await db.prepare("SELECT day, text FROM briefs WHERE account_id = ? AND day = ?").bind(account, a.day).first<{ day: string; text: string }>()
        : await db.prepare("SELECT day, text FROM briefs WHERE account_id = ? ORDER BY day DESC LIMIT 1").bind(account).first<{ day: string; text: string }>();
      if (!r) return { day: null, text: "", note: "No daily brief yet. Minuet writes one each morning once Daily brief is on in the app's Agents page." };
      return { day: r.day, text: r.text };
    }
  }
  throw new HttpError(400, `Unknown tool ${name}`);
}

async function mcp(db: D1Database, req: Request): Promise<Response> {
  let msg: { id?: string | number | null; method?: string; params?: Record<string, unknown> };
  try {
    msg = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  let account: string;
  try {
    account = await auth(db, req);
  } catch (e) {
    return json({ jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32001, message: e instanceof HttpError ? e.message : "Unauthorized" } }, 401);
  }
  if (msg.id === undefined || msg.id === null) return new Response(null, { status: 202 });
  const reply = (result: unknown) => json({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion || "");
      const supported = ["2025-11-25", "2025-06-18", "2025-03-26"];
      return reply({
        protocolVersion: supported.includes(asked) ? asked : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "minuet", title: "Minuet", version: "0.1.0", websiteUrl: "https://minuet.studiko.app" },
        instructions:
          "Minuet holds the user's meeting notes synced from the Minuet desktop app: title, date, an AI summary, the user's own notes, action items and usually the transcript. Start with get_daily_brief for background on the user's week. Search or list to find a meeting, then get_meeting for its notes and get_transcript for exact wording. In transcripts 'Me' is the user and 'Them' is everyone else on the call.",
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name || "");
      try {
        const result = await callTool(db, account, name, (msg.params?.arguments ?? {}) as Record<string, unknown>);
        return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result });
      } catch (e) {
        if (!(e instanceof HttpError)) console.error("tool error", name, e instanceof Error ? e.message : String(e));
        return reply({ content: [{ type: "text", text: e instanceof HttpError ? e.message : "Something went wrong." }], isError: true });
      }
    }
    default:
      return json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
  }
}

// ---------- website updates list (minuet.studiko.app form) ----------

const SITE_ORIGIN = "https://minuet.studiko.app";
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$/;
const corsHeaders = { "access-control-allow-origin": SITE_ORIGIN, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", vary: "origin" };

export async function joinWaitlist(db: D1Database, req: Request): Promise<Response> {
  const body = await readBody(req);
  const email = str(body.email, 254)?.toLowerCase() ?? "";
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid email address.");
  const os = ["windows", "mac", "intel-mac"].includes(String(body.os)) ? String(body.os) : null;
  const now = Date.now();
  const ipHash = await sha256Hex("minuet-waitlist:" + (req.headers.get("cf-connecting-ip") || "unknown"));
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM signups WHERE ip_hash = ? AND at > ?").bind(ipHash, now - 3_600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 10) throw new HttpError(429, "Too many sign-ups from this network. Try again in an hour.");
  await db.batch([
    db
      .prepare("INSERT INTO waitlist (email, name, meetings, os, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO UPDATE SET name = excluded.name, meetings = excluded.meetings, os = excluded.os, updated_at = excluded.updated_at")
      .bind(email, str(body.name, 120), str(body.meetings, 80), os, now, now),
    db.prepare("INSERT INTO signups (ip_hash, at) VALUES (?, ?)").bind(ipHash, now),
  ]);
  return json({ ok: true }, 201, corsHeaders);
}

// ---------- problem reports from the app (Settings > About, error screen) ----------

const STUDIKO_POSTIE_PROJECT = "08ee6777-bb6f-4641-b88e-81fb09d15dfb";
const REPORTS_PER_IP_PER_HOUR = 5;
const REPORTS_PER_DAY = 300;
const REPORT_KEEP_DAYS = 90;
const REPORT_MAX_BYTES = 80_000;

export interface ProblemReport {
  description: string;
  email: string | null;
  version: string | null;
  os: string | null;
  details: Record<string, string | number | null>;
  lines: string[];
}

export function parseReport(body: Record<string, unknown>): ProblemReport {
  const description = str(body.description, 4000)?.trim() ?? "";
  if (description.length < 3) throw new HttpError(400, "Write a few words about what happened.");
  const rawEmail = str(body.email, 254)?.trim().toLowerCase() || null;
  if (rawEmail && !EMAIL_RE.test(rawEmail)) throw new HttpError(400, "That email address doesn't look right.");
  const details: Record<string, string | number | null> = {};
  for (const k of ["commit", "os_version", "arch", "cpu", "page", "last_crash"]) details[k] = str(body[k], 400) ?? null;
  details.memory_gb = typeof body.memory_gb === "number" && Number.isFinite(body.memory_gb) ? Math.round(body.memory_gb) : null;
  const lines = Array.isArray(body.lines) ? body.lines.filter((l): l is string => typeof l === "string").slice(-200).map((l) => l.slice(0, 500)) : [];
  return { description, email: rawEmail, version: str(body.version, 40) ?? null, os: str(body.os, 20) ?? null, details, lines };
}

/** The text the support agent and inbox see. The app already scrubbed the log lines of emails, numbers and names. */
export function reportText(id: string, r: ProblemReport): string {
  const d = r.details;
  const out = [
    r.email ? `Reply to: ${r.email}` : "No reply address given: do not reply to this one. Fix or file it.",
    "",
    "What happened:",
    r.description,
    "",
    `Report ${id} · Minuet ${r.version ?? "?"} (${d.commit ?? "?"}) · ${d.os_version || r.os || "?"} ${d.arch ?? ""}`.trim(),
  ];
  if (d.cpu || d.memory_gb) out.push(`Computer: ${d.cpu ?? "?"}, ${d.memory_gb ?? "?"} GB memory`);
  if (d.page) out.push(`Screen: ${d.page}`);
  if (d.last_crash) out.push("", "Last crash:", String(d.last_crash));
  if (r.lines.length) out.push("", `Recent warnings and errors (${r.lines.length}, newest last):`, ...r.lines.slice(-60));
  if (r.lines.length > 60) out.push(`(${r.lines.length - 60} earlier lines in minuet-sync D1, reports.id = ${id})`);
  return out.join("\n");
}

export async function receiveReport(env: Env, req: Request): Promise<Response> {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > REPORT_MAX_BYTES) throw new HttpError(413, "That report is too large.");
  const text = await req.text();
  if (enc.encode(text).length > REPORT_MAX_BYTES) throw new HttpError(413, "That report is too large.");
  let body: Record<string, unknown>;
  try {
    const b = JSON.parse(text);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error();
    body = b;
  } catch {
    throw new HttpError(400, "Send the report as a JSON object.");
  }
  const report = parseReport(body);
  const db = env.DB;
  const now = Date.now();
  const ipHash = await sha256Hex("minuet-report:" + (req.headers.get("cf-connecting-ip") || "unknown"));
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM reports WHERE ip_hash = ? AND created_at > ?").bind(ipHash, now - 3_600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= REPORTS_PER_IP_PER_HOUR) throw new HttpError(429, "That's a lot of reports from this network. Try again in an hour, or email support@studiko.app.");
  const today = await db.prepare("SELECT COUNT(*) AS n FROM reports WHERE created_at > ?").bind(now - 86_400_000).first<{ n: number }>();
  if ((today?.n ?? 0) >= REPORTS_PER_DAY) throw new HttpError(429, "The support inbox is full for today. Email support@studiko.app instead.");
  const id = "R" + newKey().slice(3, 11).toUpperCase();
  await db.batch([
    db
      .prepare("INSERT INTO reports (id, created_at, version, os, email, description, details, lines, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, now, report.version, report.os, report.email, report.description, JSON.stringify(report.details), JSON.stringify(report.lines), ipHash),
    db.prepare("DELETE FROM reports WHERE created_at < ?").bind(now - REPORT_KEEP_DAYS * 86_400_000),
  ]);
  if (env.POSTIE_DB) {
    const first = report.description.split("\n")[0].slice(0, 80);
    try {
      await env.POSTIE_DB.prepare(
        "INSERT INTO support_messages (id, project_id, route_id, from_addr, reply_to, to_addr, subject, text, message_id, attachments, status, received_at) VALUES (?, ?, NULL, ?, ?, 'support@studiko.app', ?, ?, ?, '[]', 'new', ?)",
      )
        .bind(
          crypto.randomUUID(),
          STUDIKO_POSTIE_PROJECT,
          report.email ?? "no-reply@minuet.studiko.app",
          report.email,
          `${report.email ? "" : "[No reply address] "}Minuet problem report ${id}: ${first}`,
          reportText(id, report),
          `<report-${id}@minuet.studiko.app>`,
          now,
        )
        .run();
    } catch (e) {
      console.error("report saved but not queued for support", id, e instanceof Error ? e.message : e);
    }
  }
  return json({ ok: true, id }, 201);
}

// ---------- shared notes pages ----------

const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const MAX_SHARES = 500;

function shareId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Inline Markdown on already-escaped text: bold, italic, code and https links. Nothing else becomes HTML. */
function inline(text: string): string {
  return esc(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)"]+)\)/g, '<a href="$2" rel="noopener noreferrer nofollow">$1</a>');
}

/** The small part of Markdown that meeting notes use: headings, nested bullets, numbered lists, paragraphs. */
export function renderNotes(markdown: string): string {
  const out: string[] = [];
  const stack: { tag: "ul" | "ol"; indent: number }[] = [];
  const close = (toIndent: number) => {
    while (stack.length && stack[stack.length - 1].indent >= toIndent) out.push(`</li></${stack.pop()!.tag}>`);
  };
  let openItem = false;
  for (const raw of markdown.replace(/\r/g, "").split("\n")) {
    if (!raw.trim()) continue;
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    if (item) {
      const indent = item[1].replace(/\t/g, "  ").length;
      const tag = /\d/.test(item[2]) ? "ol" : "ul";
      const top = stack[stack.length - 1];
      if (!top || indent > top.indent) {
        out.push(`<${tag}><li>`);
        stack.push({ tag, indent });
      } else {
        close(indent + 1);
        const cur = stack[stack.length - 1];
        if (cur && cur.indent === indent && cur.tag === tag) out.push("</li><li>");
        else {
          if (cur && cur.indent === indent) out.push(`</li></${stack.pop()!.tag}>`);
          out.push(`<${tag}><li>`);
          stack.push({ tag, indent });
        }
      }
      out.push(inline(item[3].replace(/^\[[ xX]\]\s+/, "")));
      openItem = true;
      continue;
    }
    close(0);
    openItem = false;
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw.trim());
    if (heading) {
      const level = Math.min(heading[1].length + 1, 4);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else {
      out.push(`<p>${inline(raw.trim())}</p>`);
    }
  }
  close(0);
  void openItem;
  return out.join("");
}

function sharePage(title: string, date: string | null, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${esc(title)}</title><style>
:root{--paper:#F6F3EC;--ink:#1E2A21;--moss:#3D5A3A;--muted:#5B665D;--line:#E2DDD1;--card:#FFFFFF}
@media (prefers-color-scheme:dark){:root{--paper:#161D18;--ink:#EDEAE2;--moss:#A9C3A2;--muted:#A3ADA5;--line:#2C362F;--card:#1D2620}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 "IBM Plex Sans",-apple-system,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:760px;margin:0 auto;padding:40px 16px 64px}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px 24px}
h1{font:800 clamp(26px,5vw,34px)/1.15 "Bricolage Grotesque","Segoe UI",system-ui,sans-serif;letter-spacing:-.02em;margin:0 0 6px}
.date{color:var(--muted);font-size:14px;margin:0 0 20px}h2,h3,h4{line-height:1.3;margin:28px 0 8px}h2{font-size:20px}h3{font-size:17px}h4{font-size:15px}
ul,ol{padding-left:22px;margin:6px 0}li{margin:4px 0}p{margin:8px 0}code{font:14px "IBM Plex Mono",ui-monospace,monospace;background:var(--paper);padding:1px 5px;border-radius:4px}
a{color:var(--moss);text-underline-offset:3px}footer{margin-top:20px;color:var(--muted);font-size:13px;text-align:center}footer a{color:inherit}
::selection{background:#F3C969;color:#1E2A21}
.list{list-style:none;padding:0;margin:4px 0 0}.list li{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:12px 0;margin:0;border-top:1px solid var(--line)}.list li:first-child{border-top:0}.list a{font-weight:600}.list .date{margin:0;font-size:13px;white-space:nowrap}
</style></head><body><main><div class="card"><h1>${esc(title)}</h1>${date ? `<p class="date">${esc(date)}</p>` : ""}${body}</div><footer>Shared from <a href="https://minuet.studiko.app" rel="noopener">Minuet</a>, the private meeting notepad. Notes only; the recording and transcript stay on the owner's computer.</footer></main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

async function putShare(db: D1Database, account: string, meetingId: string, body: Record<string, unknown>, origin: string): Promise<Response> {
  const markdown = str(body.markdown, MAX_TEXT_BYTES);
  if (!markdown) throw new HttpError(400, "There are no notes to share yet.");
  const title = str(body.title, 300) ?? "Meeting notes";
  const date = str(body.date, 80);
  const now = Date.now();
  const existing = await db.prepare("SELECT id FROM shares WHERE account_id = ? AND meeting_id = ?").bind(account, meetingId).first<{ id: string }>();
  if (existing) {
    await db.prepare("UPDATE shares SET title = ?, date = ?, markdown = ?, updated_at = ? WHERE id = ?").bind(title, date, markdown, now, existing.id).run();
    return json({ url: `${origin}/s/${existing.id}`, updated: true });
  }
  const count = await db.prepare("SELECT COUNT(*) AS n FROM shares WHERE account_id = ?").bind(account).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SHARES) throw new HttpError(429, `You can share up to ${MAX_SHARES} meetings. Stop sharing an old one first.`);
  const id = shareId();
  await db.prepare("INSERT INTO shares (id, account_id, meeting_id, title, date, markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, account, meetingId, title, date, markdown, now, now).run();
  return json({ url: `${origin}/s/${id}`, updated: false }, 201);
}

async function showShare(db: D1Database, id: string): Promise<Response> {
  if (!SHARE_ID_RE.test(id)) return sharePage("Not found", null, "<p>This link isn't valid.</p>", 404);
  const row = await db.prepare("SELECT title, date, markdown FROM shares WHERE id = ?").bind(id).first<{ title: string; date: string | null; markdown: string }>();
  if (!row) return sharePage("No longer shared", null, "<p>The owner stopped sharing these notes.</p>", 404);
  return sharePage(row.title, row.date, renderNotes(row.markdown));
}

const MAX_SETS = 50;
const MAX_SET_ITEMS = 200;

async function putShareSet(db: D1Database, account: string, key: string, body: Record<string, unknown>, origin: string): Promise<Response> {
  const title = str(body.title, 300) ?? "Shared meetings";
  const wanted = Array.isArray(body.shares) ? body.shares.filter((v): v is string => typeof v === "string" && SHARE_ID_RE.test(v)) : [];
  const unique = Array.from(new Set(wanted)).slice(0, MAX_SET_ITEMS);
  if (unique.length === 0) throw new HttpError(400, "There are no shared meetings to list.");
  // Only this account's own shared meetings can go in its list.
  const owned = new Set<string>();
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const rows = await db
      .prepare(`SELECT id FROM shares WHERE account_id = ? AND id IN (${chunk.map(() => "?").join(",")})`)
      .bind(account, ...chunk)
      .all<{ id: string }>();
    for (const r of rows.results ?? []) owned.add(r.id);
  }
  const ids = unique.filter((id) => owned.has(id));
  if (ids.length === 0) throw new HttpError(400, "Those meetings aren't shared from this account.");
  const now = Date.now();
  const existing = await db.prepare("SELECT id FROM share_sets WHERE account_id = ? AND set_key = ?").bind(account, key).first<{ id: string }>();
  if (existing) {
    await db.prepare("UPDATE share_sets SET title = ?, share_ids = ?, updated_at = ? WHERE id = ?").bind(title, JSON.stringify(ids), now, existing.id).run();
    return json({ url: `${origin}/c/${existing.id}`, updated: true, count: ids.length });
  }
  const count = await db.prepare("SELECT COUNT(*) AS n FROM share_sets WHERE account_id = ?").bind(account).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SETS) throw new HttpError(429, `You can share up to ${MAX_SETS} folders. Stop sharing an old one first.`);
  const id = shareId();
  await db
    .prepare("INSERT INTO share_sets (id, account_id, set_key, title, share_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, account, key, title, JSON.stringify(ids), now, now)
    .run();
  return json({ url: `${origin}/c/${id}`, updated: false, count: ids.length }, 201);
}

async function showShareSet(db: D1Database, id: string): Promise<Response> {
  if (!SHARE_ID_RE.test(id)) return sharePage("Not found", null, "<p>This link isn't valid.</p>", 404);
  const set = await db.prepare("SELECT account_id, title, share_ids FROM share_sets WHERE id = ?").bind(id).first<{ account_id: string; title: string; share_ids: string }>();
  if (!set) return sharePage("No longer shared", null, "<p>The owner stopped sharing this folder.</p>", 404);
  let ids: string[] = [];
  try {
    ids = (JSON.parse(set.share_ids) as unknown[]).filter((v): v is string => typeof v === "string" && SHARE_ID_RE.test(v));
  } catch {
    ids = [];
  }
  const found = new Map<string, { title: string; date: string | null }>();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    if (chunk.length === 0) continue;
    const rows = await db
      .prepare(`SELECT id, title, date FROM shares WHERE account_id = ? AND id IN (${chunk.map(() => "?").join(",")})`)
      .bind(set.account_id, ...chunk)
      .all<{ id: string; title: string; date: string | null }>();
    for (const r of rows.results ?? []) found.set(r.id, { title: r.title, date: r.date });
  }
  const items = ids.filter((sid) => found.has(sid)).map((sid) => ({ id: sid, ...found.get(sid)! }));
  const body = items.length
    ? `<ul class="list">${items
        .map((m) => `<li><a href="/s/${m.id}">${esc(m.title)}</a>${m.date ? ` <span class="date">${esc(m.date)}</span>` : ""}</li>`)
        .join("")}</ul>`
    : "<p>Nothing in this folder is shared right now.</p>";
  const count = items.length === 1 ? "1 meeting" : `${items.length} meetings`;
  return sharePage(set.title, count, body);
}

// ---------- router ----------

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/" && req.method === "GET") {
        return json({ name: "Minuet Sync", what: "Meeting notes synced from the Minuet app, for Claude.", mcp: `${url.origin}/mcp`, site: "https://minuet.studiko.app" });
      }
      if (path === "/v1/waitlist" && req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
      await ensureSchema(env.DB);
      const shared = /^\/s\/([^/]+)$/.exec(path);
      if (shared && req.method === "GET") return await showShare(env.DB, shared[1]);
      const sharedSet = /^\/c\/([^/]+)$/.exec(path);
      if (sharedSet && req.method === "GET") return await showShareSet(env.DB, sharedSet[1]);
      const shareSet = /^\/v1\/share-sets\/([^/]+)$/.exec(path);
      if (shareSet) {
        const key = checkId(shareSet[1]);
        const account = await auth(env.DB, req);
        if (req.method === "PUT") return await putShareSet(env.DB, account, key, await readBody(req), url.origin);
        if (req.method === "DELETE") {
          await env.DB.prepare("DELETE FROM share_sets WHERE account_id = ? AND set_key = ?").bind(account, key).run();
          return json({ ok: true });
        }
      }
      const share = /^\/v1\/shares\/([^/]+)$/.exec(path);
      if (share) {
        const meetingId = checkId(share[1]);
        const account = await auth(env.DB, req);
        if (req.method === "PUT") return await putShare(env.DB, account, meetingId, await readBody(req), url.origin);
        if (req.method === "DELETE") {
          await env.DB.prepare("DELETE FROM shares WHERE account_id = ? AND meeting_id = ?").bind(account, meetingId).run();
          return json({ ok: true });
        }
      }
      if (path === "/v1/waitlist" && req.method === "POST") {
        try {
          return await joinWaitlist(env.DB, req);
        } catch (e) {
          if (e instanceof HttpError) return json({ error: e.message }, e.status, corsHeaders);
          throw e;
        }
      }
      if (path === "/v1/reports" && req.method === "POST") return await receiveReport(env, req);
      if (path === "/mcp") {
        if (req.method === "POST") return await mcp(env.DB, req);
        return json({ error: "Use POST for MCP requests." }, 405, { allow: "POST" });
      }
      if (path === "/v1/accounts") {
        if (req.method === "POST") return await createAccount(env.DB, req);
        if (req.method === "DELETE") return await deleteAccount(env.DB, await auth(env.DB, req));
      }
      if (path === "/v1/meetings" && req.method === "GET") {
        const account = await auth(env.DB, req);
        return json(await callTool(env.DB, account, "list_meetings", { limit: url.searchParams.get("limit") ?? 20 }));
      }
      const day = /^\/v1\/briefs\/(\d{4}-\d{2}-\d{2})$/.exec(path);
      if (day && req.method === "PUT") {
        const account = await auth(env.DB, req);
        return await putBrief(env.DB, account, day[1], await readBody(req));
      }
      const m = /^\/v1\/meetings\/([^/]+)$/.exec(path);
      if (m) {
        const id = checkId(m[1]);
        if (req.method === "PUT") {
          const account = await auth(env.DB, req);
          return await putMeeting(env.DB, account, id, await readBody(req));
        }
        if (req.method === "DELETE") return await deleteMeeting(env.DB, await auth(env.DB, req), id);
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error("minuet-sync error", e instanceof Error ? e.message : String(e));
      return json({ error: "Something went wrong." }, 500);
    }
  },
};
