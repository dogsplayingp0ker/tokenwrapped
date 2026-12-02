// node --test test/
// Muse Code reader. Envelopes, the retained-frame first line, metadata and run events are trimmed copies of logs
// Muse Code 1.4.25 wrote with its offline echo provider; usage values, the model id and tool calls follow the shapes
// in the binary and @muse-code/sdk (no live Meta run). Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-muse-"));
const day = path.join(home, ".local", "share", "muse", "sessions", "2026", "12", "02");
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const T0 = 1796215261978979; // µs
let n = 0;
const rec = (sid, us, payload_type, payload, id = `01a236c5-0000-7000-8000-${String(++n).padStart(12, "0")}`) => ({
  schema_version: 1, id, stream: { kind: "session", id: sid }, sequence: n, recorded_at: T0 + us, record_type: "event",
  durability: "durable", causation_id: null, payload_type, payload_schema_version: 1, payload,
});
const run = (sid, us, event, id) => rec(sid, us, "runtime.session", { event, kind: "run", run_id: "01a236c5-cb51-7020-a1df-5ba7e9c4dcc9" }, id);
const meta = (sid, provider) => rec(sid, 0, "runtime.session.metadata", { kind: "metadata",
  record: { build: { semver: "1.4.25", sha: "277a7fe7b7" }, provider_id: provider, tool_surface_version: "2", workspace_root: "/work/app" } });
const frame = (sid) => ({ retained_frame: "session_permission_transaction", frame_schema_version: 1, outer_log_ordinal: 1, transaction_id: "01a236c5-c67f-7dc2-88e6-3a5708ec9abd",
  children: [{ child_index: 0, record_json: JSON.stringify(rec(sid, -1000, "runtime.session.permission_format_declared", { format: "profile_v1", schema_version: 1 })) }] });
const completed = (sid, us, usage, id) => run(sid, us, { duration_ms: 812, estimated_prompt_tokens: 9100, finish_reason: "stop", kind: "model_completed", model: "muse-spark-1.2", usage }, id);
const write = (dir, rows) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "session.jsonl"), jl(rows)); };

const A = "01a236c5-c668-76b3-94b2-d7b5a91ae834", B = "01a236ca-1a3b-7ef3-a6d0-c7cf392b3170", E = "01a236c6-0000-7000-8000-00000000000e";
const shared = completed(A, 100_000, { cached_tokens: 8000, input_tokens: 9100, output_tokens: 300, reasoning_tokens: 120 }, "01a236c5-cba5-7311-9cdb-d62cff36e488");
write(path.join(day, A), [
  frame(A), meta(A, "meta"),
  rec(A, 59_000, "runtime.user_intent.accepted", { intent_id: "x", model_messages: [{ content: [{ kind: "text", text: "fix the flaky test" }] }], semantic_kind: { kind: "chat" }, surface: "main" }),
  run(A, 76_000, { kind: "started", prompt: "fix the flaky test" }),
  run(A, 90_000, { kind: "goal_usage_attribution", record: { quantity: { input_tokens: 9100, output_tokens: 300, cached_tokens: 8000 } } }),
  shared,
  run(A, 101_000, { kind: "assistant_tool_calls_committed", tool_calls: [{ call_id: "c1", name: "shell", args: "{}" }, { call_id: "c2", name: "read_file", args: "{}" }] }),
  completed(A, 200_000, { cached_tokens: 9000, input_tokens: 9400, output_tokens: 50, reasoning_tokens: 0 }),
  run(A, 201_000, { kind: "assistant_message_committed", message_id: "fba32bad", text: "done" }),
  run(A, 300_000, { kind: "started", prompt: "<subagent_result>researcher finished</subagent_result>" }),
  rec(A, 400_000, "session.end", { kind: "session_end", record: { exit_reason: "clean", session_id: A } }),
]);
// subagent (and its own child): tokens and tools count toward A, its brief is not a prompt
write(path.join(day, A, "subagent", "01a236c5-cbbb-77c3-b04c-891b6124a7cb"), [
  frame("child"), meta("01a236c5-cbbb-77c3-b04c-891b6124a7cb", "meta"),
  run("child", 150_000, { kind: "started", prompt: "Research the crate layout" }),
  completed("child", 160_000, { cached_tokens: 0, input_tokens: 2000, output_tokens: 40, reasoning_tokens: 10 }),
  run("child", 161_000, { kind: "assistant_tool_calls_committed", tool_calls: [{ call_id: "c3", name: "grep", args: "{}" }] }),
]);
write(path.join(day, A, "subagent", "01a236c5-cbbb-77c3-b04c-891b6124a7cb", "subagent", "01a236c5-dddd-77c3-b04c-891b6124a7cb"), [
  completed("grandchild", 170_000, { cached_tokens: 0, input_tokens: 500, output_tokens: 5, reasoning_tokens: 0 }),
]);
// a rewind/fork that carries A's first completion record verbatim, then its own turn
write(path.join(day, B), [
  frame(B), meta(B, "meta"), shared,
  run(B, 500_000, { kind: "started", prompt: "try a different fix" }),
  completed(B, 510_000, { cached_tokens: 0, input_tokens: 700, output_tokens: 20, reasoning_tokens: 0 }),
]);
// echo provider (offline test mode) reports zero usage
write(path.join(day, E), [frame(E), meta(E, "echo"), run(E, 1000, { kind: "started", prompt: "say hi in three words" }),
  run(E, 2000, { duration_ms: 8, estimated_prompt_tokens: 14, kind: "model_completed", usage: { cached_tokens: 0, input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 } })]);

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.XDG_DATA_HOME;
const muse = await import("../src/collectors/muse.js");

test("muse: cached tokens split out of input, subagents roll up, copied records count once", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await muse.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 5);
  assert.deepEqual(usage.map((u) => [u.session, u.input, u.cacheRead, u.cacheWrite, u.output]).sort(), [
    [A, 1100, 8000, 0, 300], [A, 2000, 0, 0, 40], [A, 400, 9000, 0, 50], [A, 500, 0, 0, 5], [B, 700, 0, 0, 20],
  ]);
  assert.equal(usage[0].ts, Math.floor((T0 + 100_000) / 1000));
  assert.ok(usage.every((u) => u.model === "muse-spark-1.2"));
  assert.ok(usage.filter((u) => u.session === A).every((u) => u.cwd === "/work/app"));
  assert.deepEqual(tools.map((t) => t.name).sort(), ["grep", "read_file", "shell"]);
  assert.deepEqual(prompts.map((p) => [p.session, p.text]), [[A, "fix the flaky test"], [E, "say hi in three words"], [B, "try a different fix"]]);
});
