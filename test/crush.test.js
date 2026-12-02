// node --test test/
// Fixture-based check of the Crush reader. Rows are trimmed, sanitized copies of a live Crush v0.104.0 run (two
// prompts in one resumed chat with tool calls, a chat that dispatched a subagent), plus a `!` shell command, a hidden
// continuation and a title chat. Projects come from projects.json, the same DB listed twice is read once.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-crush-"));
const proj = path.join(home, "work", "notes");
const dataDir = path.join(proj, ".crush");
fs.mkdirSync(dataDir, { recursive: true });
const share = path.join(home, ".local", "share", "crush");
fs.mkdirSync(share, { recursive: true });
fs.writeFileSync(path.join(share, "projects.json"), JSON.stringify({ projects: [
  { path: proj, data_dir: dataDir, last_accessed: "2026-12-02T12:31:19Z" },
  { path: proj, data_dir: dataDir + "/", last_accessed: "2026-12-02T12:31:19Z" },
  { path: path.join(home, "gone"), data_dir: path.join(home, "gone", ".crush"), last_accessed: "2026-12-02T12:31:19Z" },
] }));

const Y = new Date().getFullYear();
const S = (m) => Math.floor(Date.parse(`${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`) / 1000);
const J = JSON.stringify;
const text = (t, extra = {}) => ({ type: "text", data: { text: t, ...extra } });
const finish = (reason) => ({ type: "finish", data: { reason, time: 0 } });
const call = (id, name, m) => ({ type: "tool_call", data: { id, name, input: "{}", provider_executed: false, finished: true, started_at_ms: S(m) * 1000 + 200 } });

const db = new DatabaseSync(path.join(dataDir, "crush.db"));
db.exec(`
  create table sessions (id text primary key, parent_session_id text, title text not null, message_count integer not null default 0,
    prompt_tokens integer not null default 0, completion_tokens integer not null default 0, cost real not null default 0,
    updated_at integer not null, created_at integer not null, summary_message_id text, todos text, channel text);
  create table messages (id text primary key, session_id text not null, role text not null, parts text not null default '[]',
    model text, created_at integer not null, updated_at integer not null, finished_at integer, provider text,
    is_summary_message integer default 0 not null, prism_model_id text, prism_model_name text, prism_hypercredit_savings real,
    prism_dollar_savings real, model_name text, prism_model_effort_id text, prism_model_effort_name text);
`);
const A = "e2fa9a8f-73aa-4228-a0d2-4c2d1d0e6c64", B = "b0edfd1b-1789-432d-b2f5-17d49eb36309";
const C = "2fd03495-abfe-43d2-b235-6035da6d6c25$$toolu_01NtxSwecK3xF1FMsSUcg9ZX";
const sess = db.prepare("insert into sessions (id, parent_session_id, title, message_count, prompt_tokens, completion_tokens, cost, updated_at, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
sess.run(A, null, "Create and Read notes.txt File", 10, 23601, 46, 0.00483707, S(9), S(0));
sess.run(B, null, "Find File Containing Word Bye", 4, 23221, 14, 0.000670345, S(11), S(9));
sess.run(C, B, "Find file containing \"bye\"", 2, 253, 20, 3.53e-05, S(11), S(10));
sess.run("title-" + A, A, "Generate a title", 2, 400, 12, 0, S(0), S(0));
const msg = db.prepare("insert into messages (id, session_id, role, parts, model, provider, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)");
const H = "claude-haiku-5-5";
msg.run("m1", A, "user", J([text("Create notes.txt containing hi, then read it back to me."), finish("stop")]), null, null, S(0), S(0));
msg.run("m2", A, "assistant", J([call("toolu_015L", "write", 0), call("toolu_01Tt", "view", 0), finish("tool_use")]), H, "anthropic", S(0), S(1));
msg.run("m3", A, "tool", J([{ type: "tool_result", data: { tool_call_id: "toolu_015L", name: "write", content: "ok" } }]), null, null, S(1), S(1));
msg.run("m4", A, "assistant", J([text("Created notes.txt"), finish("end_turn")]), H, "anthropic", S(1), S(2));
msg.run("m5", A, "user", J([text("Now append a second line saying bye, and show me the file."), finish("stop")]), null, null, S(7), S(7));
msg.run("m6", A, "assistant", J([call("toolu_01Ed", "edit", 7), call("toolu_01Vw", "view", 7), finish("tool_use")]), H, "anthropic", S(7), S(8));
msg.run("m7", A, "user", J([{ type: "shell_command", data: { command: "ls", output: "notes.txt", exit_code: 0 } }]), null, null, S(8), S(8));
msg.run("m8", A, "user", J([text("Continue.", { hidden: true })]), null, null, S(8), S(8));
msg.run("t1", "title-" + A, "user", J([text("Generate a title for: Create notes.txt containing hi")]), null, null, S(0), S(0));
msg.run("t2", "title-" + A, "assistant", J([text("Create and Read notes.txt File")]), H, "anthropic", S(0), S(0));
msg.run("m9", B, "user", J([text("Use your agent (subagent) tool to find which file in this directory contains the word bye. Reply with just the filename."), finish("stop")]), null, null, S(9), S(9));
msg.run("m10", B, "assistant", J([call("toolu_01NtxSwecK3xF1FMsSUcg9ZX", "agent_dispatch", 10), finish("tool_use")]), H, "anthropic", S(9), S(10));
msg.run("c1", C, "user", J([text("In the directory /work/notes, find which file contains the word \"bye\". Reply with just the file path(s)."), finish("stop")]), null, null, S(10), S(10));
msg.run("c2", C, "assistant", J([{ type: "finish", data: { reason: "canceled", time: S(11), message: "User canceled request" } }]), H, "anthropic", S(10), S(11));
msg.run("m11", B, "user", J([{ type: "sub_agent_report", data: { label: "find-bye", output: "notes.txt" } }]), null, null, S(11), S(11));
db.close();

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["CRUSH_GLOBAL_DATA", "XDG_DATA_HOME"]) delete process.env[k];
const crush = await import("../src/collectors/crush.js");

test("crush: per-chat saved totals, subagent and title chats credited to the root, typed prompts only", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await crush.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 1);
  const bySession = {};
  for (const u of usage) {
    assert.deepEqual([u.input, u.cacheRead, u.cacheWrite, u.output, u.model, u.cwd], [0, 0, 0, 0, "claude-haiku-5-5", proj]);
    bySession[u.session] = (bySession[u.session] || 0) + u.unsplit;
  }
  assert.deepEqual(bySession, { [A]: 23601 + 46 + 400 + 12, [B]: 23221 + 14 + 253 + 20 });
  assert.equal(usage.find((u) => u.unsplit === 23647).ts, S(0) * 1000);
  assert.deepEqual(prompts.map((p) => [p.session, p.text]), [
    [A, "Create notes.txt containing hi, then read it back to me."],
    [A, "Now append a second line saying bye, and show me the file."],
    [B, "Use your agent (subagent) tool to find which file in this directory contains the word bye. Reply with just the filename."],
  ]);
  assert.deepEqual(tools.map((t) => t.name), ["write", "view", "edit", "view", "agent_dispatch"]);
  assert.equal(tools[0].ts, S(0) * 1000 + 200);
});
