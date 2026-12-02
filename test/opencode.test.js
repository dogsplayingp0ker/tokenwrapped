// node --test test/
// Fixture-based check of the OpenCode reader: storage/ JSON, v1 DB tables (message/part) and v2 DB tables
// (session_message/session_part), with DB-over-storage dedupe, fork copies, subagent sessions and synthetic text.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-opencode-"));
const base = path.join(home, ".local", "share", "opencode");
const st = path.join(base, "storage");
const Y = new Date().getFullYear();
const T = (m) => Date.parse(`${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`);
const put = (rel, obj) => {
  const f = path.join(st, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj));
};
const tok = (input, output, reasoning, read, write) => ({ input, output, reasoning, cache: { read, write } });

// storage/: root session A, subagent session C (child of A)
put("session/global/ses_A.json", { id: "ses_A", directory: "/work/alpha", time: { created: T(0) } });
put("session/global/ses_C.json", { id: "ses_C", parentID: "ses_A", directory: "/work/alpha", time: { created: T(5) } });
put("message/ses_A/msg_u1.json", { id: "msg_u1", sessionID: "ses_A", role: "user", time: { created: T(1) } });
put("part/msg_u1/prt_1.json", { type: "text", text: "fix the login bug" });
put("part/msg_u1/prt_2.json", { type: "text", synthetic: true, text: "Called the Read tool with the following input" });
put("message/ses_A/msg_a1.json", { id: "msg_a1", sessionID: "ses_A", role: "assistant", time: { created: T(2) },
  modelID: "claude-sonnet-4-5", path: { cwd: "/work/alpha" }, tokens: tok(1, 1, 1, 1, 1) }); // DB copy wins
put("message/ses_A/msg_a0.json", { id: "msg_a0", sessionID: "ses_A", role: "assistant", time: { created: T(2) },
  modelID: "gemini-3-flash", tokens: tok(50, 10, 5, 0, 0) }); // last-step tokens only; the step-finish parts sum to more
put("part/msg_a0/prt_1.json", { type: "step-finish", tokens: tok(40, 4, 1, 100, 0) });
put("part/msg_a0/prt_2.json", { type: "tool", tool: "bash", callID: "call_1", state: { time: { start: T(2) } } });
put("part/msg_a0/prt_3.json", { type: "step-finish", tokens: tok(50, 10, 5, 0, 0) });
put("message/ses_A/msg_u2.json", { id: "msg_u2", sessionID: "ses_A", role: "user", time: { created: T(3) } });
put("part/msg_u2/prt_1.json", { type: "text", text: "<system-reminder>injected</system-reminder>" });
put("message/ses_C/msg_cu.json", { id: "msg_cu", sessionID: "ses_C", role: "user", time: { created: T(6) } });
put("part/msg_cu/prt_1.json", { type: "text", text: "Search the repo for X (task brief)" });
put("message/ses_C/msg_ca.json", { id: "msg_ca", sessionID: "ses_C", role: "assistant", time: { created: T(7) },
  modelID: "gemini-3-flash", tokens: tok(300, 30, 0, 0, 0) });
put("part/msg_ca/prt_1.json", { type: "tool", tool: "grep", callID: "call_2" });

// opencode.db with v1 and v2 tables
const db = new DatabaseSync(path.join(base, "opencode.db"));
db.exec(`
  create table session (id text primary key, parent_id text, directory text not null);
  create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
  create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
  create table session_v2 (id text primary key, parent_id text, fork_session_id text, directory text not null);
  create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);
  create table session_part (message_id text, session_id text, ordinal integer, type text, call_id text, time_created integer, time_updated integer, data text);
`);
const ins = (sql, ...rows) => { const s = db.prepare(sql); for (const r of rows) s.run(...r); };
const J = JSON.stringify;
ins("insert into session values (?, ?, ?)", ["ses_A", null, "/work/alpha"], ["ses_F", null, "/work/alpha"]);
ins("insert into message values (?, ?, ?, ?, ?)",
  ["msg_a1", "ses_A", T(2), T(2), J({ role: "assistant", time: { created: T(2) }, modelID: "claude-sonnet-4-5", path: { cwd: "/work/alpha" }, tokens: tok(1000, 200, 50, 600, 40) })],
  // fork of ses_A: same message copied under a new id, same timestamp and tokens
  ["msg_a1_fork", "ses_F", T(2), T(2), J({ role: "assistant", time: { created: T(2) }, modelID: "claude-sonnet-4-5", tokens: tok(1000, 200, 50, 600, 40) })],
  ["msg_u1_fork", "ses_F", T(1), T(1), J({ role: "user", time: { created: T(1) } })]);
