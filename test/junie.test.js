// node --test test/
// Fixture-based check of the Junie CLI reader: events trimmed from real ~/.junie sessions (Junie 1468.30, BYOK
// Anthropic): a headless run resumed once, a TUI session, and tool steps. Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-junie-"));
const root = path.join(home, ".junie", "sessions");
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
const a2ux = (agentEvent) => ({ kind: "SessionA2uxEvent", event: { state: "IN_PROGRESS", agentEvent } });
const llm = (model, inputTokens, cacheInputTokens, cacheCreateTokens, outputTokens) =>
  a2ux({ kind: "LlmResponseMetadataEvent", modelUsage: [{ model, cost: 0, inputTokens, cacheInputTokens, cacheCreateTokens, outputTokens, time: 0 }] });
const H = "claude-haiku-4-5-20251001", S = "claude-sonnet-4-6";
const status = a2ux({ kind: "AgentCurrentStatusUpdatedEvent", status: "Sending LLM request" });

const A = "session-261202-124005-1wr7", B = "session-261202-124042-8498", C = "session-261202-124317-fkxv";
put("index.jsonl", jl([
  { sessionId: A, createdAt: 1796215205706, updatedAt: 1796215252821, projectDir: "/lab/work/junie", taskName: "Simple Arithmetic" },
  { sessionId: B, createdAt: 1796215242416, updatedAt: 1796215244777, projectDir: "/lab/work/junie", taskName: "Read notes.txt" },
  { sessionId: C, createdAt: 1796215397245, updatedAt: 1796215425435, projectDir: "/lab/work/junie", taskName: "Seven Plus Seven" },
]));
// headless `junie "task"`, then `--session-id A --resume "..."`: no prompt events, the prompts live in state.json
put(`${A}/events.jsonl`, jl([status, llm(H, 1671, 0, 0, 5), llm(H, 257, 0, 0, 17), llm(H, 70, 0, 0, 11), llm(S, 10, 0, 10864, 101), llm(H, 368, 0, 0, 8),
  a2ux({ kind: "ResultBlockUpdatedEvent", stepId: "6f2a", cancelled: false, result: "### Summary", changes: [], errorCode: "Submit" }),
  { kind: "TaskState", state: "CANCELED" }, { kind: "SystemMessageEvent", text: "Task was interrupted", level: "ERROR", symbol: "✕" },
  llm(H, 1856, 0, 0, 5), llm(H, 252, 0, 0, 17), llm(H, 65, 0, 0, 9), llm(S, 9, 10373, 700, 107), llm(H, 368, 0, 0, 8)]));
put(`${A}/state.json`, JSON.stringify({ kind: "SessionA2uxEvent", event: { state: "IN_PROGRESS", agentEvent: { kind: "AgentStateUpdatedEvent", blob: JSON.stringify({
  currentDirectory: "/lab/work/junie", previousPromptDescriptions: ["## Issue Task\nWhat is 2+2? Answer in one word, do not use tools."],
  lastAgentState: { issue: { name: "Issue Task", description: "And 3+3? one word, no tools.", startDateTime: "2026-12-02 12:40" } } }) } } }));
// a tool run: the prompt first went to the terminal; a generic ToolBlock step then got its specific ViewFiles block
put(`${B}/events.jsonl`, jl([llm(H, 1669, 0, 0, 8),
  a2ux({ kind: "TerminalBlockUpdatedEvent", stepId: "9556", status: "IN_PROGRESS", command: "Read notes.txt" }),
  a2ux({ kind: "TerminalBlockUpdatedEvent", stepId: "9556", status: "REJECTED", command: "Read notes.txt" }),
  llm(S, 10, 0, 5851, 69),
  a2ux({ kind: "ToolBlockUpdatedEvent", stepId: "89ce", text: "Open notes.txt", status: "IN_PROGRESS" }),
  a2ux({ kind: "ToolBlockUpdatedEvent", stepId: "89ce", text: "Open notes.txt", status: "IN_PROGRESS" }),
  a2ux({ kind: "ViewFilesBlockUpdatedEvent", stepId: "89ce", status: "COMPLETED", files: [{ relativePath: "notes.txt" }] }),
  llm(S, 1, 0, 6033, 92)]));
// TUI session: the typed prompt is an event whose id carries its local time
put(`${C}/events.jsonl`, jl([
  { kind: "UserPromptEvent", requestId: "prompt-261202-124343-1jdt", prompt: "What is 7+7? Answer in one word, no tools.", presentablePrompt: "What is 7+7? Answer in one word, no tools." },
  llm(H, 2018, 0, 0, 5), llm(S, 3, 12038, 1140, 48), { kind: "TaskState", state: "COMPLETED" }]));
put(`${C}/state.json`, JSON.stringify({ event: { agentEvent: { blob: JSON.stringify({ previousPromptDescriptions: [], lastAgentState: { issue: { description: "What is 7+7? Answer in one word, no tools." } } }) } } }));

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.JUNIE_HOME;
const junie = await import("../src/collectors/junie.js");

test("junie: every model call, prompts from events or headless state, tool steps", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await junie.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 3);
  const sum = (s, model, k) => usage.filter((u) => u.session === s && u.model === model).reduce((a, u) => a + u[k], 0);
  // Junie's own --output-format json for A after the resume: sonnet 19 in / 10373 cached / 11564 written / 208 out
  assert.deepEqual(["input", "cacheRead", "cacheWrite", "output"].map((k) => sum(A, S, k)), [19, 10373, 11564, 208]);
  assert.equal(sum(A, H, "input"), 4907); // 8 side calls; its json summary misses the last one of each run
  assert.ok(usage.filter((u) => u.session === A).every((u) => u.ts === 1796215205706 && u.cwd === "/lab/work/junie"));
  const t7 = new Date(2026, 11, 2, 12, 43, 43).getTime();
  assert.ok(usage.filter((u) => u.session === C).every((u) => u.ts === t7));
  assert.deepEqual(prompts.map((p) => [p.session, p.text, p.ts]), [
    [A, "What is 2+2? Answer in one word, do not use tools.", 1796215205706],
    [A, "And 3+3? one word, no tools.", new Date(2026, 11, 2, 12, 40).getTime()],
    [C, "What is 7+7? Answer in one word, no tools.", t7],
  ]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["terminal", "view_files"]);
});
