// node --test test/
// Fixture-based check of the Goose reader: sessions.db (usage_ledger per call, accumulated session totals for usage the
// ledger predates, carried_forward catch-up rows, sub-agent sessions) and legacy sessions/<id>.jsonl files.
// Rows are trimmed copies of a goose 1.61.1 lab run. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-goose-"));
const dir = path.join(home, ".local", "share", "goose", "sessions");
fs.mkdirSync(dir, { recursive: true });
const Y = new Date().getFullYear();
const S = (m) => Date.parse(`${Y}-06-01T10:${String(m).padStart(2, "0")}:00Z`) / 1000; // unix seconds
const sqlTime = (m) => `${Y}-06-01 10:${String(m).padStart(2, "0")}:00`;

const db = new DatabaseSync(path.join(dir, "sessions.db"));
db.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', session_type TEXT NOT NULL DEFAULT 'user',
    working_dir TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, total_tokens INTEGER, input_tokens INTEGER,
    output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, accumulated_total_tokens INTEGER,
    accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER, accumulated_cache_read_tokens INTEGER,
    accumulated_cache_write_tokens INTEGER, schedule_id TEXT, provider_name TEXT, model_config_json TEXT, parent_session_id TEXT);
  CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT NOT NULL, role TEXT NOT NULL,
    content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL, metadata_json TEXT);
  CREATE TABLE usage_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, created_timestamp INTEGER NOT NULL,
    model TEXT, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, cache_read_tokens INTEGER,
    cache_write_tokens INTEGER, cost REAL, cost_source TEXT, is_compaction INTEGER DEFAULT 0);
