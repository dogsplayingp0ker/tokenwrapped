// node --test test/
// Fixture-based check of the ZCode reader. Rows are trimmed, sanitized copies of a live ZCode CLI 0.18.0 run: a resumed
// chat with tool calls and runtime reminders, and a chat whose subagent session stores its brief as a user prompt.
// Also checks that $ZCODE_SESSION_DB_PATH is honored. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-zcode-"));
const Y = new Date().getFullYear();
const T = (m, s = 0) => Date.parse(`${Y}-06-01T10:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`);
const J = JSON.stringify;

function makeDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    create table session (id text primary key, project_id text not null, parent_id text, slug text not null, directory text not null,
      title text not null, version text not null, time_created integer not null, time_updated integer not null,
      task_type text not null default 'interactive');
    create table message (id text primary key, session_id text not null, time_created integer not null, time_updated integer not null,
      data text not null, sequence integer);
    create table part (id text primary key, message_id text not null, session_id text not null, time_created integer not null,
      time_updated integer not null, data text not null, sequence integer);
    create table model_usage (id text primary key, logical_request_id text not null, attempt_index integer not null default 0,
      session_id text not null, query_source text not null, provider_id text not null, model_id text not null, agent text,
      status text not null, started_at integer not null, input_tokens integer not null default 0, output_tokens integer not null default 0,
      reasoning_tokens integer not null default 0, cache_creation_input_tokens integer not null default 0,
      cache_read_input_tokens integer not null default 0, provider_total_tokens integer, computed_total_tokens integer not null default 0);
  `);
  return db;
}

const A = "sess_0ea6a172-a90a-4268-a444-025692e41a15", B = "sess_f645938a-b88c-4ddc-8344-90ca09d4ac41";
const C = "sess_subagent_agent_2483e7c6-2351-4654-9848-7f481678ba28";
const db = makeDb(path.join(home, ".zcode", "cli", "db", "db.sqlite"));
const sess = db.prepare("insert into session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, task_type) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
sess.run(A, "proj_work-notes", null, "a", "/work/notes", "Create notes.txt", "0.18.0", T(0), T(1), "interactive");
sess.run(B, "proj_work-notes", null, "b", "/work/notes", "Use a subagent", "0.18.0", T(2), T(3), "interactive");
sess.run(C, "proj_work-notes", B, "c", "/work/notes", "In the directory /work/notes", "0.18.0", T(2, 1), T(2, 2), "subagent_child");

const prompt = { origin: "real_user", kind: "user_prompt", uiVisibility: "visible", providerVisibility: "visible", transcriptVisibility: "visible" };
const reminder = (source) => ({ origin: "agent_runtime", kind: "system_reminder", source, uiVisibility: "hidden", providerVisibility: "visible", transcriptVisibility: "hidden" });
const msg = db.prepare("insert into message values (?, ?, ?, ?, ?, ?)");
const part = db.prepare("insert into part values (?, ?, ?, ?, ?, ?, ?)");
let seq = 0;
const user = (mid, sid, ts, semantics, metadata, texts) => {
  msg.run(mid, sid, ts, ts, J({ role: "user", time: { created: ts }, agent: "zcode-agent", semantics, ...(metadata ? { metadata } : {}) }), ++seq);
  texts.forEach((t, i) => part.run(`${mid}_p${i}`, mid, sid, ts, ts, J({ type: "text", ...t, time: { start: ts, end: ts } }), ++seq));
};
const tool = (pid, mid, sid, name, call, ts) =>
  part.run(pid, mid, sid, ts, ts, J({ type: "tool", callID: call, tool: name, metadata: {}, state: { status: "completed", input: {}, time: { start: ts, end: ts } } }), ++seq);
const asst = (mid, sid, ts) => msg.run(mid, sid, ts, ts, J({ role: "assistant", time: { created: ts }, modelId: "claude-haiku-5-5", providerId: "byok-anthropic" }), ++seq);

user("msg_mx6421mu", A, T(0, 1), prompt, null, [{ text: "Create notes.txt containing hi, then read it back to me." }]);
user("msg_mx6421mx", A, T(0, 2), reminder("environment"), { source: "environment", visibility: "model-only" }, [{ text: "<environment>…</environment>", synthetic: true }]);
user("msg_mx6421n0", A, T(0, 3), reminder("date"), { source: "date", visibility: "model-only" }, [{ text: "Today's date is 2026-12-02.", synthetic: true }]);
asst("msg_a1", A, T(0, 4));
tool("prt_t1", "msg_a1", A, "Write", "toolu_01A7", T(0, 5));
tool("prt_t2", "msg_a1", A, "Read", "toolu_01Q8", T(0, 6));
user("msg_mx6427ij", A, T(0, 30), prompt, null, [{ text: "Now append a second line saying bye, and show me the file." }]);
asst("msg_a2", A, T(0, 31));
tool("prt_t3", "msg_a2", A, "Bash", "toolu_01A2", T(0, 32));
user("msg_mx642bql", B, T(2), prompt, null, [{ text: "Use a subagent (your Task/agent tool) to find which file in this directory contains the word bye." }]);
asst("msg_b1", B, T(2, 1));
tool("prt_t4", "msg_b1", B, "Agent", "toolu_012y", T(2, 1));
user("msg_mx642ct2", C, T(2, 1), prompt, { inputPresentation: "coordinator_input" }, [{ text: "In the directory /work/notes, find which file contains the word \"bye\"." }]);
asst("msg_c1", C, T(2, 2));
tool("prt_t5", "msg_c1", C, "Bash", "toolu_0143", T(2, 2));

const mu = db.prepare(`insert into model_usage (id, logical_request_id, session_id, query_source, provider_id, model_id, agent, status, started_at,
  input_tokens, output_tokens, reasoning_tokens, cache_creation_input_tokens, cache_read_input_tokens, provider_total_tokens) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const usage = [ // [session, source, agent, ts, input (incl. cache), output, cacheWrite, cacheRead]
  [A, "main_turn", "zcode-agent", T(0, 4), 19819, 167, 19815, 0],
  [A, "main_turn", "zcode-agent", T(0, 5), 20030, 103, 213, 19815],
  [A, "main_turn", "zcode-agent", T(0, 6), 20145, 46, 115, 20028],
  [A, "main_turn", "zcode-agent", T(0, 31), 20212, 318, 65, 20143],
  [B, "main_turn", "zcode-agent", T(2, 1), 19904, 201, 19900, 0],
  [C, "subagent", "zcode-Explore", T(2, 1), 5055, 97, 5051, 0],
  [C, "subagent", "zcode-Explore", T(2, 2), 5172, 53, 119, 5051],
  [B, "main_turn", "zcode-agent", T(2, 3), 0, 0, 0, 0], // cancelled before any usage
];
usage.forEach(([sid, src, agent, ts, input, output, cw, cr], i) =>
  mu.run(`mu_${i}`, `req_${i}`, sid, src, "byok-anthropic", "claude-haiku-5-5", agent, "completed", ts, input, output, 0, cw, cr, input + output));
