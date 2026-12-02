// node --test test/
// Fixture-based check of the Qwen Code reader: the per-call usage ledger (side calls, subagents, thoughts by
// auth type), the chat-log fallback for sessions the ledger lacks, /branch copies and non-typed user records.
// Records are trimmed copies of Qwen Code 0.29.2 output. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-qwen-"));
const qwen = path.join(home, ".qwen");
const proj = path.join(qwen, "projects", "-work-site");
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const A = "af01bcbb-c8b0-4d1f-929e-80b1ecf6a217", B = "39223b63-508b-4981-9371-3319c5890086", F = "5d1c0e2a-0000-4000-8000-000000000003";
const rec = (sessionId, uuid, m, extra) => ({ uuid, parentUuid: null, sessionId, timestamp: T(m), cwd: "/work/site", version: "0.29.2", ...extra });
const usageMeta = (prompt, out, cached = 0, thoughts = 0, total = prompt + out) =>
  ({ promptTokenCount: prompt, candidatesTokenCount: out, thoughtsTokenCount: thoughts, totalTokenCount: total, cachedContentTokenCount: cached });
const row = (id, m, sessionId, source, input, output, cached = 0, thoughts = 0, authType = "openai") =>
  ({ schemaVersion: 1, id, timestamp: T(m), sessionId, model: "claude-haiku-5-5", authType, source,
     inputTokens: input, outputTokens: output, cachedTokens: cached, thoughtsTokens: thoughts, totalTokens: input + output });

fs.mkdirSync(path.join(qwen, "usage"), { recursive: true });
fs.writeFileSync(path.join(qwen, "usage", `token-usage-${Y}-06.jsonl`), jl([
  row("r1", 1, A, "main", 17110, 168, 5000, 40),                               // openai: output already includes thoughts
  row("r2", 2, A, "managed-auto-memory-extractor", 9041, 140),                 // side call, never in the chat log
  row("r3", 3, A, "general-purpose", 20709, 163, 0, 30, "anthropic"),          // subagent; anthropic: thoughts apart
  row("r1", 1, A, "main", 17110, 168, 5000, 40),                               // same record id again
]));

fs.mkdirSync(path.join(proj, "chats"), { recursive: true });
fs.writeFileSync(path.join(proj, "chats", `${A}.jsonl`), jl([
  rec(A, "a-u1", 1, { type: "user", provenance: "real_user", executionContext: { modelId: "claude-haiku-5-5", authType: "openai" },
    message: { role: "user", parts: [{ text: "create notes.txt containing hi, then read it back" }] } }),
  rec(A, "a-s1", 1, { type: "system", subtype: "permission_context_snapshot", provenance: "system",
    message: { role: "user", parts: [{ text: "<system-reminder>\nEffective permissions\n</system-reminder>" }] } }),
  rec(A, "a-m1", 2, { type: "assistant", model: "claude-haiku-5-5", usageMetadata: usageMeta(17110, 168),
    message: { role: "model", parts: [{ functionCall: { id: "toolu_1", name: "write_file", args: {} } }] } }),
  rec(A, "a-t1", 2, { type: "tool_result", provenance: "tool_result", message: { role: "user", parts: [{ functionResponse: { id: "toolu_1", name: "write_file" } }] } }),
  rec(A, "a-u2", 4, { type: "user", subtype: "notification", provenance: "system", message: { role: "user", parts: [{ text: "Background task finished" }] } }),
]));
fs.mkdirSync(path.join(proj, "subagents", A), { recursive: true });
fs.writeFileSync(path.join(proj, "subagents", A, "agent-general-purpose-toolu_2.jsonl"), jl([
  rec(A, "s-u1", 3, { type: "user", isSidechain: true, agentId: "general-purpose-toolu_2", message: { role: "user", parts: [{ text: "Run ls and count files" }] } }),
  rec(A, "s-m1", 3, { type: "assistant", isSidechain: true, usageMetadata: usageMeta(20709, 163), message: { role: "model", parts: [{ functionCall: { name: "run_shell_command" } }] } }),
]));

// session from before the ledger existed (no provenance field yet): usage comes from the chat log
const bRecords = [
  rec(B, "b-u1", 10, { type: "user", message: { role: "user", parts: [{ text: "now the footer" }] } }),
  rec(B, "b-m1", 11, { type: "assistant", model: "qwen3-coder-plus", usageMetadata: usageMeta(1000, 200, 600, 50, 1250),
    message: { role: "model", parts: [{ text: "…", thought: true }, { functionCall: { name: "edit" } }] } }),
];
fs.writeFileSync(path.join(proj, "chats", `${B}.jsonl`), jl(bRecords));
// /branch copy of B: same uuids under a new sessionId, then one new exchange
fs.writeFileSync(path.join(proj, "chats", `${F}.jsonl`), jl([
  ...bRecords.map((r) => ({ ...r, sessionId: F, forkedFrom: { sessionId: B, messageUuid: r.uuid } })),
  rec(F, "f-u1", 12, { type: "user", message: { role: "user", parts: [{ text: "make it blue" }] } }),
  rec(F, "f-m1", 13, { type: "assistant", model: "qwen3-coder-plus", usageMetadata: usageMeta(1300, 20), message: { role: "model", parts: [{ text: "done" }] } }),
]));

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["QWEN_HOME", "QWEN_RUNTIME_DIR"]) delete process.env[k];
const qwenCollector = await import("../src/collectors/qwen.js");

test("qwen: ledger for its sessions, chat log for older ones, typed prompts only, branch copies once", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await qwenCollector.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 5);
  const sum = (s, k) => usage.filter((u) => u.session === s).reduce((a, u) => a + u[k], 0);
  assert.equal(usage.filter((u) => u.session === A).length, 3);
  assert.equal(sum(A, "input"), 17110 - 5000 + 9041 + 20709);
  assert.equal(sum(A, "cacheRead"), 5000);
  assert.equal(sum(A, "output"), 168 + 140 + 163 + 30);
  assert.ok(usage.filter((u) => u.session === A).every((u) => u.cwd === "/work/site"));
  // B from its chat log: fresh input = prompt - cached; output = total - prompt (thoughts included)
  assert.deepEqual(usage.filter((u) => u.session === B).map((u) => [u.model, u.input, u.cacheRead, u.output]), [["qwen3-coder-plus", 400, 600, 250]]);
  assert.deepEqual(usage.filter((u) => u.session === F).map((u) => [u.input, u.output]), [[1300, 20]]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["create notes.txt containing hi, then read it back", "make it blue", "now the footer"]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["edit", "run_shell_command", "write_file"]);
});
