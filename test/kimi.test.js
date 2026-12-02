// node --test test/
// Fixture-based check of the Kimi reader: Kimi Code CLI wire logs (alias -> model, subagents, forks, sessions
// imported from Kimi CLI) and legacy Kimi CLI wire logs (nested subagent events, mirrored subagent files).
// Records are trimmed copies of Kimi Code CLI 2.8.1 and Kimi CLI 1.51.0 output. Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-kimi-"));
const Y = new Date().getFullYear();
const ms = (m) => Date.UTC(Y, 5, 1, 10, m);
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// ---- Kimi Code CLI
const kc = path.join(home, ".kimi-code", "sessions", "wd_site_1087c4933872");
const S = "session_8440a379-1314-4620-87c4-8f0356cb94bc", FK = "session_5109d047-aeaf-445e-8a88-23cf36c3495e", IM = "ses_6c152296-1b68-4bd9-80ef-3a3e1aa5d408";
const usageRec = (agentId, m, inputOther, cacheRead, cacheWrite, output, usageScope = "turn") =>
  ({ type: "usage.record", agentId, model: "k3", usage: { inputOther, output, inputCacheRead: cacheRead, inputCacheCreation: cacheWrite }, usageScope, time: ms(m) });
const toolCall = (agentId, m, uuid, name) => ({ type: "context.append_loop_event", agentId, event: { type: "tool.call", uuid, toolCallId: `toolu_${uuid}`, name, args: {} }, time: ms(m) });
const ended = (agentId, m, n) => ({ type: "turn.ended", agentId, reason: "completed",
  modelSteps: [...Array(n)].map((_, i) => ({ model: "kimi-k3-0601", provider: "kimi", step: i + 1, role: "step" })), time: ms(m) });
const mainWire = [
  { type: "metadata", protocol_version: "1.5", created_at: ms(0) },
  { type: "turn.prompt", agentId: "main", input: [{ type: "text", text: "create notes.txt containing hi, then read it back" }], origin: { kind: "user" }, promptId: "msg_1", turnId: 0, time: ms(1) },
  { type: "context.append_message", time: ms(1), message: { role: "user", content: [{ type: "text", text: "<system-reminder>date</system-reminder>" }], origin: { kind: "injection" } } },
  usageRec("main", 2, 4, 0, 19800, 72),
  toolCall("main", 2, "t1", "Write"),
  usageRec("main", 3, 2, 19800, 121, 140),
  { type: "context.append_loop_event", agentId: "main", event: { type: "subagent", name: "Agent" }, time: ms(3) },
  ended("main", 3, 2),
];
write(path.join(kc, S, "state.json"), JSON.stringify({ id: S, cwd: "/work/site", createdAt: ms(0), custom: {} }));
write(path.join(kc, S, "agents", "main", "wire.jsonl"), jl([
  ...mainWire,
  usageRec("main", 4, 5, 0, 300, 50, "session"),       // compaction call between turns: model from the alias seen above
]));
write(path.join(kc, S, "agents", "agent-0", "wire.jsonl"), jl([
  { type: "turn.prompt", agentId: "agent-0", input: [{ type: "text", text: "Run ls and count files" }], origin: { kind: "system_trigger", name: "subagent" }, promptId: "msg_2", time: ms(2) },
  usageRec("agent-0", 2, 4, 0, 7654, 184),
  toolCall("agent-0", 2, "t2", "Bash"),
  ended("agent-0", 2, 1),
]));
// fork: whole copy of the source wire, a marker, then a new turn
write(path.join(kc, FK, "state.json"), JSON.stringify({ id: FK, cwd: "/work/site", createdAt: ms(5), custom: {} }));
write(path.join(kc, FK, "agents", "main", "wire.jsonl"), jl([
  ...mainWire, { type: "forked", agentId: "main", time: ms(5) },
  { type: "turn.prompt", agentId: "main", input: [{ type: "text", text: "now make it blue" }], origin: { kind: "user" }, promptId: "msg_3", time: ms(6) },
  usageRec("main", 7, 3, 19921, 149, 48), ended("main", 7, 1),
]));
// a Kimi CLI session migrated into Kimi Code: replayed history is skipped, the turn after the import counts
write(path.join(kc, IM, "state.json"), JSON.stringify({ id: IM, cwd: "/work/cli", createdAt: ms(20),
  custom: { imported_from_kimi_cli: true, kimi_cli_session_id: "6c152296-1b68-4bd9-80ef-3a3e1aa5d408", imported_at: new Date(ms(40)).toISOString() } }));
