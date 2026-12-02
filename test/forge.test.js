// node --test test/
// Fixture-based check of the Forge reader: rows trimmed from a real ~/.forge/.forge.db (forge 2.13.21) with a Task
// subagent, a resumed conversation and a `forge conversation clone` that was continued. Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-forge-"));
fs.mkdirSync(path.join(home, ".forge"));
const db = new DatabaseSync(path.join(home, ".forge", ".forge.db"));
db.exec(`CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY NOT NULL, title TEXT, workspace_id BIGINT NOT NULL,
  context TEXT, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP, metrics TEXT)`);

const M = "claude-haiku-5-5";
const n = (actual) => ({ actual });
const usage = (prompt, completion, cached) => ({ prompt_tokens: n(prompt), completion_tokens: n(completion), total_tokens: n(prompt + completion), cached_tokens: n(cached) });
const sys = { message: { text: { role: "System", content: "<system_information>\n<operating_system>linux</operating_system>\n<current_working_directory>/lab/work/forge</current_working_directory>\n</system_information>", model: M } } };
const user = (text, day = "2026-12-02", tag = "task") => ({ message: { text: { role: "User", content: `<${tag}>${text}</${tag}>\n<system_date>${day}</system_date>\n`, raw_content: { Text: text }, model: M } } });
const asst = (content, u, tools = []) => ({ message: { text: { role: "Assistant", content, ...(tools.length ? { tool_calls: tools.map((name, i) => ({ name, call_id: `toolu_${i}`, arguments: {} })) } : {}), model: M } }, usage: u });
const tool = (name, values) => ({ message: { tool: { name, call_id: "toolu_0", output: { is_error: false, values } } } });
const row = (id, created, updated, ctx) => db.prepare("insert into conversations (conversation_id, workspace_id, context, created_at, updated_at) values (?, -1, ?, ?, ?)")
  .run(id, JSON.stringify({ conversation_id: id, ...ctx }), created, updated);

const P = "752d6e41-19b4-4458-8513-2595f95e87c7", C = "1456f277-6179-4115-8399-1f40d747aa87";
row(P, "2026-12-02 12:35:41.225646800", "2026-12-02 12:35:46.173781511", { messages: [sys,
  user("Delegate this to a subagent using your task tool (agent forge): count the lines in notes.txt. Then report the answer."),
  asst("", usage(17458, 178, 17321), ["Task"]),
  tool("Task", [{ aI: { value: "<task_completed>…</task_completed>", conversation_id: C } }]),
  asst("The subagent reports that `notes.txt` contains **1 line**.", usage(17861, 66, 17454))] });
row(C, "2026-12-02 12:35:42.722468634", "2026-12-02 12:35:45.256449218", { initiator: "agent", messages: [sys,
  user("Count the number of lines in the file notes.txt located in the current working directory /lab/work/forge."),
  asst("", usage(17523, 196, 17321), ["shell", "Read"]),
  tool("shell", [{ text: "<shell_output>1 notes.txt</shell_output>" }]),
  asst("**`notes.txt` contains 1 line.**", usage(17967, 141, 17519))] });
// resumed: the second turn is on another day, which the row's updated_at falls on
const R = "a324c449-1eda-4c62-bcbb-5b4956d2877d";
row(R, "2026-12-02 12:35:25.559527667", "2026-12-03 12:00:00.000000000", { messages: [sys,
  user("What is 2+2? Answer in one word."), asst("Four", usage(17433, 4, 17429)),
  user("And 3+3? one word.", "2026-12-03", "feedback"), asst("Six", usage(17475, 4, 17429)),
  // a compaction summary: no model, carries the summed usage of what it replaced
  { message: { text: { role: "User", content: "<summary>…</summary>" } }, usage: usage(100, 10, 0) }] });
// clone (same created_at) continued with one more turn; its copied prefix must not count twice
const O = "9dc79b86-c9c2-4932-bf22-5bf552d49f0f", K = "6ba1f5c1-84f1-4d84-8a5d-2f6521207e9c";
const shared = [sys, user("Read notes.txt with your read tool and tell me its contents."), asst("", usage(17439, 61, 17321), ["Read"]),
  tool("Read", [{ text: "<file path=\"/lab/work/forge/notes.txt\">hello</file>" }]), asst("The contents of `notes.txt` are: hello", usage(17566, 31, 17435))];
row(O, "2026-12-02 12:35:30.207630295", "2026-12-02 12:35:31.774954670", { messages: shared });
row(K, "2026-12-02 12:35:30.207630295", "2026-12-02 12:52:11.354607344", { messages: [...shared,
  user("What is 4+4? one word, no tools.", "2026-12-02", "feedback"), asst("Eight", usage(17642, 5, 0))] });
db.close();

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.FORGE_CONFIG;
const forge = await import("../src/collectors/forge.js");

test("forge: splits cache, folds subagents into the root, skips clone copies, dates turns", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await forge.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 5);
  const of = (s) => usage.filter((u) => u.session === s);
  const sum = (list, k) => list.reduce((a, u) => a + u[k], 0);
  // `forge conversation info` for the parent and the child: 35,319 / 34,775 cached / 244 and 35,490 / 34,840 / 337
  assert.deepEqual([sum(of(P), "input"), sum(of(P), "cacheRead"), sum(of(P), "output")], [(35319 - 34775) + (35490 - 34840), 34775 + 34840, 244 + 337]);
  assert.ok(usage.every((u) => u.cwd === "/lab/work/forge" && u.model === M && u.cacheWrite === 0));
  assert.equal(of(C).length, 0);
  // clone: 52,647 / 34,756 / 97 in `forge conversation info`, of which the copied prefix is the original's
  assert.deepEqual(of(K).map((u) => [u.input, u.output]), [[17642, 5]]);
  assert.equal(of(O).length, 2);
  const [, six, summary] = of(R);
  assert.equal(six.ts, Date.parse("2026-12-03T12:00:00Z"));
  assert.equal(summary.model, M);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["And 3+3? one word.", "Delegate this to a subagent using your task tool (agent forge): count the lines in notes.txt. Then report the answer.",
    "Read notes.txt with your read tool and tell me its contents.", "What is 2+2? Answer in one word.", "What is 4+4? one word, no tools."]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["Read", "Read", "Task", "shell"]);
});
