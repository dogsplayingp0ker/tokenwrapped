// node --test test/
// Fixture-based check of the pi/omp forks: Prime Agent's flat sessions and RLM children, Senpi/OmO spawnedBy children,
// Kimchi sibling sub-agents, Gajae-Code's v2-<digest> layout. Rows are trimmed from real sessions recorded with each
// harness (Kimchi: from its source). Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-pi-family-"));
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const write = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, jl(rows)); };
const msg = (id, m, message) => ({ type: "message", id, parentId: null, timestamp: T(m), message });
const usage = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite });
const user = (text, extra = {}) => ({ role: "user", content: [{ type: "text", text }], ...extra });
const reply = (u, tools = [], model = "claude-haiku-5-5") => ({
  role: "assistant", provider: "anthropic", model, usage: u, stopReason: tools.length ? "toolUse" : "stop",
  content: [{ type: "text", text: "ok" }, ...tools.map((name, i) => ({ type: "toolCall", id: `toolu_${i}`, name, arguments: {} }))],
});

// ---- Prime Agent ----
const P = path.join(home, ".prime", "agent");
const PA = "01a236c5-2858-705c-8469-0acf878c6034", PF = "01a236c6-ba71-774f-92dc-cca68eac735e";
const PC = "01a236c5-d282-7296-88a7-c074acee12e7", PG = "01a236c5-ffff-7296-88a7-c074acee12e8";
const pu1 = msg("00505dfa", 1, user("Say hi in 3 words."));
const pa1 = msg("8fbea02d", 2, reply(usage(4, 10, 0, 14260)));
write(path.join(P, "sessions", `${PA}.jsonl`), [
  { type: "session", version: 3, id: PA, timestamp: T(0), cwd: "/work/prime", rlmDepth: 0 },
  { type: "model_change", provider: "anthropic", modelId: "claude-haiku-5-5", id: "67cf69f4", parentId: null, timestamp: T(0) },
  { type: "custom_message", customType: "harness_digest", content: "[harness-digest]", display: false, id: "c1", parentId: null, timestamp: T(1) },
  pu1, pa1,
  msg("ea224a31", 3, user("compute 6*7")),
  msg("5f45065e", 4, reply(usage(4, 53, 14260, 37), ["python_repl"])),
  msg("9b6a1808", 4, { role: "toolResult", toolCallId: "toolu_0", toolName: "python_repl", content: [{ type: "text", text: "42\n" }] }),
  { type: "custom", customType: "model_usage", id: "mu1", parentId: null, timestamp: T(5),
    data: { purpose: "side_question", provider: "anthropic", modelId: "claude-haiku-5-5", usage: usage(100, 20, 0, 0) } },
  { type: "compaction", id: "cp1", parentId: null, timestamp: T(6), summary: "…", firstKeptEntryId: "ea224a31", tokensBefore: 14000,
    usage: usage(9000, 400, 0, 0) },
]);
fs.writeFileSync(path.join(P, "sessions", `${PA}.info-cache.json`), "{}");
// fork: copies the first exchange verbatim, then a new turn
write(path.join(P, "sessions", `${PF}.jsonl`), [
  { type: "session", version: 3, id: PF, timestamp: T(7), cwd: "/work/prime", parentSession: path.join(P, "sessions", `${PA}.jsonl`), rlmDepth: 0 },
  pu1, pa1,
  msg("f83284a2", 8, user("Now say bye in one word.")),
  msg("451a7413", 9, reply(usage(4, 5, 696, 14027))),
]);
// rlm.spawn child and grandchild: tokens go to the root session, briefs are never prompts
const art = path.join(P, "session-artifacts");
write(path.join(art, PA, "semantic-edges.jsonl"), [{ type: "session_registered", session_id: PA }]);
write(path.join(art, PA, "sub-225ad325", `${PC}.jsonl`), [
  { type: "session", version: 3, id: PC, timestamp: T(10), cwd: "/work/prime", parentSession: path.join(P, "sessions", `${PA}.jsonl`), rlmDepth: 1 },
  { type: "custom_message", customType: "rlm_task", content: "Reply with the single word ok.", id: "b1", parentId: null, timestamp: T(10) },
  msg("6f4909a3", 11, reply(usage(4, 79, 696, 12894), ["python_repl"])),
]);
write(path.join(art, PC, "sub-0000aaaa", `${PG}.jsonl`), [
  { type: "session", version: 3, id: PG, timestamp: T(12), cwd: "/work/prime", parentSession: path.join(art, PA, "sub-225ad325", `${PC}.jsonl`), rlmDepth: 2 },
  msg("g1", 12, user("brief from the child")),
  msg("g2", 13, reply(usage(1, 2, 3, 4), [], "deepseek-v4-flash")),
]);

