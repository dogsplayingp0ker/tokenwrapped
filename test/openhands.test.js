// node --test test/
// Fixture-based check of the OpenHands reader: CLI 1.x conversations (per-response token_usages, the accumulated total
// only for what the list misses, sub-agent metrics stored twice, copied conversations) and legacy 0.x sessions whose
// events carry running totals. 1.x data is a trimmed copy of an OpenHands CLI 1.16.0 lab run; 0.x follows its source.
// Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-openhands-"));
const base = path.join(home, ".openhands");
const Y = new Date().getFullYear();
const T = (m) => `${Y}-06-01T10:${String(m).padStart(2, "0")}:00.000000`; // OpenHands writes naive local time
const put = (rel, obj) => {
  const f = path.join(base, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj));
};
const tu = (prompt, completion, read, write, response_id) => ({ model: "anthropic/claude-haiku-5-5", prompt_tokens: prompt,
  completion_tokens: completion, cache_read_tokens: read, cache_write_tokens: write, reasoning_tokens: 0, context_window: 1000000, response_id });
const sum = (list) => list.reduce((a, t) => ({ ...a, prompt_tokens: a.prompt_tokens + t.prompt_tokens, completion_tokens: a.completion_tokens + t.completion_tokens,
  cache_read_tokens: a.cache_read_tokens + t.cache_read_tokens, cache_write_tokens: a.cache_write_tokens + t.cache_write_tokens }),
  { model: "anthropic/claude-haiku-5-5", prompt_tokens: 0, completion_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });
const metrics = (list, extra = {}) => {
  const acc = sum(list);
  for (const [k, v] of Object.entries(extra)) acc[k] += v;
  return { model_name: "anthropic/claude-haiku-5-5", accumulated_token_usage: acc, token_usages: list };
};

const A = "67602730808046799b948e4a5f7d3229";
const agentTU = [tu(22173, 142, 0, 0, "chatcmpl-a1"), tu(22593, 172, 20000, 2400, "chatcmpl-a2")];
const subTU = [tu(8100, 55, 0, 8000, "chatcmpl-s1"), tu(8288, 138, 8000, 200, "chatcmpl-s2")];
const stateA = (id) => ({ id, workspace: { working_dir: "/work/notes", kind: "LocalWorkspace" }, stats: { usage_to_metrics: {
  agent: metrics(agentTU, { prompt_tokens: 500, completion_tokens: 20 }), // 520 tokens the list no longer holds
  condenser: metrics([]),
  "task:task_00000001": metrics(subTU),
} } });
put(`conversations/${A}/base_state.json`, stateA("67602730-8080-4679-9b94-8e4a5f7d3229"));
put(`conversations/${A}/events/event-00000-x.json`, { kind: "SystemPromptEvent", source: "agent", timestamp: T(0) });
put(`conversations/${A}/events/event-00001-x.json`, { kind: "MessageEvent", source: "user", timestamp: T(1),
  llm_message: { role: "user", content: [{ cache_prompt: false, type: "text", text: "Use a sub-agent to list the files here." }] } });
put(`conversations/${A}/events/event-00002-x.json`, { kind: "ActionEvent", source: "agent", timestamp: T(2), tool_name: "task", llm_response_id: "chatcmpl-a1" });
put(`conversations/${A}/events/event-00003-x.json`, { kind: "ObservationEvent", source: "environment", timestamp: T(4), tool_name: "task" });
put(`conversations/${A}/events/event-00004-x.json`, { kind: "MessageEvent", source: "agent", timestamp: T(5), llm_response_id: "chatcmpl-a2",
  llm_message: { role: "assistant", content: [{ type: "text", text: "notes.txt" }] } });
