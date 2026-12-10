// End-to-end tests of the Minuet Sync worker on a local SQLite database shaped like Cloudflare D1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { cutBytes, ftsQuery, parseMeeting } from "../dist/index.js";

// A small D1 stand-in: prepare().bind().first()/all()/run() and batch() in a transaction.
function fakeD1() {
  const sql = new DatabaseSync(":memory:");
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => {
      sql.prepare(q).run(...args);
      return { success: true };
    },
    _exec: () => {
      const s = sql.prepare(q);
      return /^\s*(select|with)/i.test(q) ? s.all(...args) : s.run(...args);
    },
  });
  return {
    prepare: (q) => stmt(q),
    batch: async (list) => {
      sql.exec("BEGIN");
      try {
        const out = list.map((s) => s._exec());
        sql.exec("COMMIT");
        return out;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

const env = { DB: fakeD1() };
const call = (method, path, { key, body, ip = "1.2.3.4" } = {}) =>
  worker.fetch(
    new Request(`https://minuet-sync.studiko.app${path}`, {
      method,
      headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
const rpc = async (key, method, params = {}, id = 1) => (await call("POST", "/mcp", { key, body: { jsonrpc: "2.0", id, method, params } })).json();
const tool = async (key, name, args = {}) => (await rpc(key, "tools/call", { name, arguments: args })).result;

test("helpers", () => {
  assert.equal(ftsQuery("Budget, Q4 plan!"), '"budget"* "q4"* "plan"*');
  assert.equal(ftsQuery('"); DROP TABLE x; --'), '"drop"* "table"* "x"*');
  assert.equal(ftsQuery("  ...  "), null);
  assert.equal(cutBytes("héllo", 3), "hé");
  assert.equal(cutBytes("ab😀", 4), "ab");
  const m = parseMeeting({ title: "  ", started_at: "2026-11-21T15:00:00Z", action_items: ["a", 3, " "], duration_minutes: -1 });
  assert.equal(m.title, "Untitled meeting");
  assert.equal(m.date, "2026-11-21");
  assert.deepEqual(m.action_items, ["a"]);
  assert.equal(m.duration_minutes, null);
});

test("account, sync, MCP tools, isolation and deletion", async () => {
  assert.equal((await call("GET", "/")).status, 200);
  assert.equal((await call("PUT", "/v1/meetings/x", { body: {} })).status, 401);

  const made = await call("POST", "/v1/accounts", { body: {} });
  assert.equal(made.status, 201);
  const { key } = await made.json();
  assert.match(key, /^mk_[0-9a-f]{48}$/);
  const other = (await (await call("POST", "/v1/accounts", { body: {} })).json()).key;

  const today = new Date().toISOString();
  const put = await call("PUT", "/v1/meetings/abc-1", {
    key,
    body: { title: "Budget review", started_at: today, duration_minutes: 30, summary: "We cut the Q4 ad budget.", notes: "ask Mike", action_items: ["Yash sends the deck"], transcript: "Me: hello\nThem: the budget is tight" },
  });
  assert.equal(put.status, 200);
  // Re-sending replaces, not duplicates.
  await call("PUT", "/v1/meetings/abc-1", { key, body: { title: "Budget review", started_at: today, summary: "We cut the Q4 ad budget.", action_items: ["Yash sends the deck"], transcript: "Me: hello\nThem: the budget is tight" } });
  await call("PUT", "/v1/meetings/abc-2", { key, body: { title: "Standup", started_at: today, summary: "Nothing new", transcript: "" } });

  const init = await rpc(key, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "minuet");
  assert.equal((await rpc(key, "tools/list")).result.tools.length, 6);
  assert.equal((await call("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 401);

  const found = (await tool(key, "search_meetings", { query: "budget" })).structuredContent.results;
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "abc-1");
  assert.match(found[0].snippet, /\[budget\]/i);

  const list = (await tool(key, "list_meetings")).structuredContent.meetings;
  assert.equal(list.length, 2);

  const one = (await tool(key, "get_meeting", { id: "abc-1" })).structuredContent;
  assert.deepEqual(one.action_items, ["Yash sends the deck"]);
  assert.equal(one.notes, null); // second PUT replaced the notes

  const page = (await tool(key, "get_transcript", { id: "abc-1", max_chars: 1000 })).structuredContent;
  assert.match(page.text, /budget is tight/);
  assert.equal(page.next_offset, null);
  assert.match((await tool(key, "get_transcript", { id: "abc-2" })).structuredContent.note, /without its transcript/);

  const ai = (await tool(key, "list_action_items", { days: 7 })).structuredContent.meetings;
  assert.equal(ai.length, 1);

  // Another account sees none of it.
  assert.equal((await tool(other, "search_meetings", { query: "budget" })).structuredContent.results.length, 0);
  assert.equal((await tool(other, "get_meeting", { id: "abc-1" })).isError, true);

  // Delete one meeting, then the whole account.
  assert.equal((await call("DELETE", "/v1/meetings/abc-1", { key })).status, 200);
  assert.equal((await tool(key, "search_meetings", { query: "budget" })).structuredContent.results.length, 0);
  assert.equal((await call("DELETE", "/v1/accounts", { key })).status, 200);
  assert.equal((await call("GET", "/v1/meetings", { key })).status, 401);
});

test("daily briefs: save, read latest or by day, isolation", async () => {
  const key = (await (await call("POST", "/v1/accounts", { body: {}, ip: "5.5.5.5" })).json()).key;
  const other = (await (await call("POST", "/v1/accounts", { body: {}, ip: "6.6.6.6" })).json()).key;
  assert.equal((await call("PUT", "/v1/briefs/2026-12-02", { body: { text: "x" } })).status, 401);
  assert.equal((await call("PUT", "/v1/briefs/2026-12-02", { key, body: { text: "  " } })).status, 400);
  const empty = await tool(key, "get_daily_brief");
  assert.equal(empty.structuredContent.day, null);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await call("PUT", `/v1/briefs/${today}`, { key, body: { text: "## Today\n- 10:00 EMI pilot" } })).status, 200);
  assert.equal((await call("PUT", `/v1/briefs/${today}`, { key, body: { text: "## Today\n- 11:00 EMI pilot" } })).status, 200);
  const latest = await tool(key, "get_daily_brief");
  assert.equal(latest.structuredContent.day, today);
  assert.match(latest.structuredContent.text, /11:00/);
  const byDay = await tool(key, "get_daily_brief", { day: today });
  assert.equal(byDay.structuredContent.day, today);
  const theirs = await tool(other, "get_daily_brief");
  assert.equal(theirs.structuredContent.day, null);
  const tools = (await rpc(key, "tools/list")).result.tools.map((t) => t.name);
  assert.ok(tools.includes("get_daily_brief"));
});

test("bad input is refused cleanly", async () => {
  const { key } = await (await call("POST", "/v1/accounts", { body: {}, ip: "9.9.9.9" })).json();
  const bad = await worker.fetch(
    new Request("https://minuet-sync.studiko.app/v1/meetings/x", { method: "PUT", headers: { authorization: `Bearer ${key}` }, body: "not json" }),
    env,
  );
  assert.equal(bad.status, 400);
  assert.equal((await call("PUT", "/v1/meetings/%E0%A4%A", { key, body: {} })).status, 400);
  assert.equal((await call("GET", "/mcp")).status, 405);
  assert.equal((await tool(key, "nope")).isError, true);
});

test("signups are rate limited per network", async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await call("POST", "/v1/accounts", { body: {}, ip: "5.5.5.5" });
  assert.equal(last.status, 429);
});

test("website updates list: saves, updates, refuses bad email, answers CORS", async () => {
  const pre = await worker.fetch(new Request("https://minuet-sync.studiko.app/v1/waitlist", { method: "OPTIONS" }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "https://minuet.studiko.app");
  const join = (body, ip = "9.9.9.9") =>
    worker.fetch(new Request("https://minuet-sync.studiko.app/v1/waitlist", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }), env);
  assert.equal((await join({ email: "Ana@Example.com", name: "Ana", os: "intel-mac", meetings: "Hiring interviews" })).status, 201);
  assert.equal((await join({ email: "ana@example.com", name: "Ana B", os: "mac" })).status, 201);
  const row = await env.DB.prepare("SELECT * FROM waitlist WHERE email = ?").bind("ana@example.com").first();
  assert.equal(row.name, "Ana B");
  assert.equal(row.os, "mac");
  const bad = await join({ email: "not-an-email" });
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("access-control-allow-origin"), "https://minuet.studiko.app");
});

test("problem reports: saved, queued for the support agent, rate limited", async () => {
  const postie = fakeD1();
  await postie.prepare(
    "CREATE TABLE support_messages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, route_id TEXT, from_addr TEXT NOT NULL, reply_to TEXT, to_addr TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', text TEXT, message_id TEXT, in_reply_to TEXT, refs TEXT, attachments TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'new', note TEXT, received_at INTEGER NOT NULL, handled_at INTEGER)",
  ).run();
  const withPostie = { DB: env.DB, POSTIE_DB: postie };
  const send = (body, ip = "7.7.7.7") =>
    worker.fetch(new Request("https://minuet-sync.studiko.app/v1/reports", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }), withPostie);

  const ok = await send({ description: "Notes never finished\nafter a long call", email: "Sam@Example.com", version: "0.2.2", os: "windows", os_version: "Windows 11", cpu: "Intel i5", memory_gb: 15.7, lines: ["12:00:01 ERROR timed out [summary]"] });
  assert.equal(ok.status, 201);
  const { id } = await ok.json();
  assert.match(id, /^R[0-9A-F]{8}$/);
  const saved = await env.DB.prepare("SELECT * FROM reports WHERE id = ?").bind(id).first();
  assert.equal(saved.email, "sam@example.com");
  assert.equal(JSON.parse(saved.details).memory_gb, 16);
  const queued = await postie.prepare("SELECT * FROM support_messages").all();
  assert.equal(queued.results.length, 1);
  const msg = queued.results[0];
  assert.equal(msg.to_addr, "support@studiko.app");
  assert.equal(msg.reply_to, "sam@example.com");
  assert.equal(msg.status, "new");
  assert.match(msg.subject, new RegExp(`Minuet problem report ${id}: Notes never finished$`));
  assert.match(msg.text, /ERROR timed out/);

  const anon = await send({ description: "Crashed on start" }, "7.7.7.8");
  assert.equal(anon.status, 201);
  const anonMsg = (await postie.prepare("SELECT * FROM support_messages WHERE reply_to IS NULL").all()).results[0];
  assert.match(anonMsg.subject, /^\[No reply address\]/);
  assert.match(anonMsg.text, /do not reply/);

  assert.equal((await send({ description: "x" }, "7.7.7.9")).status, 400);
  assert.equal((await send({ description: "fine", email: "nope" }, "7.7.7.9")).status, 400);
  let last;
  for (let i = 0; i < 5; i++) last = await send({ description: "again and again" }, "6.6.6.6");
  assert.equal(last.status, 201);
  assert.equal((await send({ description: "one more" }, "6.6.6.6")).status, 429);
  // Works without Postie bound too.
  const alone = await worker.fetch(new Request("https://minuet-sync.studiko.app/v1/reports", { method: "POST", headers: { "cf-connecting-ip": "8.8.8.1" }, body: JSON.stringify({ description: "still saved" }) }), env);
  assert.equal(alone.status, 201);
});

test("shared notes pages: publish, update, view without a key, escape, take down", async () => {
  const { key } = await (await call("POST", "/v1/accounts", { body: {}, ip: "9.9.9.1" })).json();
  const other = (await (await call("POST", "/v1/accounts", { body: {}, ip: "9.9.9.2" })).json()).key;
  assert.equal((await call("PUT", "/v1/shares/m1", { body: { markdown: "x" } })).status, 401);
  assert.equal((await call("PUT", "/v1/shares/m1", { key, body: { title: "x" } })).status, 400);

  const made = await call("PUT", "/v1/shares/m1", {
    key,
    body: { title: "Pricing <call>", date: "Dec 10, 2026", markdown: "## Notes\n- Pricing is **4%**\n  - pilot in <b>January</b>\n- [site](https://example.com) [bad](javascript:alert(1))\n\n## Next steps\n1. Send the deck" },
  });
  assert.equal(made.status, 201);
  const { url } = await made.json();
  assert.match(url, /^https:\/\/minuet-sync\.studiko\.app\/s\/[A-Za-z0-9_-]{22}$/);
  const path = new URL(url).pathname;

  const page = await call("GET", path);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
  const html = await page.text();
  assert.match(html, /<title>Pricing &lt;call&gt;<\/title>/);
  assert.match(html, /<strong>4%<\/strong>/);
  assert.match(html, /pilot in &lt;b&gt;January&lt;\/b&gt;/);
  assert.match(html, /<a href="https:\/\/example.com"/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /<ol><li>Send the deck/);

  // Same meeting again keeps the link and updates the page.
  const again = await (await call("PUT", "/v1/shares/m1", { key, body: { title: "Pricing call", markdown: "- updated" } })).json();
  assert.equal(again.url, url);
  assert.match(await (await call("GET", path)).text(), /updated/);

  // Another account can't take it down; the owner can.
  await call("DELETE", "/v1/shares/m1", { key: other });
  assert.equal((await call("GET", path)).status, 200);
  assert.equal((await call("DELETE", "/v1/shares/m1", { key })).status, 200);
  assert.equal((await call("GET", path)).status, 404);
  assert.equal((await call("GET", "/s/not-a-real-id")).status, 404);
});

test("shared folders: list only the owner's shared meetings, update, take down", async () => {
  const { key } = await (await call("POST", "/v1/accounts", { body: {}, ip: "9.9.8.1" })).json();
  const other = (await (await call("POST", "/v1/accounts", { body: {}, ip: "9.9.8.2" })).json()).key;
  const share = async (k, id, title) => new URL((await (await call("PUT", `/v1/shares/${id}`, { key: k, body: { title, date: "Dec 9", markdown: "- x" } })).json()).url).pathname.slice(3);
  const a = await share(key, "f1", "Kickoff <one>");
  const b = await share(key, "f2", "Pricing");
  const theirs = await share(other, "z1", "Not yours");

  assert.equal((await call("PUT", "/v1/share-sets/folder-1", { body: { shares: [a] } })).status, 401);
  assert.equal((await call("PUT", "/v1/share-sets/folder-1", { key, body: { shares: [] } })).status, 400);
  assert.equal((await call("PUT", "/v1/share-sets/folder-1", { key, body: { shares: [theirs] } })).status, 400);

  const made = await call("PUT", "/v1/share-sets/folder-1", { key, body: { title: "Acme <deal>", shares: [a, b, theirs, "bad id"] } });
  assert.equal(made.status, 201);
  const { url, count } = await made.json();
  assert.equal(count, 2);
  assert.match(url, /\/c\/[A-Za-z0-9_-]{22}$/);
  const path = new URL(url).pathname;
  const page = await call("GET", path);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
  const html = await page.text();
  assert.match(html, /<title>Acme &lt;deal&gt;<\/title>/);
  assert.match(html, new RegExp(`href="/s/${a}">Kickoff &lt;one&gt;`));
  assert.match(html, /2 meetings/);
  assert.doesNotMatch(html, /Not yours/);

  // Unsharing a meeting drops it from the list; same key keeps the link.
  await call("DELETE", "/v1/shares/f2", { key });
  assert.doesNotMatch(await (await call("GET", path)).text(), /Pricing/);
  const again = await (await call("PUT", "/v1/share-sets/folder-1", { key, body: { title: "Acme", shares: [a] } })).json();
  assert.equal(again.url, url);

  await call("DELETE", "/v1/share-sets/folder-1", { key: other });
  assert.equal((await call("GET", path)).status, 200);
  assert.equal((await call("DELETE", "/v1/share-sets/folder-1", { key })).status, 200);
  assert.equal((await call("GET", path)).status, 404);
  assert.equal((await call("GET", "/c/nope")).status, 404);
});
