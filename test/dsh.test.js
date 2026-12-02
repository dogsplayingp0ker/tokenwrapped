// node --test test/
// DeepSeek Harness reader against trimmed copies of real dsh 0.2.2-rc.5 / 0.2.3-alpha.3 logs (claude-haiku-5-5 over
// the anthropic route): subagents, a fork that copies its parent's prefix, stale format generations, zstd logs and
// the SQLite store taking over an imported JSONL session. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-dsh-"));
const sessions = path.join(home, ".dsh", "sessions");
const proj = path.join(sessions, "--work-app--");
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const zstd = typeof zlib.zstdCompressSync === "function";
function writeLog(sid, name, rows, compress = false) {
  const dir = path.join(proj, sid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "session.lock"), "");
  // real files are one frame for the header, then one per append batch
  if (compress) fs.writeFileSync(path.join(dir, name + ".zstd"), Buffer.concat(rows.map((r) => zlib.zstdCompressSync(jl([r])))));
  else fs.writeFileSync(path.join(dir, name), jl(rows));
}

const header = (id, t, extra = {}) => ({ type: "session", version: 4, id, createdAt: t, cwd: "/work/app", isSeeded: false, delegationDepth: 0, ...extra });
const user = (seq, time, text, kind = "user") => ({ type: "user/message", seq, time, data: { content: [{ type: "text", text }], source: { kind }, role: "user", id: `u-${seq}` }, surfaceOp: "append" });
const usage = (i, o, cr, cw) => ({ inputTokens: i, outputTokens: o, totalTokens: i + o + cr + cw, cacheReadTokens: cr, cacheWriteTokens: cw });
const reply = (seq, time, u, tools = []) => ({ type: "assistant/message", seq, time, data: { turn: 1, step: 1,
  message: { role: "assistant", content: [{ type: "text", text: "…" }, ...tools.map((name) => ({ type: "tool-call", id: `toolu_${seq}${name}`, name, arguments: "{}" }))],
    source: { kind: "model", provider: "anthropic", model: "claude-haiku-5-5" }, id: `a-${seq}` },
  usage: u, stream: [{ type: "chunk", time, chunk: { type: "usage", usage: u } }] } });
const call = (seq, time, name) => ({ type: "tool/call", seq, time, data: { turn: 1, step: 1, callId: `toolu_${seq}`, name, arguments: "{}" } });

const P = "session-06005f83-90ee-4c9b-b481-a21d8613f510", S = "e9567eee-8dc5-47cd-bf55-cbf193f75f3e";
const F = "session-1c0ffee0-0000-4000-8000-000000000001", I = "session-7fabfd1f-01bb-4b66-b6bf-d25b43cab3d7";
const parent = [
  header(P, 1796215005688),
  { type: "request/context", seq: 8, time: 1796215005725, data: { provider: "anthropic", model: "claude-haiku-5-5", contextWindow: 200000 } },
  user(9, 1796215005726, "Use the subagent tool to spawn one subagent that runs `ls` in this directory"),
  user(10, 1796215005727, "<system-reminder>\nCurrent working directory: \"/work/app\".", "runtime-context"),
  reply(16, 1796215007202, usage(4, 281, 8082, 386), ["subagent", "subagent_fork"]),
  call(17, 1796215007203, "subagent"), call(18, 1796215007204, "subagent_fork"),
  reply(25, 1796215007955, usage(2, 73, 8468, 357), ["wait_agent"]), call(26, 1796215007956, "wait_agent"),
  user(32, 1796215008635, "Background subagent banana-fork finished and will do no further work unless you send it more.", "subagent-settled"),
  reply(41, 1796215010118, usage(4, 69, 8947, 178)),
];
writeLog(P, "session.v4.jsonl", parent);
writeLog(P, "session.v3.jsonl", [header(P, 1796215005688, { version: 3 }), reply(16, 1796215007202, usage(999, 999, 0, 0))]); // stale generation
writeLog(S, "session.v4.jsonl", [
  header(S, 1796215007210, { parentSession: P, origin: "subagent", delegationDepth: 1 }),
  user(8, 1796215007299, "Run `ls` in the directory /work/app and report back the file names you see."),
  reply(13, 1796215008286, usage(4, 119, 8082, 680), ["bash"]), call(14, 1796215008286, "bash"),
  reply(20, 1796215008921, usage(2, 41, 8762, 132)),
], zstd);
// fork after seq 18: the copied prefix ends in an inherited end-seed marker, then synthetic closers and live events
writeLog(F, "session.v4.jsonl", [
  header(F, 1796215100000, { isSeeded: true }),
  ...parent.slice(1, 7),
  { type: "session/end-seed", seq: 19, time: 1796215007204, data: { inherited: true } },
  { type: "turn/end", seq: 20, time: 1796215100001, data: { turn: 1, reason: { kind: "forked" } } },
  user(21, 1796215100002, "now try it with a different directory"),
  { type: "assistant/attempt", seq: 22, time: 1796215100500, data: { turn: 2, step: 1, stream: [
    { type: "chunk", time: 1796215100499, chunk: { type: "usage", usage: usage(5, 7, 0, 0) } }, { type: "error", time: 1796215100500 }] } },
  reply(23, 1796215101000, usage(3, 50, 9000, 40), ["read"]), call(24, 1796215101001, "read"),
  { type: "session/end-seed", seq: 25, time: 1796215101002, data: {} }, // plain resume marker
  user(26, 1796215102000, "thanks"),
  reply(27, 1796215102500, usage(1, 9, 9100, 20)),
]);
// I: imported into SQLite on resume; its JSONL copy stays behind and must not be counted again
writeLog(I, "session.v4.jsonl", [
  header(I, 1796214947418),
  user(8, 1796214947487, "Read notes.txt with a tool and tell me its first word."),
  reply(15, 1796214948218, usage(4, 77, 8082, 322), ["read"]), call(16, 1796214948219, "read"),
]);