// ---- Senpi + OmO ----
const S = path.join(home, ".senpi", "agent", "sessions", "--work-senpi--");
const SA = "01a236c2-efb0-74d3-bc07-f63c902df690", SC = "01a236c3-e588-7f19-8757-984770132207";
write(path.join(S, `x_${SA}.jsonl`), [
  { type: "session", version: 3, id: SA, timestamp: T(20), cwd: "/work/senpi" },
  { type: "custom", customType: "session-lifecycle", data: { state: "running", role: "root", rootSessionId: SA }, id: "l1", parentId: null, timestamp: T(20) },
  { type: "custom_message", customType: "environment-context", content: "<environment_context></environment_context>", display: false, id: "e1", parentId: null, timestamp: T(20) },
  msg("a8d5cc41", 21, user("Say hi in 3 words.")),
  msg("daeff403", 22, reply({ ...usage(4, 42, 0, 15625), cacheWrite1h: 0, reasoning: 0 })),
  msg("400218cd", 23, user("Use the bash tool to run: echo pong.")),
  msg("86bb84a2", 24, reply({ ...usage(4, 194, 15625, 67), reasoning: 29 }, ["eval"])),
]);
write(path.join(S, `y_${SC}.jsonl`), [
  { type: "session", version: 3, id: SC, timestamp: T(25), cwd: "/work/senpi", spawnedBy: { parentSessionId: SA, rootSessionId: SA, taskId: "task-1" } },
  msg("s1", 25, user("You are a sub-agent. Reply with the word ok.")),
  msg("s2", 26, reply(usage(4, 6, 15924, 15))),
]);
write(path.join(S, `x_${SA}-artifacts`, "memory", "notes.json"), []);
write(path.join(home, ".omo", "agent", "sessions", "--work-omo--", "z_01a236cd-25dd-7378-8526-7e544832d52a.jsonl"), [
  { type: "session", version: 3, id: "01a236cd-25dd-7378-8526-7e544832d52a", timestamp: T(30), cwd: "/work/omo" },
  msg("o1", 30, user("Say hi in 3 words.")),
  msg("o2", 31, reply(usage(4, 225, 0, 29807))),
]);

// ---- Kimchi (format from source: sub-agent header + kimchi:subagent-session marker) ----
const K = path.join(home, ".config", "kimchi", "harness", "sessions", "--work-k--");
const KA = "019a0000-0000-7000-8000-00000000000a", KC = "019a0000-0000-7000-8000-00000000000c", KF = "019a0000-0000-7000-8000-00000000000f";
write(path.join(K, `a_${KA}.jsonl`), [
  { type: "session", version: 3, id: KA, timestamp: T(40), cwd: "/work/k" },
  msg("k1", 40, user("refactor the parser")),
  msg("k2", 41, reply(usage(50, 60, 700, 80), ["Agent"], "kimi-k2.6")),
]);
write(path.join(K, `b_${KC}.jsonl`), [
  { type: "session", version: 3, id: KC, timestamp: T(42), cwd: "/work/k", parentSession: path.join(K, `a_${KA}.jsonl`) },
  { type: "custom", id: "m1", parentId: null, timestamp: T(42), customType: "kimchi:subagent-session", data: { type: "Explore" } },
  msg("c1", 42, user("Explore the parser module")),
  msg("c2", 43, reply(usage(5, 6, 7, 8), ["read"], "kimi-k2.6")),
]);
// a fork also names parentSession but has no marker: its own session, its prompts count
write(path.join(K, `c_${KF}.jsonl`), [
  { type: "session", version: 3, id: KF, timestamp: T(44), cwd: "/work/k", parentSession: path.join(K, `a_${KA}.jsonl`) },
  msg("f1", 44, user("try another approach")),
  msg("f2", 45, reply(usage(1, 1, 1, 1), [], "kimi-k2.6")),
]);

