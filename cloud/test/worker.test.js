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

test("Minuet Cloud notes: auth, model call, usage caps", async () => {
  const key = (await (await call("POST", "/v1/accounts", { body: {}, ip: "7.7.7.7" })).json()).key;
  assert.equal((await call("POST", "/v1/ai/notes", { body: { prompt: "hi" } })).status, 401);

  delete env.AI;
  assert.equal((await call("POST", "/v1/ai/notes", { key, body: { prompt: "hi" } })).status, 503);

  const seen = [];
  env.AI = {
    run: async (model, input) => {
      seen.push({ model, input });
      return { choices: [{ message: { content: "## Summary\n- Integration starts Dec 14" } }], usage: { neurons: 150 } };
    },
  };
  assert.equal((await call("POST", "/v1/ai/notes", { key, body: { prompt: "  " } })).status, 400);
  const ok = await call("POST", "/v1/ai/notes", { key, body: { system: "Write notes.", prompt: "Me: we start Dec 14", max_tokens: 99999 } });
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).text, /Dec 14/);
  assert.equal(seen[0].input.messages[0].role, "system");
  assert.equal(seen[0].input.max_completion_tokens, 4000);
  assert.equal(seen[0].input.chat_template_kwargs.enable_thinking, false);

  // The account-wide daily allowance stops further calls before it can cost anything.
  await env.DB.prepare("INSERT INTO ai_usage (day, account_id, requests, neurons) VALUES (?, 'someone-else', 1, 9000)").bind(new Date().toISOString().slice(0, 10)).run();
  const capped = await call("POST", "/v1/ai/notes", { key, body: { prompt: "more" } });
  assert.equal(capped.status, 429);
  assert.match((await capped.json()).error, /allowance/);

  env.AI = { run: async () => { throw new Error("capacity"); } };
  await env.DB.prepare("DELETE FROM ai_usage").run();
  assert.equal((await call("POST", "/v1/ai/notes", { key, body: { prompt: "x" } })).status, 502);
  delete env.AI;
});
