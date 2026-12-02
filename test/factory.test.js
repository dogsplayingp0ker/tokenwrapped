// node --test test/
// Fixture-based check of the Factory Droid reader. The lines are trimmed copies of sessions droid 1.25.0 wrote in a
// lab run (BYOK Claude Haiku): a resumed session, a fork of it, and a session whose Task call ran a subagent.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-factory-"));
const factory = path.join(home, ".factory");
const dir = path.join(factory, "sessions", "-work-notes");
fs.mkdirSync(dir, { recursive: true });
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const M = "custom:Haiku-BYOK-0";
const msg = (id, timestamp, role, content, extra = {}) =>
  ({ type: "message", id, timestamp, message: { role, content, ...(role === "assistant" ? { modelId: M } : {}), ...extra } });
const text = (t) => ({ type: "text", text: t });
const toolUse = (id, name) => ({ type: "tool_use", id, name, input: {} });
const toolResult = (id) => ({ type: "tool_result", tool_use_id: id, content: "ok" });
const usage = (inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, thinkingTokens) =>
  ({ inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, thinkingTokens, factoryCredits: 1 });
const write = (sid, rows, settings) => {
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), jl(rows));
  if (settings) fs.writeFileSync(path.join(dir, `${sid}.settings.json`), JSON.stringify(settings, null, 2));
};

fs.writeFileSync(path.join(factory, "settings.json"), JSON.stringify({ customModels: [
  { model: "claude-haiku-5-5", displayName: "Haiku BYOK", baseUrl: "https://api.anthropic.com", apiKey: "${ANTHROPIC_API_KEY}", provider: "anthropic" },
] }));

const A = "9f09daf2-a850-4ac7-ad3b-e572678e537a", F = "bc91ea3c-3b5a-4deb-ace7-c9e6d5bd7380";
const P = "5aa4cf90-810a-4ac7-b439-e6eb9d91b4a3", C = "c2516e63-e8a7-415c-b018-0af4f952d489";
const history = [
  msg("context-4319a82d", "2026-12-02T12:29:50.772Z", "user", [text("<system-reminder>\ntools…</system-reminder>")], { visibility: "llm_only" }),
  msg("4319a82d", "2026-12-02T12:29:50.777Z", "user", [text("Create notes.txt containing hi, then read it back and tell me its contents.")]),
  msg("4172cae2", "2026-12-02T12:29:51.610Z", "assistant", [toolUse("call_53cd_0", "Create")]),
  msg("92a46438", "2026-12-02T12:29:51.623Z", "user", [toolResult("call_53cd_0")]),
  msg("ea86f411", "2026-12-02T12:29:52.288Z", "assistant", [toolUse("call_cef8_0", "Read")]),
  msg("dc0567cc", "2026-12-02T12:29:52.294Z", "user", [toolResult("call_cef8_0")]),
  msg("596d58a1", "2026-12-02T12:29:52.911Z", "assistant", [text("It contains hi.")]),
  { type: "agent_turn_outcome", turnId: "4319a82d", reason: "completed", resultKind: "text" },
  msg("e4c03e91", "2026-12-02T12:30:16.468Z", "user", [text("Now append a line saying bye to notes.txt.")]),
  msg("6953d32c", "2026-12-02T12:30:18.094Z", "assistant", [{ type: "thinking", thinking: "…" }, toolUse("call_e684_1", "Edit"), toolUse("call_e684_2", "Read")]),
  msg("2f1b5591", "2026-12-02T12:30:18.102Z", "user", [toolResult("call_e684_1"), toolResult("call_e684_2")]),
  msg("4f37f509", "2026-12-02T12:30:18.754Z", "assistant", [text("Added bye.")]),
];
write(A, [{ type: "session_start", id: A, version: 2, cwd: "/work/notes" }, ...history],
  { model: M, tokenUsage: usage(14, 522, 14834, 57436, 102), inclusiveTokenUsage: usage(14, 522, 14834, 57436, 102) });
