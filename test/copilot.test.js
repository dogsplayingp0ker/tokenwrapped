// node --test test/
// Fixture-based check of the Copilot CLI reader: per-call usage records (with inline subagents), shutdown totals
// for sessions without them, a fork that copies its source's events, and first-release history files.
// Records are trimmed copies of Copilot CLI 1.0.118 / 1.0.40 output. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-copilot-"));
const state = path.join(home, ".copilot", "session-state");
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const ev = (id, m, type, data) => ({ type, data, id, timestamp: T(m), parentId: null });
const usage = (inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens) => ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens: 0 });
const record = (id, m, usageId, u, initiator = "agent") => ev(id, m, "session.usage_record", { apiCallIdFromUsageId: true,
  usage: { accounting: { sourceSessionId: "x", sequence: 1, usageId }, model: "claude-haiku-5-5", initiator, ...u } });
const shutdown = (id, m, u) => ev(id, m, "session.shutdown", { shutdownType: "routine", modelMetrics: { "claude-haiku-5-5": { requests: { count: 1, cost: 0 }, usage: u } } });

const A = "a21fa379-b224-431e-922c-32efd902a057", B = "2a4fd5d1-d2ee-436d-9838-9bfdfd2c2804", F = "05f02fbd-00aa-4f33-8851-4ee6bdcee42d";
const aEvents = [
  ev("e1", 0, "session.start", { sessionId: A, copilotVersion: "1.0.118", context: { cwd: "/work/site" } }),
  ev("e2", 1, "user.message", { content: "create notes.txt containing hi, then read it back", transformedContent: "<current_datetime>…</current_datetime>\n\ncreate notes.txt…", interactionId: "i1" }),
  record("e3", 2, "msg_1", usage(22274, 0, 22270, 84), "user"),
  ev("e4", 2, "tool.execution_start", { toolCallId: "toolu_1", toolName: "task", arguments: {} }),
  ev("e5", 3, "user.message", { content: "Run ls and count files", source: `agent-${A}`, interactionId: "i1" }),
  record("e6", 3, "msg_2", usage(20284, 0, 20280, 130), "sub-agent"),
  ev("e7", 3, "tool.execution_start", { toolCallId: "toolu_2", toolName: "bash", arguments: {} }),
  record("e8", 4, "msg_3", usage(22387, 22270, 115, 59)),
  shutdown("e9", 5, usage(64945, 22270, 42665, 273)),
];
write(path.join(state, A, "workspace.yaml"), `id: ${A}\ncwd: /work/site\ncreated_at: ${T(0)}\n`);
write(path.join(state, A, "events.jsonl"), jl(aEvents));
// a fork made later starts with a copy of A's events, then continues
write(path.join(state, F, "workspace.yaml"), `id: ${F}\ncwd: /work/site\ncreated_at: ${T(20)}\n`);
write(path.join(state, F, "events.jsonl"), jl([
  ...aEvents,
  ev("f1", 20, "session.resume", { context: { cwd: "/work/site" } }),
  ev("f2", 21, "user.message", { content: "now the footer", interactionId: "i2" }),
  record("f3", 22, "msg_4", usage(22550, 22452, 94, 4), "user"),
  shutdown("f4", 23, usage(87495, 44722, 42759, 277)),
]));
// 1.0.40: no usage records, only running totals at each shutdown (resumed once)
write(path.join(state, B, "workspace.yaml"), `id: ${B}\ncwd: /work/cli\ncreated_at: ${T(30)}\n`);
write(path.join(state, B, "events.jsonl"), jl([
  ev("b1", 30, "session.start", { sessionId: B, copilotVersion: "1.0.40", context: { cwd: "/work/cli" } }),
  ev("b2", 31, "user.message", { content: "where is the keychain?" }),
  ev("b3", 31, "tool.execution_start", { toolCallId: "toolu_3", toolName: "view", arguments: {} }),
  ev("b4", 32, "assistant.message", { content: "In ~/Library/Keychains.", outputTokens: 106 }),
  shutdown("b5", 33, usage(39109, 19511, 19592, 106)),
  ev("b6", 40, "user.message", { content: "and the config?" }),
  shutdown("b7", 41, usage(60109, 39103, 19600, 150)),
]));
// first-release history file
write(path.join(home, ".copilot", "history-session-state", `session_6f0c2b1e-0000-4000-8000-000000000009_${Date.parse(T(50))}.json`), JSON.stringify({
  sessionId: "6f0c2b1e-0000-4000-8000-000000000009", startTime: T(50),
  chatMessages: [{ role: "user", content: "<current_datetime>…</current_datetime>\n\nfix the build" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: "{}" } }] },
    { role: "tool", content: "ok", tool_call_id: "c1" }],
  timeline: [],
}));

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["COPILOT_HOME", "XDG_STATE_HOME"]) delete process.env[k];
const copilot = await import("../src/collectors/copilot.js");

test("copilot: usage records, shutdown deltas, fork copies once, typed prompts only", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await copilot.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 4);
  const of = (s) => usage.filter((u) => u.session === s).map((u) => [u.input, u.cacheRead, u.cacheWrite, u.output]);
  assert.deepEqual(of(A), [[4, 0, 22270, 84], [4, 0, 20280, 130], [2, 22270, 115, 59]]);
  assert.ok(usage.filter((u) => u.session === A).every((u) => u.cwd === "/work/site" && u.model === "claude-haiku-5-5"));
  assert.deepEqual(of(F), [[4, 22452, 94, 4]]);
  // shutdown deltas: first total, then the growth since it
  assert.deepEqual(of(B), [[6, 19511, 19592, 106], [1400, 19592, 8, 44]]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["and the config?", "create notes.txt containing hi, then read it back", "fix the build", "now the footer", "where is the keychain?"]);
  assert.equal(prompts.find((p) => p.text === "now the footer").session, F);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["bash", "bash", "task", "view"]);
});
