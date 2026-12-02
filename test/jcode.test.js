// node --test test/
// Fixture-based check of the Jcode reader: messages trimmed from real ~/.jcode sessions (jcode 1.4.0): a snapshot plus
// journal, a swarm subagent, injected user-role messages, and a /fork copy. Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-jcode-"));
const dir = path.join(home, ".jcode", "sessions");
fs.mkdirSync(dir, { recursive: true });
const M = "claude-haiku-5-5", CWD = "/lab/work/jcode";
const text = (t) => [{ type: "text", text: t }];
const msg = (id, role, ts, content, extra = {}) => ({ id, role, content, timestamp: `2026-12-02T12:${ts}Z`, ...extra });
const tu = (prompt, input, output, read, write) => ({ prompt_tokens: prompt, input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write, request_elapsed_ms: 500 });
const reminder = (id, ts) => msg(id, "user", ts, text("<system-reminder>\n# Session Context\nDate: 2026-12-02\n</system-reminder>"), { display_role: "system" });
const snapshot = (s, messages, envs = [{ captured_at: "2026-12-02T12:38:00Z", reason: "create", model: M }]) => fs.writeFileSync(path.join(dir, `${s.id}.json`),
  JSON.stringify({ parent_id: null, working_dir: CWD, model: M, provider_key: "claude-api", status: "Closed", env_snapshots: envs, ...s, messages }));

const FOX = "session_fox_1796215126019_86a1464faa14f02f", SLOTH = "session_sloth_1796215128645_0c0aa4dbc33a6ab3";
const fox = [
  reminder("message_1796215126020_8523157123621533506", "38:46.020594715"),
  msg("message_1796215126022_2977247105170457405", "user", "38:46.022445132", text("Use your subagent tool to spawn a subagent that counts the lines in notes.txt, then report its answer in one sentence.")),
  msg("message_1796215128426_7249856088033680039", "assistant", "38:48.426138091", [{ type: "anthropic_thinking", thinking: "…" }, { type: "tool_use", id: "toolu_01", name: "swarm", input: {} }], { token_usage: tu(11242, 269, 431, 10973, 0) }),
  msg("message_1796215128663_14245940628551207788", "user", "38:48.663057758", [{ type: "tool_result", tool_use_id: "toolu_01", content: "Spawned new agent: session_sloth_…" }]),
  msg("message_1796215131241_16931735757640546331", "assistant", "38:51.241817926", text("The subagent is running in the background."), { token_usage: tu(12303, 322, 152, 11673, 308) }),
  msg("message_1796215131258_13793839359256158847", "user", "38:51.258063593", text("You have 1 incomplete todo. Continue working, or update the todo tool.")),
];
snapshot({ id: FOX }, fox);
fs.writeFileSync(path.join(dir, `${FOX}.journal.jsonl`), [
  { meta: { parent_id: null, model: M, working_dir: CWD }, append_messages: [msg("message_1796215135183_7722982977461059619", "user", "38:55.183803136", text("🐝 **Swarm await finished**\n\nAll members done."), { display_role: "background_task" })] },
  { meta: { parent_id: null, model: M, working_dir: CWD }, append_messages: [msg("message_1796215136752_7712402907995868199", "assistant", "38:56.752806637", text("The subagent reported 1 line."), { token_usage: tu(13343, 267, 141, 12337, 739) })] },
].map((e) => JSON.stringify(e)).join("\n") + "\n");
fs.writeFileSync(path.join(dir, `${FOX}.bak`), JSON.stringify({ id: FOX, messages: fox })); // previous snapshot: ignored
snapshot({ id: SLOTH, parent_id: FOX }, [
  reminder("message_1796215128646_4732841316189099084", "38:48.646338091"),
  msg("message_1796215128648_1", "user", "38:48.648", text("Locate the file notes.txt under the working directory /lab/work/jcode. Count its lines.")),
  msg("message_1796215130000_2", "assistant", "38:50.000", [{ type: "tool_use", id: "toolu_02", name: "bash", input: {} }], { token_usage: tu(11466, 493, 283, 10973, 0) }),
]);
// /fork: the parent's messages copied verbatim, a fork notice, then the user's own prompt; a model switch mid-session
const FORK = "session_owl_1796215200000_aaaaaaaaaaaaaaaa";
snapshot({ id: FORK, parent_id: FOX }, [...fox,
  msg("message_1796215200001_1", "user", "40:00.001", text("<system-reminder>\nThis session was forked (split) from session fox.\n</system-reminder>"), { display_role: "system" }),
  msg("message_1796215200002_2", "user", "40:01.000", text("now count the words too")),
  msg("message_1796215200003_3", "assistant", "40:02.000", text("2 words"), { token_usage: tu(12000, 50, 10, 11000, 950) }),
], [{ captured_at: "2026-12-02T12:38:46Z", reason: "create", model: M }, { captured_at: "2026-12-02T12:40:00.500Z", reason: "set_model", model: "claude-sonnet-5-5" }]);
// an OpenAI-provider record from before prompt_tokens existed: input_tokens includes the cached part
snapshot({ id: "session_cat_1796215300000_bbbbbbbbbbbbbbbb", model: "gpt-5.5", provider_key: "openai" }, [
  msg("message_1796215300001_1", "user", "41:00.000", text("hi")),
  msg("message_1796215300002_2", "assistant", "41:01.000", text("hello"), { token_usage: { input_tokens: 1000, output_tokens: 20, cache_read_input_tokens: 800 } }),
], [{ captured_at: "2026-12-02T12:41:00Z", reason: "create", model: "gpt-5.5" }]);

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.JCODE_HOME;
const jcode = await import("../src/collectors/jcode.js");

test("jcode: snapshot + journal, subagent to root, fork copies once, typed prompts only", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await jcode.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 4);
  const of = (s) => usage.filter((u) => u.session === s).map((u) => [u.model, u.input, u.cacheRead, u.cacheWrite, u.output]);
  assert.deepEqual(of(FOX), [[M, 269, 10973, 0, 431], [M, 322, 11673, 308, 152], [M, 267, 12337, 739, 141], [M, 493, 10973, 0, 283]]);
  assert.deepEqual(of(FORK), [["claude-sonnet-5-5", 50, 11000, 950, 10]]);
  assert.deepEqual(of("session_cat_1796215300000_bbbbbbbbbbbbbbbb"), [["gpt-5.5", 200, 800, 0, 20]]);
  assert.ok(usage.every((u) => u.cwd === CWD || u.model === "gpt-5.5"));
  assert.deepEqual(prompts.map((p) => [p.session, p.text]).sort(), [
    [FOX, "Use your subagent tool to spawn a subagent that counts the lines in notes.txt, then report its answer in one sentence."],
    ["session_cat_1796215300000_bbbbbbbbbbbbbbbb", "hi"],
    [FORK, "now count the words too"],
  ].sort());
  assert.deepEqual(tools.map((t) => t.name).sort(), ["bash", "swarm"]);
});
