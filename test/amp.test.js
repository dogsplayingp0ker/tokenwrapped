// node --test test/
// Fixture-based check of the Amp reader. No live Amp run was possible (it needs an ampcode.com account), so the
// threads are shaped after what the @sourcegraph/amp CLI bundles write: per-message usage, the late-2025 usage
// ledger, subagent threads (mainThreadID) and forks (forkPointIndex). Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-amp-"));
const threads = path.join(home, ".local", "share", "amp", "threads");
fs.mkdirSync(threads, { recursive: true });
const ms = (s) => Date.parse(`2026-01-15T09:${s}Z`);
const env = { initial: { trees: [{ displayName: "site", uri: "file:///work/site", repository: { type: "git", ref: "refs/heads/main" } }],
  platform: { client: "CLI", clientVersion: "0.0.1766981979-gc0ab20" }, tags: ["model:claude-opus-4-5-20251101"] } };
const user = (messageId, text, sentAt) => ({ role: "user", messageId, content: [{ type: "text", text }], meta: { sentAt }, agentMode: "smart" });
const toolResults = (messageId, toolUseID) => ({ role: "user", messageId, content: [{ type: "tool_result", toolUseID, run: { status: "done", result: "ok" } }] });
const assistant = (messageId, content, usage) => ({ role: "assistant", messageId, content, state: { type: "complete", stopReason: "end_turn" }, usage });
const claude = (inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens, timestamp) => ({
  model: "claude-opus-4-5-20251101", maxInputTokens: 168000, inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens,
  totalInputTokens: inputTokens + cacheCreationInputTokens + cacheReadInputTokens, ...(timestamp ? { timestamp } : {}),
});
const write = (thread) => fs.writeFileSync(path.join(threads, `${thread.id}.json`), JSON.stringify({ v: 12, nextMessageId: 9, ...thread }, null, 2));

const MAIN = "T-019b0000-aaaa-7000-8000-000000000001", SUB = "T-019b0000-aaaa-7000-8000-000000000002";
const FORK = "T-019b0000-aaaa-7000-8000-000000000003";
const mainMessages = [
  user(0, "fix the header on the landing page", ms("00:00.000")),
  assistant(1, [{ type: "thinking", thinking: "…" }, { type: "tool_use", id: "toolu_01", name: "Read", input: {} }, { type: "tool_use", id: "toolu_02", name: "Task", input: {} }],
    claude(12, 80, 900, 3400)),                                                // older builds: no usage.timestamp
  toolResults(2, "toolu_01"),
  assistant(3, [{ type: "text", text: "done" }], claude(4, 40, 100, 4300, "2026-01-15T09:00:30.000Z")),
];
write({ id: MAIN, created: ms("00:00.000") - 5000, title: "Header fix", agentMode: "smart", env, messages: mainMessages,
  usageLedger: { events: [
    { id: "e1", timestamp: "2026-01-15T09:00:10.000Z", model: "claude-opus-4-5-20251101", credits: 3, tokens: { input: 12, output: 80 }, operationType: "inference", fromMessageId: 0, toMessageId: 1 },
    { id: "e2", timestamp: "2026-01-15T09:00:12.000Z", model: "claude-haiku-4-5", credits: 1, tokens: { input: 600, output: 9 }, operationType: "title-generation", fromMessageId: 0, toMessageId: 0 },
    { id: "e3", timestamp: "2026-01-15T09:00:20.000Z", model: "claude-sonnet-4-5", credits: 2, tokens: { input: 70, output: 33 }, operationType: "subagent", subagentThreadID: SUB, toolUseID: "toolu_02" },
    { id: "e4", timestamp: "2026-01-15T09:00:30.000Z", model: "claude-opus-4-5-20251101", credits: 1, tokens: { input: 4, output: 40 }, operationType: "inference", fromMessageId: 2, toMessageId: 3 },
  ] } });
// the Task subagent's own thread: its tokens count toward MAIN and its brief is not a prompt
write({ id: SUB, created: ms("00:15.000"), mainThreadID: MAIN, env, messages: [
  { role: "user", messageId: 0, content: [{ type: "text", text: "Find where the header is defined." }] },
  assistant(1, [{ type: "tool_use", id: "toolu_s1", name: "Grep", input: {} }], { ...claude(70, 33, 0, 0, "2026-01-15T09:00:19.000Z"), model: "claude-sonnet-4-5" }),
] });
// fork after message 1: messages 0..1 are copies; the new reply is from an OpenAI model (inputTokens 0, uncached in cacheCreation)
write({ id: FORK, created: ms("05:00.000"), originThreadID: MAIN, forkPointIndex: 1, env,
  relationships: [{ threadID: MAIN, type: "fork", role: "child", messageIndex: 1, createdAt: ms("05:00.000") }],
  messages: [...mainMessages.slice(0, 2), user(2, "try a darker blue", ms("05:10.000")),
    assistant(3, [{ type: "text", text: "ok" }], { model: "gpt-5.1", maxInputTokens: 272000, inputTokens: 0, cacheReadInputTokens: 2000,
      cacheCreationInputTokens: 350, outputTokens: 60, totalInputTokens: 2350, timestamp: "2026-01-15T09:05:20.000Z" })] });

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.XDG_DATA_HOME;
const amp = await import("../src/collectors/amp.js");

test("amp: message usage plus ledger side calls, subagents under the main thread, fork copies skipped", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await amp.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 3);
  const row = (model, output) => usage.find((u) => u.model === model && u.output === output);
  assert.equal(usage.length, 5);                                               // 2 main replies, title call, subagent reply, fork reply
  assert.deepEqual([row("claude-opus-4-5-20251101", 80).input, row("claude-opus-4-5-20251101", 80).cacheWrite, row("claude-opus-4-5-20251101", 80).cacheRead], [12, 900, 3400]);
  assert.equal(row("claude-opus-4-5-20251101", 80).ts, ms("00:00.000"));      // undated reply falls back to the prompt time
  assert.equal(row("claude-haiku-4-5", 9).input, 600);
  assert.equal(row("claude-sonnet-4-5", 33).session, MAIN);
  assert.deepEqual([row("gpt-5.1", 60).input, row("gpt-5.1", 60).cacheWrite, row("gpt-5.1", 60).cacheRead, row("gpt-5.1", 60).session], [350, 0, 2000, FORK]);
  assert.ok(usage.every((u) => u.cwd === "/work/site"));
  assert.deepEqual(prompts.map((p) => [p.session, p.text, p.ts]).sort(), [
    [MAIN, "fix the header on the landing page", ms("00:00.000")],
    [FORK, "try a darker blue", ms("05:10.000")],
  ]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["Grep", "Read", "Task"]);
});