`);
const haiku = JSON.stringify({ model_name: "claude-haiku-5-5", max_tokens: 128000 });
const session = db.prepare(`INSERT INTO sessions (id, session_type, working_dir, created_at, accumulated_total_tokens, accumulated_input_tokens,
  accumulated_output_tokens, accumulated_cache_read_tokens, accumulated_cache_write_tokens, model_config_json, parent_session_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
// _1: two ledgered calls plus 1000 in / 50 out from before the ledger existed (goose later writes a carried_forward row)
session.run("20260601_1", "user", "/work/notes", sqlTime(0), 6465 + 6553 + 1050, 6385 + 6492 + 1000, 80 + 61 + 50, 6381, 6381 + 109, haiku, null);
session.run("20260601_3", "sub_agent", "/work/notes", sqlTime(5), 6207, 6158, 49, 0, 6154, haiku, "20260601_1");
session.run("20260601_4", "user", "/work/old", sqlTime(20), 900, 800, 100, 0, 0, haiku, null); // pre-ledger session only
session.run("20260601_5", "scheduled", "/work/cron", sqlTime(30), 0, 0, 0, 0, 0, haiku, null);
const ledger = db.prepare(`INSERT INTO usage_ledger (session_id, created_timestamp, model, input_tokens, output_tokens, total_tokens,
  cache_read_tokens, cache_write_tokens, cost_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
ledger.run("20260601_1", S(1), "claude-haiku-5-5", 6385, 80, 6465, 0, 6381, "estimated");
ledger.run("20260601_1", S(2), "claude-haiku-5-5", 6492, 61, 6553, 6381, 109, "estimated");
ledger.run("20260601_1", S(3), null, 1000, 50, 1050, 0, 0, "carried_forward");
ledger.run("20260601_3", S(6), "claude-haiku-5-5", 6158, 49, 6207, 0, 6154, "estimated");
const msg = db.prepare("INSERT INTO messages (session_id, role, content_json, created_timestamp, metadata_json) VALUES (?, ?, ?, ?, ?)");
const visible = JSON.stringify({ userVisible: true, agentVisible: true });
const text = (t) => JSON.stringify([{ type: "text", text: t }]);
const toolReq = (name) => JSON.stringify([{ type: "toolRequest", id: "toolu_1", toolCall: { status: "success", value: { name, arguments: {} } } }]);
msg.run("20260601_1", "user", text("Create notes.txt containing hi, then read it back."), S(1), visible);
msg.run("20260601_1", "user", text("<turn-context>\n<current-time>…</current-time>\n</turn-context>"), S(1), JSON.stringify({ userVisible: false, agentVisible: true, turnContext: true }));
msg.run("20260601_1", "assistant", toolReq("write"), S(1), visible);
msg.run("20260601_1", "user", JSON.stringify([{ type: "toolResponse", id: "toolu_1", toolResult: { status: "success" } }]), S(1), visible);
msg.run("20260601_1", "user", text("Subagent 20260601_3 completed: {\"summary\":\"notes.txt\"}"), S(7), JSON.stringify({ userVisible: false, agentVisible: true }));
msg.run("20260601_3", "user", text("Subagent ID: 20260601_3\n\nList the files in the current directory."), S(5), visible);
msg.run("20260601_3", "assistant", toolReq("shell"), S(6), visible);
msg.run("20260601_5", "user", text("Run the nightly report recipe"), S(30), visible);
db.close();

// legacy files: _1 was imported into the DB (skipped); _9 never was
const legacyMeta = (id, extra) => JSON.stringify({ id, description: "", working_dir: "/work/legacy", created_at: `${Y}-05-01T09:00:00Z`, message_count: 2, ...extra });
fs.writeFileSync(path.join(dir, "20260601_1.jsonl"), `${legacyMeta("20260601_1", { accumulated_input_tokens: 99999 })}\n`);
fs.writeFileSync(path.join(dir, "20250501_9.jsonl"), [
  legacyMeta("20250501_9", { total_tokens: 30, input_tokens: 20, output_tokens: 10, accumulated_total_tokens: 3300, accumulated_input_tokens: 3000, accumulated_output_tokens: 300 }),
  JSON.stringify({ id: "m1", role: "user", created: S(40), content: [{ type: "text", text: "what's in this repo?" }] }),
  JSON.stringify({ id: "m2", role: "assistant", created: S(41), content: [{ type: "toolRequest", id: "t1", toolCall: { status: "success", value: { name: "developer__shell", arguments: {} } } }] }),
].join("\n") + "\n");

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.XDG_DATA_HOME;
delete process.env.GOOSE_PATH_ROOT;
const goose = await import("../src/collectors/goose.js");

test("goose: ledger per call, pre-ledger remainder, sub-agents under the root, legacy files not in the DB", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await goose.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 5); // 4 DB sessions + the un-imported legacy file
  const row = (u) => [u.session, u.input, u.cacheRead, u.cacheWrite, u.output];
  assert.deepEqual(usage.map(row), [
    ["20260601_1", 4, 0, 6381, 80],          // input_tokens 6385 includes the 6381 cache write
    ["20260601_1", 2, 6381, 109, 61],
    ["20260601_1", 6158 - 6154, 0, 6154, 49], // sub-agent call, credited to its root
    ["20260601_1", 1000, 0, 0, 50],           // what the ledger doesn't explain (carried_forward row skipped)
    ["20260601_4", 800, 0, 0, 100],
    ["20250501_9", 3000, 0, 0, 300],
  ]);
  assert.equal(usage[0].ts, S(1) * 1000);
  assert.equal(usage[3].ts, S(0) * 1000);   // remainder dated at the session's created_at (UTC)
  assert.equal(usage[3].model, "claude-haiku-5-5");
  assert.equal(usage[2].cwd, "/work/notes");
  const total = usage.reduce((a, u) => a + u.input + u.cacheRead + u.cacheWrite + u.output, 0);
  assert.equal(total, 6465 + 6553 + 1050 + 6207 + 900 + 3300); // matches goose's accumulated_total_tokens
  assert.deepEqual(prompts.map((p) => [p.session, p.text]), [
    ["20260601_1", "Create notes.txt containing hi, then read it back."],
    ["20250501_9", "what's in this repo?"],
  ]);
  assert.deepEqual(tools.map((t) => t.name), ["write", "shell", "developer__shell"]);
});
