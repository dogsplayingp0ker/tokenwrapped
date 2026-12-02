// node --test test/
// Fixture-based check of the Mux / Xum reader: archive + active chat epochs, headless side calls, live and rolled-up
// sub-agents, the legacy ~/.mux home, and injected user rows. Rows are trimmed from real Xum 0.32.5 sessions.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-mux-"));
const Y = new Date().getFullYear();
const T = (m) => Date.UTC(Y, 5, 1, 10, m);
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const write = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, jl(rows)); };

const user = (id, m, text, metadata = {}) => ({ id, role: "user", workspaceId: "w", parts: [{ type: "text", text }], metadata: { timestamp: T(m), ...metadata } });
const reply = (id, m, usage, cacheWrite, parts = [], model = "anthropic:claude-haiku-5-5") => ({
  id, role: "assistant", workspaceId: "w",
  parts: [{ type: "text", text: "ok" }, ...parts],
  metadata: { timestamp: T(m), agentId: "exec", routeProvider: "anthropic", model, metadataModel: model, usage,
    ...(cacheWrite == null ? {} : { providerMetadata: { anthropic: { cacheCreationInputTokens: cacheWrite } } }) },
});
const u = (inputTokens, outputTokens, cachedInputTokens, reasoningTokens = 0) =>
  ({ inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, reasoningTokens, cachedInputTokens });
const tool = (toolName, extra = {}) => ({ type: "dynamic-tool", toolName, toolCallId: "toolu_1", state: "output-available", input: {}, output: {}, ...extra });

const X = path.join(home, ".xum"), R = "fae90dbf4d", C = "40b033a14e", G = "51c044b25f", A = "62d155c36a";
fs.mkdirSync(X, { recursive: true });
fs.writeFileSync(path.join(X, "config.json"), JSON.stringify({ projects: [["/work/app", { workspaces: [
  { path: "/home/u/.xum/src/app/lab2", id: R, name: "lab2" },
  { path: "/home/u/.xum/src/app/agent_explore", id: C, name: "agent_explore_40b033a14e", parentWorkspaceId: R },
  { path: "/home/u/.xum/src/app/agent_exec", id: G, name: "agent_exec_51c044b25f", parentWorkspaceId: C },
] }]] }));
const s = path.join(X, "sessions");
// compaction rotated the first exchange into chat-archive.jsonl
write(path.join(s, R, "chat-archive.jsonl"), [
  user("user-1", 1, "Say hi in 3 words.", { sendIds: ["srv-1"], historySequence: 0 }),
  reply("assistant-1", 2, u(17870, 10, 0), 17866),
]);
write(path.join(s, R, "chat.jsonl"), [
  user("user-c", 3, "/compact", { muxMetadata: { type: "compaction-request", rawCommand: "/compact" } }),
  reply("assistant-c", 4, u(18000, 300, 17000), 900),
  user("user-2", 5, "Use the bash tool to run: echo pong.", { muxMetadata: { type: "normal" } }),
  reply("assistant-2", 6, u(35954, 80, 35770), 178, [tool("bash"), tool("code_execution", { nestedCalls: [{ toolCallId: "n1", toolName: "file_read", state: "output-available" }] })]),
  user("user-s", 7, "[CONTINUE]", { synthetic: true }),
  user("user-h", 7, "heartbeat", { agentInitiated: true }),
  user("user-3", 8, "Spawn one sub-agent task.", {}),
  reply("assistant-3", 9, u(36453, 150, 36143), 304, [tool("task")]),
]);
write(path.join(s, R, "headless-usage.jsonl"), [
  { timestamp: T(10), source: "workspace_status", model: "anthropic:claude-haiku-5-5", usage: u(1528, 77, 535),
    providerMetadata: { anthropic: { cacheCreationInputTokens: 989 } } },
]);
fs.writeFileSync(path.join(s, R, "session-usage.json"), JSON.stringify({ byModel: { "anthropic:claude-haiku-5-5": { input: { tokens: 999999 } } } }));
// live sub-agent workspace, its rolled-up copy (same rows), a grandchild, and an archived child no longer in config
const childRows = [user("user-k", 11, "Reply with the single word ok."), reply("assistant-k", 12, u(11343, 4, 0), 11339)];
write(path.join(s, C, "chat.jsonl"), childRows);
write(path.join(s, R, "subagent-transcripts", C, "chat.jsonl"), childRows);
write(path.join(s, G, "chat.jsonl"), [user("user-g", 13, "nested brief"), reply("assistant-g", 14, u(100, 10, 50), null, [tool("bash")])]);
write(path.join(s, R, "subagent-transcripts", A, "chat.jsonl"), [reply("assistant-a", 15, u(200, 20, 0), 0, [], "openai:gpt-6.1-sol")]);
write(path.join(s, R, "subagent-transcripts", A, "headless-usage.jsonl"), [{ timestamp: T(16), source: "workspace_status", model: "anthropic:claude-haiku-5-5", usage: u(10, 1, 0) }]);
// legacy ~/.mux home with its own workspace; an old row stored reasoning outside outputTokens
const L = "aaaa000001";
fs.mkdirSync(path.join(home, ".mux"), { recursive: true });
fs.writeFileSync(path.join(home, ".mux", "config.json"), JSON.stringify({ projects: [["/work/old", { workspaces: [{ id: L, path: "/work/old" }] }]] }));
write(path.join(home, ".mux", "sessions", L, "chat.jsonl"), [
  user("user-l", 20, "where is the keychain?"),
  reply("assistant-l", 21, u(500, 40, 100, 60), null, [], "google:gemini-3-pro"),
]);

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.XUM_ROOT;
delete process.env.MUX_ROOT;
const mux = await import("../src/collectors/mux.js");

test("mux: archive + active epochs, headless calls, sub-agents rolled up to the root, legacy home", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await mux.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 9);
  const by = (ts) => usage.find((e) => e.ts === T(ts));
  assert.deepEqual([by(2).input, by(2).cacheRead, by(2).cacheWrite, by(2).output], [4, 0, 17866, 10]);
  assert.deepEqual([by(6).input, by(6).cacheRead, by(6).cacheWrite], [6, 35770, 178]);
  assert.deepEqual([by(10).input, by(10).cacheRead, by(10).cacheWrite, by(10).output], [4, 535, 989, 77]);
  assert.equal(by(21).output, 100); // 40 + 60 reasoning
  assert.equal(by(21).model, "gemini-3-pro");
  assert.equal(by(15).model, "gpt-6.1-sol");
  assert.equal(usage.length, 10); // 4 root rows + headless, child once, grandchild, archived child + its headless, legacy
  for (const ts of [2, 10, 12, 14, 15, 16]) {
    assert.equal(by(ts).session, R);
    assert.equal(by(ts).cwd, "/work/app");
  }
  assert.deepEqual([by(21).session, by(21).cwd], [L, "/work/old"]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["bash", "bash", "code_execution", "file_read", "task"]);
  assert.deepEqual(prompts.map((p) => p.text), ["Say hi in 3 words.", "Use the bash tool to run: echo pong.", "Spawn one sub-agent task.", "where is the keychain?"]);
});
