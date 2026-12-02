// node --test test/
// Fixture-based check of the Hermes Agent reader: state.db per-model session usage, session totals for older rows,
// sub-agents, compression continuations that copy the recent tail, synthetic user messages, and profile databases.
// Rows are trimmed copies of a hermes-agent 0.19.0 lab run. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-hermes-"));
const Y = new Date().getFullYear();
const S = (m) => Date.parse(`${Y}-06-01T10:${String(m).padStart(2, "0")}:00Z`) / 1000;

function makeDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, model TEXT, parent_session_id TEXT, started_at REAL NOT NULL,
      ended_at REAL, end_reason TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, cache_read_tokens INTEGER DEFAULT 0,
      cache_write_tokens INTEGER DEFAULT 0, reasoning_tokens INTEGER DEFAULT 0, cwd TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT,
      tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL NOT NULL, _compressed_summary INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE session_model_usage (session_id TEXT NOT NULL, model TEXT NOT NULL, billing_provider TEXT NOT NULL DEFAULT '',
      billing_base_url TEXT NOT NULL DEFAULT '', billing_mode TEXT NOT NULL DEFAULT '', task TEXT NOT NULL DEFAULT '',
      api_call_count INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      first_seen REAL, last_seen REAL, PRIMARY KEY (session_id, model, billing_provider, billing_base_url, billing_mode, task));
  `);
  return db;
}
const call = (id, name) => JSON.stringify([{ id, call_id: id, type: "function", function: { name, arguments: "{}" } }]);

const db = makeDb(path.join(home, ".hermes", "state.db"));
const session = db.prepare(`INSERT INTO sessions (id, source, model, parent_session_id, started_at, end_reason, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, reasoning_tokens, cwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const usage = db.prepare(`INSERT INTO session_model_usage (session_id, model, task, api_call_count, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, reasoning_tokens, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const msg = db.prepare("INSERT INTO messages (session_id, role, content, tool_calls, tool_name, timestamp, _compressed_summary) VALUES (?, ?, ?, ?, ?, ?, ?)");
// root session (ended by compression) + its continuation, a sub-agent of the continuation, and a pre-model-table session
session.run("s_root", "cli", "claude-haiku-5-5", null, S(0), "compression", 16, 410, 109815, 22451, 0, "/work/notes");
usage.run("s_root", "claude-haiku-5-5", "", 6, 16, 410, 109815, 22451, 0, S(1), S(9));
session.run("s_cont", "cli", "claude-haiku-5-5", "s_root", S(10), null, 6, 238, 43328, 568, 0, "/work/notes");
usage.run("s_cont", "claude-haiku-5-5", "", 2, 6, 200, 43328, 568, 0, S(11), S(12));
usage.run("s_cont", "gemini-3-flash", "compression", 1, 900, 38, 0, 0, 30, S(10), S(10)); // auxiliary call
session.run("s_sub", "subagent", "claude-haiku-5-5", "s_cont", S(13), null, 4, 63, 0, 13854, 0, null);
usage.run("s_sub", "claude-haiku-5-5", "", 1, 4, 63, 0, 13854, 0, S(13), S(13));
session.run("s_old", "telegram", "deepseek-v4", null, S(30), null, 1000, 200, 3000, 0, 50, null);
session.run("s_cron", "cron", "claude-haiku-5-5", null, S(40), null, 0, 0, 0, 0, 0, "/work/cron");
msg.run("s_root", "user", "Create notes.txt in the current directory containing hi, then read it back.", null, null, S(1), 0);
msg.run("s_root", "assistant", null, call("toolu_A", "write_file"), null, S(2), 0);
msg.run("s_root", "tool", "{\"bytes_written\": 3}", null, "write_file", S(2), 0);
msg.run("s_root", "user", "Append a line bye to notes.txt.", null, null, S(8), 0);
msg.run("s_root", "assistant", null, call("toolu_B", "terminal"), null, S(9), 0);
// continuation: summary, then the copied tail (same timestamp + text, same call id), then new turns
msg.run("s_cont", "user", "[CONTEXT SUMMARY] The user created notes.txt …", null, null, S(10), 1);
msg.run("s_cont", "user", "Append a line bye to notes.txt.", null, null, S(8), 0);
msg.run("s_cont", "assistant", null, call("toolu_B", "terminal"), null, S(9), 0);
msg.run("s_cont", "user", "[System: Your previous response was truncated by the output limit.]", null, null, S(11), 0);
msg.run("s_cont", "user", "[Note: model was just switched from a to b]\n\nNow use a subagent to list the files.", null, null, S(11), 0);
msg.run("s_cont", "assistant", null, call("toolu_C", "delegate_task"), null, S(12), 0);
msg.run("s_sub", "user", "List the files in the current working directory and report back.", null, null, S(13), 0);
msg.run("s_sub", "assistant", null, call("toolu_D", "terminal"), null, S(13), 0);
msg.run("s_old", "user", JSON.stringify([{ type: "text", text: "what's in this photo?" }, { type: "image_url", image_url: { url: "data:" } }]), null, null, S(31), 0);
msg.run("s_cron", "user", "Summarize today's inbox", null, null, S(40), 0);
db.close();

const prof = makeDb(path.join(home, ".hermes", "profiles", "coder", "state.db"));
prof.prepare("INSERT INTO sessions (id, source, model, started_at, input_tokens, output_tokens, cwd) VALUES (?, ?, ?, ?, ?, ?, ?)")
  .run("p1", "cli", "claude-haiku-5-5", S(50), 10, 20, "/work/p");
prof.prepare("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)").run("p1", "user", "hello from the coder profile", S(50));
prof.close();

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.HERMES_HOME;
const hermes = await import("../src/collectors/hermes.js");

test("hermes: model rows, session remainders, lineage roll-up, deduped compression copies, profiles", async () => {
  const out = { usage: [], prompts: [], tools: [] };
  const r = await hermes.collect({ usage: (e) => out.usage.push(e), prompt: (e) => out.prompts.push(e), tool: (e) => out.tools.push(e) });
  assert.equal(r.files, 6);
  const row = (u) => [u.session, u.model, u.input, u.cacheRead, u.cacheWrite, u.output];
  assert.deepEqual(out.usage.map(row), [
    ["s_root", "claude-haiku-5-5", 16, 109815, 22451, 410],
    ["s_root", "claude-haiku-5-5", 6, 43328, 568, 200],
    ["s_root", "gemini-3-flash", 900, 0, 0, 38],
    ["s_root", "claude-haiku-5-5", 4, 0, 13854, 63],
    ["s_old", "deepseek-v4", 1000, 3000, 0, 200], // no model rows: session totals at started_at
    ["p1", "claude-haiku-5-5", 10, 0, 0, 20],
  ]);
  assert.equal(out.usage[0].ts, S(1) * 1000);
  assert.equal(out.usage[3].cwd, "/work/notes"); // sub-agent without cwd takes the root's
  assert.equal(out.usage[4].ts, S(30) * 1000);
  assert.deepEqual(out.prompts.map((p) => [p.session, p.text]), [
    ["s_root", "Create notes.txt in the current directory containing hi, then read it back."],
    ["s_root", "Append a line bye to notes.txt."],
    ["s_root", "Now use a subagent to list the files."],
    ["s_old", "what's in this photo?"],
    ["p1", "hello from the coder profile"],
  ]);
  assert.deepEqual(out.tools.map((t) => t.name), ["write_file", "terminal", "delegate_task", "terminal"]);
});
