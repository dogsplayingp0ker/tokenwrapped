// node --test test/
// Fixture-based check of the Devin CLI reader. Session and user/system nodes are trimmed from rows Devin CLI
// 3000.16.11 wrote itself; assistant nodes follow the shape its folder-store import wrote back (the CLI needs an
// account to call a model). Covers both stores, retry siblings, compaction copies and a hidden helper session.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-devin-"));
const base = path.join(home, ".local", "share", "devin", "cli");
fs.mkdirSync(base, { recursive: true });
const meta = (extra) => ({ num_tokens: null, is_user_input: null, request_id: null, metrics: null, finish_reason: null, ...extra });
const system = (id, content, ts) => ({ message_id: id, role: "system", content, metadata: meta({ created_at: ts, telemetry: { source: "system", operation: "unknown" } }) });
const user = (id, content, ts) => ({ message_id: id, role: "user", content, metadata: meta({ is_user_input: true, created_at: ts, telemetry: { source: "user", operation: "unknown" } }) });
const metrics = (input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens) =>
  ({ ttft_ms: 300, total_time_ms: 900, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, context_input_tokens: null, tpot_ms: 10.0, tokens_per_sec: 50.0 });
const assistant = (id, rid, m, ts, tools = []) => ({ message_id: id, role: "assistant", content: tools.length ? "" : "Four",
  ...(tools.length ? { tool_calls: tools.map((name, index) => ({ id: `toolu_${index}`, name, arguments: {}, index, kind: "function" })) } : {}),
  metadata: meta({ request_id: rid, metrics: m, finish_reason: "stop", created_at: ts, generation_model: "claude-haiku-5-5", telemetry: { source: "agent", operation: "unknown" } }) });

const info = system("1ea9cf8a", "<system_info>\nCurrent workspace directories:\n  /lab/work/devin (cwd)\n</system_info>", "2026-12-02T12:46:31.477586929Z");
const ask = user("92cbb629", "What is 2+2? one word", "2026-12-02T12:46:36.452044708Z");
const call = assistant("m6", "req_A", metrics(120, 30, 5000, 200), "2026-12-02T12:46:38Z", ["read"]);
const nodes = [ // [node_id, parent, message]: compaction rebuilt the prefix (nodes 2-5 repeat 0-1), node 7 retries node 6
  [0, null, info], [1, 0, ask], [2, null, system("7369d286", "You are Devin, an interactive command line agent from Cognition.", "2026-12-02T12:46:31Z")],
  [3, 2, system("4b350c2d", "Available subagent profiles for the `run_subagent` tool.", "2026-12-02T12:46:31Z")], [4, 3, info], [5, 4, ask],
  [6, 5, call], [7, 5, call],
  [8, 6, { message_id: "m7", role: "tool", content: "hello", tool_call_id: "toolu_0", metadata: meta({ created_at: "2026-12-02T12:46:39Z" }) }],
  [9, 8, assistant("m8", "req_B", metrics(15, 4, 5200, null), "2026-12-02T12:46:40Z")],
  // a cache keepalive "continue" is not the user's
  [10, 9, { message_id: "m9", role: "user", content: "continue", metadata: meta({ created_at: "2026-12-02T12:50:00Z" }) }],
];

const db = new DatabaseSync(path.join(base, "sessions.db"));
db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL,
  agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER,
  shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);
  CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL,
  parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT, UNIQUE(session_id, node_id));`);
const addSession = (sid, cwd, hidden = 0) => db.prepare(`insert into sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, main_chain_id, hidden)
  values (?, ?, 'windsurf', '', 'accept-edits', 1796215596, 1796215636, 'What is 2+2? one word', 9, ?)`).run(sid, cwd, hidden);
const addNode = (sid, [nid, parent, m]) => db.prepare("insert into message_nodes (session_id, node_id, parent_node_id, chat_message, created_at) values (?, ?, ?, ?, 1796215596)")
  .run(sid, nid, parent, JSON.stringify(m));
addSession("dazed-boar", "/lab/work/devin");
for (const n of nodes) addNode("dazed-boar", n);
// imported into the folder store below as well: read once
addSession("quiet-owl", "/lab/work/other");
addNode("quiet-owl", [0, null, user("u-owl", "list the files", "2026-12-02T13:00:00Z")]);
addNode("quiet-owl", [1, 0, assistant("a-owl", "req_C", metrics(7, 3, 0, 0), "2026-12-02T13:00:02Z", ["exec"])]);
// the summarizer helper: hidden, its prompt is the parent's transcript
addSession("helper-1", "/lab/work/devin", 1);
addNode("helper-1", [0, null, user("u-h", "Summarize the conversation so far", "2026-12-02T12:55:00Z")]);
addNode("helper-1", [1, 0, assistant("a-h", "req_D", metrics(900, 80, 0, 0), "2026-12-02T12:55:03Z")]);
db.close();

const folder = path.join(base, "sessions", "quiet-owl");
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, "meta.json"), JSON.stringify({ v: 1, id: "quiet-owl", working_directory: "/lab/work/other", backend_type: "windsurf",
  model: "", agent_mode: "accept-edits", created_at: 1796215596, last_activity_at: 1796215636, title: "list the files", hidden: false, main_chain_id: 2 }));
const line = (id, parent_id, message) => JSON.stringify({ kind: "node", at: 1796216400, node: { id, parent_id, metadata: null, message } });
fs.writeFileSync(path.join(folder, "log.jsonl"), [line(0, null, user("u-owl", "list the files", "2026-12-02T13:00:00Z")),
  line(1, 0, assistant("a-owl", "req_C", metrics(7, 3, 0, 0), "2026-12-02T13:00:02Z", ["exec"])),
  line(2, 1, assistant("a-owl2", "req_E", metrics(11, 2, 7, 0), "2026-12-02T13:00:05Z"))].join("\n") + "\n");

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["XDG_DATA_HOME", "DEVIN_SESSIONS_DIR", "CHISEL_SESSION_DB"]) delete process.env[k];
const devin = await import("../src/collectors/devin.js");

test("devin: one usage per request across both stores, typed prompts once, helpers without prompts", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await devin.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 3);
  assert.deepEqual(usage.map((u) => [u.session, u.input, u.cacheRead, u.cacheWrite, u.output]).sort(), [
    ["dazed-boar", 120, 5000, 200, 30], ["dazed-boar", 15, 5200, 0, 4], ["helper-1", 900, 0, 0, 80], ["quiet-owl", 11, 7, 0, 2], ["quiet-owl", 7, 0, 0, 3],
  ].sort());
  assert.ok(usage.every((u) => u.model === "claude-haiku-5-5"));
  assert.equal(usage.find((u) => u.input === 120).ts, Date.parse("2026-12-02T12:46:38Z"));
  assert.equal(usage.find((u) => u.input === 120).cwd, "/lab/work/devin");
  assert.deepEqual(prompts.map((p) => [p.session, p.text]).sort(), [["dazed-boar", "What is 2+2? one word"], ["quiet-owl", "list the files"]]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["exec", "read"]);
});
