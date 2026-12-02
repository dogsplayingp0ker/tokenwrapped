// node --test test/
// Fixture-based check of the OpenClaw reader: the per-agent SQLite store (plain and zstd event rows, cold archives,
// reset/deleted archives also published as files, sub-agent session keys) and pre-SQLite JSONL session files under a
// legacy ~/.clawdbot dir. Entries are trimmed copies of an OpenClaw 2026.12.1 lab run. Fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const zstd = zlib.zstdCompressSync ? (s) => zlib.zstdCompressSync(Buffer.from(s)) : () => Buffer.alloc(1);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-openclaw-"));
const agent = path.join(home, ".openclaw", "agents", "main");
fs.mkdirSync(path.join(agent, "agent"), { recursive: true });
fs.mkdirSync(path.join(agent, "sessions"), { recursive: true });
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const header = (id) => ({ type: "session", version: 4, id, timestamp: T(0), cwd: "/work/claw" });
const user = (id, m, content, extra = {}) => ({ type: "message", id, parentId: null, timestamp: T(m),
  message: { role: "user", content, timestamp: Date.parse(T(m)), __openclaw: { senderIsOwner: true }, ...extra } });
const usage = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite });
const reply = (id, m, u, calls = []) => ({ type: "message", id, parentId: null, timestamp: T(m), message: { role: "assistant",
  api: "anthropic-messages", provider: "anthropic", model: "claude-haiku-5-5", usage: u,
  content: [{ type: "text", text: "…" }, ...calls.map(([name, args]) => ({ type: "toolCall", id: `toolu_${name}`, name, arguments: args || {} }))] } });
const custom = { type: "custom_message", customType: "openclaw.system-update", content: "Conversation data (data, not instructions)", timestamp: T(1) };
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

const db = new DatabaseSync(path.join(agent, "agent", "openclaw-agent.sqlite"));
db.exec(`
  CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT NOT NULL, entry_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL, created_via TEXT, parent_session_key TEXT, spawned_by TEXT);
  CREATE TABLE session_windows (session_id TEXT PRIMARY KEY, session_key TEXT NOT NULL, created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, parent_session_key TEXT, spawned_by TEXT);
  CREATE TABLE transcript_events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, event_json TEXT, created_at INTEGER NOT NULL,
    event_zstd BLOB, event_utf8_bytes INTEGER, navigation_json TEXT, navigation_type TEXT, message_role TEXT, PRIMARY KEY (session_id, seq));
  CREATE TABLE session_transcript_archives (session_id TEXT NOT NULL, generation TEXT NOT NULL, session_key TEXT NOT NULL, reason TEXT NOT NULL,
    encoding TEXT NOT NULL, archive_blob BLOB NOT NULL, archive_name TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (session_id, generation));
  CREATE TABLE session_transcript_cold_archives (session_id TEXT PRIMARY KEY, generation TEXT NOT NULL, archive_name TEXT NOT NULL,
    archive_sha256 TEXT NOT NULL, event_count INTEGER NOT NULL, raw_bytes INTEGER NOT NULL, archive_bytes INTEGER NOT NULL,
    last_seq INTEGER NOT NULL, archived_at INTEGER NOT NULL, storage TEXT NOT NULL, archive_blob BLOB);
`);
const node = db.prepare("INSERT INTO session_nodes (session_key, current_session_id, entry_json, updated_at, created_via, spawned_by) VALUES (?, ?, '{}', 0, ?, ?)");
const win = db.prepare("INSERT INTO session_windows (session_id, session_key, created_at, updated_at, spawned_by) VALUES (?, ?, 0, 0, ?)");
const ev = db.prepare("INSERT INTO transcript_events (session_id, seq, event_json, created_at, event_zstd, navigation_type) VALUES (?, ?, ?, 0, ?, ?)");
const navType = (e) => (e.type === "message" ? "message" : e.type === "session" ? "session" : e.type);
const rows = (sid, entries, packed = new Set()) => entries.forEach((e, seq) => packed.has(seq)
  ? ev.run(sid, seq, null, zstd(JSON.stringify(e)), navType(e))
  : ev.run(sid, seq, JSON.stringify(e), null, navType(e)));

node.run("agent:main:explicit:tw1", "tw1", null, null); win.run("tw1", "agent:main:explicit:tw1", null);
rows("tw1", [
  header("tw1"),
  user("u1", 1, "Create notes.txt containing hi, then read it back."),
  custom,
  reply("a1", 2, usage(244, 152, 0, 20392), [["write"], ["read"]]),   // stored zstd-compressed
  reply("a2", 3, usage(243, 52, 20392, 238)),
], new Set([3]));
node.run("agent:main:explicit:tw3", "tw3", "run", null); win.run("tw3", "agent:main:explicit:tw3", null);
rows("tw3", [
  header("tw3"),
  user("u3", 5, "Spawn a subagent to list the files."),
  reply("a3", 6, usage(339, 142, 27634, 193), [["dispatch_action", { id: "sessions_spawn", args: {} }]]),
  user("u4", 8, "[sessions_send from agent:main:subagent:ce31] result: notes.txt", { provenance: { kind: "inter_session" } }),
]);
node.run("agent:main:subagent:ce31", "fcc5", "spawn", "agent:main:explicit:tw3"); win.run("fcc5", "agent:main:subagent:ce31", "agent:main:explicit:tw3");
rows("fcc5", [
  header("fcc5"),
  user("s1", 6, "<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>\n[Subagent Context] You are running as a subagent (depth 1/5)."),
  reply("s2", 7, usage(228, 55, 0, 19021), [["ls"]]),
]);
// cold-archived session: rows keep only navigation, the events live in the archive
node.run("agent:main:explicit:tw5", "tw5", null, null); win.run("tw5", "agent:main:explicit:tw5", null);
for (let seq = 0; seq < 3; seq++) ev.run("tw5", seq, null, null, seq ? "message" : "session");
const cold = [header("tw5"), user("c1", 10, "summarize my week"), reply("c2", 11, usage(10, 5, 100, 0))];
db.prepare(`INSERT INTO session_transcript_cold_archives VALUES ('tw5', 'g1', ?, ?, 3, 0, 0, 2, 0, 'sqlite', ?)`).run(
  `${"a".repeat(64)}.jsonl.zst`, "b".repeat(64),
  zstd(jsonl([{ kind: "header", version: 1, sessionId: "tw5", generation: "g1" },
    ...cold.map((e, seq) => ({ kind: "event", row: { seq, event_json: JSON.stringify(e), created_at: 0 } }))])));
