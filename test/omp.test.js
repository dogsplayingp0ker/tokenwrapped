// node --test test/
// Fixture-based check of the omp / pi session reader: forks that copy history, subagents (nested), side-call
// model_usage lines and injected user content. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-omp-"));
const proj = path.join(home, ".omp", "agent", "sessions", "-work-site");
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const msg = (id, m, message) => ({ type: "message", id, parentId: null, timestamp: T(m), message });
const usage = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite });
const userText = (text, extra = {}) => ({ role: "user", content: [{ type: "text", text }], attribution: "user", ...extra });

const A = "01aaaaaa-0000-7000-8000-000000000001", F = "01aaaaaa-0000-7000-8000-000000000002";
const u1 = msg("u1", 1, userText("build me a landing page"));
const a1 = msg("a1", 2, { role: "assistant", model: "claude-opus-5-5", provider: "anthropic", usage: usage(10, 200, 5000, 300),
  content: [{ type: "thinking", thinking: "…" }, { type: "toolCall", id: "t1", name: "bash", arguments: {} }, { type: "toolCall", id: "t2", name: "read", arguments: {} }] });
fs.mkdirSync(path.join(proj, `${T(0).replace(/:/g, "-")}_${A}`, "Builder"), { recursive: true });
fs.writeFileSync(path.join(proj, `${T(0).replace(/:/g, "-")}_${A}.jsonl`), jl([
  { type: "title", v: 1, title: "Landing page" },
  { type: "session", version: 3, id: A, timestamp: T(0), cwd: "/work/site" },
  { type: "custom_message", customType: "eager-task-prelude", content: "<system-reminder>delegate</system-reminder>", timestamp: T(1) },
  u1, a1,
  msg("tr1", 3, { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] }),
  msg("u2", 4, userText('<file name="/work/site/shot.png"></file>\nmake the header blue')),
  msg("u3", 5, userText("<system-reminder>injected</system-reminder>")),
  msg("bx", 5, { role: "bashExecution", command: "ls" }),
  { type: "model_usage", id: "mu1", parentId: "a1", timestamp: T(6), purpose: "title", provider: "openrouter",
    model: "~typesafe/jev-latest", usage: usage(500, 20, 0, 0) },
  msg("a2", 7, { role: "assistant", model: "openai/gpt-6.1-sol", usage: usage(40, 60, 900, 0), content: [{ type: "text", text: "done" }] }),
]));
// fork: copies u1/a1 verbatim, then a new prompt; an unrelated entry reuses id "a1" at another time (id collision)
fs.writeFileSync(path.join(proj, `${T(8).replace(/:/g, "-")}_${F}.jsonl`), jl([
  { type: "session", version: 3, id: F, timestamp: T(8), cwd: "/work/site", parentSession: A },
  u1, a1,
  msg("u4", 9, userText("now the footer", { steering: true })),
  msg("a1", 10, { role: "assistant", model: "claude-opus-5-5", usage: usage(1, 2, 0, 0), content: [] }),
]));
// subagent and a nested sub-subagent: brief is not a prompt; tokens count toward parent session A and its cwd
const sub = path.join(proj, `${T(0).replace(/:/g, "-")}_${A}`);
fs.writeFileSync(path.join(sub, "Builder.jsonl"), jl([
  { type: "title", v: 1, title: "" },
  { type: "session", version: 3, id: "sub-1", timestamp: T(11), cwd: "/tmp/worktree-x", parentSession: A },
  msg("s1", 11, userText("You are a builder. Write index.html", { attribution: "agent" })),
  msg("s2", 12, { role: "assistant", model: "claude-sonnet-5-5", usage: usage(7, 70, 700, 0), content: [{ type: "toolCall", id: "t3", name: "write" }] }),
]));
fs.writeFileSync(path.join(sub, "Builder", "Builder.Check.jsonl"), jl([
  { type: "session", version: 3, id: "sub-2", timestamp: T(13), cwd: "/work/site" },
  msg("n1", 13, userText("check it", { attribution: "user" })),
  msg("n2", 14, { role: "assistant", model: "claude-haiku-5-5", usage: usage(3, 30, 0, 0), content: [] }),
]));
// pi: same format, no attribution field
const piDir = path.join(home, ".pi", "agent", "sessions", "--work-cli--");
fs.mkdirSync(piDir, { recursive: true });
fs.writeFileSync(path.join(piDir, `x_01bbbbbb-0000-7000-8000-000000000003.jsonl`), jl([
  { type: "session", version: 3, id: "pi-1", timestamp: T(20), cwd: "/work/cli" },
  msg("p1", 21, { role: "user", content: [{ type: "text", text: "where is the keychain?" }] }),
  msg("p2", 22, { role: "assistant", model: "deepseek-v4-pro", usage: { ...usage(100, 50, 400, 0), reasoning: 30 }, content: [] }),
]));

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.PI_CODING_AGENT_DIR;
const omp = await import("../src/collectors/omp.js");

async function run(collector) {
  const usage = [], prompts = [], tools = [];
  const r = await collector.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  return { r, usage, prompts, tools };
}

test("omp: dedupes copied history, keeps id collisions, splits tokens, credits subagents to the parent", async () => {
  const { r, usage, prompts, tools } = await run(omp);
  assert.equal(r.files, 4);
  const by = (model, input) => usage.find((u) => u.model === model && (input == null || u.input === input));
  assert.equal(usage.length, 6); // a1, mu1, a2, colliding a1, s2, n2
  assert.deepEqual([by("claude-opus-5-5", 10).input, by("claude-opus-5-5", 10).cacheRead, by("claude-opus-5-5", 10).cacheWrite, by("claude-opus-5-5", 10).output], [10, 5000, 300, 200]);
  assert.equal(by("claude-opus-5-5", 10).session, A);
  assert.equal(by("claude-opus-5-5", 1).session, F);
  assert.equal(by("jev-latest").input, 500);
  assert.equal(by("gpt-6.1-sol").cacheRead, 900);
  for (const m of ["claude-sonnet-5-5", "claude-haiku-5-5"]) {
    assert.equal(by(m).session, A);
    assert.equal(by(m).cwd, "/work/site");
  }
  assert.deepEqual(tools.map((t) => t.name).sort(), ["bash", "read", "write"]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["build me a landing page", "make the header blue", "now the footer"]);
  assert.equal(prompts.find((p) => p.text === "now the footer").session, F);
});

test("pi: reads ~/.pi with the same parser", async () => {
  const { r, usage, prompts } = await run(omp.pi);
  assert.equal(omp.pi.id, "pi");
  assert.equal(r.files, 1);
  assert.deepEqual(usage.map((u) => [u.model, u.input, u.cacheRead, u.output, u.session, u.cwd]), [["deepseek-v4-pro", 100, 400, 50, "pi-1", "/work/cli"]]);
  assert.deepEqual(prompts.map((p) => p.text), ["where is the keychain?"]);
});
