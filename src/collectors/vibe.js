// Mistral Vibe (`vibe` CLI). Data dir: $VIBE_HOME or ~/.vibe (same on every OS); sessions under
// [session_logging] save_dir in config.toml, default <data dir>/logs/session.
//  Vibe 3 ("unified" session store): <save_dir>/unified/<sessionId>/
//    CURRENT { generation } -> generations/<g>/manifest.json { projection_state: { chunks: [sha] } }
//    generations/<g>/projection-state.json: snapshot.session { id, rootSessionId, parentSessionId, createdAt,
//      tokenUsage: { inputTokens (incl. cached), cachedInputTokens, outputTokens } } — the session's running total;
//      session_api.agent_config.completion.model names the model.
//    chunks/<sha>.json[.gz]: the transcript, concatenated in manifest order. Typed prompts are
//      { role: "user", source: "turn_start" }; tool calls are { detail: { toolName } }. History imported from a
//      Vibe 2 session is replayed as source "harness" entries, so it is not counted twice.
//    Per-call usage is kept only in the short-lived journal, so each session yields one usage total, dated at its
//    start. Subagents are child sessions ("child-<id>") whose tokens go to their rootSessionId.
//  Vibe 2: <save_dir>/session_<date>_<time>_<id>/meta.json { session_id, start_time, environment.working_directory,
//    config: { active_model, models: [{ alias, name }] }, stats: { session_prompt_tokens, session_completion_tokens } }
//    + messages.jsonl ({ role, content, message_id, injected, tool_calls }, no timestamps; `--continue` starts a new
//    folder holding a copy of the history, deduped by message_id). Subagents: agents/<name>/meta.json, same shape.
// Format verified against Mistral Vibe 3.2.0 and 2.9.6 (live runs) and the 3.2.0 source.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { HOME, lines, tryJSON, num } from "../util.js";

export const id = "vibe";
export const label = "Mistral Vibe";

const readJSON = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const listDirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p?.type === "text" ? p.text || "" : "")).join("\n") : "").trim();

function sessionDir(base) {
  let toml = "";
  try { toml = fs.readFileSync(path.join(base, "config.toml"), "utf8"); } catch {}
  const dir = toml.match(/^\s*save_dir\s*=\s*["']([^"']+)["']/m)?.[1];
  if (!dir) return path.join(base, "logs", "session");
  return dir === "~" || /^~[\\/]/.test(dir) ? path.join(HOME, dir.slice(1)) : dir;
}

export async function collect(sink) {
  const base = process.env.VIBE_HOME || path.join(HOME, ".vibe");
  const root = sessionDir(base);
  return { files: collectUnified(sink, path.join(root, "unified")) + await collectLegacy(sink, root) };
}

// ---------------- Vibe 3 ----------------
function readChunk(dir, sha) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "chunks", `${sha}.json`), "utf8")); } catch {}
  try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, "chunks", `${sha}.json.gz`))).toString("utf8")); } catch {}
  return [];
}

function collectUnified(sink, unified) {
  const sessions = [];
  for (const dir of listDirs(unified)) {
    const gen = readJSON(path.join(dir, "CURRENT"))?.generation;
    if (typeof gen !== "string") continue;
    const genDir = path.join(dir, "generations", gen);
    const state = readJSON(path.join(genDir, "projection-state.json"));
    const s = state?.snapshot?.session;
    if (!s?.id) continue;
    const history = state.snapshot.history;
    const entries = Array.isArray(history) ? history
      : (readJSON(path.join(genDir, "manifest.json"))?.projection_state?.chunks || []).flatMap((sha) => readChunk(dir, sha));
    sessions.push({ s, entries, model: state.session_api?.agent_config?.completion?.model, meta: readJSON(path.join(dir, "meta.json")) });
  }
  const cwdOf = new Map(sessions.map(({ s, meta }) => [s.id, meta?.environment?.working_directory || null]));
  const modelById = new Map(sessions.map(({ s, model, meta }) => [s.id, model || meta?.config?.model_name]));
  for (const { s, entries } of sessions) {
    const session = s.rootSessionId || s.id;
    const cwd = cwdOf.get(s.id) || cwdOf.get(session) || null;
    const child = session !== s.id || !!s.parentSessionId;
    for (const e of entries) {
      const ts = num(e?.createdAt);
      if (!ts) continue;
      if (!child && e.role === "user" && e.source === "turn_start") {
        const text = textOf(e.content);
        if (text) sink.prompt({ source: id, ts, session, cwd, text });
      } else if (e.detail?.toolName) {
        sink.tool({ source: id, ts, name: e.detail.toolName });
      }
    }
    const t = s.tokenUsage;
    const ts = num(s.createdAt);
    if (!t || !ts) continue;
    const cached = Math.min(num(t.cachedInputTokens), num(t.inputTokens));
    if (t.inputTokens || t.outputTokens) {
      sink.usage({ source: id, ts, model: modelById.get(s.id) || modelById.get(session) || "unknown", session, cwd,
        input: num(t.inputTokens) - cached, cacheRead: cached, cacheWrite: 0, output: num(t.outputTokens) });
    }
  }
  return sessions.length;
}

// ---------------- Vibe 2 ----------------
const modelOf = (meta) => {
  const c = meta?.config || {};
  return (c.models || []).find((m) => m?.alias === c.active_model)?.name || c.active_model || "unknown";
};

async function collectLegacy(sink, root) {
  const dirs = listDirs(root).filter((d) => path.basename(d).startsWith("session_"))
    .map((dir) => ({ dir, meta: readJSON(path.join(dir, "meta.json")) }))
    .filter(({ meta }) => meta && Date.parse(meta.start_time))
    .sort((a, b) => Date.parse(a.meta.start_time) - Date.parse(b.meta.start_time)); // originals before their --continue copies
  const seen = new Set();
  for (const { dir, meta } of dirs) {
    const session = meta.session_id || path.basename(dir);
    const ts = Date.parse(meta.start_time);
    const cwd = meta.environment?.working_directory || null;
    for (const m of [meta, ...listDirs(path.join(dir, "agents")).map((d) => readJSON(path.join(d, "meta.json"))).filter(Boolean)]) {
      const st = m.stats || {};
      if (!st.session_prompt_tokens && !st.session_completion_tokens) continue;
      sink.usage({ source: id, ts: Date.parse(m.start_time) || ts, model: modelOf(m), session, cwd,
        input: num(st.session_prompt_tokens), cacheRead: 0, cacheWrite: 0, output: num(st.session_completion_tokens) });
    }
    const file = path.join(dir, "messages.jsonl");
    if (!fs.existsSync(file)) continue;
    for await (const line of lines(file)) {
      const m = tryJSON(line);
      if (!m || (m.message_id && (seen.has(m.message_id) || !seen.add(m.message_id)))) continue;
      if (m.role === "user" && !m.injected) {
        const text = textOf(m.content);
        if (text) sink.prompt({ source: id, ts, session, cwd, text });
      } else if (m.role === "assistant") {
        for (const tc of m.tool_calls || []) if (tc?.function?.name) sink.tool({ source: id, ts, name: tc.function.name });
      }
    }
  }
  return dirs.length;
}
