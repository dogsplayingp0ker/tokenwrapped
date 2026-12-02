// node --test test/
// Fixture-based check of the Zed agent-thread reader. Zed can't run headless, so rows follow the serialization in
// Zed's source (crates/agent/src/db.rs, thread.rs, legacy_thread.rs) on the schema of a real threads.db: a zstd v0.3.0
// thread, a subagent thread under it, and an agent1 (v0.2.0) thread without created_at. Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-zed-"));
const dir = process.platform === "darwin" ? path.join(home, "Library", "Application Support", "Zed", "threads")
  : process.platform === "win32" ? path.join(home, "AppData", "Local", "Zed", "threads") : path.join(home, ".local", "share", "zed", "threads");
fs.mkdirSync(dir, { recursive: true });
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00+00:00`;

const db = new DatabaseSync(path.join(dir, "threads.db"));
db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at TEXT NOT NULL, data_type TEXT NOT NULL,
  data BLOB NOT NULL, parent_id TEXT, folder_paths TEXT, folder_paths_order TEXT, created_at TEXT);`);
const ins = db.prepare("insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
const zstd = zlib.zstdCompressSync;
const blob = (obj) => (zstd ? ["zstd", zstd(Buffer.from(JSON.stringify(obj)))] : ["json", Buffer.from(JSON.stringify(obj))]);
const toolUse = (id, name) => ({ ToolUse: { id, name, raw_input: "{}", input: {}, is_input_complete: true, thought_signature: null } });

const root = {
  version: "0.3.0", title: "Fix login", updated_at: T(9),
  model: { provider: "anthropic", model: "claude-sonnet-4-5" },
  cumulative_token_usage: { input_tokens: 1200, output_tokens: 800, cache_creation_input_tokens: 3000, cache_read_input_tokens: 45000 },
  request_token_usage: { "u-1": { input_tokens: 9, output_tokens: 9 } },
  messages: [
    { User: { id: "u-1", content: [{ Text: "fix the login bug in " }, { Mention: { uri: { File: { abs_path: "/work/app/login.rs" } }, content: "..." } }] } },
    { Agent: { content: [{ Thinking: { text: "...", signature: null } }, toolUse("t1", "read_file"), toolUse("t2", "edit_file")], tool_results: {}, reasoning_details: null } },
    "Resume",
    { User: { id: "u-2", content: [{ Text: "now add a test" }] } },
    { Agent: { content: [{ Text: "Done." }, toolUse("t3", "spawn_agent")], tool_results: {}, reasoning_details: null } },
    { User: { id: "u-3", content: [] } }, // compaction request
    { Compaction: { Summary: "..." } },
  ],
};
ins.run("thread-root", "Fix login", T(9), ...blob(root), null, "/work/app\n/work/lib", "0,1", T(0));
const child = {
  version: "0.3.0", title: "Find tests", updated_at: T(5), model: { provider: "anthropic", model: "claude-haiku-4-5" },
  cumulative_token_usage: { input_tokens: 300, output_tokens: 40 },
  subagent_context: { parent_thread_id: "thread-root", depth: 1 },
  messages: [
    { User: { id: "c-1", content: [{ Text: "Find where login tests live (brief from the parent agent)" }] } },
    { Agent: { content: [toolUse("t4", "grep")], tool_results: {}, reasoning_details: null } },
  ],
};
ins.run("thread-child", "Find tests", T(5), "json", Buffer.from(JSON.stringify(child)), "thread-root", null, null, T(4));
const legacy = {
  version: "0.2.0", summary: "Old thread", updated_at: T(30),
  model: { provider: "zed.dev", model: "claude-3-7-sonnet-latest" },
  cumulative_token_usage: { input_tokens: 50, output_tokens: 70, cache_read_input_tokens: 10 },
  request_token_usage: [{ input_tokens: 1 }],
  initial_project_snapshot: { worktree_snapshots: [{ worktree_path: "/work/old" }], timestamp: T(20) },
  messages: [
    { id: 0, role: "user", segments: [{ type: "text", text: "explain this file" }], tool_uses: [], tool_results: [], context: "<file>…</file>" },
    { id: 1, role: "assistant", segments: [{ type: "text", text: "Sure" }], tool_uses: [{ id: "x", name: "read_file", input: {} }] },
    { id: 2, role: "user", segments: [{ type: "text", text: "auto continue" }], is_hidden: true },
  ],
};
ins.run("thread-legacy", "Old thread", T(30), "json", Buffer.from(JSON.stringify(legacy)), null, null, null, null);
ins.run("thread-bad", "Broken", T(31), "zstd", Buffer.from("not zstd"), null, null, null, T(31));
db.close();

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["XDG_DATA_HOME", "FLATPAK_XDG_DATA_HOME", "LOCALAPPDATA"]) delete process.env[k];
const zed = await import("../src/collectors/zed.js");

test("zed: cumulative per-thread usage, subagents under the root, typed prompts only, both thread formats", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await zed.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 3);
  const row = (u) => [u.model, u.session, u.cwd, u.ts, u.input, u.cacheRead, u.cacheWrite, u.output];
  assert.deepEqual(usage.map(row).sort(), [
    ["claude-3-7-sonnet-latest", "thread-legacy", "/work/old", Date.parse(T(30)), 50, 10, 0, 70],
    ["claude-haiku-4-5", "thread-root", "/work/app", Date.parse(T(4)), 300, 0, 0, 40],
    ["claude-sonnet-4-5", "thread-root", "/work/app", Date.parse(T(0)), 1200, 45000, 3000, 800],
  ]);
  assert.deepEqual(prompts.map((p) => [p.session, p.text, p.cwd]).sort(), [
    ["thread-legacy", "explain this file", "/work/old"],
    ["thread-root", "fix the login bug in", "/work/app"],
    ["thread-root", "now add a test", "/work/app"],
  ]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["edit_file", "grep", "read_file", "read_file", "spawn_agent"]);
});
