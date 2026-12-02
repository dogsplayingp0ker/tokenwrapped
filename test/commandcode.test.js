// node --test test/
// Fixture-based check of the Command Code reader. Rows are trimmed copies of transcripts written by
// Command Code 1.93.6 (BYOK, -p): a two-prompt session, its --fork-session copy, a subagent run whose only trace
// is the <usage> footer of the agent tool result; plus injected user lines and a pre-v3 file built from the
// v2 migration code. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-commandcode-"));
const dir = path.join(home, ".commandcode", "projects", "lab-work-commandcode");
const Y = new Date().getFullYear();
const T = (m) => new Date(Date.UTC(Y, 5, 1, 12, m)).toISOString();
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const write = (name, rows) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), jl(rows)); };
const CW = "/lab/work/commandcode", MODEL = "anth/claude-haiku-5-5";
const usage = (inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0) => ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
const msg = (id, m, message, extra = {}) => ({ type: "message", id, parentId: null, timestamp: T(m), message, ...extra });
const userMsg = (id, m, messageId, text, meta = { source: "user" }) => msg(id, m, { role: "user", content: [{ type: "text", text }], meta: { ...meta, messageId } });
const asst = (id, m, messageId, content, u) => msg(id, m, { role: "assistant", content, meta: { source: "model", messageId } }, { usage: u, model: MODEL });
const result = (id, m, messageId, toolId, text) => msg(id, m, { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: [{ type: "text", text }] }], meta: { source: "tool", messageId } });

const A = "d0e61f9c-95e4-4928-b8bd-c332b62d5925", F = "0643ff74-3717-430b-9afc-45a20b1a2a60", S = "d65e2cd7-b0f4-4906-a156-51be9a701709";
const session = [
  userMsg("b34fc3ab", 1, "6b5ba1b2-0ed9-43e5-a87a-2faee93aa293", "Read notes.txt with your file read tool and tell me its contents."),
  asst("e217a5ff", 1, "2b12eb0d-947c-4e72-8633-7746938589ef", [{ type: "text", text: "I'll read notes.txt from the working directory." },
    { type: "tool_use", id: "toolu_01616zN9wwbSsRu7dA1ZUprf", name: "read_file", input: { file_path: `${CW}/notes.txt` } }], usage(22365, 80)),
  result("d9e90471", 1, "82881c06-0709-4caf-b7b3-3200c339de4d", "toolu_01616zN9wwbSsRu7dA1ZUprf", "Read 1/1 file, 1 line\n1: hello world"),
  asst("0122ade4", 2, "1637e2e5-191f-4166-8bfd-78df24c3f5d1", [{ type: "text", text: "The file contains a single line: `hello world`" }], usage(22469, 15)),
  userMsg("b0895688", 3, "ccb291e8-112e-4fcd-80f0-7a8be46cc394", "Now count its words using a shell command wc -w."),
  asst("e008bb7c", 3, "58271563-1ade-4631-b415-24c4b6fe51fd", [{ type: "tool_use", id: "toolu_01BoU9B7zfJ7XDH9MhCJXusv", name: "shell_command", input: { command: "wc" } }], usage(22503, 126)),
  result("62525047", 3, "1b2093da-6d4d-47ba-bdd5-9e5eb9ed597b", "toolu_01BoU9B7zfJ7XDH9MhCJXusv", `2 ${CW}/notes.txt\n`),
  asst("b5be6441", 4, "90cfdf58-2b77-4b74-b39c-568d9271172b", [{ type: "text", text: "The `wc -w` command reports 2 words in notes.txt." }], usage(22653, 23)),
];
write(`${A}.jsonl`, [
  { type: "session", version: 3, id: A, timestamp: T(0), cwd: CW },
  { type: "session_info", id: "cfc2dd27", parentId: null, timestamp: T(0), name: "toolrun" },
  ...session,
  // injected user lines: stop-hook nudge, compaction summary, mod context
  userMsg("aa000001", 5, "inj-1", "Keep going until the task is done.", { source: "stop_hook", isAutomated: true }),
  userMsg("aa000002", 5, "inj-2", "This session is being continued from a previous conversation.", { isSummary: true }),
  userMsg("aa000003", 5, "inj-3", "project rules: use tabs", { source: "mod:rules", isMeta: true }),
  // a cached call: inputTokens is the AI SDK total, cache reads and writes included
  asst("aa000004", 6, "cache-1", [{ type: "text", text: "ok" }], usage(30000, 10, 25000, 4000)),
]);
fs.writeFileSync(path.join(dir, `${A}.checkpoints.jsonl`), jl([{ id: "8583a548", messageId: "8583a548", turnNumber: 1, createdAt: T(0), prompt: "Read notes.txt with your file read tool and tell me its contents.", messageCount: 0, files: [] }]));
fs.writeFileSync(path.join(dir, `${A}.meta.json`), JSON.stringify({ entrypoint: "print", title: "toolrun", userRenamed: true }));
// --fork-session: the parent's messages copied verbatim, then the new turn
write(`${F}.jsonl`, [
  { type: "session", version: 3, id: A, timestamp: T(0), cwd: CW, sessionId: F },
  ...session.map((r) => ({ ...r, sessionId: F })),
  userMsg("d1a24879", 7, "2d2460bd-8caf-4d7d-897f-b1e6e1cc2837", "And say goodbye."),
  asst("d781ab3d", 7, "e2efb56b-09fa-4ee3-899e-9f3cd7a5a0fa", [{ type: "text", text: "Goodbye!" }], usage(22685, 8)),
]);
write(`${S}.jsonl`, [
  { type: "session", version: 3, id: S, timestamp: T(10), cwd: CW },
  userMsg("a1b2a71e", 10, "194f6d6e-fa4e-4c70-a333-f9ded23f69d7", "Use your subagent/task tool to spawn a subagent that reads notes.txt and reports the first word. Keep it brief."),
  asst("59eca215", 10, "0f018b59-ec06-4dca-b356-d9be8398b548", [{ type: "tool_use", id: "toolu_011gVr4Ru3YoYknBUfQSr1LM", name: "agent", input: { subagent_type: "general" } }], usage(24898, 228)),
  result("5fc56172", 11, "d7b34668-e1cf-4316-8694-3dc3c26ea1f4", "toolu_011gVr4Ru3YoYknBUfQSr1LM", "hello\n\n<usage>total_tokens: 21932\ntool_uses: 1\nturns: 2\nduration_ms: 1162</usage>"),
  asst("2deb044a", 11, "7c4a9284-bd70-4d37-8fba-6bae18fe29a7", [{ type: "text", text: "The first word in notes.txt is \"hello\"." }], usage(25153, 16)),
]);
// pre-v3 (v2) file: no usage, AI SDK content parts
write("v2-session.jsonl", [
  { message: { role: "user", content: "rename the config loader" }, metadata: { messageId: "v2-u1", createdAt: Date.parse(T(20)), source: "user" }, timestamp: T(20) },
  { message: { role: "assistant", content: [{ type: "tool-call", toolCallId: "call_1", toolName: "edit_file", input: {} }] }, metadata: { messageId: "v2-a1" }, timestamp: T(21) },
  { message: { role: "tool", content: [{ type: "tool-result", toolCallId: "call_1", output: "ok" }] }, metadata: { messageId: "v2-t1" }, timestamp: T(21) },
]);