write(path.join(kc, IM, "agents", "main", "wire.jsonl"), jl([
  { type: "turn.prompt", agentId: "main", input: [{ type: "text", text: "where is the keychain?" }], origin: { kind: "user" }, time: ms(20) },
  { type: "turn.prompt", agentId: "main", input: [{ type: "text", text: "and the config?" }], origin: { kind: "user" }, promptId: "msg_9", time: ms(41) },
  usageRec("main", 41, 10, 0, 0, 5), ended("main", 41, 1),
]));

// ---- Kimi CLI (legacy)
const kimi = path.join(home, ".kimi");
const wd = createHash("md5").update("/work/cli").digest("hex");
write(path.join(kimi, "kimi.json"), JSON.stringify({ work_dirs: [{ path: "/work/cli", kaos: "local", last_session_id: null }] }));
write(path.join(kimi, "config.toml"), 'default_model = "haiku"\n\n[providers.anthropic]\ntype = "anthropic"\n\n[models.haiku]\nprovider = "anthropic"\nmodel = "claude-haiku-5-5"\nmax_context_size = 200000\n');
const L = "6c152296-1b68-4bd9-80ef-3a3e1aa5d408";
const env = (m, type, payload) => ({ timestamp: ms(m) / 1000, message: { type, payload } });
const status = (inp, out, id) => ({ context_tokens: inp, token_usage: { input_other: inp, output: out, input_cache_read: 0, input_cache_creation: 0 }, message_id: id });
const sub = (event) => ({ parent_tool_call_id: "toolu_a", agent_id: "a817bcac3", subagent_type: "coder", event });
write(path.join(kimi, "sessions", wd, L, "wire.jsonl"), jl([
  { type: "metadata", protocol_version: "1.10" },
  env(20, "TurnBegin", { user_input: "where is the keychain?" }),
  env(21, "ToolCall", { type: "function", id: "toolu_a", function: { name: "Agent", arguments: "{}" } }),
  env(21, "StatusUpdate", status(16930, 166, "msg_a")),
  env(22, "SubagentEvent", sub({ type: "TurnBegin", payload: { user_input: "Run ls in /work/cli" } })),
  env(22, "SubagentEvent", sub({ type: "ToolCall", payload: { type: "function", id: "toolu_b", function: { name: "Shell" } } })),
  env(22, "SubagentEvent", sub({ type: "StatusUpdate", payload: status(10358, 122, "msg_b") })),
  env(23, "StatusUpdate", status(17496, 73, "msg_c")),
  env(23, "TurnEnd", {}),
]));
write(path.join(kimi, "sessions", wd, L, "subagents", "a817bcac3", "wire.jsonl"), jl([
  env(22, "StatusUpdate", status(10358, 122, "msg_b")),
]));

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["KIMI_CODE_HOME", "KIMI_SHARE_DIR"]) delete process.env[k];
const kimiCollector = await import("../src/collectors/kimi.js");

test("kimi: both CLIs, real model names, subagents under the root session, forks and imports counted once", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await kimiCollector.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 5);
  const of = (s) => usage.filter((u) => u.session === s);
  assert.deepEqual(of(S).map((u) => [u.model, u.input, u.cacheRead, u.cacheWrite, u.output]).sort(), [
    ["kimi-k3-0601", 2, 19800, 121, 140], ["kimi-k3-0601", 4, 0, 19800, 72], ["kimi-k3-0601", 4, 0, 7654, 184], ["kimi-k3-0601", 5, 0, 300, 50],
  ]);
  assert.ok(of(S).every((u) => u.cwd === "/work/site"));
  assert.deepEqual(of(FK).map((u) => u.cacheRead), [19921]);
  assert.deepEqual(of(IM).map((u) => u.input), [10]);
  assert.deepEqual(of(L).map((u) => [u.model, u.input, u.output, u.cwd]), [
    ["claude-haiku-5-5", 16930, 166, "/work/cli"], ["claude-haiku-5-5", 10358, 122, "/work/cli"], ["claude-haiku-5-5", 17496, 73, "/work/cli"],
  ]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["and the config?", "create notes.txt containing hi, then read it back", "now make it blue", "where is the keychain?"]);
  assert.equal(prompts.find((p) => p.text === "where is the keychain?").session, L);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["Agent", "Bash", "Shell", "Write"]);
});