let sqlite = false;
try {
  const { DatabaseSync } = await import("node:sqlite");
  fs.mkdirSync(path.join(sessions, ".segments"), { recursive: true });
  const db = new DatabaseSync(path.join(sessions, ".segments", "sessions.sqlite"));
  db.exec(`create table sessions (session_key integer primary key, session_id text, header text, head_segment_id integer, inherited_count integer);
    create table llm_calls (segment_id integer, seq integer, time integer, provider text, model text, turn integer, step integer,
      input_tokens integer, output_tokens integer, cache_read_tokens integer, cache_write_tokens integer, reasoning_tokens integer);
    create table tool_calls (segment_id integer, seq integer, time integer, tool text, turn integer, step integer);
    create table events (event_no integer primary key, segment_id integer, seq integer, type text, time integer, codec integer, data any);
    create table cold_segments (segment_id integer primary key, archive text, sha256 text, bytes integer);`);
  const N = "session-66c2771f-9a10-4251-8bfc-5b1a5f99c1f7";
  const ins = db.prepare("insert into sessions (session_id, header, head_segment_id, inherited_count) values (?, ?, ?, 0)");
  ins.run(N, JSON.stringify(header(N, 1796215300000)), 1);
  ins.run(I, JSON.stringify(header(I, 1796214947418)), 2);
  const llm = db.prepare("insert into llm_calls values (?, ?, ?, 'anthropic', 'claude-haiku-5-5', 1, 1, ?, ?, ?, ?, null)");
  llm.run(1, 15, 1796215301000, 4, 83, null, 8750);
  llm.run(1, 22, 1796215302000, 2, 14, 8750, 97);
  for (const [seq, t, o, cr, cw] of [[15, 1796214948218, 77, 8082, 322], [20, 1796214948736, 19, 8404, 140], [30, 1796214950265, 14, 8544, 31], [42, 1796215400000, 22, 8423, 521]]) {
    llm.run(2, seq, t, 4, o, cr, cw);
  }
  db.prepare("insert into tool_calls values (?, ?, ?, ?, 1, 1)").run(1, 16, 1796215301001, "bash");
  db.prepare("insert into tool_calls values (?, ?, ?, ?, 1, 1)").run(2, 16, 1796214948219, "read");
  const ev = db.prepare("insert into events (segment_id, seq, type, time, codec, data) values (?, ?, 'user/message', ?, ?, ?)");
  ev.run(1, 8, 1796215300100, 0, JSON.stringify(user(8, 0, "Use bash to run: echo sqlite-test. Then tell me the output.").data));
  ev.run(1, 9, 1796215300101, 0, JSON.stringify(user(9, 0, "<system-reminder>cwd</system-reminder>", "runtime-context").data));
  ev.run(2, 8, 1796214947487, 0, JSON.stringify(user(8, 0, "Read notes.txt with a tool and tell me its first word.").data));
  ev.run(2, 39, 1796215399000, 254, new Uint8Array(0)); // payload moved to a cold archive
  if (zstd) {
    const cold = path.join(sessions, ".segments", "sessions.sqlite.cold");
    fs.mkdirSync(cold);
    db.prepare("insert into cold_segments values (2, 'a1b2c3d4-0000-4000-8000-000000000000', '', 1)").run();
    fs.writeFileSync(path.join(cold, "a1b2c3d4-0000-4000-8000-000000000000.jsonl.zst"),
      zlib.zstdCompressSync(jl([header(I, 1796214947418), user(39, 1796215399000, "How many vowels does that word have?")])));
  }
  db.close();
  sqlite = true;
} catch {}

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.DSH_HOME;
const dsh = await import("../src/collectors/dsh.js");