// the sub-agent's own state repeats its metrics: never read for tokens
const sub = `conversations/${A}/subagents/d51fb9f306ad4c27858109e7d0fbad02`;
put(`${sub}/base_state.json`, { id: "d51fb9f3", stats: { usage_to_metrics: { agent: metrics(subTU) } } });
put(`${sub}/events/event-00000-x.json`, { kind: "MessageEvent", source: "user", timestamp: T(3),
  llm_message: { role: "user", content: [{ type: "text", text: "List the files in the current directory." }] } });
put(`${sub}/events/event-00001-x.json`, { kind: "ActionEvent", source: "agent", timestamp: T(3), tool_name: "terminal", llm_response_id: "chatcmpl-s1" });
// a copy of A (same response ids) counts once
put("conversations/0000aaaa0000aaaa0000aaaa0000aaaa/base_state.json", stateA("copy"));

// legacy 0.x: running totals on agent actions
const acc = (prompt, completion, read) => ({ accumulated_cost: 0, accumulated_token_usage: { model: "claude-sonnet-4-5", prompt_tokens: prompt,
  completion_tokens: completion, cache_read_tokens: read, cache_write_tokens: 0, response_id: "" }, costs: [], response_latencies: [], token_usages: [] });
put("sessions/legacy1/metadata.json", { conversation_id: "legacy1", llm_model: "anthropic/claude-sonnet-4-5" });
put("sessions/legacy1/events/0.json", { id: 0, timestamp: T(20), source: "user", action: "message", args: { content: "fix the failing test" } });
put("sessions/legacy1/events/1.json", { id: 1, timestamp: T(21), source: "agent", action: "run", args: { command: "pytest" },
  tool_call_metadata: { function_name: "execute_bash", tool_call_id: "toolu_1" }, llm_metrics: acc(1000, 50, 800) });
put("sessions/legacy1/events/2.json", { id: 2, timestamp: T(22), source: "environment", observation: "run" });
put("sessions/legacy1/events/10.json", { id: 10, timestamp: T(23), source: "agent", action: "message", args: { content: "done" },
  llm_metrics: acc(2500, 120, 2000) });

process.env.HOME = home; // util.js reads HOME at import time
delete process.env.OPENHANDS_PERSISTENCE_DIR;
delete process.env.OPENHANDS_CONVERSATIONS_DIR;
const openhands = await import("../src/collectors/openhands.js");

test("openhands: per-response usage, accumulated remainder, sub-agents once, legacy running-total deltas", async () => {
  const usage = [], prompts = [], tools = [];
  const r = await openhands.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  assert.equal(r.files, 3);
  const row = (u) => [u.session, u.model, u.input, u.cacheRead, u.cacheWrite, u.output, u.ts];
  const S = "67602730-8080-4679-9b94-8e4a5f7d3229", at = (m) => Date.parse(T(m));
  assert.deepEqual(usage.map(row), [
    [S, "claude-haiku-5-5", 22173, 0, 0, 142, at(2)],
    [S, "claude-haiku-5-5", 193, 20000, 2400, 172, at(5)],      // prompt_tokens includes cache reads and writes
    [S, "claude-haiku-5-5", 500, 0, 0, 20, at(5)],              // accumulated minus the listed responses
    [S, "claude-haiku-5-5", 100, 0, 8000, 55, at(3)],           // sub-agent, timed by its own events
    [S, "claude-haiku-5-5", 88, 8000, 200, 138, at(5)],         // no event for this response: last event time
    // the copy adds nothing: its responses are already counted and, with no events, its remainder can't be dated
    ["legacy1", "claude-sonnet-4-5", 200, 800, 0, 50, at(21)],
    ["legacy1", "claude-sonnet-4-5", 300, 1200, 0, 70, at(23)],
  ]);
  assert.equal(usage[0].cwd, "/work/notes");
  assert.deepEqual(prompts.map((p) => [p.session, p.text]), [[S, "Use a sub-agent to list the files here."], ["legacy1", "fix the failing test"]]);
  assert.deepEqual(tools.map((t) => t.name).sort(), ["execute_bash", "task", "terminal"]);
});