// fork: history copied verbatim up to forkedAtMessageId, then one new turn; tokenUsage covers only the new turn
write(F, [{ type: "session_start", id: F, version: 2, cwd: "/work/notes", parent: A, forkedAtMessageId: "4f37f509" }, ...history,
  msg("a0b45d08", "2026-12-02T12:30:18.975Z", "user", [text("What is in notes.txt now?")]),
  msg("12215cfc", "2026-12-02T12:30:20.539Z", "assistant", [{ type: "thinking", thinking: "…" }, text("hi and bye")]),
], { model: M, tokenUsage: usage(4, 119, 75, 14834, 75) });
// a session that called a subagent: its tokenUsage excludes the child's, inclusiveTokenUsage adds it
write(P, [{ type: "session_start", id: P, version: 2, cwd: "/work/notes" },
  msg("d61f46b2", "2026-12-02T12:31:01.647Z", "user", [text("Spawn an explorer subagent that lists the files in this folder.")]),
  msg("0b026917", "2026-12-02T12:31:04.734Z", "assistant", [text("Using Task."), toolUse("call_452b_2", "Task")]),
  msg("e5f67fcc", "2026-12-02T12:31:04.957Z", "user", [toolResult("call_452b_2")]),
  msg("task-completion:159a0981", "2026-12-02T12:31:06.652Z", "user", [text("Background task completed.\ntask_id: c2516e63")], { visibility: "llm_only" }),
  msg("3debe85e", "2026-12-02T12:31:07.471Z", "assistant", [text("One file: notes.txt.")]),
], { model: M, tokenUsage: usage(10, 695, 16406, 31507, 376),
  childInclusiveTokenUsageBySessionId: { [C]: usage(6, 74, 10469, 10299, 0) }, inclusiveTokenUsage: usage(16, 769, 26875, 41806, 376) });
write(C, [{ type: "session_start", id: C, version: 2, cwd: "/work/notes", callingSessionId: P, callingToolUseId: "call_452b_2" },
  msg("b13ef569", "2026-12-02T12:31:04.995Z", "user", [text("# Task Tool Invocation\n\nSubagent type: explorer")]),
  msg("fb1f4e6e", "2026-12-02T12:31:05.731Z", "assistant", [text("Listing."), toolUse("call_ceeb_1", "LS")]),
], { model: M, tokenUsage: usage(6, 74, 10469, 10299, 0) });

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.FACTORY_HOME_OVERRIDE;
const factoryCollector = await import("../src/collectors/factory.js");

test("factory: per-session totals, forks counted once, subagents credited to the caller", async () => {
  const usageRows = [], prompts = [], tools = [];
  const r = await factoryCollector.collect({ usage: (e) => usageRows.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 4);
  const row = (session, input) => usageRows.find((u) => u.session === session && u.input === input);
  assert.equal(usageRows.length, 4);
  assert.deepEqual([row(A, 14).cacheRead, row(A, 14).cacheWrite, row(A, 14).output], [57436, 14834, 522]); // thinking is inside output
  assert.equal(row(A, 14).ts, Date.parse("2026-12-02T12:29:51.610Z"));
  assert.equal(row(F, 4).ts, Date.parse("2026-12-02T12:30:20.539Z"));                                  // the fork's own first reply
  assert.equal(row(P, 6).cacheWrite, 10469);                                                            // child session's own total
  assert.ok(usageRows.every((u) => u.model === "claude-haiku-5-5" && u.cwd === "/work/notes"));
  const total = usageRows.reduce((s, u) => s + u.input + u.cacheRead + u.cacheWrite + u.output, 0);
  assert.equal(total, (14 + 522 + 14834 + 57436) + (4 + 119 + 75 + 14834) + (16 + 769 + 26875 + 41806));
  assert.deepEqual(prompts.map((p) => `${p.session} ${p.text}`).sort(), [
    `${A} Create notes.txt containing hi, then read it back and tell me its contents.`,
    `${A} Now append a line saying bye to notes.txt.`,
    `${P} Spawn an explorer subagent that lists the files in this folder.`,
    `${F} What is in notes.txt now?`,
  ].sort());
  assert.deepEqual(tools.map((t) => t.name).sort(), ["Create", "Edit", "LS", "Read", "Read", "Task"]);
});
