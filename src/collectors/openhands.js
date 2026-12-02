// OpenHands, local file store under $OPENHANDS_PERSISTENCE_DIR (default ~/.openhands, %USERPROFILE%\.openhands on Windows).
//  1. CLI 1.x / agent SDK: conversations/<id>/ ($OPENHANDS_CONVERSATIONS_DIR overrides) — verified live, CLI 1.16.0.
//     base_state.json stats.usage_to_metrics.<usage id> = {accumulated_token_usage, token_usages[]}: token_usages has one
//     entry per LLM response {model, prompt_tokens (includes cache reads and writes), completion_tokens (includes
//     reasoning), cache_read_tokens, cache_write_tokens, response_id}; accumulated_token_usage is their running sum, so
//     only the part of it the list doesn't explain is emitted. Sub-agents run as conversations under subagents/<id>/,
//     and the parent also stores each one's metrics as usage id "task:<id>": only the top-level base_state.json is read
//     for tokens, the sub-agents' events only for timestamps and tool calls.
//     events/event-*.json: MessageEvent (source user = typed prompt), ActionEvent (tool_name, llm_response_id).
//  2. Legacy 0.x (CLI and local GUI): sessions/<id>/events/<n>.json. Agent actions carry llm_metrics with only the
//     conversation's accumulated_token_usage, a running total, so usage is the delta between consecutive events.
//     Format from openhands-ai 0.62 source; no live run.
// Response ids are deduped across conversations, so a conversation copied with its stats is counted once.
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, tryJSON, num } from "../util.js";

export const id = "openhands";
export const label = "OpenHands";

const FIELDS = ["prompt_tokens", "completion_tokens", "cache_read_tokens", "cache_write_tokens"];
const bareModel = (m) => (typeof m === "string" && m ? m.split("/").pop() : null);
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const listDirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };

/** OpenHands/litellm usage (prompt includes cache) -> sink.usage */
function emitUsage(sink, ts, model, session, cwd, t) {
  const cacheRead = num(t.cache_read_tokens), cacheWrite = num(t.cache_write_tokens), output = num(t.completion_tokens);
  const input = Math.max(0, num(t.prompt_tokens) - cacheRead - cacheWrite);
  if (!ts || input + cacheRead + cacheWrite + output <= 0) return;
  sink.usage({ source: id, ts, model: bareModel(model), session, cwd, input, cacheRead, cacheWrite, output });
}

function userText(content) {
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n") : "";
  return text.trim();
}

export async function collect(sink) {
  const base = process.env.OPENHANDS_PERSISTENCE_DIR || path.join(HOME, ".openhands");
  const seenResponse = new Set();
  let files = 0;
  for (const dir of listDirs(process.env.OPENHANDS_CONVERSATIONS_DIR || path.join(base, "conversations"))) {
    if (readConversation(dir, sink, seenResponse)) files++;
  }
  for (const dir of listDirs(path.join(base, "sessions"))) {
    if (readLegacy(dir, sink)) files++;
  }
  return { files };
}

function readConversation(dir, sink, seenResponse) {
  const state = readJSON(path.join(dir, "base_state.json"));
  if (!state) return false;
  const session = state.id || path.basename(dir);
  const cwd = state.workspace?.working_dir || null;
  const respTs = new Map();
  let lastTs = 0;
  const topEvents = path.join(dir, "events");
  for (const f of walk(dir, (n) => n.startsWith("event-") && n.endsWith(".json"))) {
    const e = readJSON(f);
    const ts = Date.parse(e?.timestamp);
    if (!ts) continue;
    lastTs = Math.max(lastTs, ts);
    if (e.llm_response_id && !respTs.has(e.llm_response_id)) respTs.set(e.llm_response_id, ts);
    if (e.kind === "ActionEvent" && e.tool_name) sink.tool({ source: id, ts, name: e.tool_name });
    else if (e.kind === "MessageEvent" && e.source === "user" && path.dirname(f) === topEvents) {
      const text = userText(e.llm_message?.content);
      if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session, cwd, text });
    }
  }
  for (const m of Object.values(state.stats?.usage_to_metrics || {})) {
    const listed = Object.fromEntries(FIELDS.map((k) => [k, 0]));
    for (const t of m?.token_usages || []) {
      for (const k of FIELDS) listed[k] += num(t[k]);
      const ts = respTs.get(t.response_id) || lastTs;
      if (t.response_id) {
        if (!ts || seenResponse.has(t.response_id)) continue; // an undated copy must not claim the id first
        seenResponse.add(t.response_id);
      }
      emitUsage(sink, ts, t.model || m.model_name, session, cwd, t);
    }
    const acc = m?.accumulated_token_usage;
    if (acc) {
      const rest = Object.fromEntries(FIELDS.map((k) => [k, Math.max(0, num(acc[k]) - listed[k])]));
      emitUsage(sink, lastTs, acc.model || m.model_name, session, cwd, rest);
    }
  }
  return true;
}

function readLegacy(dir, sink) {
  const evDir = path.join(dir, "events");
  let names;
  try { names = fs.readdirSync(evDir).filter((n) => /^\d+\.json$/.test(n)); } catch { return false; }
  names.sort((a, b) => parseInt(a) - parseInt(b));
  const meta = readJSON(path.join(dir, "metadata.json")) || {};
  const session = meta.conversation_id || path.basename(dir);
  const seenCall = new Set();
  let prev = Object.fromEntries(FIELDS.map((k) => [k, 0]));
  for (const n of names) {
    const e = readJSON(path.join(evDir, n));
    const ts = Date.parse(e?.timestamp);
    if (!ts) continue;
    const acc = e.llm_metrics?.accumulated_token_usage;
    if (acc) {
      const restarted = FIELDS.some((k) => num(acc[k]) < prev[k]); // stats not restored: a new running total from zero
      const delta = Object.fromEntries(FIELDS.map((k) => [k, num(acc[k]) - (restarted ? 0 : prev[k])]));
      emitUsage(sink, ts, acc.model || meta.llm_model, session, null, delta);
      prev = Object.fromEntries(FIELDS.map((k) => [k, num(acc[k])]));
    }
    const call = e.tool_call_metadata;
    if (e.source === "agent" && call?.function_name && !seenCall.has(call.tool_call_id)) {
      if (call.tool_call_id) seenCall.add(call.tool_call_id);
      sink.tool({ source: id, ts, name: call.function_name });
    } else if (e.source === "user" && e.action === "message") {
      const text = String(e.args?.content ?? e.message ?? "").trim();
      if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session, cwd: null, text });
    }
  }
  return true;
}