async function run() {
  const usage = [], prompts = [], tools = [];
  const r = await dsh.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  return { r, usage, prompts, tools };
}

test("dsh: subagents roll up to the root, forks skip the copied prefix, only the newest generation counts", async () => {
  const { usage, prompts, tools } = await run();
  const of = (s) => usage.filter((u) => u.session === s);
  const sum = (rows, k) => rows.reduce((a, u) => a + u[k], 0);
  // parent's 3 replies + the subagent's 2, all on the parent session and cwd
  assert.equal(of(P).length, 5);
  assert.deepEqual([sum(of(P), "input"), sum(of(P), "cacheRead"), sum(of(P), "cacheWrite"), sum(of(P), "output")], [16, 42341, 1733, 583]);
  assert.ok(of(P).every((u) => u.cwd === "/work/app" && u.model === "claude-haiku-5-5"));
  // fork: failed attempt (model from the request context) + 2 new replies; the copied reply at seq 16 is not recounted
  assert.deepEqual(of(F).map((u) => [u.input, u.output]), [[5, 7], [3, 50], [1, 9]]);
  assert.equal(of(F)[0].model, "claude-haiku-5-5");
  assert.ok(!usage.some((u) => u.input === 999));
  assert.deepEqual(prompts.filter((p) => p.session !== I && !p.text.includes("sqlite")).map((p) => [p.session, p.text]), [
    [P, "Use the subagent tool to spawn one subagent that runs `ls` in this directory"],
    [F, "now try it with a different directory"], [F, "thanks"],
  ]);
  assert.deepEqual(tools.filter((t) => t.ts < 1796215200000 && t.ts > 1796215000000).map((t) => t.name).sort(),
    ["bash", "read", "subagent", "subagent_fork", "wait_agent"]);
});

test("dsh: SQLite store wins over the JSONL copy of an imported session", { skip: !sqlite && "node:sqlite unavailable" }, async () => {
  const { r, usage, prompts, tools } = await run();
  const imported = usage.filter((u) => u.session === I);
  assert.equal(imported.length, 4); // the SQLite history, not the 1-call JSONL copy
  assert.deepEqual([imported.reduce((a, u) => a + u.output, 0), imported.reduce((a, u) => a + u.cacheWrite, 0)], [132, 1014]);
  const native = usage.filter((u) => u.session === "session-66c2771f-9a10-4251-8bfc-5b1a5f99c1f7");
  assert.deepEqual(native.map((u) => [u.input, u.cacheRead, u.cacheWrite, u.output]), [[4, 0, 8750, 83], [2, 8750, 97, 14]]);
  assert.equal(tools.filter((t) => t.name === "read" && t.ts === 1796214948219).length, 1);
  const own = prompts.filter((p) => p.session === I || p.text.includes("sqlite")).map((p) => p.text);
  assert.deepEqual(own.sort(), [
    "Read notes.txt with a tool and tell me its first word.", "Use bash to run: echo sqlite-test. Then tell me the output.",
    ...(zstd ? ["How many vowels does that word have?"] : []),
  ].sort());
  assert.equal(r.files, 4 + 2);
});
