// node --test test/
// Fixture-based check of the Grok Build reader. Files are trimmed copies of sessions grok 1.0.98 wrote in a lab run
// (BYOK Claude Haiku): a resumed session, a --fork-session copy of it, and a session that spawned a subagent.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-grok-"));
const cwdDir = path.join(home, ".grok", "sessions", encodeURIComponent("/work/notes"));
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const MODEL = "claude-haiku-5-5";
const counter = (input, cacheRead, cacheWrite, output, calls) => ({
  inputTokens: input + cacheRead + cacheWrite, outputTokens: output, cachedReadTokens: cacheRead, cacheCreationTokens: cacheWrite,
  reasoningTokens: 0, totalTokens: input + cacheRead + cacheWrite + output, modelCalls: calls,
});
const turn = (turnNumber, endedAt, c) => ({ turnNumber, endedAt, ...c, primaryModelId: MODEL, modelUsage: { [MODEL]: c } });
const update = (sid, us, update, meta) => ({ timestamp: Math.floor(us / 1e6), timestamp_us: us, method: "session/update",
  params: { sessionId: sid, update, _meta: meta } });
const promptChunk = (sid, us, eventId, ms, text, promptIndex) =>
  update(sid, us, { sessionUpdate: "user_message_chunk", content: { type: "text", text }, _meta: { modelId: MODEL, promptIndex } }, { eventId, agentTimestampMs: ms });
const toolCall = (sid, us, eventId, ms, toolCallId, name) =>
  update(sid, us, { sessionUpdate: "tool_call", toolCallId, title: name, _meta: { "x.ai/tool": { version: 1, name, kind: "execute" } } }, { eventId, agentTimestampMs: ms });
function session(sid, { summary, turns, updates, subagents = [] }) {
  const dir = path.join(cwdDir, sid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ info: { id: sid, cwd: "/work/notes" }, chat_format_version: 1, ...summary }, null, 2));
  const total = turns.reduce((s, t) => s + t.totalTokens, 0);
  fs.writeFileSync(path.join(dir, "usage.json"), JSON.stringify({ sessionId: sid, session: { totalTokens: total, primaryModelId: MODEL }, turns }, null, 2));
  fs.writeFileSync(path.join(dir, "updates.jsonl"), jl(updates));
  for (const meta of subagents) {
    fs.mkdirSync(path.join(dir, "subagents", meta.child_session_id), { recursive: true });
    fs.writeFileSync(path.join(dir, "subagents", meta.child_session_id, "meta.json"), JSON.stringify(meta, null, 2));
  }
}

const A = "01a236c0-4ad9-7140-a5d8-d925c3855341", F = "01a236c1-42db-75e0-ba6e-9ba51f3648d0";
const P = "01a236c0-bbbc-7f10-843a-a66463d7d932", C = "01a236c0-c6c1-7ea3-9c94-0343d78e3940";
const aTurns = [
  turn(1, "2026-12-02T12:35:04.577463797+00:00", counter(6, 16615, 16774, 189, 2)),
  turn(2, "2026-12-02T12:35:29.491833461+00:00", counter(6, 33627, 246, 186, 2)),
];
const aUpdates = (sid, us) => [
  promptChunk(sid, us, `${A}-2`, 1796214902021, "Create notes.txt containing hi, then read it back and tell me its contents.", 0),
  toolCall(sid, us + 1, `${A}-5`, 1796214903110, "toolu_01KHFstNErFSMyhN9YhGoDDG", "run_terminal_command"),
  promptChunk(sid, us + 2, `${A}-4`, 1796214927852, "Now append a line saying bye to notes.txt and show the file.", 1),
  toolCall(sid, us + 3, `${A}-7`, 1796214928768, "toolu_017ZSDELPBQCed1KDNwX1UzQ", "run_terminal_command"),
];
session(A, { summary: { created_at: "2026-12-02T12:35:01.499337920Z", session_kind: "headless" }, turns: aTurns, updates: aUpdates(A, 1796214902033536) });
// the fork copies every turn and update (rewriting timestamp_us), then adds its own turn
session(F, {
  summary: { created_at: "2026-12-02T12:36:04.900000000Z", session_kind: "headless", parent_session_id: A },
  turns: [...aTurns, turn(3, "2026-12-02T12:36:06.432008381+00:00", counter(4, 0, 17311, 171, 1))],
  updates: [...aUpdates(F, 1796214964957855),
    promptChunk(F, 1796214965068146, `${F}-4`, 1796214965064, "What does notes.txt contain now? Answer from memory, no tools.", 2)],
});
// parent's usage already includes the subagent's two model calls
session(P, {
  summary: { created_at: "2026-12-02T12:35:30.421796420Z", session_kind: "headless" },
  turns: [turn(1, "2026-12-02T12:35:36.344226173+00:00", counter(12, 28095, 28525, 274, 4))],
  updates: [promptChunk(P, 1796214931078000, `${P}-2`, 1796214931078, "Spawn one explore subagent to list the files in this folder.", 0),
    toolCall(P, 1796214933182000, `${P}-5`, 1796214933182, "toolu_01346D4dsWTdyRxC1etSeD9e", "spawn_subagent")],
  subagents: [{ subagent_id: C, parent_session_id: P, child_session_id: C, subagent_type: "general-purpose", status: "completed" }],
});
session(C, {
  summary: { created_at: "2026-12-02T12:35:33.286008588Z", session_kind: "subagent", agent_name: "general-purpose" },
  turns: [turn(1, "2026-12-02T12:35:34.869181005+00:00", counter(6, 11458, 11606, 65, 2))],
  updates: [promptChunk(C, 1796214933620374, `${C}-2`, 1796214933610, "List the files in the folder /work/notes.", 0),
    toolCall(C, 1796214934371204, `${C}-11`, 1796214934362, "toolu_01FqGvYj4NZR4Zx4Jz5TPUeG", "list_dir")],
});

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.GROK_HOME;
const grok = await import("../src/collectors/grok.js");

test("grok: per-turn usage without cache double count, forks deduped, subagents folded into the parent", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await grok.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 4);
  assert.deepEqual(usage.map((u) => [u.session, u.input, u.cacheRead, u.cacheWrite, u.output]).sort(), [
    [A, 6, 16615, 16774, 189], [A, 6, 33627, 246, 186], [P, 12, 28095, 28525, 274], [F, 4, 0, 17311, 171],
  ].sort());
  assert.ok(usage.every((u) => u.model === MODEL && u.cwd === "/work/notes"));
  assert.equal(usage.find((u) => u.session === F).ts, Date.parse("2026-12-02T12:36:06.432Z"));
  assert.deepEqual(prompts.map((p) => `${p.session} ${p.text}`).sort(), [
    `${A} Create notes.txt containing hi, then read it back and tell me its contents.`,
    `${A} Now append a line saying bye to notes.txt and show the file.`,
    `${F} What does notes.txt contain now? Answer from memory, no tools.`,
    `${P} Spawn one explore subagent to list the files in this folder.`,
  ].sort());
  assert.equal(prompts.find((p) => p.text.startsWith("Create")).ts, 1796214902021);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["list_dir", "run_terminal_command", "run_terminal_command", "spawn_subagent"]);
});
