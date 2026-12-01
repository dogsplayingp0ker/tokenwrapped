// node --test test/
// Fixture-based check of the Gemini CLI reader: current .jsonl (with replacement, rewind, patch, subagent)
// and legacy .json. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-gemini-"));
const chats = path.join(home, ".gemini", "tmp", "abc123hash", "chats");
fs.mkdirSync(path.join(chats, "parentsess"), { recursive: true });
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

// current format: metadata, user msg, gemini msg without tokens, same id again WITH tokens (replacement),
// a message that gets rewound away, a $set and a $patch.
fs.writeFileSync(path.join(chats, `session-${Y}-06-01T10-00-aaaaaaaa.jsonl`), jl([
  { sessionId: "sess-a", projectHash: "abc123hash", startTime: T(0), lastUpdated: T(0), kind: "main" },
  { id: "u1", timestamp: T(1), type: "user", content: [{ text: "build me a landing page" }] },
  { id: "g1", timestamp: T(2), type: "gemini", content: "ok", model: "gemini-3-pro" },
  { id: "g1", timestamp: T(2), type: "gemini", content: "ok", model: "gemini-3-pro",
    tokens: { input: 1000, output: 200, cached: 600, thoughts: 50, tool: 10, total: 1260 }, toolCalls: [{ id: "t1", name: "write_file" }] },
  { id: "u2", timestamp: T(3), type: "user", content: "scrap that" },
  { id: "g2", timestamp: T(4), type: "gemini", model: "gemini-3-pro", tokens: { input: 9999, output: 9999, cached: 0 } },
  { $rewindTo: "u2" },
  { $set: { lastUpdated: T(5), summary: "landing page" } },
  { $patch: { updates: [{ id: "g1", content: "patched" }] } },
]));
// subagent session (one folder deeper)
fs.writeFileSync(path.join(chats, "parentsess", "sub-1.jsonl"), jl([
  { sessionId: "sub-1", startTime: T(6), kind: "subagent" },
  { id: "s1", timestamp: T(7), type: "gemini", model: "gemini-3-flash", tokens: { input: 300, output: 30, cached: 0 } },
]));
// legacy format
fs.writeFileSync(path.join(chats, "session-legacy.json"), JSON.stringify({
  sessionId: "sess-legacy", startTime: T(8),
  messages: [{ id: "l1", timestamp: T(9), type: "user", content: "hello" },
             { id: "l2", timestamp: T(10), type: "gemini", model: "gemini-2.5-pro", tokens: { input: 100, output: 20, cached: 0, thoughts: 5 } }],
}));

process.env.HOME = home; // util.js reads HOME at import time
const { collect, replayJsonl } = await import("../src/collectors/gemini.js");

test("replay applies replacement, rewind and patch", async () => {
  const conv = await replayJsonl(path.join(chats, `session-${Y}-06-01T10-00-aaaaaaaa.jsonl`));
  assert.equal(conv.sessionId, "sess-a");
  assert.deepEqual(conv.messages.map((m) => m.id), ["u1", "g1"]);
  assert.equal(conv.messages[1].tokens.input, 1000);
  assert.equal(conv.messages[1].content, "patched");
  assert.equal(conv.summary, "landing page");
});

test("collect emits exact usage, prompts and tools across all formats", async () => {
  const usage = [], prompts = [], tools = [];
  await collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e), session: () => {} });
  const byModel = Object.fromEntries(usage.map((u) => [u.model, u]));
  assert.equal(usage.length, 3);
  // gemini-3-pro: fresh input = 1000 - 600 cached + 10 tool-prompt; output = 200 + 50 thoughts
  assert.deepEqual([byModel["gemini-3-pro"].input, byModel["gemini-3-pro"].cacheRead, byModel["gemini-3-pro"].output], [410, 600, 250]);
  assert.equal(byModel["gemini-3-flash"].input, 300);
  assert.equal(byModel["gemini-2.5-pro"].output, 25);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["build me a landing page", "hello"]);
  assert.deepEqual(tools.map((t) => t.name), ["write_file"]);
});