ins("insert into part values (?, ?, ?, ?, ?, ?)",
  ["prt_t1", "msg_a1", "ses_A", T(2), T(2), J({ type: "tool", tool: "edit", callID: "call_3", state: { time: { start: T(2) } } })],
  ["prt_t1f", "msg_a1_fork", "ses_F", T(2), T(2), J({ type: "tool", tool: "edit", callID: "call_3" })],
  ["prt_x", "msg_a1", "ses_A", T(2), T(2), J({ type: "text", text: "assistant reply text" })],
  ["prt_uf", "msg_u1_fork", "ses_F", T(1), T(1), J({ type: "text", text: "fix the login bug" })]);
ins("insert into session_v2 values (?, ?, ?, ?)", ["ses_V", null, null, "/work/beta"], ["ses_VC", "ses_V", null, "/work/beta"]);
ins("insert into session_message values (?, ?, ?, ?, ?, ?, ?)",
  ["m_vu", "ses_V", "user", 0, T(10), T(10), J({ text: "add dark mode", time: { created: T(10) } })],
  ["m_vs", "ses_V", "synthetic", 1, T(10), T(10), J({ text: "synthetic context", time: { created: T(10) } })],
  ["m_va", "ses_V", "assistant", 2, T(11), T(11), J({ model: { id: "gpt-5.1-codex", providerID: "openai" }, content: [{ type: "tool", id: "call_4", name: "read" }],
    tokens: tok(500, 70, 30, 2000, 0), time: { created: T(11), completed: T(12) } })],
  ["m_vcu", "ses_VC", "user", 0, T(13), T(13), J({ text: "subagent brief", time: { created: T(13) } })],
  ["m_vca", "ses_VC", "assistant", 1, T(14), T(14), J({ model: { id: "gpt-5.1-codex-mini", providerID: "openai" }, content: [], tokens: tok(10, 5, 0, 0, 0), time: { created: T(14) } })]);
ins("insert into session_part values (?, ?, ?, ?, ?, ?, ?, ?)",
  ["m_va", "ses_V", 0, "tool", "call_5", T(11), T(11), J({ type: "tool", id: "call_5", name: "write" })]);
db.close();

delete process.env.XDG_DATA_HOME;
process.env.HOME = home; // util.js reads HOME at import time
const { collect } = await import("../src/collectors/opencode.js");

test("collect merges storage and both DB layouts without double counting", async () => {
  const usage = [], prompts = [], tools = [];
  const res = await collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e), session: () => {} });
  assert.ok(res.files > 0);
  const byModel = Object.fromEntries(usage.map((u) => [u.model, u]));
  assert.equal(usage.length, 5);
  const split = (u) => [u.input, u.cacheRead, u.cacheWrite, u.output];
  // DB copy of msg_a1 wins over storage; its fork copy is dropped; reasoning folds into output
  assert.deepEqual(split(byModel["claude-sonnet-4-5"]), [1000, 600, 40, 250]);
  // step-finish parts are summed instead of trusting the message's last-step tokens
  assert.deepEqual(split(usage.find((u) => u.ts === T(2) && u.model === "gemini-3-flash")), [90, 100, 0, 20]);
  // subagent usage lands on the root session
  assert.equal(usage.find((u) => u.ts === T(7)).session, "ses_A");
  assert.equal(byModel["gpt-5.1-codex-mini"].session, "ses_V");
  assert.deepEqual(split(byModel["gpt-5.1-codex"]), [500, 2000, 0, 100]);
  assert.equal(byModel["gpt-5.1-codex"].cwd, "/work/beta");
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["add dark mode", "fix the login bug"]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["bash", "edit", "grep", "read", "write"]);
});
