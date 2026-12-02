// node --test test/
// Fixture-based check of the Warp reader against the warp.sqlite schema in Warp's source (crates/persistence):
// per-conversation token totals, a child agent, a fork that starts with a copy of its source's usage.
// Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-warp-"));
const dir = process.platform === "darwin"
  ? path.join(home, "Library", "Group Containers", "2BBY89MBSN.dev.warp", "Library", "Application Support", "dev.warp.Warp-Stable")
  : process.platform === "win32" ? path.join(home, "AppData", "Local", "warp", "Warp", "data") : path.join(home, ".local", "state", "warp-terminal");
fs.mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, "warp.sqlite"));
db.exec(`CREATE TABLE agent_conversations (id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, conversation_id TEXT NOT NULL,
  conversation_data TEXT NOT NULL, last_modified_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, summary TEXT);
  CREATE TABLE ai_queries (id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, exchange_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
  start_ts DATETIME NOT NULL, input TEXT NOT NULL, working_directory TEXT, output_status TEXT NOT NULL,
  model_id TEXT NOT NULL DEFAULT '', planning_model_id TEXT NOT NULL DEFAULT '', coding_model_id TEXT NOT NULL DEFAULT '');`);
const stats = (count) => ({ count });
const usageMeta = (token_usage, tools) => ({ was_summarized: false, context_window_usage: 0.1, credits_spent: 3, token_usage,
  tool_usage_metadata: { run_command_stats: { count: tools, commands_executed: tools }, read_files_stats: stats(1), grep_stats: stats(0) } });
const conv = (cid, data, modified) => db.prepare("insert into agent_conversations (conversation_id, conversation_data, last_modified_at) values (?, ?, ?)")
  .run(cid, JSON.stringify(data), modified);
const query = (cid, ts, text, cwd = "/work/site") => db.prepare("insert into ai_queries (exchange_id, conversation_id, start_ts, input, working_directory, output_status, model_id) values (?, ?, ?, ?, ?, ?, 'auto')")
  .run(`ex-${cid}-${ts}`, cid, ts, JSON.stringify([{ Query: { text, context: [], referenced_attachments: {} } }]), cwd, '"Completed"');

conv("conv-root", { server_conversation_token: "tok-root", conversation_usage_metadata: usageMeta([
  { model_id: "claude-4-5-sonnet", warp_tokens: 120000, byok_tokens: 0, warp_token_usage_by_category: { primary_agent: 110000, full_terminal_use: 10000 } },
  { model_id: "gpt-5-mini", total_tokens: 3000 }], 4) }, "2026-06-01 10:20:00");
query("conv-root", "2026-06-01 10:00:00.123456", "fix the flaky test");
query("conv-root", "2026-06-01 10:10:00", "now run it");
conv("conv-child", { server_conversation_token: "tok-child", parent_agent_id: "tok-root", agent_name: "Tester",
  conversation_usage_metadata: usageMeta([{ model_id: "claude-4-5-sonnet", warp_tokens: 0, byok_tokens: 9000 }], 2) }, "2026-06-01 10:15:00");
query("conv-child", "2026-06-01 10:12:00", "Run the test suite and report failures");
conv("conv-fork", { server_conversation_token: "tok-fork", forked_from_server_conversation_token: "tok-root",
  conversation_usage_metadata: usageMeta([{ model_id: "claude-4-5-sonnet", warp_tokens: 125000 }, { model_id: "gpt-5-mini", total_tokens: 3000 }], 5) }, "2026-06-02 09:00:00");
query("conv-fork", "2026-06-01 10:00:00.123456", "fix the flaky test"); // copied exchange
query("conv-fork", "2026-06-02 08:59:00", "try another approach");
db.close();

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["XDG_STATE_HOME", "LOCALAPPDATA"]) delete process.env[k];
const warp = await import("../src/collectors/warp.js");

test("warp: unsplit per model, child agents to the root, forks minus their source", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await warp.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 3);
  assert.deepEqual(usage.map((u) => [u.session, u.model, u.unsplit, u.input + u.output + u.cacheRead + u.cacheWrite]), [
    ["conv-root", "claude-4-5-sonnet", 120000, 0], ["conv-root", "gpt-5-mini", 3000, 0],
    ["conv-root", "claude-4-5-sonnet", 9000, 0],
    ["conv-fork", "claude-4-5-sonnet", 5000, 0],
  ]);
  assert.equal(usage[0].ts, Date.parse("2026-06-01T10:00:00.123Z"));
  assert.equal(usage[0].cwd, "/work/site");
  assert.deepEqual(prompts.map((p) => [p.session, p.text]), [["conv-root", "fix the flaky test"], ["conv-root", "now run it"], ["conv-fork", "try another approach"]]);
  assert.equal(usage[3].ts, Date.parse("2026-06-02T08:59:00Z"));
  const count = (n) => tools.filter((t) => t.name === n).length;
  assert.deepEqual([count("run_command"), count("read_files"), count("grep")], [4 + 2 + 1, 1 + 1, 0]);
});