db.close();

// a second DB moved with $ZCODE_SESSION_DB_PATH (~/ is expanded like ZCode does)
const moved = makeDb(path.join(home, "zdata", "sessions.sqlite"));
moved.prepare("insert into session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
  .run("sess_moved", "proj_x", null, "m", "/work/other", "Other", "0.18.0", T(5), T(5));
moved.prepare(`insert into model_usage (id, logical_request_id, session_id, query_source, provider_id, model_id, status, started_at,
  input_tokens, output_tokens, cache_read_input_tokens) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run("mu_m", "req_m", "sess_moved", "main_turn", "zai", "glm-5.4", "completed", T(5), 1000, 50, 600);
moved.close();

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.ZCODE_SESSION_DB;
process.env.ZCODE_SESSION_DB_PATH = "~/zdata/sessions.sqlite";
const zcode = await import("../src/collectors/zcode.js");

test("zcode: per-request usage with cache split out, subagents under the root, typed prompts only", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await zcode.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 2);
  assert.equal(usage.length, 8);
  const first = usage.find((u) => u.ts === T(0, 4));
  assert.deepEqual([first.input, first.cacheRead, first.cacheWrite, first.output, first.model, first.cwd], [4, 0, 19815, 167, "claude-haiku-5-5", "/work/notes"]);
  const tot = (sid) => usage.filter((u) => u.session === sid).reduce((a, u) => a + u.input + u.cacheRead + u.cacheWrite + u.output, 0);
  assert.equal(tot(A), 19986 + 20133 + 20191 + 20530); // provider_total_tokens per request
  assert.equal(tot(B), 20105 + 5152 + 5225); // subagent C counts toward B
  assert.deepEqual(usage.filter((u) => u.session === "sess_moved").map((u) => [u.model, u.input, u.cacheRead, u.output, u.cwd]),
    [["glm-5.4", 400, 600, 50, "/work/other"]]);
  assert.deepEqual(prompts.map((p) => [p.session, p.text, p.ts]).sort(), [
    [A, "Create notes.txt containing hi, then read it back to me.", T(0, 1)],
    [A, "Now append a second line saying bye, and show me the file.", T(0, 30)],
    [B, "Use a subagent (your Task/agent tool) to find which file in this directory contains the word bye.", T(2)],
  ]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["Agent", "Bash", "Bash", "Read", "Write"]);
});