// ---- Gajae-Code: omp format under v2-<digest> ----
const G = path.join(home, ".gjc", "agent", "sessions", "v2-qnegkwhvluor43zz");
const GA = "01a236c4-6ea4-7211-b0da-57020ea3ad76";
write(path.join(G, `2026-12-02T12-39-32-772Z_${GA}.jsonl`), [
  { type: "session", version: 3, id: GA, timestamp: T(50), cwd: "/work/gajae" },
  msg("c71ed11d", 51, user("Say hi in 3 words.", { attribution: "user" })),
  msg("eaf701d6", 52, reply(usage(4, 10, 0, 18550))),
  msg("275d286d", 53, user("Delegate to one subagent", { attribution: "user" })),
  msg("ed331e0d", 54, reply(usage(2, 228, 0, 24275), ["task"])),
]);
fs.writeFileSync(path.join(G, ".gjc-managed-session-scope.v2.json"), "{}");
write(path.join(G, `2026-12-02T12-39-32-772Z_${GA}`, "0-OkReply.jsonl"), [
  { type: "session", id: "01a236c4-cfe8-7103-a610-9da48f316d59", timestamp: T(55), cwd: "/work/gajae" },
  msg("83130ce8", 55, user("Complete the assignment below", { attribution: "agent" })),
  msg("8018521b", 56, reply(usage(4, 60, 0, 20380), ["yield"])),
]);

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["PRIME_AGENT_SESSION_DIR", "PRIME_AGENT_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "SENPI_CODING_AGENT_SESSION_DIR",
  "OMO_CODING_AGENT_DIR", "OMO_CODING_AGENT_SESSION_DIR", "KIMCHI_CODING_AGENT_DIR", "GJC_CODING_AGENT_DIR", "GJC_CONFIG_DIR", "XDG_DATA_HOME"]) delete process.env[k];
const fam = await import("../src/collectors/pi-family.js");

async function run(collector) {
  const usage = [], prompts = [], tools = [];
  const r = await collector.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  return { r, usage, prompts, tools };
}
const sum = (rows, f) => rows.reduce((a, u) => a + u[f], 0);

test("prime-agent: flat sessions, fork copies, side calls, compaction, RLM children credited to the root", async () => {
  const { r, usage, prompts, tools } = await run(fam.primeAgent);
  assert.equal(r.files, 4); // two sessions, child, grandchild; semantic-edges.jsonl is not a session
  assert.equal(usage.length, 7); // 8fbea02d, 5f45065e, model_usage, compaction, fork reply, child, grandchild
  assert.deepEqual(usage.map((u) => u.session).sort(), [PA, PA, PA, PA, PA, PA, PF]);
  assert.equal(sum(usage, "input"), 4 + 4 + 100 + 9000 + 4 + 4 + 1);
  assert.equal(sum(usage, "cacheWrite"), 14260 + 37 + 14027 + 12894 + 4);
  assert.equal(usage.find((u) => u.ts === Date.parse(T(13))).model, "deepseek-v4-flash");
  assert.equal(usage.find((u) => u.input === 9000).model, "claude-haiku-5-5"); // compaction falls back to the session model
  assert.deepEqual(tools.map((t) => t.name), ["python_repl", "python_repl"]);
  assert.deepEqual(prompts.map((p) => [p.session, p.text]), [[PA, "Say hi in 3 words."], [PA, "compute 6*7"], [PF, "Now say bye in one word."]]);
});

test("senpi / omo: spawnedBy children count toward the root session and never yield prompts", async () => {
  const { r, usage, prompts, tools } = await run(fam.senpi);
  assert.equal(r.files, 2);
  assert.deepEqual(usage.map((u) => [u.session, u.input, u.cacheRead, u.cacheWrite, u.output]),
    [[SA, 4, 0, 15625, 42], [SA, 4, 15625, 67, 194], [SA, 4, 15924, 15, 6]]);
  assert.deepEqual(prompts.map((p) => p.text), ["Say hi in 3 words.", "Use the bash tool to run: echo pong."]);
  assert.deepEqual(tools.map((t) => t.name), ["eval"]);
  const o = await run(fam.omo);
  assert.deepEqual(o.usage.map((u) => [u.source, u.cwd, u.cacheWrite]), [["omo", "/work/omo", 29807]]);
});

test("kimchi: marked sub-agent sessions roll up to their parent; forks stay separate", async () => {
  const { usage, prompts, tools } = await run(fam.kimchi);
  assert.deepEqual(usage.map((u) => [u.session, u.input]).sort(), [[KA, 5], [KA, 50], [KF, 1]]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["refactor the parser", "try another approach"]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["Agent", "read"]);
});

test("gajae-code: omp format under v2-<digest> dirs", async () => {
  const { r, usage, prompts, tools } = await run(fam.gajaeCode);
  assert.equal(r.files, 2);
  assert.deepEqual(usage.map((u) => [u.session, u.cwd, u.cacheWrite]),
    [[GA, "/work/gajae", 18550], [GA, "/work/gajae", 24275], [GA, "/work/gajae", 20380]]);
  assert.deepEqual(prompts.map((p) => p.text), ["Say hi in 3 words.", "Delegate to one subagent"]);
  assert.deepEqual(tools.map((t) => t.name), ["task", "yield"]);
});