process.env.HOME = home; // util.js reads HOME at import time
const cc = await import("../src/collectors/commandcode.js");

test("commandcode: dedupes fork copies, splits AI SDK totals, counts subagent footers as unsplit", async () => {
  const usageEv = [], prompts = [], tools = [];
  const r = await cc.collect({ usage: (e) => usageEv.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 4); // sidecars skipped
  assert.equal(usageEv.length, 9); // 4 + cached call + fork's new turn + 2 subagent-run calls + subagent footer
  const cached = usageEv.find((u) => u.ts === Date.parse(T(6)));
  assert.deepEqual([cached.input, cached.cacheRead, cached.cacheWrite, cached.output], [1000, 25000, 4000, 10]);
  assert.equal(usageEv.find((u) => u.ts === Date.parse(T(7))).session, F);
  const sub = usageEv.find((u) => u.unsplit);
  assert.deepEqual([sub.unsplit, sub.session, sub.cwd, sub.model, sub.input + sub.output], [21932, S, CW, "claude-haiku-5-5", 0]);
  assert.ok(usageEv.every((u) => u.model === "claude-haiku-5-5" && u.cwd === CW));
  const t = usageEv.reduce((a, u) => a + u.input + u.cacheRead + u.cacheWrite + u.output + (u.unsplit || 0), 0);
  assert.equal(t, 22365 + 80 + 22469 + 15 + 22503 + 126 + 22653 + 23 + 30010 + 22685 + 8 + 24898 + 228 + 21932 + 25153 + 16);
  assert.deepEqual(prompts.map((p) => p.text).sort(), [
    "And say goodbye.",
    "Now count its words using a shell command wc -w.",
    "Read notes.txt with your file read tool and tell me its contents.",
    "Use your subagent/task tool to spawn a subagent that reads notes.txt and reports the first word. Keep it brief.",
    "rename the config loader",
  ]);
  assert.equal(prompts.find((p) => p.text === "And say goodbye.").session, F);
  assert.deepEqual(tools.map((x) => x.name).sort(), ["agent", "edit_file", "read_file", "shell_command"]);
});