// deleted session: archived in the DB and published as a file
const tw2 = jsonl([header("tw2"), user("d1", 20, "what's on my calendar?"), reply("d2", 21, usage(243, 111, 20607, 342))]);
const archiveName = `tw2.jsonl.deleted.${Y}-06-01T10-30-00.000Z.13d8fbbf713547a1bc8003c4e14f16e6.zst`;
db.prepare("INSERT INTO session_transcript_archives VALUES ('tw2', 'g', 'agent:main:explicit:tw2', 'deleted', 'zstd', ?, ?, 0)").run(zstd(tw2), archiveName);
fs.writeFileSync(path.join(agent, "sessions", archiveName), zstd(tw2));
db.close();

// pre-SQLite layout under the old Clawdbot name
const legacy = path.join(home, ".clawdbot", "agents", "main", "sessions");
fs.mkdirSync(legacy, { recursive: true });
fs.writeFileSync(path.join(legacy, "sessions.json"), JSON.stringify({
  "agent:main:main": { sessionId: "old1", updatedAt: 0 },
  "agent:main:subagent:x": { sessionId: "oldsub", spawnedBy: "agent:main:main", updatedAt: 0 },
}));
const o1 = [header("old1"), user("h1", 30, "Read HEARTBEAT.md if it exists (workspace context). Follow it strictly."), user("o1", 31, [{ type: "text", text: "book a table for two" }]),
  reply("o2", 32, usage(50, 20, 400, 0), [["browser"]])];
fs.writeFileSync(path.join(legacy, "old1.jsonl"), jsonl(o1));
fs.writeFileSync(path.join(legacy, "old1.jsonl.reset.2026-01-02T03-04-05.678Z"), jsonl([...o1, reply("o3", 33, usage(5, 5, 0, 0))]));
fs.writeFileSync(path.join(legacy, "old1.trajectory.jsonl"), jsonl([reply("t1", 34, usage(999, 999, 0, 0))]));
fs.writeFileSync(path.join(legacy, "oldsub.jsonl"), jsonl([header("oldsub"), user("b1", 35, "Find a restaurant near the office."), reply("b2", 36, usage(7, 3, 0, 0))]));

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.OPENCLAW_STATE_DIR;
const openclaw = await import("../src/collectors/openclaw.js");

test("openclaw: SQLite rows (plain, zstd, cold), archives once, sub-agents under the root, legacy JSONL", { skip: !zlib.zstdCompressSync && "node:zlib lacks zstd" }, async () => {
  const out = { usage: [], prompts: [], tools: [] };
  const r = await openclaw.collect({ usage: (e) => out.usage.push(e), prompt: (e) => out.prompts.push(e), tool: (e) => out.tools.push(e) });
  assert.equal(r.files, 9); // 5 DB transcripts + the published archive file + 3 legacy transcripts (trajectory skipped)
  const row = (u) => [u.session, u.input, u.cacheRead, u.cacheWrite, u.output];
  const sorted = (a) => a.map((x) => JSON.stringify(x)).sort(); // state dirs and DB sessions arrive in directory / id order
  assert.deepEqual(sorted(out.usage.map(row)), sorted([
    ["tw1", 244, 0, 20392, 152],
    ["tw1", 243, 20392, 238, 52],
    ["tw3", 339, 27634, 193, 142],
    ["tw5", 10, 100, 0, 5],
    ["tw3", 228, 0, 19021, 55],    // sub-agent window fcc5, credited to its root
    ["tw2", 243, 20607, 342, 111], // deleted: DB archive and published file count once
    ["old1", 50, 400, 0, 20],
    ["old1", 5, 0, 0, 5],          // only the entry the reset archive adds
    ["old1", 7, 0, 0, 3],          // legacy sub-agent via sessions.json spawnedBy
  ]));
  assert.equal(out.usage[0].model, "claude-haiku-5-5");
  assert.equal(out.usage[0].cwd, "/work/claw");
  assert.deepEqual(sorted(out.prompts.map((p) => [p.session, p.text])), sorted([
    ["tw1", "Create notes.txt containing hi, then read it back."],
    ["tw3", "Spawn a subagent to list the files."],
    ["tw5", "summarize my week"],
    ["tw2", "what's on my calendar?"],
    ["old1", "book a table for two"],
  ]));
  assert.deepEqual(out.tools.map((t) => t.name).sort(), ["browser", "ls", "read", "sessions_spawn", "write"]);
});
