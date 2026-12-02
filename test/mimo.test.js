// node --test test/
// MiMo Code reader against rows taken from a real @mimo-ai/cli 0.1.18 lab DB (two `mimo run` chats with claude-haiku-5-5:
// a read tool call, and a task-tool subagent that runs inside the parent session), plus a Claude Code import record.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/mimo.json", import.meta.url), "utf8"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-mimo-"));
const base = path.join(home, ".local", "share", "mimocode");
fs.mkdirSync(base, { recursive: true });
const db = new DatabaseSync(path.join(base, "mimocode.db"));
db.exec(`create table session (id text primary key, parent_id text, directory text, version text);
  create table message (id text primary key, session_id text, time_created integer, data text);
  create table part (id text primary key, message_id text, session_id text, time_created integer, data text);
  create table claude_import (source_uuid text primary key, session_id text, source_path text, source_mtime integer,
    time_imported integer, message_ids text);`);
for (const s of fx.session) db.prepare("insert into session values (?, ?, ?, ?)").run(s.id, s.parent_id, s.directory, s.version);
const msg = db.prepare("insert into message values (?, ?, ?, ?)"), prt = db.prepare("insert into part values (?, ?, ?, ?, ?)");
for (const m of fx.message) msg.run(m.id, m.session_id, m.time_created, JSON.stringify(m.data));
for (const p of fx.part) prt.run(p.id, p.message_id, p.session_id, p.time_created, JSON.stringify(p.data));
// An imported Claude Code turn: counted by the Claude collector, so MiMo must skip it.
const t0 = fx.message[0].time_created;
msg.run("msg_imp", fx.session[0].id, t0, JSON.stringify({ role: "assistant", time: { created: t0 }, modelID: "claude-opus-4-5",
  tokens: { input: 999, output: 999, reasoning: 0, cache: { read: 0, write: 0 } } }));
db.prepare("insert into claude_import values ('u1', ?, '/x.jsonl', 0, 0, ?)").run(fx.session[0].id, JSON.stringify(["msg_imp"]));
db.close();

delete process.env.XDG_DATA_HOME;
delete process.env.MIMOCODE_DB;
process.env.HOME = home; // util.js reads HOME at import time
const { collect, id } = await import("../src/collectors/mimo.js");

test("MiMo Code: usage matches the DB's own token records, subagent briefs and imports excluded", async () => {
  const usage = [], prompts = [], tools = [];
  const res = await collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e), session: () => {} });
  assert.equal(id, "mimo-code");
  assert.equal(res.sessions, 2);
  assert.equal(usage.length, 10);
  const sum = (k) => usage.reduce((a, u) => a + u[k], 0);
  assert.deepEqual([sum("input"), sum("output"), sum("cacheRead"), sum("cacheWrite")], [28, 1810, 269424, 75259]);
  assert.ok(usage.every((u) => u.source === "mimo-code" && u.model === "claude-haiku-5-5" && u.cwd === "/lab/scratch/mimo"));
  assert.deepEqual(prompts.map((p) => p.text.slice(0, 12)), ['"Read a.txt ', '"Use the tas']);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["actor", "bash", "read", "task", "task", "task", "write"]);
  fs.rmSync(home, { recursive: true, force: true });
});
