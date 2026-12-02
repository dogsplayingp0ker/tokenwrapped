// Format verified against Devin CLI 3000.16.11 binary (strings, SQLite migrations, and its own sessions.db ->
// folder-store import); no live model run (the CLI needs a Devin account).
// Devin CLI (Cognition) keeps sessions under <data>/devin/cli, <data> = $XDG_DATA_HOME or ~/.local/share on macOS and
// Linux, %APPDATA% on Windows; $DEVIN_SESSIONS_DIR replaces <data>/devin. Two stores:
//   sessions.db ($CHISEL_SESSION_DB)  default store. `sessions` (id, working_directory, model, created_at s, hidden) and
//                                     `message_nodes` (session_id, node_id, parent_node_id, chat_message JSON, created_at s)
//   sessions/<id>/meta.json + log.jsonl  folder store (DEVIN_SESSION_STORE=files): the same session fields, and one
//                                     {kind: "node", at, node: {id, parent_id, message}} line per node.
// Switching to the folder store imports sessions.db and leaves the rows there, so a session in both is read once.
// chat_message: {message_id, role, content, tool_calls: [{name}], metadata: {is_user_input, request_id, created_at,
// generation_model, metrics: {input_tokens (excludes cache), output_tokens, cache_read_tokens, cache_creation_tokens}}}.
// The node forest repeats messages: a retry is a sibling node with the same request_id, compaction rebuilds the
// prefix with copies (same message_id), and forks copy nodes into a new session; usage is deduped on request_id,
// prompts on message_id. Hidden sessions are internal helper agents (e.g. the summarizer): their usage counts,
// they have no prompts. Subagents run inside the parent session's forest.
import fs from "node:fs";
import path from "node:path";
import { HOME, exists, lines, tryJSON, num, withSqlite } from "../util.js";

export const id = "devin";
export const label = "Devin CLI";

function base() {
  if (process.env.DEVIN_SESSIONS_DIR) return path.join(process.env.DEVIN_SESSIONS_DIR, "cli");
  const data = process.platform === "win32"
    ? process.env.APPDATA || path.join(HOME, "AppData", "Roaming")
    : process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share");
  return path.join(data, "devin", "cli");
}

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : p?.text || "")).join(" ") : "");

function emitter(sink) {
  const requests = new Set(), prompts = new Set();
  return (s, msg, nodeKey, fallbackTs) => {
    if (!msg) return;
    const m = msg.metadata || {};
    const ts = Date.parse(m.created_at) || fallbackTs;
    if (!ts) return;
    if (msg.role === "assistant" && m.metrics) {
      const key = m.request_id || `${s.id}:${nodeKey}`;
      if (requests.has(key)) return;
      requests.add(key);
      const u = m.metrics;
      sink.usage({
        source: id, ts, model: m.generation_model || s.model || null, session: s.id, cwd: s.cwd,
        input: num(u.input_tokens), cacheRead: num(u.cache_read_tokens), cacheWrite: num(u.cache_creation_tokens), output: num(u.output_tokens),
      });
      for (const c of msg.tool_calls || []) if (c?.name) sink.tool({ source: id, ts, name: c.name });
    } else if (msg.role === "user" && m.is_user_input === true && !s.hidden) {
      const key = msg.message_id || `${s.id}:${nodeKey}`;
      const text = textOf(msg.content).trim();
      if (!text || prompts.has(key)) return;
      prompts.add(key);
      sink.prompt({ source: id, ts, session: s.id, cwd: s.cwd, text });
    }
  };
}

const session = (r) => ({ id: r.id, cwd: r.working_directory || null, model: r.model || null, hidden: !!r.hidden, start: num(r.created_at) * 1000 });

export async function collect(sink) {
  const dir = base();
  const emit = emitter(sink);
  const done = new Set();
  let files = 0;

  const folder = path.join(dir, "sessions");
  let names = [];
  try { names = fs.readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const name of names) {
    const log = path.join(folder, name, "log.jsonl");
    if (!exists(log)) continue;
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(folder, name, "meta.json"), "utf8")); } catch {}
    const s = session({ ...meta, id: meta.id || name });
    files++;
    done.add(s.id);
    for await (const line of lines(log)) {
      const e = tryJSON(line);
      if (e?.kind === "node" && e.node?.message) emit(s, e.node.message, e.node.id, num(e.at) * 1000 || s.start);
    }
  }

  const dbFile = process.env.CHISEL_SESSION_DB || path.join(dir, "sessions.db");
  if (exists(dbFile)) {
    files += await withSqlite(dbFile, (db) => {
      const cols = new Set(db.prepare("pragma table_info(sessions)").all().map((c) => c.name));
      const sessions = new Map();
      for (const r of db.prepare(`select id, working_directory, model, created_at, ${cols.has("hidden") ? "hidden" : "0"} hidden from sessions`).iterate()) {
        if (!done.has(r.id)) sessions.set(r.id, session(r));
      }
      for (const r of db.prepare("select session_id, node_id, chat_message, created_at from message_nodes order by session_id, node_id").iterate()) {
        const s = sessions.get(r.session_id);
        if (s) emit(s, tryJSON(r.chat_message), r.node_id, num(r.created_at) * 1000 || s.start);
      }
      return sessions.size;
    }) || 0;
  }
  return { files };
}
