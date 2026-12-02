// node --test test/
// Fixture-based check of the Mistral Vibe reader: the Vibe 3 unified session store (generations, pooled and
// gzipped chunks, child sessions, history imported from Vibe 2) and Vibe 2 session folders (--continue copies,
// subagent folders). Records are trimmed copies of Vibe 3.2.0 and 2.9.6 output. Runs against a fake HOME.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-vibe-"));
const logs = path.join(home, ".vibe", "logs", "session");
const Y = new Date().getFullYear();
const ms = (m) => Date.UTC(Y, 5, 1, 10, m);
const iso = (m) => new Date(ms(m)).toISOString();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

/** One unified-store session: CURRENT -> generation -> manifest -> projection chunks. */
function unified(id, { parent, root = id, model, cwd, created, tokenUsage, chunks, gzip = false }) {
  const dir = path.join(logs, "unified", id), gen = "0000000000000040";
  write(path.join(dir, "CURRENT"), JSON.stringify({ generation: gen, session_id: id }));
  const shas = chunks.map((entries, i) => {
    const sha = `${id.slice(-6)}${i}`.padEnd(64, "0");
    const body = JSON.stringify(entries);
    if (gzip) write(path.join(dir, "chunks", `${sha}.json.gz`), zlib.gzipSync(body)); else write(path.join(dir, "chunks", `${sha}.json`), body);
    return sha;
  });
  write(path.join(dir, "generations", gen, "manifest.json"), JSON.stringify({ generation: gen, projection_state: { chunks: shas, path: "projection-state.json" } }));
  write(path.join(dir, "generations", gen, "projection-state.json"), JSON.stringify({
    session_id: id, ...(model ? { session_api: { agent_config: { completion: { model } } } } : {}),
    snapshot: { session: { id, rootSessionId: root, parentSessionId: parent ?? null, createdAt: ms(created), tokenUsage }, history: { type: "chunked" } },
  }));
  if (cwd) write(path.join(dir, "meta.json"), JSON.stringify({ session_id: id, start_time: iso(created), environment: { working_directory: cwd }, config: { model_name: model } }));
}
const entry = (m, e) => ({ createdAt: ms(m), generationStatus: "completed", type: "message", ...e });
const say = (role, source, text, m) => entry(m, { role, source, content: [{ text, type: "text" }] });
const tool = (m, name) => ({ createdAt: ms(m), id: `effect-${m}`, detail: { kind: "tool", toolName: name } });

const R = "9a471d98-23e1-4e31-d2a6-d0d3126d555f", C = "child-8b79ac814e4154afcaf60892", I = "91267625-72c0-afe2-883b-174937f62578";
unified(R, { model: "devstral-2", cwd: "/work/site", created: 1, tokenUsage: { inputTokens: 50758, outputTokens: 336, totalTokens: 51094, cachedInputTokens: 30000 },
  chunks: [[say("user", "turn_start", "create notes.txt containing hi, then read it back", 1), tool(2, "file_system.write_file"), tool(2, "agents.spawn")],
           [say("assistant", "harness", "done", 3), say("user", "turn_start", "what word is in notes.txt?", 4)]] });
unified(C, { parent: R, root: R, created: 2, gzip: true, tokenUsage: { inputTokens: 18317, outputTokens: 220, totalTokens: 18537, cachedInputTokens: 0 },
  chunks: [[say("user", "turn_start", "Run ls and count the files", 2), tool(2, "file_system.bash")]] });
// a Vibe 2 session resumed in Vibe 3: its history comes back as "harness" entries
unified(I, { model: "devstral-2", cwd: "/work/cli", created: 30, tokenUsage: { inputTokens: 12958, outputTokens: 4, totalTokens: 12962, cachedInputTokens: 0 },
  chunks: [[say("user", "harness", "where is the keychain?", 30), say("user", "turn_start", "say ok", 31)]] });

// ---- Vibe 2
const meta = (id, m, prompt, completion) => ({ session_id: id, parent_session_id: null, start_time: iso(m), environment: { working_directory: "/work/cli" },
  config: { active_model: "devstral", models: [{ name: "devstral-small-2", provider: "mistral", alias: "devstral" }] },
  stats: { steps: 2, session_prompt_tokens: prompt, session_completion_tokens: completion } });
const msg = (role, id, content, extra) => ({ role, content, message_id: id, injected: false, ...extra });
const first = [msg("user", "m1", "where is the keychain?"), msg("assistant", "m2", "", { tool_calls: [{ id: "c1", function: { name: "bash", arguments: "{}" } }] }),
  { role: "tool", content: "ok", name: "bash", tool_call_id: "c1" }, msg("assistant", "m3", "In ~/Library/Keychains.")];
const s1 = path.join(logs, "session_20260601_102000_fa5b7d98");
write(path.join(s1, "meta.json"), JSON.stringify(meta("fa5b7d98-b0db-674d-5ec0-4af673042d9c", 20, 32344, 302)));
write(path.join(s1, "messages.jsonl"), jl(first));
write(path.join(s1, "agents", "explore_20260601_102010_01ea4d63", "meta.json"), JSON.stringify(meta("01ea4d63-42bb-dff0-9b7e-1930a0416f1c", 21, 2497, 538)));
write(path.join(s1, "agents", "explore_20260601_102010_01ea4d63", "messages.jsonl"), jl([msg("user", "x1", "Scratchpad directory: /tmp/x")]));
// --continue: a new folder holding the whole history again
const s2 = path.join(logs, "session_20260601_102500_78f29faa");
write(path.join(s2, "meta.json"), JSON.stringify(meta("78f29faa-b7e5-a562-6c85-2b5b1bcf605c", 25, 11012, 4)));
write(path.join(s2, "messages.jsonl"), jl([...first, msg("user", "m4", "and the config?"), msg("user", "m5", "<context>injected</context>", { injected: true })]));

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.VIBE_HOME;
const vibe = await import("../src/collectors/vibe.js");

test("vibe: session totals from both stores, children under the root, copies and imports counted once", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await vibe.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 5);
  const of = (s) => usage.filter((u) => u.session === s).map((u) => [u.model, u.input, u.cacheRead, u.output, u.cwd]).sort((a, b) => b[1] - a[1]);
  assert.deepEqual(of(R), [["devstral-2", 20758, 30000, 336, "/work/site"], ["devstral-2", 18317, 0, 220, "/work/site"]]);
  assert.deepEqual(of(I), [["devstral-2", 12958, 0, 4, "/work/cli"]]);
  assert.deepEqual(of("fa5b7d98-b0db-674d-5ec0-4af673042d9c"), [["devstral-small-2", 32344, 0, 302, "/work/cli"], ["devstral-small-2", 2497, 0, 538, "/work/cli"]]);
  assert.deepEqual(of("78f29faa-b7e5-a562-6c85-2b5b1bcf605c"), [["devstral-small-2", 11012, 0, 4, "/work/cli"]]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["and the config?", "create notes.txt containing hi, then read it back", "say ok", "what word is in notes.txt?", "where is the keychain?"]);
  assert.equal(prompts.find((p) => p.text === "where is the keychain?").session, "fa5b7d98-b0db-674d-5ec0-4af673042d9c");
  assert.deepEqual(tools.map((t) => t.name).sort(), ["agents.spawn", "bash", "file_system.bash", "file_system.write_file"]);
});
